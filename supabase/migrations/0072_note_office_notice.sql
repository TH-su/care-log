-- =====================================================================
-- 0072: 申し送りの行に「事務連絡」の印を足す（本人指示 2026-12-09）
--
-- 0001〜0071 を当てたあとに実行する。冪等（何度流しても同じ）。begin … commit で包む。**アプリの公開より先に当てる**
-- （新しい版は申し送りを読む時にこの列を選ぶので、列が無いと読み取りが失敗する）。
--
-- 1. notes に列を1つ足す（既存の行・データには触れない。足すだけ）。
--    office_notice … 「事務連絡」の印（既定 false）。事務所から長く知らせたい情報だけに付ける。印の付いた行は、
--                    印を外すまで（期限なし）「事務連絡」の窓に出る。保護の列は持たない（期限が無いため）。
--    印の付いた行だけの部分索引 notes_office_notice_idx（窓は印の付いた行だけを読む＝全件を読まない）。
-- 2. apply_note_edits（0071 の本文を引き継いで create or replace。同じ名前・引数・返り値）
--    変えたのは、書ける欄と見た行で比べる欄に office_notice を足したこと、印は true/false だけを受けること、
--    返す行に office_notice を足したことだけ。ほかの判定の決まりは 0071 のまま。
--    **0017・0027・0032・0039・0058・0071 を流し直したら、このファイルも流し直す**（同じ関数を create or replace するため）。
-- 3. notes_lock_guard（0071 の本文を引き継いで create or replace）: 事務連絡の印だけを変える更新も、時間のロックで止めない
--    （指示・決定事項の印・保護と同じ。前の日の行にも事務所の連絡の印を付け外しできる）。
--    timeline_chunk は変えない（タイムラインは事務連絡の印を出さない）。
--
-- 旧クライアント×新サーバー: 旧版は列を読まない・書かない（印は旧版では見えないだけで消えない）。
-- 新クライアント×旧サーバー（0071 まで）: 申し送りの読み取りが列の無さで失敗する＝この移行を先に当てる。
-- 戻す: supabase/rollback/0072_back.sql（関数を 0071 の本文に戻してから索引と列を外す。事務連絡の印は消える）
--
-- 実装上の約束（0071 と同じ）: security invoker（ロックのトリガだけ 0033 と同じ definer）・
-- search_path = public, pg_temp・動的 SQL なし。★ do $$ … $$ のブロックは使わない（関数本体の as $fn$ … $fn$ は使ってよい）。
-- 個人情報: このファイルに実在の氏名・記録本文を書かない（構造だけを定義する）。
-- =====================================================================

begin;
set local lock_timeout = '5s';

alter table public.notes add column if not exists office_notice boolean not null default false;
comment on column public.notes.office_notice is '「事務連絡」の印（0072）。印を外すまで（期限なし）事務連絡の窓に出る';

create index if not exists notes_office_notice_idx on public.notes (tenant_id, note_on desc, id desc)
  where office_notice and deleted_at is null;

create or replace function public.apply_note_edits(
  p_id     bigint,                  -- 申し送りの行 id（null＝関数があるかの確かめ）
  p_edits  jsonb,                   -- {欄: {value, base}}。base キー無し＝基準が分からない。deleted_at は seen も持てる
  p_editor bigint default null      -- edited_by（最後にこの行を書き換えた職員）
)
returns jsonb
language plpgsql
volatile
security invoker
-- pg_temp を明示的に末尾へ置き、一時テーブルによる名前の乗っ取りを防ぐ（0005・0011 と同じ）
set search_path = public, pg_temp
as $fn$
declare
  -- 書ける欄の許可リスト（並びは返り値の並び）
  c_fields constant text[] := array[
    'body', 'resident_id', 'importance', 'color', 'color_hex', 'after16', 'occurred_at', 'reporter_id', 'reporter_name',
    'role_tags', 'categories', 'decision', 'decision_keep', 'office_notice', 'shift', 'ongoing', 'ended_at', 'ended_by', 'deleted_at'
  ];
  -- 分類の7値（並びは書く時の並び。types.ts の NOTE_CATEGORIES と同じ。0032・0039 で「予定」を追加）
  c_categories constant text[] := array['体調', '食事', '薬', '支援調整', '消耗品', '家族', '予定'];
  -- 取り消しの seen で比べられる欄（deleted_at を除く全欄。知らない欄は比べない）
  c_seen_fields constant text[] := array[
    'body', 'resident_id', 'importance', 'color', 'color_hex', 'after16', 'occurred_at', 'reporter_id', 'reporter_name',
    'role_tags', 'categories', 'decision', 'decision_keep', 'office_notice', 'shift', 'ongoing', 'ended_at', 'ended_by'
  ];
  v_edits     jsonb := coalesce(p_edits, '{}'::jsonb);
  v_bad       text;
  v_row       notes%rowtype;
  v_found     boolean := false;  -- 行がある（取り消し済みを含む）
  v_live      boolean := false;  -- 生きている行（deleted_at is null）
  v_cur       jsonb;             -- 掴んだ行（判定用）
  f           text;
  g           text;
  e           jsonb;
  c_srv       text;
  c_mine      text;
  c_base      text;
  c_seen      text;
  v_seen      jsonb;
  v_seen_diff text[] := '{}';    -- 取り消しの seen と食い違った欄
  v_write     text[] := '{}';
  v_settled   text[] := '{}';
  v_conf      text[] := '{}';
  v_reason    jsonb := '{}'::jsonb;   -- 欄 → 'changed' | 'missing'
  v_conflicts jsonb := '[]'::jsonb;
  v_row_json  jsonb;
  v_status    text;
begin
  -- 関数が当たっているかの確認（アプリが申し送りの変更の前に呼ぶ）
  if p_id is null then
    return jsonb_build_object('version', 1, 'status', 'probe');
  end if;

  -- ---------- 引数の検査（エラー文は何が起きたか＋次にどうするか。個人情報は含めない） ----------
  if jsonb_typeof(v_edits) is distinct from 'object' then
    raise exception '保存する内容を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
      using errcode = '22023';
  end if;
  select k into v_bad from jsonb_object_keys(v_edits) as k where k <> all (c_fields) limit 1;
  if v_bad is not null then
    raise exception '保存できない欄です（%）。アプリを再読み込みしてからもう一度お試しください', v_bad
      using errcode = '22023';
  end if;
  foreach f in array c_fields loop
    continue when not (v_edits ? f);
    e := v_edits -> f;
    if jsonb_typeof(e) is distinct from 'object' or not (e ? 'value') then
      raise exception '欄の値を読み取れませんでした（%）。アプリを再読み込みしてからもう一度お試しください', f
        using errcode = '22023';
    end if;
    -- 職種タグは文字の配列だけを受ける（null・配列でない値は行の not null を壊す）
    if f = 'role_tags' and (
         jsonb_typeof(e -> 'value') is distinct from 'array'
         or exists (select 1 from jsonb_array_elements(e -> 'value') as t where jsonb_typeof(t) <> 'string')
       ) then
      raise exception '職種タグを読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
        using errcode = '22023';
    end if;
    -- 分類も文字の配列だけを受ける（6値以外は列の check notes_categories_check が 23514 で拒否する・0032）
    if f = 'categories' and (
         jsonb_typeof(e -> 'value') is distinct from 'array'
         or exists (select 1 from jsonb_array_elements(e -> 'value') as t where jsonb_typeof(t) <> 'string')
       ) then
      raise exception '分類を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
        using errcode = '22023';
    end if;
  end loop;
  -- 指示・決定事項の印と保護は true/false だけを受ける（0071・null は行の not null を壊す）
  if (v_edits ? 'decision' and jsonb_typeof(v_edits -> 'decision' -> 'value') is distinct from 'boolean')
     or (v_edits ? 'decision_keep' and jsonb_typeof(v_edits -> 'decision_keep' -> 'value') is distinct from 'boolean') then
    raise exception '指示・決定事項の印を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
      using errcode = '22023';
  end if;
  -- 事務連絡の印も true/false だけを受ける（0072・null は行の not null を壊す）
  if v_edits ? 'office_notice' and jsonb_typeof(v_edits -> 'office_notice' -> 'value') is distinct from 'boolean' then
    raise exception '事務連絡の印を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
      using errcode = '22023';
  end if;
  -- 本文を空にする編集は拒否（0001 の check (body <> '') と同じ。判定の前に止める＝何も書かない）
  if v_edits ? 'body' and coalesce(v_edits -> 'body' ->> 'value', '') = '' then
    raise exception '本文が空です。内容を入力してから保存してください'
      using errcode = '23514';
  end if;
  -- 取り消しは時刻（端末で押した時刻）を値に持つ
  if v_edits ? 'deleted_at' and nullif(v_edits -> 'deleted_at' ->> 'value', '') is null then
    raise exception '取り消しの指定を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
      using errcode = '22023';
  end if;
  -- 取り消しの「見た行」（seen）はオブジェクトだけを受ける（読めない照合で取り消さない＝何も書かない・F09）
  if v_edits ? 'deleted_at' and (v_edits -> 'deleted_at') ? 'seen'
     and jsonb_typeof(v_edits -> 'deleted_at' -> 'seen') is distinct from 'object' then
    raise exception '取り消しの指定を読み取れませんでした。アプリを再読み込みしてからもう一度お試しください'
      using errcode = '22023';
  end if;

  -- ---------- 行を掴む（取り消し済みも掴む＝「届いた後に取り消された」を見分ける） ----------
  select * into v_row from notes where id = p_id for update;
  v_found := found;
  v_live := v_found and v_row.deleted_at is null;
  if v_found then v_cur := to_jsonb(v_row); end if;

  -- ---------- 欄ごとの判定（列の型にそろえた文字列どうしで比べる） ----------
  foreach f in array c_fields loop
    continue when not (v_edits ? f);
    e := v_edits -> f;

    if f = 'deleted_at' then
      if not v_found then
        v_conf := v_conf || f;
        v_reason := v_reason || jsonb_build_object(f, 'missing');
        continue;
      elsif not v_live then
        v_settled := v_settled || f;                                   -- もう取り消されている
        continue;
      elsif not ((e ? 'base') and nullif(e ->> 'base', '') is not null
                 and v_row.body is not distinct from (e ->> 'base')) then
        v_conf := v_conf || f;                                         -- 見ていない本文は消さない
        v_reason := v_reason || jsonb_build_object(f, 'changed');
        continue;
      end if;
      -- 見た行（seen）がある時は、書かれた欄がすべていまの値のままか確かめる（F09。無い時は本文だけ＝従来どおり）
      if e ? 'seen' then
        v_seen := e -> 'seen';
        foreach g in array c_seen_fields loop
          continue when not (v_seen ? g);
          c_seen := case
            when jsonb_typeof(v_seen -> g) = 'null' then null
            when g in ('resident_id', 'reporter_id', 'ended_by') then (nullif(v_seen ->> g, '')::bigint)::text
            when g in ('after16', 'ongoing', 'decision', 'decision_keep', 'office_notice') then (nullif(v_seen ->> g, '')::boolean)::text
            when g = 'occurred_at' then (nullif(v_seen ->> g, '')::time)::text
            when g = 'ended_at' then (nullif(v_seen ->> g, '')::timestamptz)::text
            when g = 'role_tags' then (v_seen -> g)::text
            when g = 'categories' and jsonb_typeof(v_seen -> g) <> 'array' then (v_seen -> g)::text
            when g = 'categories' then (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)::text
                                                  from (select distinct t from jsonb_array_elements_text(v_seen -> g) as t) as s)
            else nullif(v_seen ->> g, '')
          end;
          c_srv := case
            when jsonb_typeof(v_cur -> g) = 'null' then null
            when g in ('resident_id', 'reporter_id', 'ended_by') then (nullif(v_cur ->> g, '')::bigint)::text
            when g in ('after16', 'ongoing', 'decision', 'decision_keep', 'office_notice') then (nullif(v_cur ->> g, '')::boolean)::text
            when g = 'occurred_at' then (nullif(v_cur ->> g, '')::time)::text
            when g = 'ended_at' then (nullif(v_cur ->> g, '')::timestamptz)::text
            when g = 'role_tags' then (v_cur -> g)::text
            when g = 'categories' and jsonb_typeof(v_cur -> g) <> 'array' then (v_cur -> g)::text
            when g = 'categories' then (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)::text
                                                  from (select distinct t from jsonb_array_elements_text(v_cur -> g) as t) as s)
            else nullif(v_cur ->> g, '')
          end;
          if c_srv is distinct from c_seen then
            v_seen_diff := v_seen_diff || g;
          end if;
        end loop;
      end if;
      if cardinality(v_seen_diff) > 0 then
        v_conf := v_conf || f;                                         -- 見た後に他の欄が直された → 消さない
        v_reason := v_reason || jsonb_build_object(f, 'changed');
      else
        v_write := v_write || f;                                       -- 見た本文（と見た行）のまま → 取り消す
      end if;
      continue;
    end if;

    c_mine := case
      when f in ('resident_id', 'reporter_id', 'ended_by') then (nullif(e ->> 'value', '')::bigint)::text
      when f in ('after16', 'ongoing', 'decision', 'decision_keep', 'office_notice') then (nullif(e ->> 'value', '')::boolean)::text
      when f = 'occurred_at' then (nullif(e ->> 'value', '')::time)::text
      when f = 'ended_at' then (nullif(e ->> 'value', '')::timestamptz)::text
      when f = 'role_tags' then (e -> 'value')::text
      when f = 'categories' and jsonb_typeof(e -> 'value') <> 'array' then (e -> 'value')::text
      when f = 'categories' then (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)::text
                                  from (select distinct t from jsonb_array_elements_text(e -> 'value') as t) as s)
      else nullif(e ->> 'value', '')
    end;
    c_base := case
      when not (e ? 'base') or jsonb_typeof(e -> 'base') = 'null' then null
      when f in ('resident_id', 'reporter_id', 'ended_by') then (nullif(e ->> 'base', '')::bigint)::text
      when f in ('after16', 'ongoing', 'decision', 'decision_keep', 'office_notice') then (nullif(e ->> 'base', '')::boolean)::text
      when f = 'occurred_at' then (nullif(e ->> 'base', '')::time)::text
      when f = 'ended_at' then (nullif(e ->> 'base', '')::timestamptz)::text
      when f = 'role_tags' then (e -> 'base')::text
      when f = 'categories' and jsonb_typeof(e -> 'base') <> 'array' then (e -> 'base')::text
      when f = 'categories' then (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)::text
                                  from (select distinct t from jsonb_array_elements_text(e -> 'base') as t) as s)
      else nullif(e ->> 'base', '')
    end;
    c_srv := case
      when v_cur is null or jsonb_typeof(v_cur -> f) = 'null' then null
      when f in ('resident_id', 'reporter_id', 'ended_by') then (nullif(v_cur ->> f, '')::bigint)::text
      when f in ('after16', 'ongoing', 'decision', 'decision_keep', 'office_notice') then (nullif(v_cur ->> f, '')::boolean)::text
      when f = 'occurred_at' then (nullif(v_cur ->> f, '')::time)::text
      when f = 'ended_at' then (nullif(v_cur ->> f, '')::timestamptz)::text
      when f = 'role_tags' then (v_cur -> f)::text
      when f = 'categories' and jsonb_typeof(v_cur -> f) <> 'array' then (v_cur -> f)::text
      when f = 'categories' then (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)::text
                                  from (select distinct t from jsonb_array_elements_text(v_cur -> f) as t) as s)
      else nullif(v_cur ->> f, '')
    end;

    if not v_found then
      v_conf := v_conf || f;
      v_reason := v_reason || jsonb_build_object(f, 'missing');
    elsif not v_live then
      -- 届いた後に取り消された行: 同じ値なら届いている（書かない）、違えば取り消された行への編集
      if c_srv is not distinct from c_mine then
        v_settled := v_settled || f;
      else
        v_conf := v_conf || f;
        v_reason := v_reason || jsonb_build_object(f, 'missing');
      end if;
    elsif c_srv is not distinct from c_mine then
      v_settled := v_settled || f;                                     -- ① もう載っている
    elsif (e ? 'base' and c_srv is not distinct from c_base) or (not (e ? 'base') and c_srv is null) then
      v_write := v_write || f;                                         -- ② 基準のまま（基準不明は空の時だけ）
    else
      v_conf := v_conf || f;                                           -- ③ 他の端末が変えた
      v_reason := v_reason || jsonb_build_object(f, 'changed');
    end if;
  end loop;

  -- ---------- 継続の終了の組（F08）: 両方が送られ、片方が競合なら相方も書かず・「載っている」ともせずに競合へ ----------
  -- （誰も操作していない「終了時刻と終了者」の組を作らない。組の判定は settled の判定より優先する＝0011 の血圧と同じ）
  if v_edits ? 'ended_at' and v_edits ? 'ended_by' then
    if 'ended_at' = any (v_conf) and not ('ended_by' = any (v_conf)) then
      v_write := array_remove(v_write, 'ended_by');
      v_settled := array_remove(v_settled, 'ended_by');
      v_conf := v_conf || 'ended_by'::text;
      v_reason := v_reason || jsonb_build_object('ended_by', v_reason ->> 'ended_at');
    elsif 'ended_by' = any (v_conf) and not ('ended_at' = any (v_conf)) then
      v_write := array_remove(v_write, 'ended_at');
      v_settled := array_remove(v_settled, 'ended_at');
      v_conf := v_conf || 'ended_at'::text;
      v_reason := v_reason || jsonb_build_object('ended_at', v_reason ->> 'ended_by');
    end if;
  end if;
  -- ---------- 記入者の組（0058）: 職員と一覧に無い名前が両方送られ、片方が競合なら相方も書かずに競合へ ----------
  -- （他の端末が選んだ職員と、この端末が書いた名前が両方残る行を作らない。継続の終了の組と同じ作り）
  if v_edits ? 'reporter_id' and v_edits ? 'reporter_name' then
    if 'reporter_id' = any (v_conf) and not ('reporter_name' = any (v_conf)) then
      v_write := array_remove(v_write, 'reporter_name');
      v_settled := array_remove(v_settled, 'reporter_name');
      v_conf := v_conf || 'reporter_name'::text;
      v_reason := v_reason || jsonb_build_object('reporter_name', v_reason ->> 'reporter_id');
    elsif 'reporter_name' = any (v_conf) and not ('reporter_id' = any (v_conf)) then
      v_write := array_remove(v_write, 'reporter_id');
      v_settled := array_remove(v_settled, 'reporter_id');
      v_conf := v_conf || 'reporter_id'::text;
      v_reason := v_reason || jsonb_build_object('reporter_id', v_reason ->> 'reporter_name');
    end if;
  end if;

  -- ---------- 行の色の組（0071）: 5色と自由な色が両方送られ、片方が競合なら相方も書かずに競合へ ----------
  -- （他の端末が選んだ色と、この端末が選んだ色が両方残り、相手の色を選び直しても見た目が変わらない行を作らない）
  if v_edits ? 'color' and v_edits ? 'color_hex' then
    if 'color' = any (v_conf) and not ('color_hex' = any (v_conf)) then
      v_write := array_remove(v_write, 'color_hex');
      v_settled := array_remove(v_settled, 'color_hex');
      v_conf := v_conf || 'color_hex'::text;
      v_reason := v_reason || jsonb_build_object('color_hex', v_reason ->> 'color');
    elsif 'color_hex' = any (v_conf) and not ('color' = any (v_conf)) then
      v_write := array_remove(v_write, 'color');
      v_settled := array_remove(v_settled, 'color');
      v_conf := v_conf || 'color'::text;
      v_reason := v_reason || jsonb_build_object('color', v_reason ->> 'color_hex');
    end if;
  end if;

  -- ---------- 書く（1欄でも書く時だけ） ----------
  if v_live and cardinality(v_write) > 0 then
    update notes set
      body        = case when 'body'        = any (v_write) then v_edits -> 'body' ->> 'value' else body end,
      resident_id = case when 'resident_id' = any (v_write) then nullif(v_edits -> 'resident_id' ->> 'value', '')::bigint else resident_id end,
      importance  = case when 'importance'  = any (v_write) then v_edits -> 'importance' ->> 'value' else importance end,
      color       = case when 'color'       = any (v_write) then nullif(v_edits -> 'color' ->> 'value', '') else color end,
      -- 自由に選んだ色（0071・#rrggbb の小文字。形は列の check notes_color_hex_check が拒否する）
      color_hex   = case when 'color_hex'   = any (v_write) then lower(nullif(v_edits -> 'color_hex' ->> 'value', '')) else color_hex end,
      decision    = case when 'decision'    = any (v_write) then (v_edits -> 'decision' ->> 'value')::boolean else decision end,
      decision_keep = case when 'decision_keep' = any (v_write) then (v_edits -> 'decision_keep' ->> 'value')::boolean else decision_keep end,
      office_notice = case when 'office_notice' = any (v_write) then (v_edits -> 'office_notice' ->> 'value')::boolean else office_notice end,
      after16     = case when 'after16'     = any (v_write) then (v_edits -> 'after16' ->> 'value')::boolean else after16 end,
      occurred_at = case when 'occurred_at' = any (v_write) then nullif(v_edits -> 'occurred_at' ->> 'value', '')::time else occurred_at end,
      reporter_id = case when 'reporter_id' = any (v_write) then nullif(v_edits -> 'reporter_id' ->> 'value', '')::bigint else reporter_id end,
      -- 一覧に無い記入者の名前（0058）。書いた後の行に職員がいる時はいつも空にする（職員と名前が両方残る行を作らない）
      reporter_name = case when (case when 'reporter_id' = any (v_write) then nullif(v_edits -> 'reporter_id' ->> 'value', '')::bigint
                                      else reporter_id end) is not null then null
                           when 'reporter_name' = any (v_write) then nullif(btrim(v_edits -> 'reporter_name' ->> 'value'), '')
                           else reporter_name end,
      role_tags   = case when 'role_tags'   = any (v_write)
                         then array(select jsonb_array_elements_text(v_edits -> 'role_tags' -> 'value'))
                         else role_tags end,
      -- 分類は重複を除き、6値の並び（c_categories）にそろえて書く（6値以外は check が拒否する）
      categories  = case when 'categories'  = any (v_write)
                         then array(select x
                                      from (select distinct jsonb_array_elements_text(v_edits -> 'categories' -> 'value') as x) as s
                                     order by array_position(c_categories, x), x)
                         else categories end,
      shift       = case when 'shift'       = any (v_write) then v_edits -> 'shift' ->> 'value' else shift end,
      ongoing     = case when 'ongoing'     = any (v_write) then (v_edits -> 'ongoing' ->> 'value')::boolean else ongoing end,
      ended_at    = case when 'ended_at'    = any (v_write) then nullif(v_edits -> 'ended_at' ->> 'value', '')::timestamptz else ended_at end,
      ended_by    = case when 'ended_by'    = any (v_write) then nullif(v_edits -> 'ended_by' ->> 'value', '')::bigint else ended_by end,
      deleted_at  = case when 'deleted_at'  = any (v_write) then (v_edits -> 'deleted_at' ->> 'value')::timestamptz else deleted_at end,
      edited_by   = p_editor
    where id = v_row.id
    returning * into v_row;
  end if;

  -- ---------- 返り値 ----------
  foreach f in array c_fields loop
    continue when not (f = any (v_conf));
    e := v_edits -> f;
    v_conflicts := v_conflicts || jsonb_build_array(
      jsonb_build_object(
        'field', f,
        -- 取り消しの競合は「いまの本文」を返す（見た本文と食い違った中身を画面が出せるように）
        'server', case when not v_found then 'null'::jsonb
                       when f = 'deleted_at' then coalesce(v_cur -> 'body', 'null'::jsonb)
                       else coalesce(v_cur -> f, 'null'::jsonb) end,
        'base', coalesce(e -> 'base', 'null'::jsonb),
        'mine', coalesce(e -> 'value', 'null'::jsonb),
        'reason', v_reason ->> f
      )
      -- 取り消しが「見た行」と食い違って止まった時だけ、食い違った欄の名前を添える（F09。旧版は読まない）
      || case when f = 'deleted_at' and cardinality(v_seen_diff) > 0
              then jsonb_build_object('fields', to_jsonb(v_seen_diff)) else '{}'::jsonb end
    );
  end loop;

  if v_found and v_row.deleted_at is null then
    v_row_json := jsonb_build_object(
      'id', v_row.id, 'note_on', v_row.note_on, 'shift', v_row.shift, 'facility', v_row.facility,
      'category', v_row.category, 'resident_id', v_row.resident_id, 'role_tags', to_jsonb(v_row.role_tags),
      'categories', to_jsonb(v_row.categories),
      'importance', v_row.importance, 'body', v_row.body, 'occurred_at', v_row.occurred_at,
      'ongoing', v_row.ongoing, 'ended_at', v_row.ended_at, 'ended_by', v_row.ended_by,
      'reporter_id', v_row.reporter_id, 'reporter_name', v_row.reporter_name, 'color', v_row.color, 'after16', v_row.after16, 'rev', v_row.rev,
      'color_hex', v_row.color_hex, 'decision', v_row.decision, 'decision_keep', v_row.decision_keep,
      'office_notice', v_row.office_notice
    );
  end if;

  v_status := case
    when cardinality(v_write) > 0 and cardinality(v_conf) > 0 then 'partial'
    when cardinality(v_write) > 0 then 'applied'
    when cardinality(v_conf) > 0 then 'conflict'
    else 'noop'
  end;

  return jsonb_build_object(
    'version', 1,
    'status', v_status,
    'row', v_row_json,
    'applied', to_jsonb(v_write),
    'settled', to_jsonb(v_settled),
    'conflicts', v_conflicts
  );
end;
$fn$;

comment on function public.apply_note_edits(bigint, jsonb, bigint) is
  '[0072: 事務連絡の印 office_notice を書ける][0071: 自由な色 color_hex・指示・決定事項の印 decision と保護 decision_keep を書ける][0058: 一覧に無い記入者の名前 reporter_name を書ける] 申し送りの欄ごとの compare-and-set（行ロックの下で判定と書き込み。取り消しは見た本文と、seen があれば見た行と一致する時だけ。継続の終了は組）。security invoker・authenticated 限定。0027 で改訂・0032 で分類（categories）を追加・0039 で分類に「予定」を追加。';

-- 実行権限（0017 と同じ。create or replace は権限を保つが、単独で流しても同じ状態になるよう明示する）
revoke all     on function public.apply_note_edits(bigint, jsonb, bigint) from public;
revoke execute on function public.apply_note_edits(bigint, jsonb, bigint) from anon;
grant  execute on function public.apply_note_edits(bigint, jsonb, bigint) to   authenticated;

create or replace function public.notes_lock_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  c_grace constant interval := interval '30 minutes';  -- サーバーだけの猶予（圏外で書いて後から届く分）
  -- 継続の終了だけの更新かを比べる時に外す列（上の注記）
  c_skip  constant text[] := array['ended_at', 'ended_by', 'edited_by', 'updated_at', 'rev', 'decision', 'decision_keep', 'office_notice'];
  v_role  text;
  v_now   timestamptz;
  v_day   date;
  v_shift text;
  v_late  boolean;
begin
  -- 役割（care-backend の private.my_role()。無い DB では分からない＝止めない）
  if to_regprocedure('private.my_role()') is null then
    return new;
  end if;
  execute 'select private.my_role()' into v_role;
  if v_role is distinct from 'field' then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- 継続の終了（ended_at・ended_by）だけが変わる更新は止めない
    if (to_jsonb(new) - c_skip) = (to_jsonb(old) - c_skip) then
      return new;
    end if;
  end if;

  v_now := private.note_lock_now();
  if tg_op = 'UPDATE' and private.note_lock_blocked(old.note_on, old.shift, old.after16, v_now, c_grace) then
    v_day := old.note_on; v_shift := old.shift; v_late := old.after16;
  elsif private.note_lock_blocked(new.note_on, new.shift, new.after16, v_now, c_grace) then
    v_day := new.note_on; v_shift := new.shift; v_late := new.after16;
  else
    return new;
  end if;

  raise exception 'note_locked: % の%の欄はロック中のため書き込めません（事務所で解除できます）',
      to_char(v_day, 'YYYY-MM-DD'),
      case when v_shift = 'night' then '夜勤'
           when v_shift = 'daycare' then 'デイ'
           when coalesce(v_late, false) then '16時以降'
           else '日勤' end
    using errcode = 'P0001',
          hint = '事務所（office・admin）のログインで解除してから保存してください';
end;
$fn$;

comment on function public.notes_lock_guard() is
  '申し送りの時間によるロック（現場のログインだけ。日勤 17:00／デイ 19:00（0063）／16時以降 24:00／夜勤 翌8:00＋猶予30分・日本時間。継続の終了だけの更新と、指示・決定事項の印・保護と事務連絡の印だけの更新は止めない）。止めた時は P0001・note_locked: …。0033・0063・0071・0072。';

-- 計算だけの関数は API から呼ばせない（トリガは所有者の権限で呼ぶ）
revoke all on function public.notes_lock_guard() from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- 確かめ（全部 ok なら完了）
select '申し送りに事務連絡の印の列と索引がある' as what,
       case when exists (select 1 from pg_catalog.pg_attribute
                   where attrelid = 'public.notes'::regclass and attname = 'office_notice' and not attisdropped)
             and exists (select 1 from pg_catalog.pg_class where relname = 'notes_office_notice_idx')
            then 'ok' else 'NG' end as result
union all
select '申し送りを直す関数が事務連絡の印を書ける', case when (select prosrc from pg_catalog.pg_proc where oid = 'public.apply_note_edits(bigint, jsonb, bigint)'::regprocedure)
                                       like '%office_notice = case when ''office_notice'' = any (v_write)%' then 'ok' else 'NG' end
union all
select 'ロックが事務連絡の印だけの更新を止めない', case when (select prosrc from pg_catalog.pg_proc where oid = 'public.notes_lock_guard()'::regprocedure)
                                       like '%''decision'', ''decision_keep'', ''office_notice''%' then 'ok' else 'NG' end
union all
select '権限は今までどおり（ログインした人だけが呼べる）',
       case when has_function_privilege('authenticated', 'public.apply_note_edits(bigint, jsonb, bigint)', 'execute')
             and not has_function_privilege('anon', 'public.apply_note_edits(bigint, jsonb, bigint)', 'execute')
             and not has_function_privilege('authenticated', 'public.notes_lock_guard()', 'execute')
            then 'ok' else 'NG' end;
