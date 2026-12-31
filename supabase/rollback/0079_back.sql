-- 0079 を戻す: デイの個別記録に登録した言葉の表を外す（2026-12-31）。
-- ★登録した言葉も消える。先に表の中身を書き出してから流す。書き終えた個別記録（0078）と、ほかの表・関数・データには触れない。
begin;
set local lock_timeout = '5s';
drop table if exists public.daycare_care_phrases;
commit;
notify pgrst, 'reload schema';
select '0079 を戻した' as what,
       case when pg_catalog.to_regclass('public.daycare_care_phrases') is null then 'ok' else 'NG' end as result;
