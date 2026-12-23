-- =====================================================================
-- 0077: 承認済みの「追加」「時間の変更」の方の到着を、9:00 でなくその予定の時刻で自動で入れる（本人指示 2026-12-23・段1b）
--
-- 0001〜0076 を当てたあとに実行する。冪等（関数を create or replace するだけ。表・列・ポリシーには触れない）。begin … commit で包む。
-- 旗 daycare_day_todo_enabled（0076・既定は切）が入っている時だけ効く。切の間の動きは 0075 と同じ。
--
-- 1. private.daycare_day_absent（置き換え）: 0076 の daycare_day_change を呼ぶ（同じ日の最初の正しい1件、の読み方を1か所にする。答えは同じ）
-- 2. private.daycare_auto_people（新）: 自動の相手（1人1件の予定の方＋承認済みの追加の方）と、その方の到着の時刻・帰る時刻
-- 3. private.daycare_auto_attendance_at（0075 の本文を引き継ぐ）:
--    ・来る時刻の変わった方は、その時刻に入れる（始まりが同じ＝早く帰るだけの変更の方は 9:00 のまま）
--    ・追加の方は、その予定の時刻に入れる。除く方は今までと同じ（照合できない・同じ利用者No が2つ・入院・外泊・在籍でない）。
--      曜日の予定の無い日・いつもより早く来る方の時刻でも動く（予定の写しもその時に作る）
--    ・同じ曜日に予定が2件ある方は、時間の変更があっても自動にしない（今までと同じ＝画面の「確かめること」に出る）
--    ・その日の変更を daycare_days.day_changes に控える（変わった時だけ書く・5分ごとの定時の仕事）
--    ・ふだんと違う時刻の到着の鍵（client_key）には時刻も付ける（9:00 の到着を職員が取り消した後で、10:30 の到着が入るように）
-- 4. private.care_auto_bath_on（0075 の本文を引き継ぐ）: 時間の変更で 12:30 より後に来る方には、12:30 の自動の入浴を入れない
--    （まだ来ていない方に「入浴した」を入れない。人が到着を入れた方には今までどおり入れる）。入れなかった方は画面の「入浴 未確認」に数える
--
-- 変えないもの: 休みの扱い・12:30 までに来る方の入浴の自動（追加の方の入浴は今までどおり 12:30 の自動では入れない＝画面の「入浴 未確認」に数える）・取り戻しは60分まで・
--   もう入っている記録は動かさない・予定の写し（plan_rows）の中身・旗・定時の仕事の時刻。
-- 旧クライアント×新サーバー: 追加・時間の変更の方の到着の時刻が変わるだけ（自動の到着の行の形は同じ）。新クライアント×旧サーバー:
--   9:00 の到着のまま入り、画面の「確かめること」が「10:30 の到着にする」を出す。
-- 戻す: supabase/rollback/0077_back.sql（3関数を 0075 の本文に戻し、2 の関数を外す。入った行・控えはそのまま残る）
-- ★ do $$ … $$ のブロックは使わない（関数本体の as $fn$ … $fn$ は使ってよい）。
-- 個人情報: このファイルに実在の氏名を書かない（構造だけを定義する）。
-- =====================================================================

begin;
set local lock_timeout = '5s';

-- ---------- 1. その日が承認済みの休みか ----------
create or replace function private.daycare_day_absent(p_res jsonb, p_day date)
returns boolean
language sql
stable
set search_path = ''
as $fn$
  select coalesce(private.daycare_day_change(p_res, p_day) ->> 'k' = 'absent', false)
$fn$;

comment on function private.daycare_day_absent(jsonb, date) is
  '週間計画の1人分の記録で、その日のデイが承認済みの休み（dcrDay の k=absent）か（0075・読み方は 0076 の daycare_day_change）。形の崩れた値は false。';

-- ---------- 2. 自動の相手と、その方の到着・帰りの時刻 ----------
-- p_rows＝その日の予定の写し・p_off＝承認済みの休みの方（記録の番号）・p_chg＝private.daycare_day_changes の行（null＝変更を見ない）・
-- p_arrive＝ふだんの自動の到着の時刻（9:00）
create or replace function private.daycare_auto_people(p_rows jsonb, p_off text[], p_chg jsonb, p_arrive time)
returns table (rid bigint, off boolean, bath boolean, at_time time, et time)
language sql
stable
set search_path = ''
as $fn$
  with ev as (
    select (e.v ->> 'resident_id')::bigint as rid,
           pg_catalog.btrim(e.v ->> 'sched_id') as sid,
           coalesce(pg_catalog.btrim(e.v ->> 'sched_id') = any (p_off), false) as off,
           coalesce(e.v ->> 'bathing', '') = 'true' as bath,
           private.daycare_auto_hm(e.v ->> 'end_time') as et
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) e(v)
     where pg_catalog.jsonb_typeof(e.v) = 'object'
       and (e.v ->> 'resident_id') ~ '^[0-9]+$'
       and (e.v ->> 'match') in ('mid', 'name')
       and coalesce(e.v ->> 'dup', '') <> 'true'
       and coalesce(e.v ->> 'external', '') <> 'true'
       and coalesce(e.v ->> 'hospitalized', '') <> 'true'
  ),
  every_chg as (
    -- 承認済みの追加・時間の変更。ok＝誰の変更か決められて、時刻も読める
    select case when (c.v ->> 'resident_id') ~ '^[0-9]+$' then (c.v ->> 'resident_id')::bigint end as rid,
           pg_catalog.btrim(c.v ->> 'sched_id') as sid,
           c.v ->> 'kind' as kind,
           coalesce(c.v ->> 'moved', '') = 'true' as moved,
           private.daycare_auto_hm(c.v ->> 'start_time') as st,
           private.daycare_auto_hm(c.v ->> 'end_time') as et,
           coalesce((c.v ->> 'resident_id') ~ '^[0-9]+$'
             and (c.v ->> 'match') in ('mid', 'name')
             and coalesce(c.v ->> 'dup', '') <> 'true'
             and coalesce(c.v ->> 'hospitalized', '') <> 'true'
             and private.daycare_auto_hm(c.v ->> 'start_time') is not null, false) as ok
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(p_chg) = 'array' then p_chg else '[]'::jsonb end) c(v)
     where (c.v ->> 'kind') in ('extra', 'time')
  ),
  -- dup の方は除いてあるので、1人に1件
  chg as (
    select e.rid, e.kind, e.moved, e.st, e.et from every_chg e where e.ok
  ),
  per as (
    -- 1人1件の予定の方だけ（同じ方に予定が2件以上ある日は、データの誤りとして自動にしない＝代表者の回答 A2）
    select ev.rid, pg_catalog.bool_or(ev.off) as off, pg_catalog.bool_or(ev.bath) as bath, pg_catalog.min(ev.et) as et
      from ev
     where not exists (
             -- 予定の写しを作った後で、変更のある方の照合が崩れた（氏名・利用者No を直した・同じ番号の記録が増えた）・入院の印が付いた時は、
             -- 来る時刻を決められないので自動にしない（変更を忘れてふだんの 9:00 に「来た」を入れない。画面では「未到着」のまま職員が入れる）。
             -- 週間計画の記録の番号で見るのは、誰の変更か分からない時だけ（番号が重なった別の方まで止めない）
             select 1 from every_chg x where not x.ok and (x.rid = ev.rid or (x.rid is null and x.sid = ev.sid)))
     group by ev.rid
    having pg_catalog.count(*) = 1
  )
  select p.rid, p.off, p.bath,
         case when c.moved then c.st else p_arrive end,
         coalesce(c.et, p.et)
    from per p
    left join chg c on c.rid = p.rid
  union all
  -- 追加の方（その日の予定の写しに居ない方だけ）
  select c.rid, false, false, c.st, c.et
    from chg c
   where c.kind = 'extra'
     and not exists (select 1 from ev where ev.rid = c.rid)
$fn$;

comment on function private.daycare_auto_people(jsonb, text[], jsonb, time) is
  '自動の到着・休み・帰宅の相手（1人1件の予定の方＋承認済みの追加の方）と、その方の到着の時刻・帰る時刻（0077）。';

-- ---------- 3. 自動の到着・帰宅（本体） ----------
-- 0075 の本文を引き継ぐ。違いは、承認済みの追加・時間の変更を見ることと、その日の変更を控えること
create or replace function private.daycare_auto_attendance_at(p_at timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  v_day    date;
  v_time   time;
  v_tenant uuid;
  v_own    uuid;
  v_src    text;
  v_rows   jsonb;
  v_live   jsonb;
  v_n      integer;
  v_real   integer;
  v_rev    integer;
  v_upd    timestamptz;
  v_snap   boolean := false;
  v_arr    integer := 0;
  v_left   integer := 0;
  -- 取り戻すのは60分まで（この時刻より前の開始・終了は入れない＝反証 中3）
  v_from   timestamptz;
  -- 自動の到着の時刻（0073・本人指示 2026-12-16: 休みの方以外は 9:00 に到着を入れる。予定の開始の時刻は使わない）。
  -- 施設ごとの設定 auto_daycare_arrive_time（HH:MM）があればその時刻・無い／形が崩れている時は 9:00
  v_arrive time;
  -- 自動の帰宅は別の旗（0073: 本人指示は到着だけ。帰宅は auto_enabled_daycare_leave を入れるまで書かない）
  v_leave  boolean;
  -- デイ利用表で承認済みの休みの方（週間計画の記録の番号・0075）と、休みの行を入れた方のうち入浴の予定がある方
  v_off    text[] := '{}';
  v_bath   bigint[];
  v_state  text;
  -- その日の承認済みの当日の変更（0077・旗 daycare_day_todo_enabled が入っている時だけ。null＝旗が切か、読めない＝今までどおりに動く）
  v_chg    jsonb;
  v_due    boolean;
begin
  if p_at is null then
    raise exception 'daycare_auto_attendance: 時刻がありません';
  end if;
  v_day  := (p_at at time zone 'Asia/Tokyo')::date;
  v_time := (p_at at time zone 'Asia/Tokyo')::time;
  v_from := p_at - interval '60 minutes';

  -- 施設（定時の処理は入口が施設ごとに決める。決まらなければ何も書かずに止める）
  v_own := private.carelog_job_tenant();
  if v_own is null then
    raise exception 'daycare_auto_attendance: 施設が1つに定まりません';
  end if;

  -- 自動の旗と、デイの入力の旗（封鎖中は画面から直せないので書かない＝0015 と同じ）
  if not private.care_auto_flag_on('auto_enabled_daycare_attendance') or not private.care_auto_flag_on('input_enabled_daycare') then
    return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'flag');
  end if;
  -- デイの休業日（0016 の判定）
  if private.care_auto_daycare_closed(v_day) then
    return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'closed');
  end if;
  v_leave := private.care_auto_flag_on('auto_enabled_daycare_leave');
  select case when pg_catalog.btrim(s.value) ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then pg_catalog.btrim(s.value)::time end
    into v_arrive
    from public.app_settings s
   where s.key = 'auto_daycare_arrive_time'
     and s.tenant_id = v_own;
  v_arrive := coalesce(v_arrive, time '09:00');

  -- 週間計画・入居者マスタの写しの施設
  v_tenant := private.care_auto_tenant();

  -- 当日の変更（休み・追加・時間の変更・0077）。ここの誤りで、変更の無い方の到着を止めない
  if private.care_auto_flag_on('daycare_day_todo_enabled') then
    begin
      if exists (
           select 1 from public.kv_entries k
            where k.tenant_id = v_tenant
              and k.key = 'care_schedule_v2'
              and pg_catalog.jsonb_typeof(k.data -> 'residents') = 'array'
              and k.data -> 'residents' <> '[]'::jsonb) then   -- 名簿が空の時は「読めない」（前の控えを「変更なし」で上書きしない）
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)), '[]'::jsonb) into v_chg
          from private.daycare_day_changes(v_day, v_tenant) c;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      raise warning 'daycare_auto_attendance: 施設 % の当日の変更を読めないため、いつもの予定で動きます（%）', v_own, v_state;
      v_chg := null;
    end;
  end if;

  -- その日の予定の写し（その施設の行）
  select d.plan_source, d.plan_rows into v_src, v_rows from public.daycare_days d where d.day = v_day and d.tenant_id = v_own;
  if not found or v_src = 'unknown' then
    -- 写しが無い・読めなかった日: いまの週間計画を読み、開始の時刻を過ぎた方が初めて出た回に写しを作る
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p)), '[]'::jsonb),
           pg_catalog.count(*),
           pg_catalog.count(*) filter (where p.sched_id is not null),
           pg_catalog.max(p.plan_rev),
           pg_catalog.max(p.updated_at)
      into v_live, v_n, v_real, v_rev, v_upd
      from private.daycare_auto_plan(v_day, v_tenant) p;
    if v_n = 0 then
      return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'unread');
    end if;
    -- 追加・時間の変更の方の時刻になったか（0077・予定なしの日の追加、いつもより早く来る方）
    v_due := exists (
         select 1
           from private.daycare_auto_people(v_live, '{}'::text[], v_chg, v_arrive) p
          where p.at_time <= v_time
            and ((v_day + p.at_time) at time zone 'Asia/Tokyo') > v_from);
    if v_real = 0 and not v_due then
      -- 予定なしの日は写しを作らない（職員の開所に任せる）
      return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'noplan');
    end if;
    if not v_due and not exists (
         select 1
           from pg_catalog.jsonb_array_elements(v_live) e(v)
          where (e.v ->> 'match') in ('mid', 'name')
            and coalesce(e.v ->> 'dup', '') <> 'true'
            and coalesce(e.v ->> 'external', '') <> 'true'
            and coalesce(e.v ->> 'hospitalized', '') <> 'true'
            and v_arrive <= v_time
            and ((v_day + v_arrive) at time zone 'Asia/Tokyo') > v_from) then
      return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'early');
    end if;
    if v_real = 0 then
      v_live := '[]'::jsonb;   -- 予定なしの日の写しは空の一覧（daycare_open_day と同じ形）
    end if;
    -- 写しを作る（daycare_open_day と同じ形の行・開所の職員は空）。既に職員が作っていればそれを使う。unknown の写しは1回置き換える。
    -- 衝突の先は名指ししない（今の一意は日付だけ・段階③で施設と日付になっても同じ文で動く）
    insert into public.daycare_days (day, plan_source, plan_rev, plan_updated_at, plan_rows, opened_by, edited_by, tenant_id)
    values (v_day, case when v_real = 0 then 'none' else 'kv' end, v_rev, v_upd, v_live, null, null, v_own)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      update public.daycare_days
         set plan_source = case when v_real = 0 then 'none' else 'kv' end, plan_rev = v_rev, plan_updated_at = v_upd, plan_rows = v_live, edited_by = null
       where day = v_day and tenant_id = v_own and plan_source = 'unknown';
      get diagnostics v_n = row_count;
    end if;
    v_snap := v_n > 0;
    v_src := null;
    v_rows := null;
    select d.plan_source, d.plan_rows into v_src, v_rows from public.daycare_days d where d.day = v_day and d.tenant_id = v_own;
  end if;
  -- その日の変更の控え（0077）。週間計画の側は8日を過ぎると落とし、曜日の予定も後から変わるので、その日のうちに残す
  if v_chg is not null then
    update public.daycare_days
       set day_changes = v_chg, edited_by = null
     where day = v_day and tenant_id = v_own and day_changes is distinct from v_chg;
  end if;
  -- 予定なしの写しの日でも、承認済みの追加の方がいれば続ける（0077）
  if v_src is distinct from 'kv'
     and not (v_src = 'none' and exists (select 1 from private.daycare_auto_people(v_rows, '{}'::text[], v_chg, v_arrive))) then
    return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', v_snap, 'skipped', 'noplan');
  end if;

  -- 承認済みの休みの方（0075）。予定の写しは開所の時のままなので、いまの週間計画の「当日の変更」を記録の番号で引く
  -- （氏名で照合した方も漏らさない）。番号が無い・2人以上で同じ記録は、誰の休みか決められないので休みとしない
  -- （12:30 の入浴は利用者No で引くので、番号の無い記録の休みも見分けて入れない）
  if v_leave or (v_arrive <= v_time and ((v_day + v_arrive) at time zone 'Asia/Tokyo') > v_from) then
    select coalesce(pg_catalog.array_agg(t.sid), '{}') into v_off
      from (
        select pg_catalog.btrim(r.v ->> 'id') as sid
          from public.kv_entries k
         cross join lateral pg_catalog.jsonb_array_elements(
                 case when pg_catalog.jsonb_typeof(k.data -> 'residents') = 'array'
                      then k.data -> 'residents' else '[]'::jsonb end) r(v)
         where k.tenant_id = v_tenant
           and k.key = 'care_schedule_v2'
           and nullif(pg_catalog.btrim(r.v ->> 'id'), '') is not null
           and coalesce(r.v ->> 'movedOut', '') <> 'true'
           and coalesce(r.v ->> 'preAdmitted', '') <> 'true'
         group by 1
        having pg_catalog.count(*) = 1
           and pg_catalog.bool_or(private.daycare_day_absent(r.v, v_day))
      ) t;
  end if;

  -- 到着（その方の到着の時刻を過ぎて60分以内・その日の行がまだ無い方）。時刻は 9:00、承認済みの追加と来る時刻の変わった方はその時刻（0077）。
  -- 終了の時刻も過ぎていれば帰宅も一緒に入れる。
  -- 承認済みの休みの方には、到着の代わりに休み（理由は後で）の行を入れる（0075・入れる条件は到着と同じ）
  with per as (
    select * from private.daycare_auto_people(v_rows, v_off, v_chg, v_arrive)
  ),
  tgt as (
    select p.*
      from per p
     where p.at_time <= v_time
       and ((v_day + p.at_time) at time zone 'Asia/Tokyo') > v_from
       -- 在籍でない（その施設の名簿に無い）・入院中・外泊や外出の時刻にかかる（時刻は到着の時刻）
       and not private.daycare_auto_excluded(p.rid, v_day, p.at_time, v_tenant)
       -- その日の生きている行がもうある（作らない側の読み＝利用者の番号で引く）
       and not exists (
             select 1 from public.daycare_attendance a
              where a.resident_id = p.rid
                and a.day = v_day
                and a.deleted_at is null)
  ),
  arr as (
    insert into public.daycare_attendance (resident_id, day, arrived_at, left_at, arrived_auto, left_auto, recorded_by, client_key, tenant_id)
    select p.rid, v_day, p.at_time,
           case when v_leave and p.et is not null and p.et <= v_time and p.et >= p.at_time then p.et end,
           true,
           v_leave and p.et is not null and p.et <= v_time and p.et >= p.at_time,
           null,
           -- ふだんと違う時刻の方の鍵には時刻も付ける: 9:00 の到着を職員が取り消した後で、変わった後の時刻の到着が入るように（0077）。
           -- 同じ時刻の到着を取り消した時は、今までどおり入れ直さない
           'auto:dcatt:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || p.rid::text
             || case when p.at_time = v_arrive then '' else ':' || pg_catalog.to_char(p.at_time, 'HH24MI') end,
           v_own
      from tgt p
     where not p.off
       -- 職員が取り消した自動の到着より前（か同じ）の時刻では、入れ直さない（9:30 の到着を取り消した後で、変更が取り下げられた・
       -- 読めなくなった・旗が切られて 9:00 に戻った時も。取り消した時刻より後に変わった方には、その時刻に入る）
       and not exists (
             select 1 from public.daycare_attendance c
              where c.resident_id = p.rid
                and c.day = v_day
                and c.deleted_at is not null
                and c.arrived_auto
                and c.arrived_at >= p.at_time)
    on conflict do nothing
    returning resident_id
  ),
  -- 休み（0075）。その日の行を職員が取り消した方には入れない（自動の休み・手の〔休み〕・手の到着のどれを取り消した時も）
  abs as (
    insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key, tenant_id)
    select p.rid, v_day, true, 'later', null,
           'auto:dcabs:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || p.rid::text,
           v_own
      from tgt p
     where p.off
       and not exists (
             select 1 from public.daycare_attendance c
              where c.resident_id = p.rid
                and c.day = v_day
                and c.deleted_at is not null)
    on conflict do nothing
    returning resident_id
  )
  select (select pg_catalog.count(*) from arr),
         (select pg_catalog.array_agg(b.resident_id) from abs b join per p on p.rid = b.resident_id where p.bath)
    into v_arr, v_bath;

  -- 休みの行を入れた方の入浴を「中止（休み）」にする（0075・画面の〔休み〕が作る行と同じ形）。その日の入浴の行が
  -- もうある方（取り消した行も含む）には入れない。入浴の入力が封鎖の間は書かない。ここの誤りで到着・休みを巻き戻さない
  -- （入浴の行が無くても、12:30 の自動の入浴は休みの方に全身浴を入れない）
  if v_bath is not null and private.care_auto_flag_on('input_enabled_bath') then
    begin
      insert into public.bath_records (resident_id, bath_on, result, cancel_reason, note, recorded_by, auto, client_key, tenant_id)
      select x.rid, v_day, 'cancel', 'absent', null, null, false,
             'auto:bathabs:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || x.rid::text,
             v_own
        from pg_catalog.unnest(v_bath) x(rid)
       where not exists (
             select 1 from public.bath_records b
              where b.resident_id = x.rid
                and b.bath_on = v_day)
      on conflict do nothing;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      raise warning 'daycare_auto_attendance: 施設 % の休みの方の入浴の記録を飛ばしました（%）', v_own, v_state;
    end;
  end if;

  -- 帰宅（到着があり帰宅が無い行・終了の時刻を過ぎて60分以内の方）。予定の終了の後に行が書き換えられていたら入れない。
  -- 在籍でない・入院中・外泊や外出の時刻にかかる方（時刻は予定の終了）にも入れない（反証 軽5）。書き換えるのはその施設の行だけ
  with per as (
    select * from private.daycare_auto_people(v_rows, v_off, v_chg, v_arrive)
  )
  update public.daycare_attendance a
     set left_at = p.et,
         left_auto = true,
         -- 最後にこの行を書き換えたのは人ではない（定時の処理）＝空にする（0049・確認の反証 軽1）
         edited_by = null
    from per p
   where v_leave
     and a.resident_id = p.rid
     and a.day = v_day
     and a.tenant_id = v_own
     and a.deleted_at is null
     and not a.absent
     and a.arrived_at is not null
     and a.left_at is null
     -- 承認済みの休みの方で、到着が自動のまま（9:00 の後に承認された）なら帰宅を足さない。人が到着を入れた方は来ている方（0075）
     and not (p.off and a.arrived_auto)
     and p.et is not null
     and p.et <= v_time
     and p.et >= a.arrived_at
     and ((v_day + p.et) at time zone 'Asia/Tokyo') > v_from
     and a.updated_at <= ((v_day + p.et) at time zone 'Asia/Tokyo')
     and not private.daycare_auto_excluded(a.resident_id, v_day, p.et, v_tenant);
  get diagnostics v_left = row_count;

  return pg_catalog.jsonb_build_object('day', v_day, 'arrived', v_arr, 'left', v_left, 'snapshot', v_snap, 'skipped', null);
end
$fn$;

comment on function private.daycare_auto_attendance_at(timestamptz) is
  'その時刻（日本時間）の自動の到着・帰宅の本体（0047）。到着は 9:00 で記録する（0073）。旗 daycare_day_todo_enabled が入っていれば、承認済みの追加と来る時刻の変わった方はその時刻で記録し、その日の変更を daycare_days.day_changes に控える（0077）。デイ利用表で承認済みの休みの方には到着の代わりに休み（理由は後で）を入れ、入浴の予定があれば入浴を中止（休み）にする（0075）。帰宅は旗 auto_enabled_daycare_leave が入っている時だけ、予定の終了の時刻で記録する。{day, arrived, left, snapshot, skipped} を返す。';

-- ---------- 4. 12:30 の自動の入浴 ----------
-- 0075 の本文を引き継ぐ。違いは、12:30 より後に来る方（late）を除くこと
create or replace function private.care_auto_bath_on(p_on date)
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_tenant uuid;
  v_own    uuid;
  v_result text;
  v_n      integer;
  v_todo   boolean := private.care_auto_flag_on('daycare_day_todo_enabled');
begin
  if p_on is null then
    raise exception 'care_auto_bath: 日付がありません';
  end if;

  -- 施設（定時の処理は入口が施設ごとに決める。決まらなければ何も入れずに止める）
  v_own := private.carelog_job_tenant();
  if v_own is null then
    raise exception 'care_auto_bath: 施設が1つに定まりません';
  end if;

  -- 入浴の入力が解禁されていない間は何もしない（封鎖中は画面から直せない）
  if not private.care_auto_flag_on('input_enabled_bath') then
    return 0;
  end if;

  -- デイの休業日（daycare_closed_dates）は訪問介護に振り替えて入浴する＝訪問介護で入浴（visit）。それ以外は全身浴（full）
  v_result := case when private.care_auto_daycare_closed(p_on) then 'visit' else 'full' end;

  -- テナント。週間計画の写しが無ければ予定が無い＝0件（下の src が空になる）
  v_tenant := private.care_auto_tenant();

  with src as (
    select k.data
      from public.kv_entries k
     where k.tenant_id = v_tenant
       and k.key = 'care_schedule_v2'
     limit 1
  ),
  plan as (
    select distinct x.source_id
      from src s
     cross join lateral pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(s.data -> 'residents') = 'array'
                  then s.data -> 'residents' else '[]'::jsonb end) r(v)
     cross join lateral pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(r.v -> 'events') = 'array'
                  then r.v -> 'events' else '[]'::jsonb end) e(v)
     cross join lateral (
       select nullif(pg_catalog.btrim(r.v ->> 'masterId'), '') as source_id
     ) x
     where x.source_id is not null
       and coalesce(r.v ->> 'movedOut', '') <> 'true'
       and coalesce(r.v ->> 'preAdmitted', '') <> 'true'
       and coalesce(r.v ->> 'external', '') <> 'true'
       and coalesce(r.v ->> 'hospitalized', '') <> 'true'
       and (e.v ->> 'serviceType') = 'daycare'
       and (e.v ->> 'bathing') = 'true'
       and (case when (e.v ->> 'dayOfWeek') ~ '^[0-6]$' then (e.v ->> 'dayOfWeek')::int end)
           = (extract(isodow from p_on)::int - 1)
  ),
  off as (
    -- デイ利用表で承認済みの休みの方（0075・同じ利用者No の記録が2つある時は、どちらかが休みなら休み）
    select distinct nullif(pg_catalog.btrim(r.v ->> 'masterId'), '') as source_id
      from src s
     cross join lateral pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(s.data -> 'residents') = 'array'
                  then s.data -> 'residents' else '[]'::jsonb end) r(v)
     where coalesce(r.v ->> 'movedOut', '') <> 'true'
       and coalesce(r.v ->> 'preAdmitted', '') <> 'true'
       and coalesce(r.v ->> 'external', '') <> 'true'
       and private.daycare_day_absent(r.v, p_on)
  ),
  late as (
    -- 承認済みの時間の変更・追加で、この仕事の 12:30 より後に来る方（0077・旗 daycare_day_todo_enabled が入っている時だけ）。
    -- 追加は、その曜日に時刻の読める予定が無い時だけ当たる（0076 の daycare_day_changes と同じ。読めない予定に入浴の印がある方がここに来る）。
    -- デイの休業日の訪問の入浴は、デイに来る時刻と関係が無いので除かない
    select distinct nullif(pg_catalog.btrim(r.v ->> 'masterId'), '') as source_id
      from src s
     cross join lateral pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(s.data -> 'residents') = 'array'
                  then s.data -> 'residents' else '[]'::jsonb end) r(v)
     cross join lateral (select private.daycare_day_change(r.v, p_on) as chg) c
     where v_todo
       and v_result <> 'visit'
       and coalesce(r.v ->> 'movedOut', '') <> 'true'
       and coalesce(r.v ->> 'preAdmitted', '') <> 'true'
       and coalesce(r.v ->> 'external', '') <> 'true'
       and (c.chg ->> 'k' = 'time'
            or (c.chg ->> 'k' = 'extra' and not exists (
                  select 1
                    from pg_catalog.jsonb_array_elements(
                           case when pg_catalog.jsonb_typeof(r.v -> 'events') = 'array'
                                then r.v -> 'events' else '[]'::jsonb end) e(v)
                   where (e.v ->> 'serviceType') = 'daycare'
                     and (case when (e.v ->> 'dayOfWeek') ~ '^[0-6]$' then (e.v ->> 'dayOfWeek')::int end)
                         = (extract(isodow from p_on)::int - 1)
                     and private.daycare_hm(e.v ->> 'startTime') < private.daycare_hm(e.v ->> 'endTime'))))
       and (c.chg ->> 's') > '12:30'   -- 2桁にそろえた時刻なので文字のまま比べられる
  )
  insert into public.bath_records (resident_id, bath_on, result, cancel_reason, note, recorded_by, auto, client_key, tenant_id)
  select r.id, p_on, v_result, null, null, null, true,
         'auto:bath:' || pg_catalog.to_char(p_on, 'YYYY-MM-DD') || ':' || r.id::text,
         v_own
    from plan p
    join public.residents r
      on r.source_id = p.source_id
     and r.active
     and r.tenant_id = v_own
   where
     -- 入院中（入居者マスタの写し。写しの hospitalized は上の抽出で除いている）
     not exists (
           select 1 from public.master_residents mr
            where mr.tenant_id = v_tenant
              and mr.source_id = r.source_id
              and mr.hospitalized is true)
     -- その日のデイが休み（出欠の生きている行・0075）
     and not exists (
           select 1 from public.daycare_attendance a
            where a.resident_id = r.id
              and a.day = p_on
              and a.deleted_at is null
              and a.absent)
     -- 承認済みの休み（0075）と、まだ来ていない時刻の方（0077）。人が到着を入れた方だけは来ている方として入れる（自動の到着のままなら入れない）
     and (not exists (select 1 from off o where o.source_id = p.source_id
                      union all
                      select 1 from late l where l.source_id = p.source_id) or exists (
           select 1 from public.daycare_attendance a
            where a.resident_id = r.id
              and a.day = p_on
              and a.deleted_at is null
              and a.arrived_at is not null
              and not a.arrived_auto))
     -- その日に記録が既にある（取り消し済みも含む・その施設の利用者の番号で引く）
     and not exists (
           select 1 from public.bath_records b
            where b.resident_id = r.id
              and b.bath_on = p_on)
  on conflict do nothing;

  get diagnostics v_n = row_count;
  return v_n;
end
$fn$;

-- 権限: cron（postgres）だけが呼ぶ（置き換えた関数の権限を剥がし直す）
revoke all on function private.daycare_day_absent(jsonb, date)                          from public, anon, authenticated;
revoke all on function private.daycare_auto_people(jsonb, text[], jsonb, time)          from public, anon, authenticated;
revoke all on function private.daycare_auto_attendance_at(timestamptz)                  from public, anon, authenticated;
revoke all on function private.care_auto_bath_on(date)                                  from public, anon, authenticated;

commit;
notify pgrst, 'reload schema';
