-- 0070 を戻す: 消した変更の記録（施設の印を空から入れただけの 39,128 行）を、毎晩の控えから戻す。
-- 控え: care-backend の「毎晩のバックアップ」の 2026-12-07 3:00（日本時間）の回（Mac に30日・GitHub に10日残る。
--   それより後の回には消した行が入っていない）。戻す時は、その回の db.dump を復号してから下の手順で流す。
--
-- 手順（Mac のターミナルで・接続先は本番の管理者（postgres）の接続。毎晩の控えの読むだけの役 backup_reader では表を作れず手順2で止まる）:
--   1. 控えから record_history の中身だけを、別の名前の表へ入れる
--        pg_restore --data-only --table=record_history --file=rh.sql db.dump
--        rh.sql の「COPY public.record_history」を「COPY private.rh_0070_restore」に置き換える
--   2. 下の SQL の「入れ物を作る」を流し、rh.sql を psql で流す
--   3. 下の SQL の「戻す」を流す（同じ id がもう無い行だけを足す・冪等）
--   4. 入れ物を消す（drop table private.rh_0070_restore）

-- 入れ物を作る
create table if not exists private.rh_0070_restore (like public.record_history including defaults);
revoke all on private.rh_0070_restore from public, anon, authenticated;

-- 戻す（入れ物を作って中身を入れた後に流す）
begin;
alter table public.record_history disable trigger carelog_fill_tenant;
insert into public.record_history overriding system value  -- id は自動で振る列なので、元の id のまま戻す
select x.* from private.rh_0070_restore x
 where x.op = 'update'
   and (x.old_row ->> 'tenant_id') is null
   and (x.new_row ->> 'tenant_id') is not null
   and (x.old_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') = (x.new_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id')
   and x.changed_at >= timestamptz '2026-11-04 09:00:00+09'
   and x.changed_at <  timestamptz '2026-11-05 09:00:00+09'
   and not exists (select 1 from public.record_history r where r.id = x.id);
alter table public.record_history enable trigger carelog_fill_tenant;
commit;

select '消した変更の記録を控えから戻した（0070 を戻した）' as what,
       case when (select pg_catalog.count(*) from public.record_history r
                   where r.changed_at >= timestamptz '2026-11-04 09:00:00+09'
                     and r.changed_at <  timestamptz '2026-11-05 09:00:00+09'
                     and (r.old_row ->> 'tenant_id') is null) >= 39128
            then 'ok' else 'NG' end as result;
