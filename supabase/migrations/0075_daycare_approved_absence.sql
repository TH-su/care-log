-- =====================================================================
-- 0075: デイ利用表で承認済みの休みの方に、来所と入浴を自動で入れない（本人指示 2026-12-23）
--
-- 0001〜0074 を当てたあとに実行する。冪等（関数を create or replace するだけ。表・列・ポリシー・データには触れない）。
-- begin … commit で包む。同じ PR のアプリ（端末の送信待ちの合流・db.ts の overrideAutoRow）を公開してから当てる
-- （画面が読む形・関数の返り値の形は変えない）。
--
-- なぜ: デイの「当日の変更」の休み（デイ利用表で事務所が承認すると、週間計画の写し（kv_entries の care_schedule_v2）の
--   その方の記録の dcrDay に { d: 日付, k: 'absent' } が入る）を、自動の記録が見ていなかった。そのため承認済みの休みの方にも
--   9:00 の到着と 12:30 の全身浴が入る形だった（職員が気づいて直すしかない）。
--
-- 1. private.daycare_day_absent（新）: 週間計画の1人分の記録で、その日が承認済みの休みか
-- 2. private.daycare_auto_attendance_at（0073 の本文を引き継ぐ）:
--    ・承認済みの休みの方には到着を入れず、休みの行（理由は後で・記録者は空）を入れる。入れる条件は到着と同じ
--      （9:00 から60分・1人1件の予定・照合できた方・在籍・入院や外泊でない・その日の生きている行が無い）
--    ・その方に入浴の予定があれば、入浴を「中止（休み）」にする（画面の〔休み〕が作る2つの行と同じ形にそろえる。
--      行が無いと、入浴の画面に予定のまま残り、入浴の月の表に「未」が付く）
--    ・9:00 の後に承認された方の、もう入った到着は動かさない（職員が画面で〔休み〕を押す）。帰宅だけは足さない
--    ・その日の行を職員が取り消した方（休みの取り消し・9:00 より前の〔休み〕→〔元に戻す〕など）には、休みも到着も入れない。
--      行の無いまま残し、職員が〔来所〕か〔休み〕を選ぶ（人の操作が勝つ・承認が取り消しより後でも同じ）。
--      〔元に戻す〕が作った入浴の「全身浴」（人の記録）も動かさない（〔休み〕を押すと、画面が入浴も直すかを確かめる）
-- 3. private.care_auto_bath_on（0052 の本文を引き継ぐ）: その日の出欠が休みの方と、承認済みの休みの方（人が到着を入れた方を除く）に
--    入れない。デイの休業日の訪問の入浴（visit）も同じ
--
-- 人が画面で直す場面（この移行では動かさない）: 9:00 の後に休みを承認した（到着が残る）／9:00 に休みを入れた後で「時間の変更」に
--   替わった・その方が来た（休みと入浴の「中止（休み）」が残る。入浴は職員が記録し直す。画面の〔休みを取り消す〕では案内が出るが、
--   圏外で押した〔来所〕が後から届いた時は案内が出ない）。
--   入浴を自動で「入浴した」に戻さないのは、来たが入浴しなかった方に入浴の記録を作らないため。
--
-- 変えないもの: daycare_plan・daycare_auto_plan・daycare_open_day（予定の写し）・daycare_bath_plan・旗・定時の仕事の時刻・画面。
--   月の実績では、承認済みの休みの方が「予定あり・来所」から「予定あり・休み（理由は後で）」に移る（意図した変化）。
-- 旧クライアント×新サーバー: 画面は「記録者が空・理由は後で」の休みの行と「中止（休み）」の入浴の行を、手の〔休み〕の行と同じに出す。
--   違いは圏外だけ: 9:00 の前に圏外で押した〔来所〕〔休み〕・入浴が、自動の休みの行の後に届くと「送れていない記録」に残る（消えない）。
-- 新クライアント×旧サーバー: 影響なし（自動の休みの行が無いので、足した読み取りは何も見つけない）。
-- 戻す: supabase/rollback/0075_back.sql（2関数を当てる前の本文に戻し、1 の関数を外す。入った行はそのまま残る）
-- ★ do $$ … $$ のブロックは使わない（関数本体の as $fn$ … $fn$ は使ってよい）。
-- 個人情報: このファイルに実在の氏名を書かない（構造だけを定義する）。
-- =====================================================================

begin;
set local lock_timeout = '5s';

-- ---------- 1. その日が承認済みの休みか ----------
-- p_res = 週間計画の1人分の記録。読み方はデイ利用表の画面（care-tools の dcr-day-calc.js の changeOf）と同じ:
-- 同じ日の最初の正しい1件だけを見る（休みは時刻が要らない・振替と時間の変更は時刻が読めて開始＜終了の時だけ正しい）。
-- 形の崩れた値は休みにしない（誤りも出さない＝9:00 の自動を止めない）
create or replace function private.daycare_day_absent(p_res jsonb, p_day date)
returns boolean
language sql
stable
set search_path = ''
as $fn$
  select coalesce((
    select c.k = 'absent'
      from pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(p_res -> 'dcrDay') = 'array'
                  then p_res -> 'dcrDay' else '[]'::jsonb end) with ordinality e(v, ord)
     cross join lateral (
       select e.v ->> 'k' as k,
              pg_catalog.btrim(coalesce(e.v ->> 's', '')) as s,
              pg_catalog.btrim(coalesce(e.v ->> 'e', '')) as e
     ) c
     where e.v ->> 'd' = pg_catalog.to_char(p_day, 'YYYY-MM-DD')
       and case
             when c.k = 'absent' then true
             when c.k in ('extra', 'time')
                  and c.s ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
                  and c.e ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
               then c.s::time < c.e::time
             else false
           end
     order by e.ord
     limit 1), false)
$fn$;

comment on function private.daycare_day_absent(jsonb, date) is
  '週間計画の1人分の記録で、その日のデイが承認済みの休み（dcrDay の k=absent）か（0075）。形の崩れた値は false。';

-- ---------- 2. 自動の到着・帰宅（本体） ----------
-- 0073 の本文を引き継ぐ。違いは、承認済みの休みの方に到着と帰宅を入れず、休み（と入浴の中止）を入れること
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
    if v_real = 0 then
      -- 予定なしの日は写しを作らない（職員の開所に任せる）
      return pg_catalog.jsonb_build_object('day', v_day, 'arrived', 0, 'left', 0, 'snapshot', false, 'skipped', 'noplan');
    end if;
    if not exists (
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
    -- 写しを作る（daycare_open_day と同じ形の行・開所の職員は空）。既に職員が作っていればそれを使う。unknown の写しは1回置き換える。
    -- 衝突の先は名指ししない（今の一意は日付だけ・段階③で施設と日付になっても同じ文で動く）
    insert into public.daycare_days (day, plan_source, plan_rev, plan_updated_at, plan_rows, opened_by, edited_by, tenant_id)
    values (v_day, 'kv', v_rev, v_upd, v_live, null, null, v_own)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      update public.daycare_days
         set plan_source = 'kv', plan_rev = v_rev, plan_updated_at = v_upd, plan_rows = v_live, edited_by = null
       where day = v_day and tenant_id = v_own and plan_source = 'unknown';
      get diagnostics v_n = row_count;
    end if;
    v_snap := v_n > 0;
    v_src := null;
    v_rows := null;
    select d.plan_source, d.plan_rows into v_src, v_rows from public.daycare_days d where d.day = v_day and d.tenant_id = v_own;
  end if;
  if v_src is distinct from 'kv' then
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

  -- 到着（開始の時刻を過ぎて60分以内の方・その日の行がまだ無い方）。終了の時刻も過ぎていれば帰宅も一緒に入れる。
  -- 承認済みの休みの方には、到着の代わりに休み（理由は後で）の行を入れる（0075・入れる条件は到着と同じ）
  with ev as (
    select (e.v ->> 'resident_id')::bigint as rid,
           coalesce(pg_catalog.btrim(e.v ->> 'sched_id') = any (v_off), false) as off,
           coalesce(e.v ->> 'bathing', '') = 'true' as bath,
           private.daycare_auto_hm(e.v ->> 'start_time') as st,
           private.daycare_auto_hm(e.v ->> 'end_time') as et
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(v_rows) = 'array' then v_rows else '[]'::jsonb end) e(v)
     where pg_catalog.jsonb_typeof(e.v) = 'object'
       and (e.v ->> 'resident_id') ~ '^[0-9]+$'
       and (e.v ->> 'match') in ('mid', 'name')
       and coalesce(e.v ->> 'dup', '') <> 'true'
       and coalesce(e.v ->> 'external', '') <> 'true'
       and coalesce(e.v ->> 'hospitalized', '') <> 'true'
  ),
  per as (
    -- 1人1件の予定の方だけ（同じ方に予定が2件以上ある日は、データの誤りとして自動にしない＝代表者の回答 A2）
    select ev.rid, pg_catalog.bool_or(ev.off) as off, pg_catalog.bool_or(ev.bath) as bath,
           pg_catalog.min(ev.st) as st, pg_catalog.min(ev.et) as et
      from ev
     group by ev.rid
    having pg_catalog.count(*) = 1
  ),
  tgt as (
    select p.*
      from per p
     where v_arrive <= v_time
       and ((v_day + v_arrive) at time zone 'Asia/Tokyo') > v_from
       -- 在籍でない（その施設の名簿に無い）・入院中・外泊や外出の時刻にかかる（時刻は到着の時刻）
       and not private.daycare_auto_excluded(p.rid, v_day, v_arrive, v_tenant)
       -- その日の生きている行がもうある（作らない側の読み＝利用者の番号で引く）
       and not exists (
             select 1 from public.daycare_attendance a
              where a.resident_id = p.rid
                and a.day = v_day
                and a.deleted_at is null)
  ),
  arr as (
    insert into public.daycare_attendance (resident_id, day, arrived_at, left_at, arrived_auto, left_auto, recorded_by, client_key, tenant_id)
    select p.rid, v_day, v_arrive,
           case when v_leave and p.et is not null and p.et <= v_time and p.et >= v_arrive then p.et end,
           true,
           v_leave and p.et is not null and p.et <= v_time and p.et >= v_arrive,
           null,
           'auto:dcatt:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || p.rid::text,
           v_own
      from tgt p
     where not p.off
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
  with ev as (
    select (e.v ->> 'resident_id')::bigint as rid,
           coalesce(pg_catalog.btrim(e.v ->> 'sched_id') = any (v_off), false) as off,
           private.daycare_auto_hm(e.v ->> 'end_time') as et
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(v_rows) = 'array' then v_rows else '[]'::jsonb end) e(v)
     where pg_catalog.jsonb_typeof(e.v) = 'object'
       and (e.v ->> 'resident_id') ~ '^[0-9]+$'
       and (e.v ->> 'match') in ('mid', 'name')
       and coalesce(e.v ->> 'dup', '') <> 'true'
       and coalesce(e.v ->> 'external', '') <> 'true'
       and coalesce(e.v ->> 'hospitalized', '') <> 'true'
  ),
  per as (
    -- 到着と同じく、1人1件の予定の方だけ
    select ev.rid, pg_catalog.bool_or(ev.off) as off, pg_catalog.min(ev.et) as et
      from ev
     group by ev.rid
    having pg_catalog.count(*) = 1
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
  'その時刻（日本時間）の自動の到着・帰宅の本体（0047）。到着は 9:00 で記録する（0073）。デイ利用表で承認済みの休みの方には到着の代わりに休み（理由は後で）を入れ、入浴の予定があれば入浴を中止（休み）にする（0075）。帰宅は旗 auto_enabled_daycare_leave が入っている時だけ、予定の終了の時刻で記録する。{day, arrived, left, snapshot, skipped} を返す。';

-- ---------- 3. 入浴の自動（本体） ----------
-- 0052 の本文を引き継ぐ。違いは、その日のデイが休みの方・承認済みの休みの方を除くこと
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
     -- 承認済みの休み（0075）。人が到着を入れた方だけは来ている方として入れる（自動の到着のままなら入れない）
     and (not exists (select 1 from off o where o.source_id = p.source_id) or exists (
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
revoke all on function private.daycare_day_absent(jsonb, date)                      from public, anon, authenticated;
revoke all on function private.daycare_auto_attendance_at(timestamptz)              from public, anon, authenticated;
revoke all on function private.care_auto_bath_on(date)                              from public, anon, authenticated;

commit;
notify pgrst, 'reload schema';
