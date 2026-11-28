照合完了。監査指摘9の根拠（events の facility・kind 列）と移行API構造を実物で確認しました（実在パスは `~/Repos/gas-sync/moushiokuri-viewer/コード.js`。元設計が引いた `gas/moushiokuri-api.gs` は存在せず、本改訂版では実在パスへ差し替えます）。

---

# care-log DB・検索・バックエンド設計 改訂版（Subagent 1・監査反映）

## 結論（確信度: 高）

監査指摘13件を **12件受諾・1件部分受諾**（#10: UI動線はSubagent 2管轄、DB側責務のみ本設計に反映）。骨格（Supabase 新規プロジェクト・日付チャンク取得・pg_trgm 基線・rev トリガ楽観ロック）は維持しつつ、**①夜間 pg_dump バックアップ（§9新設）②操作職員ピッカーによる既読主体の確定（§4）③upsert 全廃＝insert/update 明示分岐（§5）④切替日Dまでの入力封鎖と importer skip 規則（§7）⑤RPC `timeline_chunk` による1往復取得（§2）**を構造に組み込んだ。テーブルは計12（業務9＋設定1＋運用2。0003 で attendance を追加）。

## 1. テーブル設計（DDLスケッチ）

方針は元設計どおり: 冪等DDL（0008/0009 の流儀。根拠: `（別プロジェクト）/supabase/migrations/0008_restrict_read_to_authenticated.sql`・`0009_app_settings.sql`）、**delete ポリシー不作成＝物理削除構造的不可**、soft delete のみ。

```sql
-- 利用者スナップショット（正本= GAS master.gs getRoster。読み取り専用の写し）
residents ( id bigint identity PK,
  source_id text unique not null, name text not null, kana text, room text,
  gender text, care_level text,
  active boolean not null default true,
  needs_review boolean not null default false,   -- id一致・氏名大幅不一致の保留印
  note_alias text,                               -- 申し送りでの表示名（0007・同姓の取り違え防止）
  synced_at timestamptz not null default now() )

-- 職員スナップショット（正本=統合GAS クラウドキー staff。name 実質キー）
staff ( id bigint identity PK, name text unique not null,
  active boolean not null default true,
  manual boolean not null default false,   -- 手で登録した職員の印（0006）。true はマスタ同期の退職判定から除外
  synced_at timestamptz default now() )
-- 氏名変更=新行・旧行 inactive（過去記録の表示が遡って変わらない）
-- 将来の個別アカウント移行用に auth_uid uuid null を最初から定義（列だけ。運用は§4）
-- manual=true: シフト連携GASの名簿に載らない事務職員など、人が手で登録した職員。
--   次のマスタ同期で「名簿に居ない在籍者」として退職扱いにしない（0006・実データで2名770件の記入者が判明）

-- バイタル（1行=1測定）
vitals ( id bigint identity PK,
  resident_id bigint not null references residents(id),
  measured_on date not null,          -- 業務日付（JST・クライアント明示指定）
  kind text not null check (kind in ('routine','recheck','observation','symptom')),  -- symptom=他症状者（0003追加）
  measured_at time,
  temp numeric(3,1) check (temp between 30 and 45),
  sys_bp smallint check (sys_bp between 40 and 300),
  dia_bp smallint check (dia_bp between 20 and 200),
  pulse smallint check (pulse between 20 and 250),
  spo2 smallint check (spo2 between 50 and 100),
  note text, symptom text,             -- symptom=他症状者ブロックの症状欄（0003）
  raw_flags jsonb,                     -- 数値化不能原文の保持（0にしない）
  import_key text unique,              -- 蓄積スプシ由来の冪等キー（ネイティブ入力=null）
  client_key text,                     -- 端末生成の冪等キー（unique索引uq_vitals_client_key・0004。kind='routine' には付けない＝§5）
  import_tombstoned_at timestamptz,    -- 取込が付けた墓標の印（0008。職員の削除と区別し、移行元に戻れば復活）
  recorded_by bigint references staff(id), rev int not null default 1,
  created_at/updated_at timestamptz, deleted_at timestamptz, deleted_by bigint )
-- 部分unique: (resident_id, measured_on) where kind='routine' and deleted_at is null
--   ※DB側防波堤としてのみ。アプリは upsert を使わない（§5・監査#3）

-- 食事（1行=1食。水分は別表）
meals ( id bigint identity PK, resident_id bigint not null references residents(id),
  meal_on date not null,
  meal_slot text not null check (meal_slot in ('breakfast','lunch','dinner','snack')),
  main_amount smallint check (main_amount between 0 and 10),
  side_amount smallint check (side_amount between 0 and 10),
  status text check (status in ('eaten','out','hospital','refused')),
  note text, raw_flags jsonb, import_key text unique,
  import_tombstoned_at timestamptz,    -- 取込が付けた墓標の印（0008。notes/vitals と同義）
  recorded_by/rev/監査列/soft delete列 同上 )
-- 部分unique: (resident_id, meal_on, meal_slot) where deleted_at is null（同上・防波堤のみ）
-- client_key は持たない: (resident_id, meal_on, meal_slot) の自然キーで二重登録を防げるため（0001の判断のまま）

-- 水分（1行=1回。日合計はクエリ算出）
fluid_intake ( id bigint identity PK, resident_id bigint not null references residents(id),
  taken_on date not null, taken_at time, amount_ml int check (amount_ml between 0 and 2000),
  kind text,
  client_key text,                     -- 端末生成の冪等キー（unique索引uq_fluid_client_key・0001）
  recorded_by/rev/監査列/soft delete列 同上 )

-- 申し送り（1行=1件）
notes ( id bigint identity PK,
  note_on date not null,
  shift text not null check (shift in ('day','daycare','night')),
  facility text,                       -- ★監査#9: 移行元 events.facility の受け皿
  category text,                       -- ★監査#9: 移行元 events.kind（種別）の受け皿
  color text check (color is null or color in ('pink','yellow','blue','green','orange')),  -- 行の色（0003）
  after16 boolean not null default false,   -- 日勤の「↓16時以降の記録」区切りより後の行（0003）
  resident_id bigint references residents(id),   -- null=全体連絡
  role_tags text[] not null default '{}',
  importance text not null default 'normal' check (importance in ('normal','important','critical')),
  body text not null check (body <> ''),
  occurred_at time,
  ongoing boolean not null default false, ended_at timestamptz, ended_by bigint,
  import_key text unique,              -- events.key 格納（冪等）
  client_key text,                     -- 端末生成の冪等キー（unique索引uq_notes_client_key・0001）
  import_tombstoned_at timestamptz,    -- 取込が付けた墓標の印（0008。職員の削除と区別し、移行元に戻れば復活）
  reporter_id bigint references staff(id),   -- 移行分の夜勤は null 許容
  rev/監査列/soft delete列 同上 )

-- 既読（1行=1職員×1申し送り）
note_reads ( note_id bigint references notes(id), staff_id bigint references staff(id),
  read_at timestamptz not null default now(), PK (note_id, staff_id) )

-- 外出・外泊
outings ( id bigint identity PK, resident_id bigint not null references residents(id),
  kind text not null check (kind in ('outing','overnight')),
  start_on date not null, start_at time, end_on date, end_at time,  -- 帰着未定=null
  companion text, note text,
  client_key text,                     -- 端末生成の冪等キー（unique索引uq_outings_client_key・0001）
  recorded_by/rev/監査列/soft delete列 同上 )

-- 出勤者・施設長（1行=1日×1職員。0003で追加。現行スプシ上部の出勤者欄の写し）
attendance ( day date not null, staff_id bigint not null references staff(id),
  role text not null default 'staff' check (role in ('manager','staff')),
  sort int not null default 0,          -- 現行スプシの左からの並び
  created_at timestamptz not null default now(),
  PK (day, staff_id) )
-- rev・deleted_at を持たない＝「その日の記録」として再登録で上書きする後勝ち設計（0003のコメントより）。
--   取り消しは delete でなく再登録で表現する。誤登録の削除だけは service_role（管理者）に限り、
--   authenticated には delete ポリシーを作らない（他表と同じ「物理削除の構造的不可」の考え方）。
-- realtime publication にも追加（notes/vitals/meals/fluid_intake/outings/note_reads と合わせて計7表）

-- デイの入浴記録（1行=1人×1業務日。0012・2026-09-26 追加）
bath_records ( id bigint identity PK, resident_id bigint not null references residents(id),
  bath_on date not null,                         -- 業務日付（JST）
  result text not null check (result in ('full','shower','partial','cancel','visit')),  -- 全身浴/シャワー浴/部分浴・清拭/中止/訪問介護で入浴（visit は 0016）
  cancel_reason text check (null または 'condition','refusal','facility','other'),  -- 体調不良/本人の拒否/事業所の都合/その他
  --   check: result <> 'cancel' or cancel_reason is not null（中止は理由必須）は 0018 で外した（2026-10-01・画面は「入浴した／入浴していない」だけで理由を選ばない）。
  --   以前の記録の理由「その他」の備考必須はアプリ側
  note text, recorded_by bigint references staff(id), rev int default 1,
  created_at/updated_at, deleted_at, deleted_by, edited_by bigint references staff(id),
  client_key text unique )                       -- 全体unique（削除済みもキーを押さえる）
-- 部分unique: (resident_id, bath_on) where deleted_at is null（1人1日1件）
-- 索引: (bath_on desc, id desc) / (resident_id, bath_on desc)（いずれも where deleted_at is null）
-- トリガ: set_updated_at_rev（rev+1）／record_history_capture('bath_on')（変更の記録）。RLS は他の業務表と同じ・delete ポリシーなし
--   ＋ restrictive の member_only（using/with check private.is_member()。care-backend 0001_foundation と同じ形）
-- 予定は週間計画の写し（public.kv_entries・key='care_schedule_v2'）を RPC daycare_bath_plan(p_date) で読む
--   （security invoker・search_path=''・authenticated のみ。返すのは source_id・開始・終了・入院中・写しの更新時刻だけ。
--    曜日は dayOfWeek 0=月…6=日 と extract(isodow from p_date)-1 を突き合わせる）

-- 服薬の時間帯（1行=1人。0013・2026-09-26 追加）。薬の名前は持たない（処方の正本は入居者マスタ）
med_slots ( id bigint identity PK, resident_id bigint not null references residents(id),
  slots text[] not null default '{}' check (slots <@ array['morning','noon','evening','bedtime'] and null の要素なし),
  note text, rev int default 1, created_at/updated_at, deleted_at, deleted_by, edited_by bigint references staff(id),
  client_key text unique )
-- 部分unique: (resident_id) where deleted_at is null（1人1件）
-- トリガ: set_updated_at_rev／record_history_capture('updated_at')（業務日付の列が無いので「変更した日」を record_day に入れる。
--   jsonb の時刻はセッションの時刻帯＝Supabase は UTC なので、日本時間 0〜9 時の変更は前日の日付になる）
-- RLS は bath_records と同じ（3本＋restrictive の member_only・delete ポリシーなし）

-- 与薬の記録（1行=1人×1業務日×1時間帯。頓服 prn は何件でも。0013・2026-09-26 追加）
med_admin ( id bigint identity PK, resident_id bigint not null references residents(id),
  admin_on date not null,                        -- 業務日付（JST）
  slot text not null check (slot in ('morning','noon','evening','bedtime','prn')),
  status text not null check (status in ('taken','partial','refused','absent','stopped','dropped','wrong')),
  given_at timestamptz, prn_drug text, prn_reason text, prn_effect text,
  --   check: slot <> 'prn' or (status='taken' and given_at・prn_drug・prn_reason がある（空白だけ不可）)
  note text, recorded_by bigint references staff(id), rev int default 1,
  created_at/updated_at, deleted_at, deleted_by, edited_by, client_key text unique )
-- 部分unique: (resident_id, admin_on, slot) where deleted_at is null and slot <> 'prn'
-- 索引: (admin_on desc, id desc) / (resident_id, admin_on desc)（いずれも where deleted_at is null）
-- トリガ: set_updated_at_rev／record_history_capture('admin_on')。RLS は bath_records と同じ
-- Realtime: 2表とも publication に add table（既存の購読とは別チャンネル subscribeMedChanges）

-- 自動チェック（0015・2026-09-27 代表指示）
--   bath_records.auto / med_admin.auto boolean not null default false（自動で入った記録の印。職員が直すと false・記入者つき）
--   private.care_auto_med(p_slot)（朝・昼・夕のみ）／private.care_auto_bath() を pg_cron が呼ぶ（UTC 23:50・4:00・9:20／3:30＝JST 8:50・13:00・18:20／12:30）
--   client_key は 'auto:med:<日付>:<時間帯>:<resident_id>' / 'auto:bath:<日付>:<resident_id>'。on conflict do nothing
--   0016: 眠前も自動（UTC 12:00＝JST 21:00・cron care_auto_med_bedtime）。デイの休業日（app_settings の daycare_closed_dates・
--   'YYYY-MM-DD' か毎年の 'MM-DD' のカンマ区切り・初期値 '12-31,01-01,01-02,01-03'）は、予定者を result='visit'（訪問介護で入浴）で入れる

-- 事故・ヒヤリハット（1行=1件。0014・2026-09-26 追加）。様式は熊本市の事故報告書（事業者→熊本市）
incidents ( id bigint identity PK, kind text not null check (kind in ('accident','nearmiss')),
  resident_id bigint references residents(id),   -- ヒヤリハットは null 可（check: kind <> 'accident' or resident_id is not null）
  occurred_on date not null,                     -- 発生日（JST）
  occurred_at timestamptz not null,
  office text check (null or facility/visit/daycare), place text check (null or 10個のキー), place_other text,
  types text[] not null check (1つ以上・8個のキーだけ・null の要素なし),
  severity text check (null or treated/hospitalized/death/other), status text not null default 'open' check (open/closed),
  closed_at timestamptz,                         -- 完了にした日時（check: (status='closed') = (closed_at is not null)。対応中に戻したら null）
  report_stage text check (null or first/nth/final), report_no int check (null or 1〜99), submitted_on date,
  city_report_needed boolean not null default false, city_reported_on date,
  reporter_id / confirmer_id bigint references staff(id), confirmed_at timestamptz,
  detail jsonb not null default '{}' check (jsonb_typeof = 'object'),   -- 様式の残りの欄（キーは types.ts の IncidentDetail）
  rev, created_at/updated_at, deleted_at, deleted_by, edited_by, client_key text unique )
-- 索引: (occurred_on desc, id desc) / (resident_id, occurred_on desc)（いずれも where deleted_at is null）
-- トリガ: incidents_subject_snapshot（before insert/update。detail.subject_name が空なら名簿から写す／更新で対象者が同じなら前の写しを残す）・
--   set_updated_at_rev・record_history_capture('occurred_on')。RLS は bath_records と同じ（3本＋restrictive の member_only・delete ポリシーなし）
-- Realtime: publication に add table（既存の購読とは別チャンネル subscribeIncidentChanges）

-- app_settings … 0009 流用。★追加キー: 'native_input_enabled'（切替日Dの機能フラグ・監査#4）
--   ★2026-09-26 追加: 'input_enabled_bath' / 'input_enabled_med' / 'input_enabled_incident'（種類ごとの入力解禁。初期値 'false'）
--   ★2026-09-26 追加（0014）: 事故報告書に刷る事業所の情報 'corp_name' / 'office_name_facility' / 'office_name_visit' / 'office_name_daycare' /
--     'office_no_facility' / 'office_no_visit' / 'office_no_daycare' / 'office_address'（初期値 ''。値はチーフが本番で入れる。空は印刷で空欄）
-- import_days ( source, day, imported_at, src_rows, inserted, updated, skipped,
--   native_skip, unmatched, PK(source,day) )   ★列拡張（監査#4/#9）
-- master_sync_log ( id, synced_at, source, before_count, after_count, added, deactivated, renamed )
```

**索引一覧**（原則 `where deleted_at is null` 部分索引。note_reads・client_key系unique・下記の例外を除く）:
- 各業務表: `(note_on desc, id desc)` / `(measured_on desc, id desc)` / `(meal_on desc, id desc)` / `(taken_on desc, id desc)` / outings `(start_on desc, id desc)` — タイムライン用
- 各業務表: `(resident_id, 日付列 desc)` — 個人カルテ用。**notes にも `(resident_id, note_on desc)` を追加**（監査#12受諾。関連申し送り・記入者絞込の全域スキャン防止）
- notes: `gin (body gin_trgm_ops)` — 検索用
- `idx_notes_ongoing_open`（0002）: notes `(note_on desc, id desc) where deleted_at is null and ongoing and ended_at is null`。timeline_chunk の pinned が「終了していない継続」を拾うための専用索引（0050 から、開始日が日本時間の今日−60日以降か最重要のものだけを拾う。60日より前に始まった最重要でない分はタイムラインの帯の件数〔notes を直接数える〕で案内し、同じ索引に乗る）
- `idx_vitals_day_kind`（0003）: vitals `(measured_on desc, kind) where deleted_at is null` ／ `idx_notes_day_after16`（0003）: notes `(note_on desc, after16) where deleted_at is null` — スプシ模倣UI（日報・バイタル一覧）が1日分をまとめて引くための索引
- `idx_attendance_day`（0003）: attendance `(day desc)`
- client_key の二重登録の防止策（**deleted_at で絞らない全体unique**。削除済み行も同じキーを押さえたままにし、退避していた再送を23505で「もう届いている」と判定するため）: `uq_notes_client_key`（0001）／`uq_fluid_client_key`（0001）／`uq_outings_client_key`（0001）／`uq_vitals_client_key`（0004・kind='routine' には付けない）
- **db.ts 規約: 全読取クエリに `.is('deleted_at', null)` を機械付与**（部分索引の使用条件。監査#12）。ラッパー関数で強制し、素の `supabase.from()` を db.ts 外から呼ばない

updated_at トリガ（0001 の `set_updated_at()` 踏襲）で `new.rev = old.rev + 1` も実行。

**未使用列**（実装時点でアプリからは書かれていない。仕様の逃がし・将来予約であり削除しない）:
- `vitals.deleted_by` / `meals.deleted_by` / `outings.deleted_by` … アプリからの削除経路が無いため未使用（db.ts の soft delete は fluid_intake / notes の2表のみで、`deleted_at` だけを書く。`deleted_by` はどちらも書かない）
- `staff.auth_uid` … 将来の職員個別アカウント移行用の予約列（現運用は施設共有アカウント・§4）

`notes.ended_by` は 2026-09-02 の改修から使用中: `endOngoingNote(id, rev, endedBy)` が `ended_at` と `ended_by`（操作者ID・不明なときは null）を書く部分更新になった。

## 2. データ量とクエリ計画

蓄積見積り（変更なし・チャンクサイズはストレージ非依存）: 10年で合計約240万行・**約340MB**（無料枠500MBの約7割）。水分150行/日・既読10人/件は**仮定・未実測**。最大の note_reads（約125MB）は180日超の定期削減（要承認）で半減可。

**チャンクは初期10日・追加10日に統一**（監査#7受諾。要求原文「直近10日分」に整合）。10日チャンクの行数再計算:

| 系列 | 行/10日チャンク |
|---|---|
| notes | ≈340 |
| vitals | ≈400 |
| meals | ≈1,000 |
| fluid_intake | ≈1,500 |
| outings | ≈20 |
| 合計 | **≈3,260行 ≈ 300KB JSON（gzip後 約50KB・概算）** |

- **①タイムライン**: RPC **`timeline_chunk(p_from date, p_to date, p_staff_id bigint)`** 1発で notes（`read_count`・`my_read` 畳み込み済み）＋vitals＋meals＋fluid＋outings＋import_days を返す（監査#5受諾。素朴実装の note_reads 素通し≈3,400行/チャンクを排除）。`security invoker`・`revoke execute from anon` ＋ `grant execute to authenticated`。全表 index scan、サーバー実行 <20ms、E2E 目標 **初期表示 p95 500ms・追加チャンク p95 400ms**（実測前の目標値。Subagent 3 の検収基準）。無限スクロールは日付境界 keyset（`p_to = 最古取得日 - 1`）。offset 不使用。
- **②個人カルテ**: `(resident_id, 日付列 desc)` 索引。折れ線は期間指定必須（既定90日・`.limit(1000)` ガード）。E2E 目標 p95 300ms。
- **③検索**: §3。目標 p95 500ms。
- **④食事一覧（スプシ模倣UI）の水分（0005追加）**: RPC **`meals_sheet_fluids(p_from date, p_to date)`** が水分を「1名1日=1行」（内訳はjsonbへ畳み込み）で返す。11日表示・利用者33名の規模だと水分の生行数（135〜165件/日）だけで1リクエスト上限2,000行の74〜91%を占めるため、1名1日集約で181名分まで上限に達しないようにする。権限・期間ガードは timeline_chunk と同方針（`security invoker`・anon revoke／authenticated grant・最大100日）。
- **未読バッジ**: `notes where not exists(note_reads…) and note_on >= 直近30日` の count（`(note_on desc)` 索引で足りる。全域走査しない）。
- **全件ロード禁止の担保**: 全クエリを `src/lib/db.ts` に集約。「日付レンジ or resident_id＋limit の無いクエリを書かない」規約＋既定 `.limit(2000)` 上限。
- 性能実測は M-026 準拠・**合成データ10年相当規模（notes 13万・note_reads 130万以上）**で①②③を計測。

## 3. 検索設計（変更なし・要旨）

- 利用者名・かな: 33名スナップショットをメモリ保持しクライアント内0msインクリメンタル。
- 申し送り本文: `pg_trgm` GIN＋`ilike`。日本語2文字クエリは索引が効かない既知の弱点（確信度: 高）だが、notes は10年12.4万行→seq scan で実用域の可能性が高い。**要実測**。超過時のみ pgroonga 昇格（新規プロジェクトでの有効化可否は**要実測**）。両方不可なら「取得済みウィンドウ内クライアント検索＋期間指定サーバー検索」の2段へ縮退。
- クライアント: debounce 250ms・最小2文字・`order by note_on desc limit 50`・既定「直近90日」。

## 4. 認証・RLS・既読主体・PII

**認証は A案（施設共有アカウント）を推奨**（比較表は元設計から変更なし: 運用負荷ほぼゼロ・共有タブレット実態に整合・B案は実質Aに退化）。staff.auth_uid 列を最初から定義してあるため将来Bへの移行はスキーマ変更ゼロ。

**操作職員（actor）設計 — 監査#2受諾・新設**:
- **起動時＋シフト交代時に職員ピッカー**（active=true の staff から選択）を表示。選択値は localStorage `cl_actorStaffId` に **staff_id 数値のみ**保持（氏名・トークンは保持しない）。
- 復元時は staff スナップショットとの**ホワイトリスト照合**。不在・inactive・不正値は再選択画面へフォールバック（dev-principles 原則11 の既知値照合と同型）。
- `recorded_by`・`note_reads.staff_id`・`p_staff_id` はすべてこの actor 値を使う。**既読付与は明示操作（本文展開タップ or 既読ボタン）に限定**し、一覧描画から書かない（multi-device-sync 原則9）。
- 制約の明示: 共有アカウントゆえ actor は**自己申告**であり証跡性は弱い。この限界は承認時に本人へ明示し、認証方式の裁定と一体で確定する。

RLS（全表共通・0008 流儀）: `read_auth`（select・authenticated）／`write_auth`（insert/update・authenticated）／**delete ポリシーなし**。anon はポリシー不存在で全拒否（pg_policies 照合で検証）。RPC も authenticated 限定（§2）。
PII: 実名ゼロ・`VITE_*` に施設情報を置かない（0009 実測知見）・GAS トークンは localStorage 手入力のみ・console に応答本文を出さない（根拠: `（別プロジェクト）/src/lib/wsClient.ts` 規約1・3）。

**0019 のコメントの訂正（監査 F44・2026-10-10。0019 は本番に当たった中身のまま書き換えない）**:
0019 の冒頭は「security definer の関数（timeline_chunk・apply_cell_edits など）は関数の持ち主の権限で読むので影響なし」と
書いているが、事実と逆である。timeline_chunk・apply_cell_edits・apply_note_edits・delete_vital・meals_sheet_fluids は security invoker
（呼んだ職員の権限で動く）なので、**RPC の中でも member_only が掛かる**（member なら従来どおり）。security definer で
member_only の影響を受けないのは、変更の記録のトリガ関数（record_history_capture・0024 の attendance_history_capture・
0025 の note_alias_history_capture）だけ。許可リストから外れた（無効にされた）アカウントの端末では、読み取りの RPC は
エラーにならず空の結果（0件）を返し、既存行の更新は競合（reason=missing）、新しい行は RLS エラー（42501）になる
（同期の不具合に見えるので、切り分けの時はまず member かを確かめる）。

**2026-10-10 の移行 0021〜0030（多端末運用の監査の直し）**:

| 移行 | 中身 | 適用の順 |
|---|---|---|
| 0021 | record_history_capture の search_path を `public, pg_temp`（F39。本文は 0010 と同じ。**0010 を流し直したら 0021 も流し直す**） | どちらが先でも可 |
| 0022 | app_settings の insert_auth・update_auth と書き込みの権限を外す（F40①。値はダッシュボード＝SQL エディタだけで変える） | どちらが先でも可 |
| 0023 | app_settings に min_client_build（空＝制限なし。古い版の入力止め・F28③） | どちらが先でも可 |
| 0024 | 出勤者（attendance）の更新を record_history へ（F40②。row_id＝職員ID・record_day＝日・外すは op='delete'） | どちらが先でも可 |
| 0025 | 申し送りでの表示名（residents.note_alias）の変更を record_history へ（F40②。{id, note_alias} だけ・record_day は null） | どちらが先でも可 |
| 0026 | 施設長は1日1人の部分一意索引 uq_attendance_manager_day（F70） | **アプリが先**（旧版の入れ替えは索引に当たる）。適用前に2人いる日が無いことを確かめる |
| 0027 | apply_note_edits の改訂: 取り消しは seen（見た行）と照らす（F09）・継続の終了は組・row に ended_by（F08）。**0017 を流し直したら 0027 も** | DB が先 |
| 0028 | 事故の detail を前の値に重ねる BEFORE トリガ＋端末の確かめ関数 incidents_detail_merge_ready（F29） | **DB が先**（端末は確かめてから変えたキーだけを送る） |
| 0029 | Presence（cl_note_presence）の private チャンネルの認可（realtime.messages の select・insert・許可リストの職員だけ・F25） | DB が先 |
| 0030 | timeline_chunk の notes・pinned に ended_by（F08 の続き）と color（F09 の手直し。削除の「見た行」の色を正しく送るため。**0002 を流し直したら 0030 も**） | **アプリより先**（0027 だけ当たった期間は、色付き申し送りのタイムラインからの削除が誤って止まる。データは消えない） |

record_history の対象は、0010 の5表・0012〜0014 の4表に、出勤者（table_name='attendance'）と表示名（'residents'）が加わった。
この2つは changed_by_staff を持たない（記入者を送っていない書き込み）。誰が変えたかは changed_by_uid（ログイン）で残る。
カルテの「変更の記録」は利用者と業務日付の範囲で引くので、この2つは画面には出ない（SQL エディタで確かめる）。

**0021〜0030 を本番へ当てる手順（2026-10-10 改訂・この順で行う。上の表の「適用の順」をまとめたもの）**:
1. Supabase の SQL エディタで 0021・0022・0023・0024・0025・0027・0028・0029・0030 を番号順に流す（どれも二度流してもエラーにならないことを使い捨ての DB で確認済み）。
   **0026 はここでは流さない**
2. アプリを配信する（0027〜0030 は DB が先・0030 はアプリより先、の条件を1でまとめて満たす）
3. 設定画面の「この端末の版」で、全端末が新しい版になったことと未送信が0件であることを確かめる（必要なら app_settings の min_client_build を上げて古い版の入力を止める＝0023）
4. 0026 のヘッダにある前検査の SQL（施設長が2人いる日）が0行なら、0026 を流す（**アプリの配信が先・0026 が後**。旧版の施設長の入れ替えは索引に当たって止まる。データは消えない）
5. 職員の端末2台で日報を開き、互いの「入力中」が見えることを実測する（0029 の private チャンネルが断られていないか）。
   ダッシュボードの Realtime 設定で「公開チャンネルを許す」を切らない（切ると記録の自動反映が止まる）
- 0010・0017・0002 を流し直した時は、0021・0027・0030 も流し直す（後の移行が同じ関数を作り直しているため）
- 本番の manager_staff_id（0009）が在籍している施設長の ID かは未確認（本番に接続していないため）

## 5. 書込・同期設計

- **粒度**: 1レコード=1測定/1食/1飲水/1件。独立編集値の同居禁止（multi-device-sync 原則3。主食/副食は同一人の同時入力＝同居可）。
- **upsert 全廃 — 監査#3受諾**: PostgREST の upsert（`on_conflict`）は部分uniqueインデックスを指定できず失敗する見込み（確信度: 高・未実証）。db.ts の保存は**「グリッド表示時に既存行の id/rev を把握 → id無し=insert（unique違反 23505/409 は他端末先行の証拠→再読込して update に切替）／id有り=update `.eq(id).eq(rev)`」**に統一。部分unique はDB防波堤として残す。**実装前スパイクで 23505 経路を実証する**（M-029）。
- **版整合（M-039）**: rev はDBトリガで自動加算。update は `.select('rev')` で新版数を観測、0行=競合→再読込UI。全書込経路の新版数返却を「トリガ＋db.ts 単一経路」で構造的に担保。捨てた案: LWW（申し送り訂正合戦で無言消失→原則5違反）。
- **空上書き保護**: update ペイロードは編集列のみ（部分更新）。body 空文字は DB check で拒否。削除は確認ダイアログ→soft delete。
- **Realtime**: insert/update を無フィルタ購読（約500イベント/日）。表示ウィンドウ内ならパッチ・外は無視。受信値は型検査（原則10）。
- **オフラインキュー**: localStorage プレフィクスは **`cl_` に統一**（監査#8。元設計の `clg_` 廃止）。キュー内容は resident_id・数値・本文のみ（氏名なし。例外は ui-design.md §6.5 の表示名の退避と、一覧に無い記入者の名前 `reporter_name`＝代表者の決定 2026-11-28）。完了判定は新 rev 観測時（原則6）。失敗は指数バックオフ再送。キュー消去は保全ゲート後のみ（原則8）。
- **401復帰経路 — 監査#11受諾**: db.ts 仕様として「401検知→**キューを保全したまま**再ログイン画面へ→ログイン成功で自動再送」を明記。エラー文: 「保存できていません（ログインの有効期限切れ）。再ログインすると自動で送信されます。入力は消えていません」。
- **下書き — 監査#8受諾**: 送信失敗キューは保持必須（原則4優先）。入力途中下書きは**送信成功または明示破棄で即削除・期限は設けない**（2026-09-29 本人承認 M3・L1。承認前の推奨案「＋24時間期限」は採らなかった＝期限切れで書きかけが黙って消えるのを避ける）。古い書きかけは「〇日前の書きかけ」と出して戻し、破棄した時だけ消す。端末の同じブラウザの別タブで食い合わないよう、タブごとに分けて持つ（`cl_draftNote`＝申し送りフォーム・`cl_dailyDraft:<日付>`＝日報の書きかけ。詳細は concurrent-entry.md §9・src/lib/noteDrafts.ts）。共有端末に平文で残る点は承知の上の判断（氏名は持たず、利用者ID・記入者ID・本文だけ）。2026-10-10（監査 F42）で本書をこの決定にそろえた

## 6. マスタ連携（変更なし・要旨）

クライアント pull 型（wsClient.ts 前例）。起動時＋TTL60分で getRoster（現場トークン・最小射影: id/name/kana/room/gender/careLevel）＋ staff（name のみ）→ スナップショットへ upsert（residents/staff は部分uniqueでなく通常uniqueのため upsert 可・監査#3の対象外）。照合は source_id→氏名正規化比較（M-034 二重照合）、大幅不一致は `needs_review=true` 保留。増減両方向を master_sync_log に計数（M-024）。書込アクションのコードパスを作らない。GAS読取クォータ +72〜150回/日（1%未満・概算未実測）。

**2026-10-10 改訂（多端末運用の監査の直し・F43・F45・F49・F50・F51。上の要旨のうち変わった所）**:
- 読み方（F45）: 名簿は **POST 本文で読む**（`action: 'getRoster'`。合言葉を URL に載せない）。GET の読み取りは 9/23 から失敗しており、
  それ以降マスタ同期が止まっていた見込み（本番の master_sync_log で確かめるのは本人・配備の後）。GAS（master.gs）の変更・再配備は要らない
- 自動同期（F50）: 「起動時＋TTL60分」を実装した（gasClient の `autoSyncMasters`・App の `MasterAutoSync`）。走るのは**接続設定（LS.gasUrl・LS.gasToken）のある端末だけ**
  （現場の iPhone に合言葉を配る運用にしない）。前回の同期から60分たっていなければ何もしない。他の端末の同期（master_sync_log の最新）も見るので、
  同期は実質1台に寄る。失敗した後は10分あける。同じ端末のタブは Web Lock で1本にまとめる。設定画面に「最終同期: 利用者 ◯日前・職員 ◯日前」
- 大量の退去の歯止め（F43）: 計画（純関数）→歯止め→実行に分け、名簿から行ごと外れる在籍者が「在籍の2割以上か5人以上」なら、どちらの表にも1行も書かずに
  MasterDropError で止める（職員の manual は分子・分母から除く。名簿が退去・退職と明示した人は数えない）。自動同期では続けず、設定画面で人数を確かめてから続ける
- 照合（F49）: 氏名照合の候補から退去済みを外す（退去者と同じ氏名の新しい入居者は新しい行）。要確認の一覧は退去済みも含めて出し、「退去済み」の印を付ける
- 保留（F51）: source_id が一致して氏名だけが違う保留でも、部屋・介護度は名簿どおりに直す。設定画面の〔名簿の氏名を採用する〕（`adoptRosterName`）で、
  見ていた氏名・needs_review=true のままの時だけ name と needs_review=false を1回で書く（他の端末が先に直していれば書かない）。note_alias には触れない
- 現場用の合言葉（現場トークン）では退去者が返らない。退去の反映・要確認の一覧の材料は、接続設定のある事務所の端末の同期で揃う
- 同期・採用の後は名簿が変わった合図（db.notifyMastersChanged）を出し、開いている端末の職員名簿（App の watchStaffRoster）と設定画面の一覧が取り直す（F47）

**`residents.note_alias`（申し送りでの表示名・2026-09-01 指示・移行 0007）**
同姓の入居者の取り違えを防ぐための表示専用の別名。`name`（正本＝名簿）は書き換えない
（書き換えると次の同期で戻り、過去データ取込の名寄せも氏名照合なので壊れる）。
`applyResidents` は name / kana / room / gender / care_level / active / needs_review しか
書かないため、**この列はマスタ同期で上書きされない**。書き込み口は
`db.setResidentNoteAlias`（この列だけを更新する専用関数）1つに限る。
保存前に `types.validateNoteAlias` を通し、**他の利用者の氏名・表示名と同じ名前は拒否する**
（退居された方も突き合わせ相手に含める＝過去の記録に氏名が残るため）。
表示に使うのは申し送りを扱う画面だけ（sheet-contracts.md §5 を参照）。

**`staff.manual`（手で登録した職員の印・2026-08-29 実測・移行 0006）**
シフト連携GASの名簿はシフトを組む職種しか載らず、シフトに載らない事務職員（実データで2名・770件の記入者）が
次のマスタ同期のたびに「名簿に居ない在籍者」として退職扱いになっていた。`manual=true` の行は
この退職判定から除外する（`manual=false` は従来どおり名簿が正）。

## 7. 移行設計

- **取込元は蓄積スプシ**（パース済み・回帰テスト付き）。`apiEvents`/`apiMeasures`（from/to 指定・上限150日/呼）で遡りページング。根拠: `~/Repos/gas-sync/moushiokuri-viewer/コード.js` L1596-1602（期間丸め）・L1609・L1710。events の列は `key,date,facility,shift,row,residentRaw,residentName,kind,timeHM,body,reporter,…`（同 L127-130 実測）— **facility→notes.facility、kind→notes.category に格納**（監査#9受諾。列単位の落丁も M-024 計数対象に含める）。
- **importer は直結Postgres接続 — 監査#6受諾**: PostgREST 経由では複数行トランザクション不可のため、Mac ローカル Node スクリプト＋`pg` ライブラリ＋**session pooler 直結**（接続文字列は環境変数のみ・リポ外）で期間単位トランザクション。計数不一致時は rollback。`import_key` unique で冪等。
- **並走期間の衝突規則 — 監査#4受諾**: **切替日Dまで care-log の入力UIを機能フラグ（app_settings.native_input_enabled）で封鎖**（閲覧・検証専用）。万一のネイティブ行混入に備え、importer は import_key 無しの既存 (resident, day, slot) を **native_skip** として計数し上書きしない。計数式: **源泉 = inserted + updated + skipped(墓標) + native_skip + unmatched** — 不成立ならその期間を rollback。
- **「記録なし」と「未取込」の区別**: import_days に行あり=「表示（0件=記録なし）」、なし=「未取込」バッジ（取込GAS の ingestedDates 思想を継承。同 L1540-1542: 保持は直近200日のみ）。D以降はネイティブ入力＝0件は記録なし。
- **データ流れ**:

```
職員 ─手入力→ 現行スプシ ─取込GAS(30分毎)→ 蓄積スプシ ─→ 申送ビューア（現行系・無変更）
                                  └─ importer(手動・直結TX・冪等) → Supabase ─→ care-log（〜D: 閲覧・検証専用）
切替日D（app_settings で解禁・本人判断）以降: 職員 ─care-log UI→ Supabase（正本）
※D以前=import_key あり／D以降=null で出自判別可能
```

- 日次AI抽出はデータ源が現行スプシのまま並走中は無影響。切替後は別課題（本人判断）。
- **外出・外泊（監査#10・DB側責務のみ）**: outings と meals.status='out' は**自動連動させない**（片方の訂正が他方を無言変更する経路を作らない。原則1）。表示上の併記は Subagent 2 のタイムライン設計（日付ヘッダチップ・記録ハブ導線）に委ねる。timeline_chunk は outings を返却済み（§2）。
- **出勤者ブロック（監査#13受諾）**: 要求5項目の**スコープ外と明示裁定**。切替後はワースケ/シフトアプリ参照を既定とし、承認時に本人確認。必要な場合の最小受け皿は `daily_notes (day date PK, body text, rev, 監査列)` 1表を追加（app_settings への日次上書きは履歴が残らないため不採用）。

## 8. バックアップ・復元（§新設 — 監査#1受諾）

Supabase 無料枠に自動バックアップは無い（確信度: 高）。介護記録の正本を置く以上、dev-principles 原則4 の必須要件として以下を初期リリースに含める:

- **夜間 pg_dump**: Mac の launchd で毎日 03:30 に `pg_dump --format=custom`（session pooler 直結・sslmode=require）。接続文字列は `~/.pgpass` またはキーチェーン（リポ外・環境変数経由）。
- **保存先・世代**: `~/Claude/Backups/care-log/`（リポ外・Time Machine 対象）。**日次14世代＋月次12世代**をスクリプトでローテーション。
- **死活監視**: 最新バックアップが48時間超なら通知（launchd 成否ログ＋鮮度チェック）。無料枠の自動一時停止（非アクティブ時）もこの監視で検知できる。
- **復元試験**: ローカル PostgreSQL（Homebrew/Docker）へ `pg_restore` し行数照合。初回リリース時に1回＋四半期1回。**本番プロジェクトへの復元リハーサルはしない**（M-026 同型）。
- **手順書**: 復元手順（どの世代を・どこへ・何を照合するか）を README に記載。
- 未検証: pg_dump クライアントと Supabase の PostgreSQL メジャーバージョン整合（Homebrew libpq の版指定）。実装時に実測。

## 9. リスクと代替案（上位3・改訂）

1. **日本語2文字検索で pg_trgm 索引不使用**（可能性: 高／影響: 中）→ seq scan 実測→超過時のみ pgroonga →不可なら2段検索に縮退。
2. **note_reads 肥大で500MB接近**（可能性: 中／影響: 中・10年後）→ 180日超削減 or Pro。分離済みのため他表に波及しない。
3. **無料枠2プロジェクト目不可**（可能性: 低／影響: 高）→ kitchen-app 同一プロジェクト内の別スキーマ `carelog`＋スキーマ限定RLS（public 無干渉）。GAS+スプシ回帰は不採用。

---

## 監査対応（13件の裁定一覧）

| # | 裁定 | 反映箇所・補足 |
|---|---|---|
| 1 | **受諾** | §8新設。launchd 夜間 pg_dump・14+12世代・ローカル復元試験・README 手順。初期リリースの必須要件に格上げ |
| 2 | **受諾** | §4に actor 設計新設。`cl_actorStaffId`（数値のみ・ホワイトリスト照合・不正値は再選択）。既読は明示操作限定。自己申告の限界を承認時に明示 |
| 3 | **受諾** | §5。upsert 全廃→id把握 insert/update 分岐＋23505→再読込 update。部分unique は防波堤として残置。実装前スパイクで実証（確信度: 高・PostgREST の on_conflict は部分uniqueを指定できない） |
| 4 | **受諾** | §7。切替日Dまで機能フラグで入力封鎖。native_skip 計数を追加し計数式を拡張。D は app_settings 保存 |
| 5 | **受諾** | §2。RPC timeline_chunk 新設（read_count/my_read 畳み込み・6系列1往復・invoker・authenticated 限定） |
| 6 | **受諾** | §7。importer は pg ライブラリ＋session pooler 直結でトランザクション。不一致 rollback |
| 7 | **受諾** | §2。初期10日・追加10日・RPC1発に統一。チャンク行数表を10日で再計算（≈3,260行・gzip後約50KB）。E2E目標を初期500ms/追加400msに再設定 |
| 8 | **受諾** | §5。キュー保持必須・下書きは「成功/破棄で即削除＋24h期限」案で承認時1点確認。プレフィクス `cl_` に統一 |
| 9 | **受諾** | §1・§7。notes に facility/category 追加。実物照合済み（`コード.js` L127-130 の EVENTS_HEADERS に facility・kind を確認）。列落丁も計数対象 |
| 10 | **部分受諾** | UI動線（ヘッダチップ・記録ハブボタン）は Subagent 2 の管轄のため本設計では定めない。DB側責務として「meals.status='out' と自動連動しない」を §7 に明記し、timeline_chunk が outings を返すことで表示要件の下地は提供済み |
| 11 | **受諾** | §5。401→キュー保全→再ログイン→自動再送を db.ts 仕様に明記。エラー文言も指定どおり採用 |
| 12 | **受諾** | §1。`(resident_id, note_on desc) where deleted_at is null` 追加＋`.is('deleted_at', null)` 機械付与規約 |
| 13 | **受諾** | §7。スコープ外と明示裁定＋ワースケ/シフト参照を既定。必要時の最小案は app_settings でなく `daily_notes` 1表（監査修正案の app_settings 案は日次上書きで履歴が残らないため、この点のみ実装形を変更） |

## 推奨アクション

1. 本改訂版を Subagent 2（timeline_chunk の返却形・actor ピッカー・入力封鎖フラグが前提）・Subagent 3（§2 の目標値と §8 のバックアップ検証を検収基準に追加）へ入力
2. 承認後の実装第一歩: **スパイク2件**（①部分unique×insert/23505 経路の実証 ②pgroonga 有効化可否）→ `0001_init.sql`（冪等DDL＋RLS＋rev トリガ＋timeline_chunk）→ 合成10年データ→①②③実測 → §8 バックアップ整備

## 残課題・要確認

- 水分の運用回数（仮定150行/日・未実測）／既読の平均閲覧者数（仮定10人/件）
- pg_trgm 2文字クエリ・pgroonga 有効化可否・PostgREST 23505 経路（いずれも要実測／スパイク）
- 既読行の180日超削減の承認可否（不可なら Pro 前提のコスト判断）
- 現場トークンを care-log 端末へ配る運用の可否
- 蓄積スプシの遡及範囲（ingestedDates は直近200日保持。それ以前は10日ファイル実物の残存に依存・未検証）
- 承認時の確定4点: 認証方式（A案推奨）＋actor 自己申告の許容／下書き24h保持の可否／出勤者ブロックのスコープ外裁定／切替日Dの運用
- pg_dump のバージョン整合・バックアップ保存先 `~/Claude/Backups/care-log/` の可否（README.md のフォルダ規律との整合は本人確認・未検証）

## 変更履歴

- 2026-09-02 移行 0003〜0008 を反映
- 2026-09-26 移行 0012（入浴記録・種類ごとの入力解禁・daycare_bath_plan）を反映
- 2026-09-26 移行 0013（服薬の時間帯・与薬の記録）を反映
- 2026-09-26 移行 0014（事故・ヒヤリハット・事業所の情報のキー）を反映
- 2026-09-27 移行 0015（与薬・デイの入浴の自動チェック・pg_cron）を反映
- 2026-09-27 移行 0016（眠前の自動・休業日の訪問介護での入浴 visit）を反映
- 2026-10-10 移行 0021〜0030（多端末運用の監査の直し）を反映・0019 のコメントの誤りを §4 で訂正（F44）
- 2026-10-10 改訂: §4 に 0021〜0030 を本番へ当てる手順、§6 にマスタ同期の改訂（POST の読み取り・自動同期・大量の退去の歯止め・照合と保留）を追記
