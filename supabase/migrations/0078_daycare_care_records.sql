-- =====================================================================
-- 0078: デイ（せせらぎ）の個別記録 — 1人・1日・1項目の文（2026-12-30 本人指示）
--
-- 足すだけ・既存を変えない。0001〜0077 を当てたあとに実行する。冪等（何度実行しても同じ結果）。
-- 既存の表・列・データ・関数・ポリシー・移行は消さない・変えない。
-- 足すもの:
--   daycare_care_records（施設・利用者・日・項目ごとに1行・生きている行で一意）
--     kind＝項目（bath 入浴・exercise 体操・stand 起立訓練・behavior 行動観察・meal 食事）
--     body＝残す文（500字まで）。画面で押した言葉から組み立てた文か、手で打った文。記録の正本はこの文
--     picks＝押した言葉の控え（jsonb。言葉の番号だけ＋手で打った文。次の回に呼び出すため・開き直して直すため）
--   残す単位が1人・1日・1項目なのは 2026-12-23 の代表者の決定。
--   加算の個別機能訓練の実施記録（daycare_training_sessions）とは別の表（同じ日の決定＝欄を分ける）。
--   ご家族へ渡す連絡帳（daycare_contact_notes）にも写さない（内部の記録）。
-- 作り: 0061 の daycare_contact_notes と同じ（施設の印 tenant_id・（施設の印, 番号）の組の外部キー・rev・変更の記録・
--   deleted_at／deleted_by・RLS 5本・物理削除はできない・anon には何も渡さない・過去の日は事務所のログインだけ・未来の日は書けない）。
-- 入力解禁: 既存の input_enabled_daycare（app_settings には何も足さない）。
-- 旧クライアント×新サーバー: 旧版は新しい表を知らないので何も変わらない。
-- 新クライアント×旧サーバー: 個別記録の画面は「まだ使えません（サーバー側の設定待ち）」と出し、書けなくする。ほかの画面は変わらない。
-- 適用の順: DB 先 → アプリ。
-- 流し方: SQL Editor で全文を貼る → Run。最後の確かめ（1行）が ok なら完了。
-- ★ do $$ … $$ のブロックは使わない。
-- 個人情報: このファイルに実在の氏名・記録本文を書かない（構造だけを定義する）。
-- 戻し方: supabase/rollback/0078_back.sql（書いた個別記録も消えるので、先に書き出す）。
--   0053_back・0054_back を流す時は、0061 の2表と同じく、先にこの表を戻す。
-- =====================================================================

begin;
set local lock_timeout = '5s';

create table if not exists public.daycare_care_records (
  id            bigint generated always as identity primary key,
  tenant_id     uuid not null references public.tenants(id),  -- 施設の印（足す前のトリガ carelog_fill_tenant が入れる）
  resident_id   bigint not null,
  day           date not null,                                -- 業務日（JST・クライアントが明示指定する）
  kind          text not null,                                -- 項目
  body          text not null,                                -- 残す文
  picks         jsonb not null default '{}'::jsonb,           -- 押した言葉の控え
  recorded_by   bigint,
  rev           integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  deleted_by    bigint,
  edited_by     bigint,                                       -- 最後にこの行を書き換えた職員（0010 と同じ意味）
  constraint daycare_care_records_resident_id_fkey foreign key (tenant_id, resident_id) references public.residents (tenant_id, id),
  constraint daycare_care_records_recorded_by_fkey foreign key (tenant_id, recorded_by) references public.staff (tenant_id, id),
  constraint daycare_care_records_deleted_by_fkey  foreign key (tenant_id, deleted_by)  references public.staff (tenant_id, id),
  constraint daycare_care_records_edited_by_fkey   foreign key (tenant_id, edited_by)   references public.staff (tenant_id, id)
);

alter table public.daycare_care_records drop constraint if exists daycare_care_records_kind_check;
alter table public.daycare_care_records add constraint daycare_care_records_kind_check
  check (kind in ('bath', 'exercise', 'stand', 'behavior', 'meal'));
alter table public.daycare_care_records drop constraint if exists daycare_care_records_body_check;
alter table public.daycare_care_records add constraint daycare_care_records_body_check
  check (pg_catalog.char_length(pg_catalog.btrim(body)) between 1 and 500);
alter table public.daycare_care_records drop constraint if exists daycare_care_records_picks_check;
alter table public.daycare_care_records add constraint daycare_care_records_picks_check
  check (pg_catalog.jsonb_typeof(picks) = 'object' and pg_catalog.length(picks::text) <= 4096);

comment on table public.daycare_care_records is
  'デイの個別記録の文（1人・1日・1項目で1行。入浴・体操・起立訓練・行動観察・食事）。内部の記録で、連絡帳には載せない。0078。';
comment on column public.daycare_care_records.picks is
  '画面で押した言葉の控え（v＝形の版・p＝言葉の番号・s＝言い回しの番号・f＝手で打った文・manual＝文を手で直した）。残す文は body。';
comment on column public.daycare_care_records.edited_by is
  '最後にこの行を書き換えた職員。vitals.edited_by と同じ意味（更新・削除のたびにアプリが送る）。';

-- 1人1日1項目に1行（生きている行だけ・施設の印が先頭）。1人の前回を引く時もこの索引を使う
create unique index if not exists uq_daycare_care_records
  on public.daycare_care_records (tenant_id, resident_id, day, kind)
  where deleted_at is null;
-- 日ごとの一覧（画面はその日の全員分を読む）
create index if not exists ix_daycare_care_records_day
  on public.daycare_care_records (tenant_id, day)
  where deleted_at is null;

drop trigger if exists carelog_fill_tenant on public.daycare_care_records;
create trigger carelog_fill_tenant before insert on public.daycare_care_records
  for each row execute function private.carelog_fill_tenant();
create or replace trigger trg_updated_daycare_care_records
  before update on public.daycare_care_records
  for each row execute function public.set_updated_at_rev();
create or replace trigger trg_history_daycare_care_records
  after update on public.daycare_care_records
  for each row execute function public.record_history_capture('day');

-- ---------- 過去の日の守り（現場のログインはその日だけ・過去の日は事務所・未来の日は誰も書けない＝0061 と同じ作法） ----------
create or replace function public.daycare_care_day_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Tokyo')::date;
  v_role text;
begin
  if new.day > v_today and (tg_op = 'INSERT' or new.day is distinct from old.day) then
    raise exception 'daycare_care_future: まだ来ていない日の個別記録は書けません'
      using errcode = '22023';
  end if;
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
  raise exception 'daycare_care_past_office_only: 過去の日の個別記録は、事務所のログインでだけ書けます（現場の端末は当日だけ）'
    using errcode = '42501',
          hint = '事務所（office・admin）のログインで書いてください。閲覧は現場でもできます';
end;
$fn$;
comment on function public.daycare_care_day_guard() is
  '現場（field）のログインの、過去の日（JST）の daycare_care_records への書き込みを 42501・daycare_care_past_office_only: … で止める。未来の日は役割を問わず 22023。0078。';
revoke all on function public.daycare_care_day_guard() from public, anon, authenticated;
create or replace trigger trg_daycare_care_records_day_guard
  before insert or update on public.daycare_care_records
  for each row execute function public.daycare_care_day_guard();

-- ---------- RLS（0061 と同じ5本） ----------
alter table public.daycare_care_records enable row level security;
drop policy if exists "read_auth"   on public.daycare_care_records;
drop policy if exists "insert_auth" on public.daycare_care_records;
drop policy if exists "update_auth" on public.daycare_care_records;
drop policy if exists member_only   on public.daycare_care_records;
drop policy if exists tenant_only   on public.daycare_care_records;
create policy "read_auth"   on public.daycare_care_records for select to authenticated using (true);
create policy "insert_auth" on public.daycare_care_records for insert to authenticated with check (true);
create policy "update_auth" on public.daycare_care_records for update to authenticated using (true) with check (true);
create policy member_only on public.daycare_care_records as restrictive for all to authenticated
  using (private.is_member()) with check (private.is_member());
create policy tenant_only on public.daycare_care_records as restrictive for all to authenticated
  using (tenant_id = (select private.my_tenant())) with check (tenant_id = (select private.my_tenant()));
revoke all on public.daycare_care_records from anon;
revoke delete, truncate on public.daycare_care_records from authenticated;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 適用後の確認（読むだけ。ok なら入った）
-- ---------------------------------------------------------------------
select '個別記録の表（施設の印が必須・印のトリガ・守り5本・消す守りと権限なし・1人1日1項目の一意・過去の日の守り）' as what,
       case when (select pg_catalog.count(*) from information_schema.columns
                   where table_schema = 'public' and column_name = 'tenant_id' and is_nullable = 'NO'
                     and table_name = 'daycare_care_records') = 1
             and (select pg_catalog.count(*) from pg_catalog.pg_trigger
                   where not tgisinternal and tgrelid = 'public.daycare_care_records'::regclass
                     and tgname in ('carelog_fill_tenant', 'trg_updated_daycare_care_records', 'trg_history_daycare_care_records', 'trg_daycare_care_records_day_guard')) = 4
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_records') = 5
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_records'
                     and policyname in ('member_only', 'tenant_only') and permissive = 'RESTRICTIVE') = 2
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_records' and cmd = 'DELETE') = 0
             and (select pg_catalog.count(*) from information_schema.role_table_grants
                   where table_schema = 'public' and table_name = 'daycare_care_records'
                     and (grantee = 'anon' or (grantee = 'authenticated' and privilege_type in ('DELETE', 'TRUNCATE')))) = 0
             and (select pg_catalog.count(*) from pg_catalog.pg_indexes
                   where schemaname = 'public' and indexname = 'uq_daycare_care_records'
                     and indexdef like '%USING btree (tenant_id, resident_id, day, kind) WHERE (deleted_at IS NULL)') = 1
             and not pg_catalog.has_function_privilege('authenticated', 'public.daycare_care_day_guard()', 'execute')
             and not pg_catalog.has_function_privilege('anon', 'public.daycare_care_day_guard()', 'execute')
            then 'ok' else 'NG' end as result;
