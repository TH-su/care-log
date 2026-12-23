-- =====================================================================
-- 0076: デイの今日の画面が、デイ利用表の当日の変更と承認待ちを読む口・出欠を確かめた印（本人指示 2026-12-23・段1b）
--
-- 0001〜0075 を当てたあとに実行する。冪等。begin … commit で包む。足すだけ（今ある関数・ポリシー・行は変えない）。
-- 旗 daycare_day_todo_enabled（既定は切）が入るまで、画面には何も出ない。入れる日は代表者が決める。
--
-- 1. app_settings: daycare_day_todo_enabled（値 'false'。既にあれば触らない）
-- 2. daycare_days に3列: attendance_checked_at・attendance_checked_by（今日の出欠を確かめた時刻と職員）・
--    day_changes（その日の承認済みの変更の控え。週間計画の側は8日を過ぎると落とすため。入れるのは 0077 の定時の仕事）
-- 3. private.daycare_day_change: 週間計画の1人分の記録から、その日の承認済みの変更1件を取り出す（純関数）
-- 4. private.daycare_sched_people: 週間計画の1人分の記録と名簿の照合（決まりは daycare_plan と同じ・その日の予定が無い方も返す）
-- 5. private.daycare_day_changes: その日に変更のある方の一覧
-- 6. public.daycare_day_state: 画面が読む口（旗・変更・承認待ち・確かめた印）。呼んだ人の権限で読む（security invoker）ので、
--    今まで読めなかった物は読めない。承認待ちは今ある口 dcr_day_req_list（統合 0180）をそのまま呼ぶ。理由の文・氏名・申し出た人は返さない
-- 7. public.daycare_attendance_check: 出欠を確かめた印を書く（最初の1人を残す・今日は誰でも・過去の日は事務所と管理者）
-- 8. public.daycare_rest_list: デイ利用表（care-tools）が「ケアログで休み」を出すために読む口（その日に休みの記録がある方の
--    週間計画の記録の番号だけ。理由・氏名は返さない・旗が切なら空）。これも呼んだ人の権限で読む
--
-- 当てる条件はデイ利用表の画面（care-tools の dcr-day-calc.js の dayView）と同じ: 予定のある曜日の「追加」と、
-- 予定の無い曜日の「休み」「時間の変更」は当てない。
-- 旧クライアント×新サーバー: 影響なし（足した口を呼ばない）。新クライアント×旧サーバー: 口が無いので帯を出さない。
-- 戻す: supabase/rollback/0076_back.sql（関数7つを外す。列と確かめた印は残す＝データを消さない）
-- ★ do $$ … $$ のブロックは使わない（関数本体の as $fn$ … $fn$ は使ってよい）。
-- 個人情報: このファイルに実在の氏名を書かない（構造だけを定義する）。
-- =====================================================================

begin;
set local lock_timeout = '5s';

-- ---------- 1. 旗 ----------
insert into public.app_settings (key, value)
values ('daycare_day_todo_enabled', 'false')
on conflict do nothing;

-- ---------- 2. 列 ----------
alter table public.daycare_days add column if not exists attendance_checked_at timestamptz;
-- 職員を指す外部キーは付けない（0055 の「27表・76本」の決まりを崩さないため）。この表に書けるのは関数だけで、
-- daycare_attendance_check が、同じ施設の名簿に居る職員かを確かめてから入れる
alter table public.daycare_days add column if not exists attendance_checked_by bigint;
alter table public.daycare_days add column if not exists day_changes jsonb;
alter table public.daycare_days drop constraint if exists daycare_days_day_changes_check;
alter table public.daycare_days add constraint daycare_days_day_changes_check
  check (day_changes is null or pg_catalog.jsonb_typeof(day_changes) = 'array');

comment on column public.daycare_days.attendance_checked_at is 'その日の出欠を職員が確かめた時刻（0076・最初に押した1回だけ）';
comment on column public.daycare_days.attendance_checked_by is 'その日の出欠を確かめた職員（0076）';
comment on column public.daycare_days.day_changes is 'その日の承認済みの当日の変更の控え（0076・private.daycare_day_changes の行・氏名なし）。null＝控えていない';

-- ---------- 3. 1人分の記録の、その日の変更 ----------
-- 時刻の書き方をそろえる（'9:30'→'09:30'。読めない時は null）
create or replace function private.daycare_hm(p_text text)
returns text
language sql
immutable
set search_path = ''
as $fn$
  select case when pg_catalog.btrim(coalesce(p_text, '')) ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
              then pg_catalog.lpad(pg_catalog.btrim(p_text), 5, '0') end
$fn$;

comment on function private.daycare_hm(text) is '時刻を HH:MM の2桁にそろえる（0076）。読めない時は null。';

-- 読み方は 0075 の daycare_day_absent・デイ利用表の changeOf と同じ: 同じ日の最初の正しい1件（休みは時刻が要らない・
-- 追加と時間の変更は時刻が読めて開始＜終了の時だけ正しい）。無い・崩れている時は null
create or replace function private.daycare_day_change(p_res jsonb, p_day date)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select case when c.k = 'absent' then pg_catalog.jsonb_build_object('k', 'absent')
              else pg_catalog.jsonb_build_object(
                     'k', c.k,
                     's', c.s,
                     'e', c.e,
                     'b', c.k = 'extra' and c.b)
         end
    from pg_catalog.jsonb_array_elements(
           case when pg_catalog.jsonb_typeof(p_res -> 'dcrDay') = 'array'
                then p_res -> 'dcrDay' else '[]'::jsonb end) with ordinality x(v, ord)
   cross join lateral (
     select x.v ->> 'k' as k,
            private.daycare_hm(x.v ->> 's') as s,
            private.daycare_hm(x.v ->> 'e') as e,
            coalesce(x.v -> 'b' = 'true'::jsonb, false) as b
   ) c
   where x.v ->> 'd' = pg_catalog.to_char(p_day, 'YYYY-MM-DD')
     -- 2桁にそろえた時刻なので文字のまま比べられる（読めない時は null＝当てない）
     and (c.k = 'absent' or (c.k in ('extra', 'time') and c.s < c.e))
   order by x.ord
   limit 1
$fn$;

comment on function private.daycare_day_change(jsonb, date) is
  '週間計画の1人分の記録の、その日の承認済みの当日の変更（{k,s,e,b}・0076）。無い・形が崩れている時は null。';

-- ---------- 4. 週間計画の方と名簿の照合 ----------
-- daycare_plan（0052）の res〜flagged と同じ決まり。違いは、その日の予定の有無を見ずに全員を返すこと
create or replace function private.daycare_sched_people(p_tenant uuid)
returns table (
  sched_id     text,
  v            jsonb,
  resident_id  bigint,
  match        text,
  dup          boolean,
  external     boolean,
  hospitalized boolean
)
language sql
stable
security invoker
set search_path = ''
as $fn$
  with src as (
    select k.data
      from public.kv_entries k
     where k.tenant_id = p_tenant
       and k.key = 'care_schedule_v2'
     limit 1
  ),
  res as (
    select r.v,
           coalesce(nullif(pg_catalog.btrim(r.v ->> 'id'), ''), '#' || r.ord::text) as sched_id,
           nullif(pg_catalog.btrim(r.v ->> 'masterId'), '') as mid,
           pg_catalog.regexp_replace(coalesce(r.v ->> 'name', ''), '[[:space:]　]', '', 'g') as nkey,
           coalesce(r.v ->> 'external', '') = 'true' as external,
           coalesce(r.v ->> 'hospitalized', '') = 'true' as hospitalized
      from src s
     cross join lateral pg_catalog.jsonb_array_elements(
             case when pg_catalog.jsonb_typeof(s.data -> 'residents') = 'array'
                  then s.data -> 'residents' else '[]'::jsonb end) with ordinality r(v, ord)
     where pg_catalog.jsonb_typeof(r.v) = 'object'
       and coalesce(r.v ->> 'movedOut', '') <> 'true'
       and coalesce(r.v ->> 'preAdmitted', '') <> 'true'
  ),
  mids as (
    select x.mid, pg_catalog.count(*) as n from res x where x.mid is not null and not x.external group by x.mid
  ),
  roster as (
    select p.id, p.source_id,
           pg_catalog.regexp_replace(p.name, '[[:space:]　]', '', 'g') as nkey
      from public.residents p
     where p.active
       and p.tenant_id = p_tenant
  ),
  matched as (
    select x.*,
           case
             when x.external then 'external'
             when x.mid is not null then
               case
                 when not exists (select 1 from roster ro where ro.source_id = x.mid) then 'absent_roster'
                 when exists (select 1 from roster ro where ro.source_id = x.mid and ro.nkey = x.nkey and x.nkey <> '') then 'mid'
                 else 'mismatch'
               end
             when x.nkey = '' then 'ambiguous'
             else
               case (select pg_catalog.count(*) from roster ro where ro.nkey = x.nkey)
                 when 0 then 'absent_roster'
                 when 1 then
                   case when exists (select 1 from roster ro join mids m on m.mid = ro.source_id where ro.nkey = x.nkey)
                        then 'ambiguous' else 'name' end
                 else 'ambiguous'
               end
           end as match
      from res x
  ),
  bound as (
    select m.*,
           case
             when m.match = 'mid' then (select ro.id from roster ro where ro.source_id = m.mid limit 1)
             when m.match = 'name' then (select ro.id from roster ro where ro.nkey = m.nkey limit 1)
           end as resident_id
      from matched m
  )
  select b.sched_id, b.v, b.resident_id, b.match,
         (b.mid is not null and coalesce((select mm.n from mids mm where mm.mid = b.mid), 0) > 1)
           or (b.resident_id is not null
               and (select pg_catalog.count(*) from bound b2 where b2.resident_id = b.resident_id) > 1) as dup,
         b.external, b.hospitalized
    from bound b
$fn$;

comment on function private.daycare_sched_people(uuid) is
  '週間計画の利用者と名簿の照合（0076・決まりは daycare_plan と同じ）。その日の予定が無い方も返す。呼んだ人の権限で読む。';

-- ---------- 5. その日に変更のある方 ----------
create or replace function private.daycare_day_changes(p_day date, p_tenant uuid)
returns table (
  sched_id     text,
  resident_id  bigint,
  match        text,
  dup          boolean,
  hospitalized boolean,
  kind         text,
  start_time   text,
  end_time     text,
  bathing      boolean,
  base_n       integer,
  base_start   text,
  base_end     text,
  moved        boolean,
  away         boolean
)
language sql
stable
security invoker
set search_path = ''
as $fn$
  select p.sched_id, p.resident_id, p.match, p.dup, p.hospitalized,
         c.chg ->> 'k', c.chg ->> 's', c.chg ->> 'e', coalesce((c.chg ->> 'b')::boolean, false),
         b.n, b.st, b.en,
         -- 来る時刻が、いつもの始まりと違うか（自動の到着と画面の帯が同じ答えを使う。いつもの始まりを読めない時は違うとする）
         case c.chg ->> 'k' when 'extra' then true when 'time' then (c.chg ->> 's') is distinct from b.st else false end,
         -- 入院中・外泊（外出）中。外出の時刻は、その方の来る時刻（休みの方はふだんの到着の時刻）で見る（自動の除外
         -- daycare_auto_excluded と同じ条件。入院は週間計画の印だけで見る＝入居者マスタの写しは現場のログインでは読まない）
         p.hospitalized or exists (
           select 1 from public.outings o
            where o.resident_id = p.resident_id
              and o.deleted_at is null
              and o.start_on <= p_day
              and (
                    (o.kind = 'overnight' and (o.end_on is null or p_day <= o.end_on))
                    or (o.kind = 'outing' and o.end_on is null)
                    or (
                         o.kind = 'outing'
                         and o.end_on is not null
                         and p_day <= o.end_on
                         and (o.start_on < p_day or o.start_at is null or o.start_at <= coalesce((c.chg ->> 's')::time, ar.at))
                         and (o.end_on > p_day or o.end_at is null or o.end_at >= coalesce((c.chg ->> 's')::time, ar.at))
                       )
                  ))
    from private.daycare_sched_people(p_tenant) p
   cross join lateral (select private.daycare_day_change(p.v, p_day) as chg) c
   cross join (
     select coalesce((select private.daycare_hm(s.value)::time from public.app_settings s
                       where s.tenant_id = p_tenant and s.key = 'auto_daycare_arrive_time'), time '09:00') as at
   ) ar
   cross join lateral (
     -- fit＝時刻が読めて開始＜終了の予定の数（デイ利用表の baseOf・申し出の受け口が「予定がある」とみなす物）
     select pg_catalog.count(*)::integer as n,
            pg_catalog.count(*) filter (where private.daycare_hm(e.v ->> 'startTime') < private.daycare_hm(e.v ->> 'endTime')) as fit,
            pg_catalog.min(private.daycare_hm(e.v ->> 'startTime')) as st,
            pg_catalog.max(private.daycare_hm(e.v ->> 'endTime')) as en
       from pg_catalog.jsonb_array_elements(
              case when pg_catalog.jsonb_typeof(p.v -> 'events') = 'array'
                   then p.v -> 'events' else '[]'::jsonb end) e(v)
      where pg_catalog.jsonb_typeof(e.v) = 'object'
        and (e.v ->> 'serviceType') = 'daycare'
        and (case when (e.v ->> 'dayOfWeek') ~ '^[0-6]$' then (e.v ->> 'dayOfWeek')::int end)
            = (extract(isodow from p_day)::int - 1)
   ) b
   where c.chg is not null
     -- 「追加」は、時刻の読めない予定しか無い方にも当てる（デイ利用表と同じ。当てないと、承認した追加が落ちて 9:00 の到着になる）。
     -- 休み・時間の変更は、予定の時刻が後から読めなくなっても当てる（当てないと 9:00 の到着になる）
     and case when c.chg ->> 'k' = 'extra' then b.fit = 0 else b.n > 0 end
   order by p.sched_id
$fn$;

comment on function private.daycare_day_changes(date, uuid) is
  'その日に承認済みの当日の変更がある方（0076・当てる条件はデイ利用表の dayView と同じ）。base_n＝その曜日の通所の予定の数・moved＝来る時刻がいつもの始まりと違う・away＝入院中か外泊中。';

-- ---------- 6. 画面が読む口 ----------
-- 答え: {ok, on, arrive, changes, pending, check}
--   on=false は旗が切（ほかは返さない）。changes=null は変更が分からない（週間計画を読めない・過ぎた日で控えが無い）・
--   pending=null は承認待ちを読めない（どちらも、無い＝空の一覧と分ける）。arrive は自動の到着の時刻
create or replace function public.daycare_day_state(p_day date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_t       uuid := private.carelog_cur_tenant();
  v_today   date := (pg_catalog.now() at time zone 'Asia/Tokyo')::date;
  v_changes jsonb;
  v_req     jsonb;
  v_pending jsonb;
  v_kept    jsonb;
  v_at      timestamptz;
  v_by      bigint;
  v_arrive  text;
begin
  if p_day is null then
    raise exception 'daycare_day_state: 日付がありません' using errcode = '22023';
  end if;
  if v_t is null or not exists (
       select 1 from public.app_settings s
        where s.tenant_id = v_t
          and s.key = 'daycare_day_todo_enabled'
          and pg_catalog.lower(pg_catalog.btrim(s.value)) in ('true', '1', 'on', 'yes', 'enabled')) then
    return pg_catalog.jsonb_build_object('ok', true, 'on', false);
  end if;

  select d.attendance_checked_at, d.attendance_checked_by, d.day_changes
    into v_at, v_by, v_kept
    from public.daycare_days d
   where d.day = p_day and d.tenant_id = v_t;

  select private.daycare_hm(s.value) into v_arrive
    from public.app_settings s
   where s.tenant_id = v_t and s.key = 'auto_daycare_arrive_time';

  if p_day < v_today then
    -- 過ぎた日はその日の控えだけ（週間計画の側は8日を過ぎると落とし、曜日の予定も後から変わる）。控えが無ければ分からない＝null
    v_changes := v_kept;
  elsif exists (
       select 1 from public.kv_entries k
        where k.tenant_id = v_t and k.key = 'care_schedule_v2'
          and pg_catalog.jsonb_typeof(k.data -> 'residents') = 'array'
          and k.data -> 'residents' <> '[]'::jsonb) then   -- 名簿が空の週間計画は「読めない」（daycare_plan と同じ）＝変更なしと言わない
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)), '[]'::jsonb) into v_changes
      from private.daycare_day_changes(p_day, v_t) c;
  end if;

  -- 承認待ち（今日だけ。過ぎた日は承認できない＝統合 0180）。口が無い・断られた時は null
  if p_day <> v_today then
    v_pending := '[]'::jsonb;
  elsif pg_catalog.to_regprocedure('public.dcr_day_req_list(date,date)') is not null then
    begin
      execute 'select public.dcr_day_req_list($1, $1)' into v_req using p_day;
    exception when others then
      v_req := null;
    end;
    if v_req -> 'ok' = 'true'::jsonb and pg_catalog.jsonb_typeof(v_req -> 'rows') = 'array' then
      if exists (select 1 from pg_catalog.jsonb_array_elements(v_req -> 'rows') q(v) where q.v ->> 'status' = 'pending') then
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'sched_id', q.v ->> 'res', 'resident_id', p.resident_id, 'match', p.match,
                 'kind', q.v ->> 'kind', 'start_time', q.v ->> 's', 'end_time', q.v ->> 'e',
                 'bathing', coalesce(q.v -> 'b' = 'true'::jsonb, false)) order by q.ord), '[]'::jsonb)
          into v_pending
          from pg_catalog.jsonb_array_elements(v_req -> 'rows') with ordinality q(v, ord)
          left join private.daycare_sched_people(v_t) p on p.sched_id = q.v ->> 'res'
         where q.v ->> 'status' = 'pending';
      else
        v_pending := '[]'::jsonb;
      end if;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true, 'on', true, 'arrive', coalesce(v_arrive, '09:00'), 'changes', v_changes, 'pending', v_pending,
    'check', case when v_at is null then null else pg_catalog.jsonb_build_object('at', v_at, 'by', v_by) end);
end
$fn$;

comment on function public.daycare_day_state(date) is
  'デイの今日の画面の帯が読む口（0076）: 旗・承認済みの当日の変更・承認待ち・出欠を確かめた印。氏名と理由の文は返さない。';

-- ---------- 7. 出欠を確かめた印 ----------
create or replace function public.daycare_attendance_check(p_day date, p_staff bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Tokyo')::date;
  v_t     uuid;
  v_at    timestamptz;
  v_by    bigint;
begin
  if not coalesce(private.is_member(), false) then
    raise exception 'このアカウントではデイの記録を使えません（許可リストを確かめてください）' using errcode = '42501';
  end if;
  v_t := private.my_tenant();
  if v_t is null then
    raise exception 'このアカウントではデイの記録を使えません（許可リストを確かめてください）' using errcode = '42501';
  end if;
  if p_day is null or p_day > v_today or p_staff is null then
    raise exception '出欠を確かめた印は、今日か過ぎた日に、記録者を選んで残します' using errcode = '22023';
  end if;
  if not exists (select 1 from public.staff s where s.id = p_staff and s.tenant_id = v_t) then
    raise exception '記録者が職員名簿に見つかりません' using errcode = '22023';
  end if;
  -- 過ぎた日は事務所・管理者だけ（到着・帰宅の時刻の決まり 0042 と同じ）
  if p_day < v_today and coalesce(private.my_role(), '') not in ('office', 'admin') then
    raise exception '過ぎた日の出欠を確かめた印は、事務所のログインで残します' using errcode = '42501';
  end if;
  if p_day = v_today and not exists (select 1 from public.daycare_days d where d.day = p_day and d.tenant_id = v_t) then
    perform public.daycare_open_day(p_day, p_staff);
  end if;
  update public.daycare_days
     set attendance_checked_at = pg_catalog.now(), attendance_checked_by = p_staff, edited_by = p_staff
   where day = p_day and tenant_id = v_t and attendance_checked_at is null;
  -- 2人目が押しても、最初に確かめた人と時刻を残す（今の値を返す）
  select d.attendance_checked_at, d.attendance_checked_by into v_at, v_by
    from public.daycare_days d where d.day = p_day and d.tenant_id = v_t;
  if v_at is null then
    raise exception 'この日は予定の写しが無いため、確かめた印を残せません' using errcode = '22023';
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'at', v_at, 'by', v_by);
end
$fn$;

comment on function public.daycare_attendance_check(date, bigint) is
  'デイのその日の出欠を確かめた印（時刻と職員）を残す（0076）。今日は誰でも・過ぎた日は事務所と管理者。';

-- ---------- 8. デイ利用表が読む「ケアログで休み」 ----------
-- 答え: {ok, on, rows:[週間計画の記録の番号]}。名簿と照合できた方だけ（照合できない方は誰の休みか決められない）
create or replace function public.daycare_rest_list(p_day date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_t    uuid := private.carelog_cur_tenant();
  v_rows jsonb;
begin
  if p_day is null then
    raise exception 'daycare_rest_list: 日付がありません' using errcode = '22023';
  end if;
  if v_t is null or not exists (
       select 1 from public.app_settings s
        where s.tenant_id = v_t
          and s.key = 'daycare_day_todo_enabled'
          and pg_catalog.lower(pg_catalog.btrim(s.value)) in ('true', '1', 'on', 'yes', 'enabled')) then
    return pg_catalog.jsonb_build_object('ok', true, 'on', false, 'rows', '[]'::jsonb);
  end if;
  select coalesce(pg_catalog.jsonb_agg(p.sched_id order by p.sched_id), '[]'::jsonb) into v_rows
    from private.daycare_sched_people(v_t) p
   where p.resident_id in (
           select a.resident_id from public.daycare_attendance a
            where a.day = p_day and a.absent and a.deleted_at is null and a.tenant_id = v_t);
  return pg_catalog.jsonb_build_object('ok', true, 'on', true, 'rows', v_rows);
end
$fn$;

comment on function public.daycare_rest_list(date) is
  'その日にケアログで休みの記録がある方の、週間計画の記録の番号（0076・デイ利用表の「ケアログで休み」）。理由・氏名は返さない。';

-- 権限: 画面が呼ぶ3つと、その中で呼ぶ読むだけの部品（呼んだ人の権限で読むので、表の守りはそのまま効く）
revoke all on function private.daycare_hm(text)                        from public, anon;
revoke all on function public.daycare_rest_list(date)                  from public, anon;
grant execute on function private.daycare_hm(text)                     to authenticated;
grant execute on function public.daycare_rest_list(date)               to authenticated;
revoke all on function private.daycare_day_change(jsonb, date)          from public, anon;
revoke all on function private.daycare_sched_people(uuid)               from public, anon;
revoke all on function private.daycare_day_changes(date, uuid)          from public, anon;
revoke all on function public.daycare_day_state(date)                   from public, anon;
revoke all on function public.daycare_attendance_check(date, bigint)    from public, anon;
grant execute on function private.daycare_day_change(jsonb, date)       to authenticated;
grant execute on function private.daycare_sched_people(uuid)            to authenticated;
grant execute on function private.daycare_day_changes(date, uuid)       to authenticated;
grant execute on function public.daycare_day_state(date)                to authenticated;
grant execute on function public.daycare_attendance_check(date, bigint) to authenticated;

commit;
notify pgrst, 'reload schema';
