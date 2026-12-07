-- 0070: 変更の記録（record_history）から、2026-11-04 に施設の印（tenant_id）を空から入れただけの記録を消す（2026-12-07 代表者「推奨どおり」・データベースの容量を減らす）
--
-- なぜ: 施設の印の一括の入れ込みで、記録の中身が変わっていない更新の記録が 39,128 行できた（0069 の頭の説明）。
--   表 107MiB のうち約 50MiB がこの行で、データベースの無料の枠（500MB）の 71% まで来ていた。
-- 消す行（全部を満たす行だけ）:
--   ・op が update
--   ・前の行の施設の印が空で、新しい行の施設の印が入っている
--   ・施設の印・版・更新時刻・触った人のほかは、前と新しい行が同じ（0069 で残さなくした更新と同じ形）
--   ・記録の時刻が 2026-11-04 9:00〜2026-11-05 9:00（日本時間）
-- 守り: 消す前に数え、39,128 行でなければ何も消さずに止める（流す前に数えた値・違う時は数え直して決め直す）。0 行の時は何もしない（新しいデータベース・流し直し）。
-- 消さないもの: ほかの記録（中身が変わった更新・削除の記録）、業務の表の行（記録の元の行はそのまま残っている）。
-- 消した行は毎晩の控え（care-backend の db-backup・public スキーマ全部）の 2026-12-07 3:00 の回に入っている。
-- 戻す方法: supabase/rollback/0070_back.sql（控えから消した行だけを戻す手順）
-- この後に表を詰め直す（vacuum full。トランザクションの外で流すので、この移行には入れない）。
-- 冪等: 2回目は消す行が 0 行なので何もしない。
-- 旧クライアント×新サーバー: 画面は変更の記録を読むだけ。消した行は中身の無い記録で、画面に出る中身のある記録と、取り込みが職員の直した行を見分ける記録（アプリからの変更＝changed_by_uid あり）は1件も消さない。
-- do ブロック: 1回だけの片づけで、消す前の数の確かめと消す処理を1つにまとめるために使う（関数は作らない・残さない）。
--   do ブロックを使わない決まり（0024）の理由は SQL エディタの読み違いなので、この移行は SQL エディタで流さず、移行の道具で流す（本番には移行の道具で流し済み）。

begin;

do $do$
declare
  v_n bigint;
begin
  select pg_catalog.count(*) into v_n
    from public.record_history r
   where r.op = 'update'
     and (r.old_row ->> 'tenant_id') is null
     and (r.new_row ->> 'tenant_id') is not null
     and (r.old_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') = (r.new_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id')
     and r.changed_at >= timestamptz '2026-11-04 09:00:00+09'
     and r.changed_at <  timestamptz '2026-11-05 09:00:00+09';
  if v_n = 0 then
    return;  -- 消す行が無い（新しく作ったデータベース・流し直し）。何もしない
  end if;
  if v_n <> 39128 then
    raise exception using errcode = 'P0001',
      message = pg_catalog.format('0070: 消す行の数が %s 行で、流す前に数えた 39128 行と違うので止めた', v_n);
  end if;

  delete from public.record_history r
   where r.op = 'update'
     and (r.old_row ->> 'tenant_id') is null
     and (r.new_row ->> 'tenant_id') is not null
     and (r.old_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') = (r.new_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id')
     and r.changed_at >= timestamptz '2026-11-04 09:00:00+09'
     and r.changed_at <  timestamptz '2026-11-05 09:00:00+09';
end;
$do$;

commit;

select '変更の記録：施設の印を空から入れただけの記録を消した' as what,
       case when not exists (
              select 1 from public.record_history r
               where r.op = 'update'
                 and (r.old_row ->> 'tenant_id') is null
                 and (r.new_row ->> 'tenant_id') is not null
                 and (r.old_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id') = (r.new_row - 'rev' - 'updated_at' - 'edited_by' - 'tenant_id'))
            then 'ok' else 'NG' end as result;
