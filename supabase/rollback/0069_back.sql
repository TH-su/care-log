-- 0069 を戻す: 変更の記録のトリガ関数 record_history_capture を 0052 の本文に戻す（施設の印を空から入れただけの更新も記録する形）。
-- 表・権限・トリガの付け方は変えない。冪等。消した記録（0070）は戻さない（0070_back.sql を見る）。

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

select '変更の記録のトリガを 0052 の本文に戻した（0069 を戻した）' as what,
       case when pg_catalog.md5(p.prosrc) = '1a47ebe4dccb86f5762e694580253d52' then 'ok' else 'NG' end as result
  from pg_catalog.pg_proc p where p.oid = 'public.record_history_capture()'::regprocedure;
