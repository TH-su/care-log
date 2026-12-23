-- 0076 を戻す: 足した関数7つを外す（0077 を当てた後なら、先に 0077 を戻す）。画面は口が無いので帯を出さなくなる。
-- 列（attendance_checked_at・attendance_checked_by・day_changes）と旗の行は残す（データを消さない。もう一度 0076 を当てられる）。
-- 帯だけを止めたい時は、これを流さずに旗を切る:
--   update public.app_settings set value = 'false' where key = 'daycare_day_todo_enabled';
begin;
set local lock_timeout = '5s';
-- 先に確かめる: 0077 が入ったまま流すと、自動の到着と 12:30 の自動の入浴が両方止まる（0077 の関数が、ここで外す関数を呼ぶため）
create or replace function pg_temp.carelog_0076_back_check()
returns void
language plpgsql
as $fn$
begin
  if pg_catalog.to_regprocedure('private.daycare_auto_people(jsonb,text[],jsonb,time)') is not null then
    raise exception '0076_back: 0077 が入っています。先に supabase/rollback/0077_back.sql を流してください（何も変えていません）';
  end if;
end
$fn$;
select pg_temp.carelog_0076_back_check();
drop function if exists public.daycare_day_state(date);
drop function if exists public.daycare_attendance_check(date, bigint);
drop function if exists public.daycare_rest_list(date);
drop function if exists private.daycare_day_changes(date, uuid);
drop function if exists private.daycare_sched_people(uuid);
drop function if exists private.daycare_day_change(jsonb, date);
drop function if exists private.daycare_hm(text);
commit;
notify pgrst, 'reload schema';
