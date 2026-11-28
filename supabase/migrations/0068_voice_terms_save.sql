-- 0068: 音声入力の言い換え表（app_settings の voice_terms）を、設定画面から事務所・管理者だけが保存する口（2026-11-28 代表者「推奨どおり、言い換え表の編集画面を作って」）
--
-- 何のため: 音声入力で出やすい書き方を記録の書き方に直す表を、SQL でなく画面から直せるようにする。
--   app_settings は F40（0022）でアプリから書けないように閉じてある。その守りは外さず、
--   キーを voice_terms の1つに決め打ちした関数だけを足す（ほかのキー＝入力解禁の旗・事業所の情報などは今までどおり書けない）。
-- 誰が: private.office_writable()（0040・事務所と管理者）が真の人だけ。現場・許可リスト外は 42501 で断る。
-- どの施設: private.my_tenant()（ログインした人の施設）の行だけを読む・書く。施設が決まらない時は断る。
-- 競合: p_prev（画面が読んだ時の updated_at）と今の値が同じ時だけ書く。違えば（ほかの端末が先に保存）何も書かずに 'conflict' を返す。
--   行がまだ無い時（p_prev が null）は足す。同時に足された時も 'conflict'。
-- 長さ: 30,000 字まで（画面の上限と同じ）。それより長ければ断る。
-- 足すだけ: 表・列・守り（RLS・権限）・トリガ・ほかの関数は変えない。
-- 戻す SQL: supabase/rollback/0068_back.sql（この関数を消す。言い換え表の行は残す）
-- 冪等: create or replace と権限の付け直しだけ。
-- 旧クライアント×新サーバー: 古い画面はこの関数を呼ばない（言い換え表の欄が無い）。
-- 新クライアント×旧サーバー: 関数が無い時、画面は「まだ保存できません」と出して保存させない（読む・試すはできる）。

begin;

create or replace function public.voice_terms_save(p_value text, p_prev timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  v_tenant uuid := private.my_tenant();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_row record;
begin
  if not coalesce(private.office_writable(), false) then
    raise exception using errcode = '42501', message = 'voice_terms_save: office or admin only';
  end if;
  if v_tenant is null then
    raise exception using errcode = '42501', message = 'voice_terms_save: tenant unknown';
  end if;
  if p_value is null or pg_catalog.length(p_value) > 30000 then
    raise exception using errcode = '22023', message = 'voice_terms_save: value too long';
  end if;

  if p_prev is null then
    insert into public.app_settings (tenant_id, key, value, updated_at)
    values (v_tenant, 'voice_terms', p_value, v_now)
    on conflict do nothing
    returning value, updated_at into v_row;
  else
    update public.app_settings s
       set value = p_value, updated_at = v_now
     where s.tenant_id = v_tenant
       and s.key = 'voice_terms'
       and s.updated_at = p_prev
    returning s.value, s.updated_at into v_row;
  end if;

  if not found then
    return pg_catalog.jsonb_build_object('result', 'conflict');
  end if;
  return pg_catalog.jsonb_build_object('result', 'ok', 'value', v_row.value, 'updated_at', v_row.updated_at);
end;
$fn$;

comment on function public.voice_terms_save(text, timestamptz) is
  '音声入力の言い換え表（app_settings の voice_terms）を事務所・管理者だけが保存する。読んだ時の updated_at と同じ時だけ書く。0068。';

revoke all on function public.voice_terms_save(text, timestamptz) from public, anon;
grant execute on function public.voice_terms_save(text, timestamptz) to authenticated;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 適用後の確認（読むだけ。ok なら入った）
-- ---------------------------------------------------------------------
select '言い換え表の保存の口（0068）・権限は authenticated だけ・app_settings の守りは閉じたまま' as what,
       case when pg_catalog.to_regprocedure('public.voice_terms_save(text,timestamptz)') is not null
             and pg_catalog.has_function_privilege('authenticated', 'public.voice_terms_save(text,timestamptz)', 'execute')
             and not pg_catalog.has_function_privilege('anon', 'public.voice_terms_save(text,timestamptz)', 'execute')
             and not pg_catalog.has_table_privilege('authenticated', 'public.app_settings', 'insert')
             and not pg_catalog.has_table_privilege('authenticated', 'public.app_settings', 'update')
            then 'ok' else 'NG' end as result;
