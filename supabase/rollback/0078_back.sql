-- 0078 を戻す: デイの個別記録の表と、過去の日の守りの関数を外す（2026-12-30）。
-- ★書いた個別記録も消える。先に表の中身を書き出してから流す。既存の表・関数・データには触れない。
begin;
set local lock_timeout = '5s';
drop table if exists public.daycare_care_records;
drop function if exists public.daycare_care_day_guard();
commit;
notify pgrst, 'reload schema';
select '0078 を戻した' as what,
       case when pg_catalog.to_regclass('public.daycare_care_records') is null
             and pg_catalog.to_regprocedure('public.daycare_care_day_guard()') is null
            then 'ok' else 'NG' end as result;
