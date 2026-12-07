-- 0069: 変更の記録（record_history）に、施設の印（tenant_id）を空から入れただけの更新を残さない（2026-12-07 代表者「推奨どおり」・データベースの容量を減らす）
--
-- なぜ: 2026-11-04 に業務の表の全部の行へ施設の印を入れた時、トリガ record_history_capture が
--   「施設の印・版・更新時刻だけが変わった」更新を 39,128 行の記録として残した（記録の中身は1行も変わっていない）。
--   この記録は表の大きさの約9割を占め、ケアログの「変更の記録」にも中身の無い変更として並んでいた。
--   今の判定は「版・更新時刻・触った人だけが動いた更新は記録しない」で、施設の印を除いていなかった。
-- 何をする: 判定に1つだけ足す。前の行の施設の印が空で、施設の印・版・更新時刻・触った人のほかが同じ更新は記録しない。
--   施設の印がある行の印が別の施設へ変わる更新は、今までどおり記録する（前の印が空の時だけ外す）。
--   ほかの本文（op の判定・changed_by_staff の写し・施設の印の入れ方）は 0052 と1字も変えない。
-- 変えないもの: 表・列・索引・トリガの付け方・権限（0059 で外した EXECUTE はそのまま。create or replace は権限を変えない）。
-- 戻す SQL: supabase/rollback/0069_back.sql（0052 の本文に戻す）
-- 冪等: create or replace だけ。
-- 旧クライアント×新サーバー: 画面は変更の記録を読むだけで、この判定に関わらない（施設の印を空から入れる更新は画面からは起きない）。

begin;

create or replace function record_history_capture() returns trigger
language plpgsql
security definer
-- pg_temp を明示的に末尾へ置き、一時テーブルによる名前の乗っ取りを防ぐ（0011・0017・0020 と同じ）
set search_path = public, pg_temp
as $$
declare
  o       jsonb;
  n       jsonb;
  day_col text;
begin
  o := to_jsonb(old);
  n := to_jsonb(new);
  day_col := tg_argv[0];

  -- 版・更新時刻・触った人だけが動いた更新（内容が同じ再保存・再取込）は記録しない
  if (o - 'rev' - 'updated_at' - 'edited_by') = (n - 'rev' - 'updated_at' - 'edited_by') then
    return null;
  end if;

  -- 空だった施設の印を入れただけの更新（施設の印の一括の入れ込み）も記録しない（0069）
  if (o ->> 'tenant_id') is null
     and (o - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') = (n - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') then
    return null;
  end if;

  insert into record_history (
    table_name, row_id, resident_id, record_day, op,
    rev_before, rev_after, old_row, new_row, changed_by_staff, tenant_id
  ) values (
    tg_table_name,
    (n ->> 'id')::bigint,
    (n ->> 'resident_id')::bigint,
    (n ->> day_col)::date,
    case when (o ->> 'deleted_at') is null and (n ->> 'deleted_at') is not null
         then 'delete' else 'update' end,
    (o ->> 'rev')::int,
    (n ->> 'rev')::int,
    o,
    n,
    (n ->> 'edited_by')::bigint,
    coalesce(n ->> 'tenant_id', o ->> 'tenant_id')::uuid
  );
  return null; -- after トリガなので戻り値は使われない
end;
$$;

commit;

select '変更の記録：施設の印を空から入れただけの更新を残さない' as what,
       case when pg_catalog.strpos(p.prosrc, '0069') > 0
             and p.prosecdef
             and not pg_catalog.has_function_privilege('anon', 'public.record_history_capture()', 'execute')
             and not pg_catalog.has_function_privilege('authenticated', 'public.record_history_capture()', 'execute')
            then 'ok' else 'NG' end as result
  from pg_catalog.pg_proc p where p.oid = 'public.record_history_capture()'::regprocedure;
