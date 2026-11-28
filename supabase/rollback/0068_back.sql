-- 0068 を戻す: 言い換え表の保存の口 voice_terms_save を消す。app_settings の行（voice_terms）は残す。表・権限は変えない。冪等。
-- 画面は関数が無い時「まだ保存できません」と出して保存させない（読む・試す・音声入力はそのまま使える）。

begin;

drop function if exists public.voice_terms_save(text, timestamptz);

commit;

notify pgrst, 'reload schema';

select '言い換え表の保存の口を消した（0068 を戻した）' as what,
       case when pg_catalog.to_regprocedure('public.voice_terms_save(text,timestamptz)') is null then 'ok' else 'NG' end as result;
