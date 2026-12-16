-- =====================================================================
-- 0074 を戻す（supabase/migrations/0074_daycare_past_office_again.sql の逆）
-- 2関数を 0073 の本文に戻す（機能訓練・連絡帳の人ごとの行の過去の日を、役割を問わず書ける形）。
-- アプリを 0074 より前の版（過去の日を現場で書ける画面）へ戻してから流す。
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

commit;
notify pgrst, 'reload schema';
