-- =====================================================================
-- 0073: デイ（せせらぎ）の入力の止めを外す・自動の到着を 9:00 にする（本人指示 2026-12-16）
--
-- 0001〜0072 を当てたあとに実行する。冪等（関数を create or replace するだけ。表・列・ポリシー・データには触れない）。
-- begin … commit で包む。**アプリの公開より先に当てる**（新しい版は現場のログインでも過去の日の機能訓練・連絡帳を書くため）。
--
-- 1. daycare_training_day_guard（0046 の本文を引き継ぐ）: 現場（field）のログインの過去の日の書き込みを止める決まりを外す。
--    機能訓練の実施記録と配置（〔完了〕に指導員の配置が要る）は、過去の日も役割を問わず書ける。実施記録の未来の日は今までどおり誰も書けない。
-- 2. daycare_contact_day_guard（0061 の本文を引き継ぐ）: 連絡帳の人ごとの行（daycare_contact_notes＝項目ごとの記載・ひと言）は、
--    過去の日も役割を問わず書ける。共通の一文（daycare_day_notes）の過去の日の守りと、未来の日の止めは今までどおり。
-- 3. private.daycare_auto_attendance_at（0052 の本文を引き継ぐ）:
--    ・自動の到着は予定の開始の時刻でなく 9:00 で入れる（休み・手で押した到着など、その日の生きている行がある方には入れない＝今までどおり）。
--      予定の開始の時刻が読めない予定にも入れる。入院中・外泊や外出（9:00 で判定）・予定2件・照合できない予定・在籍でない方は今までどおり入れない。
--      取り戻すのは 9:00 から60分まで（今までどおり。止まっていた日に遅れて昔の分を入れない）。
--      到着の時刻は施設ごとの設定 auto_daycare_arrive_time（HH:MM・無い／崩れている時は 9:00）で変えられる（行は足さない＝9:00）。
--    ・自動の帰宅は新しい旗 auto_enabled_daycare_leave（無い・true でない時は切）が入っている時だけ（本人指示は到着だけのため）。
--    到着の旗 auto_enabled_daycare_attendance を入れるのは、この移行の後に本番で別に行う（試験の DB の既定は false のまま）。
--
-- 旧クライアント×新サーバー: 旧版は過去の日の機能訓練・連絡帳を現場で開かない（画面の止めが残る）＝影響なし。
-- 新クライアント×旧サーバー: 現場の過去の日の保存が 42501 で止まる（消えない）＝この移行を先に当てる。
-- 戻す: supabase/rollback/0073_back.sql（3関数を当てる前の本文に戻す）
-- ★ do $$ … $$ のブロックは使わない（関数本体の as $fn$ … $fn$ は使ってよい）。
-- 個人情報: このファイルに実在の氏名を書かない（構造だけを定義する）。
-- =====================================================================

begin;
set local lock_timeout = '5s';

create or replace function public.daycare_training_day_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  -- 実施記録は未来の日を書けない（業務日を先に送ると、まだ行っていない訓練が記録に残る）
  if tg_table_name = 'daycare_training_sessions' and new.day > v_today
     and (tg_op = 'INSERT' or new.day is distinct from old.day) then
    raise exception 'daycare_training_future: まだ来ていない日の機能訓練は記録できません'
      using errcode = '22023';
  end if;
  -- 過去の日は役割を問わず書ける（0073・本人指示 2026-12-16。それまでは現場のログインを 42501 で止めていた）
  return new;
end;
$fn$;
comment on function public.daycare_training_day_guard() is
  '機能訓練の実施記録の未来の日（JST）への書き込みを役割を問わず 22023・daycare_training_future: … で止める。過去の日は役割を問わず書ける（0073）。0046。';

create or replace function public.daycare_contact_day_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Tokyo')::date;
  v_role text;
begin
  -- まだ来ていない日の連絡帳は書けない（役割を問わない。画面も今日より後の日を開かない）
  if new.day > v_today and (tg_op = 'INSERT' or new.day is distinct from old.day) then
    raise exception 'daycare_contact_future: まだ来ていない日の連絡帳は書けません'
      using errcode = '22023';
  end if;
  -- 人ごとの行（項目ごとの記載・ひと言）は過去の日も役割を問わず書ける（0073・本人指示 2026-12-16）
  if tg_table_name = 'daycare_contact_notes' then
    return new;
  end if;
  -- 当日・未来の日だけに関わる書き込みは止めない
  if tg_op = 'INSERT' then
    if new.day >= v_today then
      return new;
    end if;
  else
    if new.day >= v_today and old.day >= v_today then
      return new;
    end if;
  end if;
  if pg_catalog.to_regprocedure('private.my_role()') is null then
    return new;
  end if;
  execute 'select private.my_role()' into v_role;
  if v_role is distinct from 'field' then
    return new;
  end if;
  raise exception 'daycare_contact_past_office_only: 過去の日の連絡帳は、事務所のログインでだけ書けます（現場の端末は当日だけ）'
    using errcode = '42501',
          hint = '事務所（office・admin）のログインで書いてください。見本の確認と印刷は現場でもできます';
end;
$fn$;
comment on function public.daycare_contact_day_guard() is
  '現場（field）のログインの、過去の日（JST）の daycare_day_notes への書き込みを 42501・daycare_contact_past_office_only: … で止める（daycare_contact_notes は 0073 から過去の日も書ける）。未来の日は役割を問わず 22023。0061。';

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

  -- 到着（開始の時刻を過ぎて60分以内の方・その日の行がまだ無い方）。終了の時刻も過ぎていれば帰宅も一緒に入れる
  with ev as (
    select (e.v ->> 'resident_id')::bigint as rid,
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
    select ev.rid, pg_catalog.min(ev.st) as st, pg_catalog.min(ev.et) as et
      from ev
     group by ev.rid
    having pg_catalog.count(*) = 1
  )
  insert into public.daycare_attendance (resident_id, day, arrived_at, left_at, arrived_auto, left_auto, recorded_by, client_key, tenant_id)
  select p.rid, v_day, v_arrive,
         case when v_leave and p.et is not null and p.et <= v_time and p.et >= v_arrive then p.et end,
         true,
         v_leave and p.et is not null and p.et <= v_time and p.et >= v_arrive,
         null,
         'auto:dcatt:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || p.rid::text,
         v_own
    from per p
   where v_arrive <= v_time
     and ((v_day + v_arrive) at time zone 'Asia/Tokyo') > v_from
     -- 在籍でない（その施設の名簿に無い）・入院中・外泊や外出の時刻にかかる（時刻は予定の開始）
     and not private.daycare_auto_excluded(p.rid, v_day, v_arrive, v_tenant)
     -- その日の生きている行がもうある（作らない側の読み＝利用者の番号で引く）
     and not exists (
           select 1 from public.daycare_attendance a
            where a.resident_id = p.rid
              and a.day = v_day
              and a.deleted_at is null)
  on conflict do nothing;
  get diagnostics v_arr = row_count;

  -- 帰宅（到着があり帰宅が無い行・終了の時刻を過ぎて60分以内の方）。予定の終了の後に行が書き換えられていたら入れない。
  -- 在籍でない・入院中・外泊や外出の時刻にかかる方（時刻は予定の終了）にも入れない（反証 軽5）。書き換えるのはその施設の行だけ
  with ev as (
    select (e.v ->> 'resident_id')::bigint as rid,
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
    select ev.rid, pg_catalog.min(ev.et) as et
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
  'その時刻（日本時間）の自動の到着・帰宅の本体（0047）。到着は 9:00 で記録する（0073）。帰宅は旗 auto_enabled_daycare_leave が入っている時だけ、予定の終了の時刻で記録する。{day, arrived, left, snapshot, skipped} を返す。';

commit;
notify pgrst, 'reload schema';
