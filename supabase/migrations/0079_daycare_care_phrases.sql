-- =====================================================================
-- 0079: デイ（せせらぎ）の個別記録に、職員が登録した言葉（2026-12-31 本人指示）
--
-- 足すだけ・既存を変えない。0001〜0078 を当てたあとに実行する。冪等（何度実行しても同じ結果）。
-- 既存の表・列・データ・関数・ポリシー・移行は消さない・変えない。
-- 足すもの:
--   daycare_care_phrases（施設・項目ごとに、ボタンの言葉と、押した時に出る文。1行＝1つの言葉）
--     kind＝項目（0078 の daycare_care_records.kind と同じ5つ）
--     label＝ボタンの言葉（20字まで。同じ項目に同じ言葉は1つ）
--     texts＝出る文（1〜3通り・1つ100字まで。2つ以上ある時は、人と日で言い回しを変える）
--   個別記録には文そのもの（body）を残すので、登録を直しても・外しても、書き終えた記録は変わらない。
-- 作り: 0078 と同じ（施設の印 tenant_id・（施設の印, 番号）の組の外部キー・rev・変更の記録・
--   deleted_at／deleted_by・RLS 5本・物理削除はできない・anon には何も渡さない）。日の列は無い（過去の日の守りは要らない）。
-- 登録できる人: 個別記録を書ける人は誰でも（仮置き）。誰が登録・直したかは行と変更の記録に残る。
-- 旧クライアント×新サーバー: 旧版は新しい表を知らないので何も変わらない。
-- 新クライアント×旧サーバー: 登録した言葉の欄だけ「まだ使えません」と出る。個別記録は今の言葉で書ける。
-- 適用の順: DB 先 → アプリ。
-- 流し方: SQL Editor で全文を貼る → Run。最後の確かめ（1行）が ok なら完了。
-- ★ do $$ … $$ のブロックは使わない。
-- 個人情報: このファイルに実在の氏名・記録本文を書かない（構造だけを定義する）。
-- 戻し方: supabase/rollback/0079_back.sql（登録した言葉も消えるので、先に書き出す）。
--   0053_back・0054_back を流す時は、0078 の表と同じく、先にこの表を戻す。
-- =====================================================================

begin;
set local lock_timeout = '5s';

create table if not exists public.daycare_care_phrases (
  id            bigint generated always as identity primary key,
  tenant_id     uuid not null references public.tenants(id),  -- 施設の印（足す前のトリガ carelog_fill_tenant が入れる）
  kind          text not null,                                -- 項目
  label         text not null,                                -- ボタンの言葉
  texts         text[] not null,                              -- 出る文（1〜3通り）
  recorded_by   bigint,
  rev           integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  deleted_by    bigint,
  edited_by     bigint,                                       -- 最後にこの行を書き換えた職員（0010 と同じ意味）
  constraint daycare_care_phrases_recorded_by_fkey foreign key (tenant_id, recorded_by) references public.staff (tenant_id, id),
  constraint daycare_care_phrases_deleted_by_fkey  foreign key (tenant_id, deleted_by)  references public.staff (tenant_id, id),
  constraint daycare_care_phrases_edited_by_fkey   foreign key (tenant_id, edited_by)   references public.staff (tenant_id, id)
);

alter table public.daycare_care_phrases drop constraint if exists daycare_care_phrases_kind_check;
alter table public.daycare_care_phrases add constraint daycare_care_phrases_kind_check
  check (kind in ('bath', 'exercise', 'stand', 'behavior', 'meal'));
alter table public.daycare_care_phrases drop constraint if exists daycare_care_phrases_label_check;
alter table public.daycare_care_phrases add constraint daycare_care_phrases_label_check
  check (label = pg_catalog.btrim(label) and pg_catalog.char_length(label) between 1 and 20);
alter table public.daycare_care_phrases drop constraint if exists daycare_care_phrases_texts_check;
alter table public.daycare_care_phrases add constraint daycare_care_phrases_texts_check
  check (pg_catalog.array_ndims(texts) = 1 and pg_catalog.array_lower(texts, 1) = 1
     and pg_catalog.cardinality(texts) between 1 and 3
     and pg_catalog.array_position(texts, null) is null
     and pg_catalog.char_length(pg_catalog.btrim(texts[1])) between 1 and 100
     and (texts[2] is null or pg_catalog.char_length(pg_catalog.btrim(texts[2])) between 1 and 100)
     and (texts[3] is null or pg_catalog.char_length(pg_catalog.btrim(texts[3])) between 1 and 100));

comment on table public.daycare_care_phrases is
  'デイの個別記録に職員が登録した言葉（ボタンの言葉と、押した時に出る文）。個別記録の文は daycare_care_records.body に残るので、ここを直しても過去の記録は変わらない。0079。';
comment on column public.daycare_care_phrases.texts is
  '出る文（1〜3通り・1つ100字まで）。2つ以上ある時は、人と日で言い回しを変える。';
comment on column public.daycare_care_phrases.edited_by is
  '最後にこの行を書き換えた職員。vitals.edited_by と同じ意味（更新・削除のたびにアプリが送る）。';

-- 同じ項目に同じ言葉は1つ（生きている行だけ・施設の印が先頭）
create unique index if not exists uq_daycare_care_phrases
  on public.daycare_care_phrases (tenant_id, kind, label)
  where deleted_at is null;

drop trigger if exists carelog_fill_tenant on public.daycare_care_phrases;
create trigger carelog_fill_tenant before insert on public.daycare_care_phrases
  for each row execute function private.carelog_fill_tenant();
create or replace trigger trg_updated_daycare_care_phrases
  before update on public.daycare_care_phrases
  for each row execute function public.set_updated_at_rev();
create or replace trigger trg_history_daycare_care_phrases
  after update on public.daycare_care_phrases
  for each row execute function public.record_history_capture('updated_at');

-- ---------- RLS（0078 と同じ5本） ----------
alter table public.daycare_care_phrases enable row level security;
drop policy if exists "read_auth"   on public.daycare_care_phrases;
drop policy if exists "insert_auth" on public.daycare_care_phrases;
drop policy if exists "update_auth" on public.daycare_care_phrases;
drop policy if exists member_only   on public.daycare_care_phrases;
drop policy if exists tenant_only   on public.daycare_care_phrases;
create policy "read_auth"   on public.daycare_care_phrases for select to authenticated using (true);
create policy "insert_auth" on public.daycare_care_phrases for insert to authenticated with check (true);
create policy "update_auth" on public.daycare_care_phrases for update to authenticated using (true) with check (true);
create policy member_only on public.daycare_care_phrases as restrictive for all to authenticated
  using (private.is_member()) with check (private.is_member());
create policy tenant_only on public.daycare_care_phrases as restrictive for all to authenticated
  using (tenant_id = (select private.my_tenant())) with check (tenant_id = (select private.my_tenant()));
revoke all on public.daycare_care_phrases from anon;
revoke delete, truncate on public.daycare_care_phrases from authenticated;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 適用後の確認（読むだけ。ok なら入った）
-- ---------------------------------------------------------------------
select '登録した言葉の表（施設の印が必須・印のトリガ・守り5本・消す守りと権限なし・項目と言葉の一意）' as what,
       case when (select pg_catalog.count(*) from information_schema.columns
                   where table_schema = 'public' and column_name = 'tenant_id' and is_nullable = 'NO'
                     and table_name = 'daycare_care_phrases') = 1
             and (select pg_catalog.count(*) from pg_catalog.pg_trigger
                   where not tgisinternal and tgrelid = 'public.daycare_care_phrases'::regclass
                     and tgname in ('carelog_fill_tenant', 'trg_updated_daycare_care_phrases', 'trg_history_daycare_care_phrases')) = 3
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_phrases') = 5
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_phrases'
                     and policyname in ('member_only', 'tenant_only') and permissive = 'RESTRICTIVE') = 2
             and (select pg_catalog.count(*) from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = 'daycare_care_phrases' and cmd = 'DELETE') = 0
             and (select pg_catalog.count(*) from information_schema.role_table_grants
                   where table_schema = 'public' and table_name = 'daycare_care_phrases'
                     and (grantee = 'anon' or (grantee = 'authenticated' and privilege_type in ('DELETE', 'TRUNCATE')))) = 0
             and (select pg_catalog.count(*) from pg_catalog.pg_indexes
                   where schemaname = 'public' and indexname = 'uq_daycare_care_phrases'
                     and indexdef like '%USING btree (tenant_id, kind, label) WHERE (deleted_at IS NULL)') = 1
            then 'ok' else 'NG' end as result;
