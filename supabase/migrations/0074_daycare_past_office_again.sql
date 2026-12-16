-- =====================================================================
-- 0074: デイ（せせらぎ）の機能訓練・連絡帳の過去の日を、再び事務所のログインだけにする（本人指示 2026-12-16）
--
-- 0001〜0073 を当てたあとに実行する。冪等（関数を create or replace するだけ。表・列・ポリシー・データには触れない）。
-- 0073 で外した「現場（field）のログインの過去の日の書き込みを 42501 で止める」決まりを、0046・0061 の本文に戻す。
-- 理由: デイサービスはデイの事業所の Google アカウント（事務所の登録）でログインするため、事務所に絞って困らない（本人）。
-- 0073 のそのほか（自動の到着 9:00・自動の帰宅の旗・到着の時刻の設定）はそのまま。
--
-- 1. daycare_training_day_guard: 0046 の本文（実施記録と配置の過去の日は現場で 42501・実施記録の未来の日は 22023）
-- 2. daycare_contact_day_guard: 0061 の本文（daycare_contact_notes・daycare_day_notes の過去の日は現場で 42501・未来の日は 22023）
--
-- 旧クライアント×新サーバー: 0073 の版の画面は現場で過去の日を書かせ、保存が 42501 で止まる（消えない・送信待ちに残らず案内が出る）＝画面の公開と同じ日に当てる。
-- 戻す: supabase/rollback/0074_back.sql（2関数を 0073 の本文に戻す）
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
  v_role text;
begin
  -- 実施記録は未来の日を書けない（業務日を先に送ると、まだ行っていない訓練が記録に残る）
  if tg_table_name = 'daycare_training_sessions' and new.day > v_today
     and (tg_op = 'INSERT' or new.day is distinct from old.day) then
    raise exception 'daycare_training_future: まだ来ていない日の機能訓練は記録できません'
      using errcode = '22023';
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
  if to_regprocedure('private.my_role()') is null then
    return new;
  end if;
  execute 'select private.my_role()' into v_role;
  if v_role is distinct from 'field' then
    return new;
  end if;
  raise exception 'daycare_training_past_office_only: 過去の日の機能訓練の記録と配置は、事務所のログインでだけ入力・修正できます（現場の端末は当日だけ）'
    using errcode = '42501',
          hint = '事務所（office・admin）のログインで入力してください。居宅訪問は現場でも後日に記録できます';
end;
$fn$;
comment on function public.daycare_training_day_guard() is
  '現場（field）のログインの、過去の日（JST）の daycare_training_sessions・daycare_staffing への書き込みを 42501・daycare_training_past_office_only: … で止める。実施記録の未来の日は役割を問わず 22023。0046。';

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
  '現場（field）のログインの、過去の日（JST）の daycare_day_notes・daycare_contact_notes への書き込みを 42501・daycare_contact_past_office_only: … で止める。未来の日は役割を問わず 22023。0061。';

commit;
notify pgrst, 'reload schema';
