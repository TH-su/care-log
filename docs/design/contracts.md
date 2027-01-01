# モジュール契約（凍結・全ビルダー共通）

L0承認済み。詳細設計の正本: `docs/PLAN.md`・`docs/design/db-design.md`・`docs/design/ui-design.md`・`docs/design/qa-verification.md`。
**実装済み・変更禁止**: `src/lib/types.ts` / `src/lib/format.ts` / `src/lib/supabase.ts` / `src/main.tsx` / `src/index.css` / `src/styles/tokens.css` / `tailwind.config.js` / 各種設定ファイル。
契約の変更が必要になったら、実装せず「積み残し」として報告する。
（2026-10-10 改訂: 多端末運用の監査の直しで、凍結ファイルに**追加だけ**を行った（既存の定義・関数は不変）。
`types.ts` は `Note.ended_by?: number | null`（省略可・F08。列を返さない経路では付かない＝分からない）の1項目、
`format.ts` は `isJstDevice`・`deviceTimeZoneLabel`・`deviceTimeZoneWarning`（端末の時間帯が日本時間でない時の帯の文・F36）の3つの export。
`supabase.ts` は変えていない（F58 は db.ts の側だけで塞いだ）。`vite.config.ts` は版の印の焼き込みのため名前付きの export を足した＝下の「アプリの版」）

## 共通規律

- Tailwind はトークン由来クラスのみ。arbitrary value（`text-[14px]`・`bg-[#…]`）と色・px直書き禁止
- `supabase.from()` / `supabase.rpc()` の直呼びは `src/lib/db.ts` と `src/lib/gasClient.ts` のみ。他は db.ts の関数を使う
- 個人情報（氏名・本文・応答データ）を console に出さない。コード・コメント・placeholder に実名を書かない（例示は「山田」等の汎用サンプル可・実在データ由来は不可）
- 全画面にローディング／エラー／空の3状態。エラー文は「何が起きたか＋次にどうすればよいか」
- タップ要素は min-height/width 44px（`min-h-tap`）＋隣接 gap 8px（`gap-gap` 等）
- 破壊的操作（削除・確定上書き）は確認ダイアログ or Undo。1タップ不可逆を作らない
- 読み取り経路から書き込まない（既読付与も明示操作のみ）
- 更新系は rev 照合。conflict 時は入力を消さず再読込を促す

## ルーティング（HashRouter・App.tsx が定義）

`/`=タイムライン ・ `/record`=記録ハブ ・ `/record/vitals` ・ `/record/meals` ・ `/record/note` ・ `/record/outing` ・ `/karte`=利用者一覧 ・ `/karte/:id` ・ `/search` ・ `/settings` ・ `/login`

追加（2026-09-26・代表承認）: `/record/bath`=入浴（デイ）の記録（記録ハブの5つ目 → 2026-10-24 に記録ハブから外した。ルート・画面は残す＝ブックマークと「入浴 月次表」の〔入浴の記録を直す〕から開ける。月次表の主のリンクは同日に〔デイ せせらぎの今日を開く〕へ変えた）・`/bath/month`=入浴 月次表（「その他」から。`LS.view` の既知値 `bathMonth`）

追加（2026-09-26・代表承認）: `/record/med`=与薬チェック（記録ハブの6つ目 → 2026-10-24 から5つ目）・`/med/slots`=服薬の時間帯・`/med/month`=与薬 月次表
（後の2つは「その他」から。`LS.view` の既知値 `medSlots` / `medMonth`）

追加（2026-09-26・代表承認）: `/incident`=事故・ヒヤリハット 一覧（「その他」と記録ハブの7つ目 → 2026-10-24 から6つ目）・`/incident/new`・`/incident/:id`=入力・編集（事故報告書の印刷を含む）・
`/incident/summary`=委員会用の月次集計（「その他」から）。`LS.view` の既知値 `incident`（入力・編集も一覧の配下）/ `incidentSummary`

追加（2026-10-22・代表承認・デイ段階1）: `/record/daycare`=デイ せせらぎ の今日（到着・在席・帰宅・欠席・入浴のボタン。記録ハブの8つ目 → 2026-10-24 から7つ目。画面名は 2026-10-24 に「デイ（せせらぎ）」から「デイ せせらぎ」へ。入浴の旗 input_enabled_bath もこの画面が開くたびに取り直す＝圏外の入浴の記録を送信待ちに積むため）・
`/record/daycare/vitals`=デイのバイタル一括（同じ画面の上の切り替え）。`cl_view` は 'record' の配下（2026-12-26 本人の指示で変更: /record/daycare とその下は 'daycare'＝左の列の「デイ」。ベースURLから開くとデイの今日へ戻る）。`cl_recordTab` の許可リスト（ui-design.md §9）は変えない
（ベースURLから開いた時は記録ハブへ戻る・再読み込みは URL で戻る）

追加（2026-10-29・ひと目ボード／見守りボード）: `/glance`=見守りボード（全員を居室の順に1行ずつ・画面は `src/pages/GlanceBoardPage.tsx`）・
`/glance/:id`=ひと目ボード（1人分を1画面で・画面は `src/pages/GlancePage.tsx`。`:id` は residents.id）。karte・alerts の近くに置く。
入口は利用者一覧の見出しの近く（見守りボード）と個人カルテの見出しの近く（ひと目ボード）のリンク各1つ・「その他」の 'glance'。
`cl_view` の既知値に要るかは App.tsx の readView に合わせる。画面と規則は ui-design.md §10

リロード復元: HashRouter のURLが第一。ベースURL直開き時のみ `LS.view` の既知値照合で復元。

## src/lib/db.ts が export するAPI（他ビルダーはこれを import する）

2026-09-23 に db.ts の export と照合して更新（撤去済みの insertVital / updateVital / insertMeal / updateMeal を外し、
バイタル・食事の保存 API と Presence を足した）。日報・一覧画面用の追加 API（fetchDailyReport(s)・fetchVitalsSheet・
fetchMealsSheet・updateNoteFields・saveAttendance・fetchNotesForTargetDay）は `docs/design/sheet-contracts.md` §3。

```ts
export type Conflict = 'conflict'
export type Queued = 'queued'   // 通信失敗→永続キュー(cl_sendQueue／バイタル・食事は cl_sendQueue2)に退避済み

isSupabaseConfigured(): boolean                  // 接続先（.env）が設定されているか
fetchResidents(): Promise<Resident[]>            // active・room昇順
fetchAllResidents(): Promise<Resident[]>         // 退居された方も含む全員・居室昇順（申し送りでの表示名の重複判定用）
setResidentNoteAlias(id: number, alias: string | null): Promise<Resident | Queued>  // 申し送りでの表示名
                                                 // 2026-10-10 改訂（F71）: 第3引数 base?: string | null を足した＝画面が見ていた変更前の表示名
                                                 // （サーバーから読んだ値を渡す。送信待ちの間に自分で置き換えた値ではない）。退避した分を送り直す時、
                                                 // いまの表示名が base と違えば送らずに止める（止まった op は listStoppedOps に出る）。省略＝分からない
fetchStaff(): Promise<Staff[]>                   // active・name昇順
// ── 2026-10-10 改訂: 職員名簿（F47・F48・F50） ──
fetchAllStaff(): Promise<Staff[]>                // 退職者も含む全員・氏名昇順（60秒の控え）。過去の記録の記入者名・出勤者名の引き当てと記入者検索に使う。
                                                 // 記入者・出勤者を選ぶ候補や記録者の既定の照合には使わない（それは fetchStaff）
notifyMastersChanged(): void                     // 名簿が変わった（かもしれない）合図。マスタ同期・名簿の氏名の採用の後と、画面の「最新に更新」から呼ぶ
subscribeMastersChanged(fn: () => void): () => void   // 上の合図を受ける（戻り値で外す）
sameStaffRoster(a: readonly Staff[] | null, b: readonly Staff[] | null): boolean   // id・氏名・在籍の並びが同じか（同じなら新しい配列を渡さない）
watchStaffRoster(base: Staff[] | null, onChange: (next: Staff[]) => void): () => void
                                                 // App の名簿（在籍のみ）を新しく保つ。合図・画面復帰（RESYNC と同じ時）・電波復帰で取り直し、
                                                 // 中身が変わった時だけ onChange。失敗は何も呼ばない（今の名簿を残す＝入力中の画面を消さない）
fetchLastMasterSync(): Promise<{ residents: string | null; staff: string | null }>   // master_sync_log の最新の時刻（設定画面の「最終同期」・自動同期の間隔）
fetchTimelineChunk(fromIso: string, toIso: string, staffId: number | null): Promise<TimelineChunk>  // RPC timeline_chunk
fetchKarte(residentId: number, fromIso: string, toIso: string):
  Promise<{ vitals: Vital[]; meals: Meal[]; fluids: FluidIntake[]; notes: Note[]; outings: Outing[]; baths: BathRecord[]; meds: MedAdmin[]; incidents: Incident[] }>
                                                               // baths / meds / incidents は 2026-09-26 追加。0012 / 0013 / 0014 未適用の DB では [] で返し、カルテ全体を失敗させない
                                                               // incidents は一覧の列だけ（detail＝様式の残りの欄・氏名の写しは持ち出さない）
searchNotes(p: { q: string; target: 'body' | 'reporter'; fromIso: string; toIso: string;
  importance?: Importance; shift?: Shift; limit?: number }): Promise<Note[]>

// バイタル・食事の保存（送信待ち → RPC apply_cell_edits の1本。設計の正本は docs/design/concurrent-entry.md）
saveVitalEdits(target: VitalTarget, sendEdits: CellEditInput<VitalCellField>, opts?: CellSaveOpts):
  Promise<CellSaveResult<Vital> | Queued>                      // 例外＝サーバーが拒否（送信待ちに rejected として残る）
saveMealEdits(target: MealTarget, sendEdits: CellEditInput<MealCellField>, opts?: CellSaveOpts):
  Promise<CellSaveResult<Meal> | Queued>
pendingRow(table: CellTable, target: VitalTarget | MealTarget): PendingCellRow | null   // その行の送信待ち・止まっている入力
discardPendingRow(table: CellTable, target: VitalTarget | MealTarget, fields?: readonly string[],
  vers?: Record<string, string>): Promise<void>                // 取り下げ（vers＝画面が見た版のままの欄だけ）
fetchLatestVital(target: { routine: true; residentId: number; day: string } | { routine: false; id: number }):
  Promise<LatestRow<Vital> | null>                             // くらべて選ぶ画面の取り直し
fetchLatestMeal(residentId: number, day: string, slot: MealSlot): Promise<LatestRow<Meal> | null>
newClientKey(): string                                         // 定時以外のバイタル・申し送り等の冪等キー

// 水分・申し送り・外出（従来の送り方。opts.editedBy で記入者を記録ごとに渡せる）
insertFluid(f: Omit<FluidIntake, 'id' | 'rev'>): Promise<FluidIntake | Queued>
softDeleteFluid(id: number, rev: number, opts?: WriteOpts): Promise<true | Conflict | Queued>   // 通信断はキューへ退避（2026-09-02）
insertNote(n: Omit<Note, 'id' | 'rev' | 'read_count' | 'my_read'>): Promise<Note | Queued>
updateNote(id: number, rev: number, patch: Partial<Omit<Note, 'id' | 'rev'>>, opts?: WriteOpts): Promise<Note | Conflict | Queued>
softDeleteNote(id: number, rev: number, opts?: WriteOpts): Promise<true | Conflict | Queued>
endOngoingNote(id: number, rev: number, endedBy: number | null, opts?: WriteOpts): Promise<Note | Conflict | Queued>  // ended_by に操作者を書く
// 2026-10-10 改訂（db.ts の export と照合）: 上の updateNote・softDeleteNote・endOngoingNote は 2026-09-29 に廃止済みで db.ts に無い。
// 保存済みの申し送りの変更・取り消しは次の2つ（RPC apply_note_edits・設計の正本は concurrent-entry.md §9）
saveNoteEdits(target: NoteTarget, sendEdits: CellEditInput<NoteEditField>, opts?: CellSaveOpts): Promise<CellSaveResult<Note> | Queued>
                                                               // 2026-10-10（F08）: 終了済みと見ている継続へ重ねた終了は送らず status:'noop'（最初の終了を正）
deleteNote(target: NoteTarget, seen: string | NoteSeenRow, opts?: CellSaveOpts): Promise<CellSaveResult<Note> | Queued>
                                                               // seen＝見た本文（従来）か見た行（F09・0027。本文・対象・重要度・色・継続・終了時刻を照らす）
insertOuting(o: Omit<Outing, 'id' | 'rev'>): Promise<Outing | Queued>
setOutingEnd(id: number, rev: number, endOn: string, endAt: string | null, opts?: WriteOpts): Promise<Outing | Conflict | Queued>  // 部分更新・他項目を送らない
fetchOutingsOn(residentId: number, dayIso: string): Promise<Outing[]>   // 2026-10-10 追加（F56）: その日その方に在る外出・外泊（日報の外出者と同じ条件）。
                                                               // 外出の登録画面の参考表示だけに使う（保存は止めない）
setEditor(id: number | null): void                             // 更新系で edited_by として送る操作者（App が確定・切替のたびに呼ぶ）

markRead(noteId: number, staffId: number): Promise<void>       // 明示操作からのみ呼ぶ。通信断はキュー（kind:'read'）へ退避し例外を投げない
fetchNoteReaders(noteId: number): Promise<Staff[]>             // note_reads×staff・read_at昇順・limit100・氏名表示のみ
fetchUnreadCount(staffId: number, sinceIso: string): Promise<number>
getNativeInputGate(): Promise<{ value: boolean; observed: boolean }>  // observed=サーバー値を一度でも観測できたか
                                                               // 2026-10-10: 戻り値に任意の outdated?: true（この版が app_settings の min_client_build より古い・F28③。
                                                               // value=false・observed=true。理由文は OUTDATED_REASON）。getKindInputGate も同じ
checkClientBuild(): Promise<boolean>                           // min_client_build を取り直して比べる（古い版か。読めない時は直近の観測のまま＝未観測なら false）
isClientBuildOutdated(): boolean                               // この起動中に古い版と観測したか（観測したら戻さない＝値を下げた時は再読み込みで戻る）
onClientBuildOutdated(fn: () => void): () => void              // 古い版と分かった時の受け口（App が受け皿 OutdatedPanel を出す）
                                                               // 古い版と分かったら、書込の入口は OUTDATED_REASON で止め、送信待ちは送らない（端末に残す）
                                                               // 2026-10-10 改訂（F61）: 戻り値に任意の forbidden?: true（このアカウントが許可リストに無い・無効。
                                                               // value=false・observed=false。画面は封鎖でも通信エラーでもなく FORBIDDEN_REASON を出し、再試行を出さない）。
                                                               // 戻り値には cells・notes（RPC 0011・0017 の有無 'ready'|'missing'|'unknown'）も入る
FORBIDDEN_REASON: string                                       // 2026-10-10 追加: 許可リスト外の案内文（F61）
OUTDATED_REASON: string                                        // 2026-10-10 追加: 古い版の案内文（F28③）
getNativeInputEnabled(): Promise<boolean>                      // 互換用。gate.value を返す（既定 false）
getAppSetting(key: string): Promise<string | null>

subscribeChanges(cb: (table: string, info?: ChangeInfo) => void): () => void
                                                               // Realtime。第2引数は変更行（DELETE は row=null）。受信値は型検査・表示ウィンドウ外は無視
                                                               // 2026-10-10 改訂（F14）: ChangeInfo = { event, row, resync?: ResyncReason }。event='RESYNC'（row=null）は
                                                               // 「切れていた間の変更が分からない＝取り直して」の合図で、表ごとに流す。resync は
                                                               // 'reconnect'（購読がつながり直した）／'resume'（30秒以上隠れていた後に画面へ戻った・ページがキャッシュから戻った）／
                                                               // 'online'（電波が戻った）。subscribeBathChanges・subscribeMedChanges・subscribeIncidentChanges も同じ合図を流す。
                                                               // 自前の復帰処理を持つ画面は resume・online を捨ててよい（concurrent-entry.md §10.3）
                                                               // 2026-10-10 改訂（F10）: 応答を待つ間に届いた自分の行の通知は預かり（最大30秒）、書けたと分かってから印を付けて渡す
isSelfWrite(table: string, row: unknown): boolean             // 自分の書込の通知か（行単位で見分ける）
isSeenRev(seenRev: number | null, row: unknown): boolean
joinPresence(self: PresenceHere | null, onChange: (others: PresenceHere[]) => void):
  { update: (next: PresenceHere | null) => void; stop: () => void }   // 居場所の Presence（チャンネル cl_note_presence・DBに書かない）
                                                               // 2026-10-10（F25）: private チャンネル（0029 の realtime.messages の RLS で許可リストの職員だけ）。
                                                               // 参加を断られても例外にしない・何も出さない（console に起動中1回だけ残す）
joinNotePresence(self: PresenceHere, onChange: (others: PresenceHere[]) => void):
  { update: (next: PresenceHere) => void; stop: () => void }          // 同じチャンネルの申し送りの居場所だけ（欄を入力中の要素は除く）
queuePending(): number
queueSubscribe(cb: (n: number) => void): () => void
flushQueue(force?: boolean): Promise<void>                     // 成功観測後にのみキューから消す（保全ゲート）
onNetworkBack(): void                                          // 電波が戻った時の再送（待ち時間が残っていても送る）
isQueueBroken(): boolean                                       // localStorage の未送信データが壊れていて読めなかったか
isQueuePersisted(): boolean                                    // 退避した書込を端末に残せているか（false＝メモリ上だけ）
// ── 2026-10-10 追加: 送信待ちの見え方と、止まった op の操作（F01・F02・F05・F27・F31・F37・F71） ──
hasUnpersistedQueue(): boolean                                 // 端末に残せていない送信待ちがあるか（全ての表。保存領域が一杯でメモリにだけある）。
                                                               // true の間、'queued' を受けた画面は「電波が戻ると自動で送信します」と言わず MSG_NOT_PERSISTED を出し、
                                                               // 入力を消さない。App が leaveGuard に kind='input' で1回だけ登録し、ヘッダの未送信表示に「端末に残せていません」を添える
queueUnreadableCount(): number                                 // この版では送れない未送信の件数（読めない原文 brokenRaw＋新しい版のタブが積んだ op・行。読むだけ）。
                                                               // 0 でない時、App は「この端末に別の版の画面のタブが開いています…」の帯を出す（F27③）
listStoppedOps(): StoppedOp[]                                  // 止まっている（自動では送らない）退避 op の一覧（このタブ＋同じ端末の他のタブの控え・読むだけ）。
                                                               // 申し送りの登録は listUnsentNotes（UnsentNotes）が出すので除く
                                                               // StoppedOp = { qid, table, kind: 'insert'|'update'|'read'|'attendance'|'alias', state: 'conflict'|'rejected',
                                                               //   rowId, rev, payload（送ろうとした中身の写し）, errCode, at }
fetchQueuedOpTarget(qid: string): Promise<Record<string, unknown> | null | undefined>
                                                               // 止まった op の送り先のいまの行（くらべて見せる用）。update は行（取り消し済みも deleted_at 付き）、
                                                               // 自然キーで止まった追加（入浴・与薬の時間帯・服薬の時間帯）は先に記録された相手の行、表示名は { id, note_alias }、
                                                               // それ以外は null。読めなければ undefined（ログインの控えが無い間に0行だった時も。「行が無い」と言い切らない）
queuedOpTaken(qid: string, row: Record<string, unknown> | null): Promise<boolean | undefined>
                                                               // 止まった op が、ほかの記録と重なっていて必ず断られるか（くらべる時に、読んだ行と一緒に確かめる）。
                                                               // 表示名＝ほかの方のお名前・表示名と同じ／居宅訪問の修正＝同じ方・同じ日・同じ目的の生きている行がほかにある。
                                                               // ほかの種類は false。読めなければ undefined（言い切らない＝送るボタンを隠さない）
resendQueuedOp(qid: string, seen?: { rev?: number; alias?: string | null; id?: number }):
  Promise<'sent' | 'queued' | 'conflict' | 'rejected' | 'missing'>
                                                               // 人の選択でもう一度送る（1回だけ。また止まれば止まる）。conflict の update は見せた行の rev を、
                                                               // 表示名は見せた値を alias に、自然キーで止まった追加は相手の行の { id, rev } を渡す
                                                               // （〔自分の内容で直す〕＝その版の上にだけ書く）。渡さなければ送らずに 'conflict'（見せていない変更を上書きしない）
discardQueuedOp(qid: string): Promise<'dropped' | 'sent' | 'missing'>
                                                               // 取り下げ（墓標を付けて、このタブ・同じ端末の他のタブ・次の起動から外す）。他のタブが送信中なら送信ロックを待つ。
                                                               // 'sent'＝既に送り終えていた（取り下げられない＝既に登録された）。画面は中身を見せた確認の後にだけ呼ぶ
onAuthExpired(cb: () => void): void                            // 401検知→キュー保全のまま再ログインへ
fetchRecordHistory(p: { residentId?: number | null; fromIso: string; toIso: string; limit?: number }):
  Promise<RecordHistoryResult>                                 // 変更の記録（0010 未適用なら available:false）
diffHistoryRow(oldRow: unknown, newRow: unknown): { column: string; before: unknown; after: unknown }[]

// ── 入浴（デイ）・種類ごとの入力解禁（2026-09-26 追加・代表承認の契約改訂。既存の定義は変えない） ──
getKindInputGate(kind: InputKind): Promise<{ value: boolean; observed: boolean }>  // app_settings.input_enabled_<kind>（bath/med/incident）
                                                               // 2026-10-10 改訂: 戻り値に任意の forbidden?: true（F61）・outdated?: true（F28③）。意味は getNativeInputGate と同じ
kindBlockedMessage(kind: InputKind): string                    // 封鎖中の理由文（入浴:「入浴の記録はまだ使い始めていません（開始日に解禁します）」）
fetchBathDay(dayIso: string): Promise<BathRecord[]>            // その日の入浴記録（削除済みを除く）
fetchBathMonth(monthKey: string): Promise<BathRecord[]>        // 'yyyy-MM' の月の入浴記録。取り切れない時は例外（黙って切らない）
fetchBathPlan(dayIso: string, residents?: Resident[]): Promise<BathPlanResult>
                                                               // RPC daycare_bath_plan を名簿と source_id で突き合わせる
                                                               // { available, updatedAt（写しの更新時刻）, entries:[{residentId,startTime,endTime,hospitalized}], unmatched }
insertBath(b: Omit<BathRecord, 'id' | 'rev'>): Promise<BathRecord | Conflict | Queued>
                                                               // client_key 付き。1人1日1件の 23505（自分のキーでない）は 'conflict'
hasPendingBath(residentId: number, day: string, recordId: number | null): boolean
                                                               // このタブの送信待ち（送信中を含む・blocked は除く）に、その人・その日の追加か
                                                               // その記録の修正・取り消しがあるか。読むだけ。画面はこの行の区分ボタン・取り消しを押せなくする
                                                               // （送信待ちの経路は他の表と同じ。差し替え・破棄はしない＝2026-09-26 レビュー3巡目）
fetchBathFirstDay(): Promise<string | null>                    // 施設全体で最初の入浴記録の日（月次表の「未」を付け始める日。1行だけ引く）
updateBath(current: BathRecord, patch: Partial<Pick<BathRecord, 'result' | 'cancel_reason' | 'note'>>, opts?: WriteOpts):
  Promise<BathRecord | Conflict | Queued>                      // rev 照合の部分更新。中止以外にしたら cancel_reason は null で送る
softDeleteBath(id: number, rev: number, opts?: WriteOpts): Promise<true | Conflict | Queued>
subscribeBathChanges(cb): () => void                           // 入浴記録の Realtime（既存7表とは別のチャンネル）

// ── 与薬チェック（服薬介助・2026-09-26 追加・代表承認の契約改訂。既存の定義は変えない） ──
fetchMedSlots(residents?: Resident[]): Promise<MedSlotsSetting[]>   // 在籍の方の服薬の時間帯（resident_id で絞って引く）
fetchMedDay(dayIso: string): Promise<MedAdmin[]>               // その日の与薬の記録（時間帯・頓服とも。削除済みを除く）
fetchMedMonth(monthKey: string, residentId?: number): Promise<MedAdmin[]>
                                                               // 1人なら1回・全員なら7日ずつ分けて引く（1回2,000行を超えない）。取り切れない時は例外
fetchMedFirstDay(): Promise<string | null>                     // 施設全体で最初の与薬の記録の日（月次表の「未」を付け始める日）
setMedSlots(residentId: number, slots: readonly MedSlot[], note: string | null, current: MedSlotsSetting | null, opts?: WriteOpts):
  Promise<MedSlotsSetting | Conflict | Queued>                 // current が null なら insert（client_key）、あれば rev 照合 update。upsert は使わない
                                                               // 2026-10-10（F29）: update は変えた列だけ（slots・note）を送る（備考だけを直す古い版が、新しい版の時間帯を消さない）
                                                               // 2026-10-10（F54）: 画面は編集を始めた時の版（baseRev）で送り、競合・読み直しの後は med.ts の
                                                               // rebaseMedSlotsDraft({ base, draft, latest }) で下書きを最新の上に当て直す（備考が食い違えば選ばせる）
insertMedAdmin(m: Omit<MedAdmin, 'id' | 'rev' | 'created_at'>): Promise<MedAdmin | Conflict | Queued>
                                                               // client_key 付き。1人1日1時間帯1件の 23505（自分のキーでない）は 'conflict'
updateMedAdmin(current: MedAdmin, patch: Partial<Pick<MedAdmin, 'status' | 'note' | 'given_at' | 'prn_drug' | 'prn_reason' | 'prn_effect'>>,
  opts?: WriteOpts): Promise<MedAdmin | Conflict | Queued>     // rev 照合の部分更新（変えた項目と edited_by だけ）
softDeleteMedAdmin(id: number, rev: number, opts?: WriteOpts): Promise<true | Conflict | Queued>
hasPendingMed(residentId: number, day: string, slot: MedAdminSlot, recordId?: number | null): boolean
                                                               // このタブの送信待ち（送信中を含む・blocked は除く）にそのマスの追加か、その記録の修正・取り消しがあるか。
                                                               // 読むだけ。頓服で recordId を渡した時はその記録の修正・取り消しだけを見る
hasPendingMedSlots(residentId: number, recordId: number | null): boolean   // 服薬の時間帯の同じ判定
pendingPrnOps(day: string): PendingPrn[]                       // このタブの送信待ちにある、その日の頓服の追加（未送信・送信中・止まっている）。読むだけ。
                                                               // 頓服一覧は「サーバーの記録」＋これで描く（再読み込み・日付切替で未送信が消えない＝二重記録を防ぐ）
subscribeMedChanges(cb): () => void                            // med_slots・med_admin の Realtime（既存・入浴とは別のチャンネル）

// ── 事故・ヒヤリハット（2026-09-26 追加・代表承認の契約改訂。既存の定義は変えない） ──
fetchIncidents(q: { fromIso: string; toIso: string; kind?: IncidentKind | null; status?: IncidentStatus | null }): Promise<Incident[]>
                                                               // 発生日の期間（必須）・区分・状態で絞り、新しい順。detail は持ち出さない。取り切れない時は例外
fetchIncidentsOpenAt(dayIso: string): Promise<Incident[]>      // その日の終わりの時点で未完了だった記録（対応中＋closed_at がその日より後。古い順・detail なし）。
                                                               // 委員会集計の「未完了の一覧」用（対応中と「後で完了」の2回に分けて引く）
fetchIncident(id: number): Promise<Incident | null>             // 1件（detail を含む）。無い・取り消し済みは null
insertIncident(i: IncidentInput): Promise<Incident | Queued>   // client_key 付き。第1報の最小項目だけで通る（incident.ts の validateIncidentInput）。
                                                               // detail.subject_name（氏名の写し）は送らない＝サーバーのトリガが名簿から写す
updateIncident(current: Incident, patch: IncidentPatch, opts?: WriteOpts): Promise<Incident | Conflict | Queued>
                                                               // rev 照合。列は変えた項目だけ、detail は current.detail に patch.detail を重ねた全体（jsonb は列ごと置換）。
                                                               // 氏名の写しは送らない（patch にあっても外す）。対象者を変えた時は detail も送る（写し直させる）
                                                               // 2026-10-10（F29）: 移行 0028（サーバーが送られたキーだけを前の値に重ねる）を incidents_detail_merge_ready() で
                                                               // 確かめられた時は、detail は変えたキーだけ（空にした欄は null を明示）。確かめられない・無い時は従来どおり全体
softDeleteIncident(id: number, rev: number, opts?: WriteOpts): Promise<true | Conflict | Queued>
hasPendingIncident(recordId: number): boolean                  // このタブの送信待ち（送信中を含む・blocked は除く）にその記録の追記・取り消しがあるか。読むだけ
pendingIncidentOps(): PendingIncident[]                        // 送信待ちにある追加（未送信・送信中・止まっている）。読むだけ。一覧に「未送信」として出す
fetchOfficeProfile(): Promise<OfficeProfile>                    // app_settings の corp_name / office_name_* / office_no_* / office_address（無い・空は ''）
subscribeIncidentChanges(cb): () => void                       // incidents の Realtime（既存・入浴・与薬とは別のチャンネル）

// ── デイ（せせらぎ）の記録 段階1（2026-10-22 追加・代表承認の契約改訂。既存の定義は変えない・0041） ──
fetchDaycarePlan(dayIso): Promise<DaycarePlanResult>          // RPC daycare_plan（予定1件ごとに1行・照合はサーバー・氏名は受け取らない）。
                                                               // { source: 'kv'|'none'|'unknown', rows, rev, updatedAt, missing }（関数が無い＝unknown・missing=true）
fetchDaycareDay(dayIso): Promise<DaycareDay | null>           // その日の予定の写し（daycare_days）。表が無いと DbError('server')
openDaycareDay(dayIso, staffId): Promise<DaycareDay>          // RPC daycare_open_day。開所の最初のタップ（今日だけ）で写しを作る。既にあればそのまま
                                                               // （写しが unknown の日は、画面が読めた時にもう一度呼ぶ＝サーバーが1回だけ置き換える）
fetchDaycareAttendance(dayIso): Promise<DaycareAttendance[]>  // 到着・帰宅・欠席（削除済みを除く）
insertDaycareAttendance(a): Promise<DaycareAttendance | Conflict | Queued>   // client_key 付き。1人1日1件の 23505（自分のキーでない）は 'conflict'
updateDaycareAttendance(current, patch, opts?): Promise<DaycareAttendance | Conflict | Queued>  // rev 照合・変えた列だけ（欠席の付け外しは理由・時刻もそろえる）
hasPendingDaycareAttendance(residentId, day, recordId): boolean // このタブの送信待ちにその人・その日の追加・その記録の修正があるか（読むだけ）
fetchDaycareVitals(dayIso): Promise<{ live: KeyedVital[]; keys: string[] }>  // その日のデイの測定（client_key が 'dc:' で始まる生きている行）と、
                                                               // 取り消した行も含めた 'dc:' のキー（次の回を決める用・キーだけ）
fetchRecentVitals(residentIds, fromIso, toIso): Promise<KeyedVital[]>   // 前回値の材料（種類を問わない・新しい順・上限まで）
recordAbsentBath(p): Promise<AbsentBathResult>                // 欠席の日の入浴: 読む → あれば更新（自動の行は手入力へ）→ 無ければ追加 → 23505 なら読み直して更新。
                                                               // 圏外は入浴の予定がある人だけ追加を送信待ちへ（再送で overrideAutoRow が自動の行へ合流）。例外を投げない
subscribeDaycareChanges(cb): () => void                        // daycare_attendance の Realtime（既存・入浴・与薬とは別のチャンネル cl_daycare_*）
```

- デイ（せせらぎ）段階1（2026-10-22・代表承認・正本は【AI取締役】の Phase3報告と承認事項_v1・検証計画 v2）:
  - デイのバイタルは新しい種類を足さない。既存の vitals の kind 'observation' のまま、saveVitalEdits の target を
    `{ routine: false, clientKey: 'dc:<業務日>:<利用者id>:<回>', residentId, day, kind: 'observation' }` にする（0011・KEYLESS_KINDS・
    vitals の制約は変えない）。2台で同じ人の同じ回を測ると同じキー＝同じ行に合流し、0011 の欄ごとの判定で後着が競合になる。
    取り消した回のキーは使い直さない（次の回＝取り消した回を含めて使った最大＋1・daycare.ts の nextDaycareSeq）。
    既存の画面ではデイの測定は「経過観察（発熱者）」の1行として見える（日報の発熱者の欄にも並ぶ＝承認済みの帰結・検証計画 v2 の D17）
  - 範囲外（VITAL_RANGE）と血圧の上下逆（上 ≦ 下）は保存しない。血圧の上は下と組で送る（下を入れるまで上だけを送らない）
  - 入浴の中止の理由に 'absent'（欠席）を足した（types.ts の BathCancelReason に1行・表示名・照合用の BATH_CANCEL_REASONS_KNOWN。
    画面の選択肢 BATH_CANCEL_REASONS は変えない）。normalizeBath・validateBathInput は BATH_CANCEL_REASONS_KNOWN で照合する
  - 到着・帰宅・欠席（daycare_attendance）は入浴と同じ送り方（LegacyTable に足した・client_key・rev 照合・送信待ち cl_sendQueue・edited_by）。
    入力解禁は input_enabled_daycare（InputKind に 'daycare'）。デイのバイタルは saveVitalEdits の入口の native_input_enabled にも、
    欠席の入浴は input_enabled_bath にも従う（旗は重ねて効く）
  - 週間計画（kv_entries の care_schedule_v2）は読むだけ（daycare_plan・daycare_open_day の中＝サーバー）。端末から kv_ の関数を呼ばない
  - 外部利用者は段階1〜3の対象外（「名簿に無い方 n 名」と数だけ出す）。residents に何も書かない
  - 入浴（2026-10-22 本番の実測＝12:30 の自動の「全身浴」は誰も確かめないまま残っていた・親セッション経由の依頼）: デイの画面は
    自動の記録（auto=true）を「▲ 未確認（自動の記録）」と見分けて出し、〔予定どおり実施〕の1タップで同じ区分のまま updateBath する
    （auto=false と記入者が付く＝確かめた印）。記録が無ければ全身浴（休業日は訪問介護で入浴）を insertBath。〔区分・中止を選ぶ〕で
    全身浴・シャワー浴・部分浴・清拭・入浴していない（理由）。cron（private.care_auto_bath_on）・input_enabled_bath・入浴の画面
    （2026-10-01 代表指示どおり自動の印を出さない）は変えない。件数のタイルに「入浴 未確認」
  - 純ロジック（キー・状態・一覧・テンキー・範囲・欠席の入浴の扱い・前回値）は `src/lib/daycare.ts`

- 事故・ヒヤリハット（incidents）は入浴・与薬と同じ送り方（client_key・rev 照合・送信待ち cl_sendQueue・edited_by・soft delete）。入力解禁は input_enabled_incident。
  自然キーは持たない。送信待ちの中身は書き換えない・破棄しない（未送信の記録は画面が hasPendingIncident で編集できなくする）
- 対象者の氏名の写し（detail.subject_name）はアプリから送らない（画面でも直せない・名簿の値だけ＝2026-09-26 チーフ裁定。db.ts が payload から必ず外す）。0014 のトリガ
  （incidents_subject_snapshot）が追加で名簿から写し、更新で前の写しを残す（対象者を変えたら写し直す）。氏名を送信待ち（端末の保存領域）に置かないため
- 2026-09-26 チーフ裁定: 氏名は入力・編集の画面で直せない（名簿の値だけ）。委員会集計の「未完了の一覧」は、その月末までに発生して未完了のもの
  （前月以前からの持ち越しを含む・月末より後に発生したものは除く）。月末の時点で未完了かは closed_at（完了にした日時）で判定する
  （closed_at が null か月末より後なら未完了。incident.ts の unfinishedAt）。closed_at は updateIncident が状態の変更に合わせて送る
  （完了＝いまの日時・対応中に戻す＝null。DB の check で status と揃える）。「完了」→「対応中に戻す」（確認つき・rev 照合）。カルテの事故・ヒヤリの行から記録の画面（/incident/:id）を開ける
- レビュー2巡目（2026-09-26 チーフ差し戻し）:
  M1 状態を送る時（完了・対応中に戻す）は差分に頼らず必ず status を送り、closed_at を status と整合させて送る（対応中＝null／完了＝手元が完了で日時があればそのまま・無ければいまの日時）。
  画面は保存が 'queued' になったら送った値を手元の基準にして未保存の差分を解除し、送信待ちが減ったら（その記録に未送信があった時・未保存の入力が無い時）読み直す。
  （2026-10-10 改訂・F53）送れたか止まったかは件数ではなく queueSubscribe ごとの hasPendingIncident(recordId) の「有る→無い」で見分けて読み直す
  （「未送信です（自動で送信します）」を消し、送れた時は「送信しました」）。止まった追記・修正・取り消し（listStoppedOps の incidents）は
  入力画面に最新とくらべて出し、〔この内容で保存し直す〕＝送り先の版が画面の版と同じ時だけ resendQueuedOp(qid, {rev})／
  〔取り下げる〕＝確認つきで discardQueuedOp。止まっている間は事故報告書を印刷しない（この扱いでよいかは本人の裁定待ち）。
  一覧はその行に「この端末に、止まっている修正・取り消しがあります（開いて選んでください）」を出す
  M2 与薬の落薬・誤薬の後は、input_enabled_incident が解禁なら「事故・ヒヤリハットを記録する」、封鎖・確かめられない時は「事故報告書（紙）に記録してください」。
  M3 氏名の写しが名簿の氏名と違う時だけ「名簿の氏名に合わせる」。updateIncident(current, { resyncSubjectName: true }) は氏名を送らず detail に一時の印
  `_resync_subject_name` を入れて送り、0014 のトリガが印を取り除いて名簿の現在の氏名で写し直す（他の欄は変えない）。
  L1 変更の記録の detail は JSON を出さず「様式の欄：変わった欄の日本語名」（historyView の incidentDetailChangeLabels・氏名は「氏名の写し」とだけ）。
  L4 対象者を選び直した直後（保存前）は選び直した方の名簿の氏名を出す。L3 集計の注記に「完了後に対応中へ戻した記録は、最後に完了した日時で判定」
- 純ロジック（入力の検証・市への報告の案内・月次集計・受け渡しの照合）は `src/lib/incident.ts`。選択肢の並び・文言の正本は types.ts の INCIDENT_*（熊本市の様式どおり）
- 事故報告書（A4 縦）は既存の印刷部品（PrintArea orientation='portrait'・文字 11〜9px）で刷る。はみ出す時は2枚目に続き、見出し（thead）を繰り返す。印刷の表の組み方は print.css の .cl-print-form（既存の .cl-print-table は変えない）

- 服薬の時間帯（med_slots）・与薬の記録（med_admin）は入浴記録と同じ送り方（client_key・rev 照合・送信待ち cl_sendQueue・edited_by）。
  入力解禁は input_enabled_med（与薬の記録だけ）。服薬の時間帯はどの旗の封鎖も受けない（使い始める前に看護師が設定できるように・2026-09-26 チーフ裁定）。送信待ちの insert が自然キー（1人1件・1人1日1時間帯1件）の 23505 になった時は blocked='conflict' で止めて残す。
  送信待ちの中身は書き換えない・破棄しない（未送信のマス・行は画面が hasPendingMed / hasPendingMedSlots で押せなくする）
- 与薬チェックの日次表の「未」と「未記録 N」は、input_enabled_med が解禁済み かつ 記録を始めた日（fetchMedFirstDay）以降の日だけ（月次表とそろえる・medMissingAllowed）。
  カルテの与薬の取得上限は食事と同じ MAX_ROWS
- 純ロジック（締め判定・1日の表・件数・マスを押した時の動き・入力の検証・月次集計）は `src/lib/med.ts`。締め時刻は `MED_DEADLINES`（将来設定化できる形）
- 印刷の部品は向き（orientation='portrait'）と1ページずつ（paged・中身の .cl-print-page ごとに改ページ）を足した。既定（横・1枚に収める）は従来どおり

- 入浴記録（bath_records）は水分・申し送り・外出と同じ送り方（client_key・rev 照合・送信待ち cl_sendQueue・edited_by）。
  入力解禁だけは native_input_enabled ではなく input_enabled_bath で判定する（既存の封鎖・cells の挙動は変えない）。
  送信待ちの insert が「他の端末が先に同じ人・同じ日を記録した」23505 になった時は blocked='conflict' で止めて残す
- Realtime は既存の購読（REALTIME_TABLES の1チャンネル）に混ぜない。配信対象に無い表を含む購読はチャンネルごと拒否されるため、
  0012 を当てる前の DB でも既存7表の同期が止まらないよう、入浴は別チャンネル（subscribeBathChanges）にした
- 純ロジック（曜日・予定と記録の突き合わせ・件数・月次集計・入力の検証）は `src/lib/bath.ts`。印刷の部品は `src/components/print/PrintArea.tsx`

- バイタル・食事は insert / update を端末から直接呼ばない（saveVitalEdits / saveMealEdits → RPC apply_cell_edits が欄ごとに裁く）。
  下の insert 系の規則は、それ以外の表（水分・申し送り・外出・既読・出勤者・表示名）の従来の送り方に当てはまる
- insert系: 23505（unique衝突）は他端末先行の証拠 → 既存行を再読込して update に切替（upsert は使わない）
- 自然キーを持たない insert（notes / fluid_intake / outings / **vitals の routine 以外＝recheck・observation・symptom**）は
  端末生成の冪等キー `client_key` を必ず付ける。キューへ退避した op は同じ client_key で再送し、
  23505 は「既に届いている」証拠として既存行を読み直して成功扱いにする
  （**vitals routine と meals は部分unique索引が同じ役目を果たすため付けない**。routine に付けると 23505 の切替先が
  client_key になり、他端末が先に作った定時行へ update で合流できなくなる）
- 送信キューの flush は Web Locks（`cl_sendQueue_flush` / `ifAvailable`）で1タブに絞る。取れなければ送らない
  （navigator.locks が無い環境は従来どおり送る＝冪等キー側で二重登録を防ぐ）
- 送信キューの localStorage は2つのキーに分ける（2026-09-23）。設計の正本は `docs/design/concurrent-entry.md`
  - `cl_sendQueue` … 水分・申し送り・外出・既読・出勤者・表示名の退避 op。形は `{ ops: [op…], brokenRaw? }`（旧ビルドと同じ形）
  - `cl_sendQueue2` … バイタル・食事の送信待ち。形は `{ ver: 2, rows: {行キー: 欄ごとの値・基準・版}, done: [送信済み・取り下げた版の記録], brokenRaw? }`。
    旧ビルドはこのキーに触れない（旧ビルドへ戻しても消えない。戻している間は送られず、新しいビルドへ戻すと送られる）。
    `cl_sendQueue` にあるバイタル・食事の op は、`cl_sendQueue2` に書けたと読み直して確かめてから移す
  - 書き戻しは両方とも Web Locks（`cl_sendQueue_write`）の中で「読み直し → 和集合 → 書き戻し」
- `queuePending()` / `queueSubscribe` は localStorage 上の qid 付き未送信 op とメモリキューの和集合を数える（他タブ由来も含む）
- 全読取に `.is('deleted_at', null)` と limit（既定上限2000）。日付レンジ or resident_id の無いクエリを書かない
- `fetchKarte` の outings は「start_on ≤ to かつ（end_on is null または end_on ≥ from）」＝期間に重なる行を採る

### 2026-10-29 追加: ひと目ボード・見守りボードの読み込み（db.ts）

既存の関数は変えない。`types.ts` にも足さない（型は `src/lib/glance.ts` から `import type`）。名前と戻り型は W2 の実装と照合して確定する
（この節と db.ts の export が食い違ったら db.ts が正で、この節を直す）。

```ts
// 病歴・内服薬（医療の欄）。res_glance_get を1人分だけ呼ぶ唯一の口
fetchResGlance(sourceId: string): Promise<ResGlanceResult>
  // RPC res_glance_get に { p_id } を渡す。引数は1人分の source_id だけ（全員分を一度に取る形は作らない）
  // 関数の無い DB（PGRST202 / 42883・db.ts の既存の見分けと同じ）→ { kind: 'no_function' }
  // 行が無い・synced_at が null → { kind: 'no_shadow' }
  // 42501（権限なし）・その他の失敗 → { kind: 'error' }（投げずに畳む）
  // console に出さない・結果を端末（localStorage・控え）に保存しない
// 見守りボード用。全員分を日付で区切って一括で読む（1人ずつ往復しない）
fetchGlanceBoardRange(fromIso: string, toIso: string): Promise<…>   // 戻り型の名前は db.ts の export が正
  // バイタル・食事・水分・外出外泊・申し送り（継続中 pinned を含む）は fetchTimelineChunk を7日刻みで並列に読み結合する。
  // 1回の読み込みは 2,000行・500KB 以下（assertLoadedAll で上限に当たったら刻みを半分にして読み直す）。必要な列だけ
  // 与薬は fetchMedDay を直近7日分、事故は fetchIncidents を直近14日で読む
  // 排便は fetchExcretion、体重は fetchWeights（全員分一括）を画面が使う（ここには足さない）
// 個人分の継続中の申し送り（fetchKarte に含まれないため。既存に同じ働きの関数が無い時だけ足す）
fetchResidentPinnedNotes(residentId: number): Promise<Note[]>   // 任意・足したかは db.ts の export で確かめる
```

呼ぶ回数の縛り:
- `fetchResGlance` はひと目ボードを開いた時に1回だけ。期間の切り替え（7日／14日）で呼び直さない。source_id が空、または照合が needs_review の時は呼ばない（「マスタとの照合が済んでいません」）
- 見守りボード（`GlanceBoardPage.tsx`・`src/components/glance/board*`）は `fetchResGlance`・`res_glance_get` を import も呼び出しもしない（医療の欄を出さない）
- `res_get`（入居者マスタ全体の読み）はこの2画面から呼ばない
- `rpc('res_glance_get'` が現れるのは `src/lib/db.ts` の1か所だけ
- 2画面とも読み取りだけで書かない。端末に残すのは UI 状態の `cl_glanceRange`・`cl_glanceSort` だけ（ui-design.md §10）

集計の純関数（副作用なし・db を import しない）は `src/lib/glance.ts`、試験は `tests/glance.test.mjs`。

### 2026-11-08 追加: 体重と計画書の期限を、共通の DB の正本から読む（db.ts・care-backend 0077）

```ts
// 体重（カルテ・ひと目ボード・見守りボード）。RPC carelog_weight_read（許可リストの有効な人・現場も）
readWeightsFromDb(): Promise<{ residents: unknown[]; records: unknown[] } | null>
// 計画書の索引の期限と状態（〔計画書の期限を写す〕）。RPC carelog_training_due_index（事務所・管理者）
readTrainingPlanIndexFromDb(): Promise<Record<string, unknown> | null>
```

- どちらも読むだけ。切り替え済み（live）で形が正しい時だけ中身を返し、関数が無い・切り替え前・断られた・形が違う・通信できない・待ちの上限（20秒）を過ぎた時は null（投げない）。null の時、呼ぶ側は今までどおり Google（体重管理・計画書の GAS）へ戻る
- `readWeightsFromDb` は db.ts が読み込まれた時に `setWeightDbReader`（`weightClient.ts`）で体重の読み口に置く。`weightClient.ts` は db.ts を import しない（試験から単独で読めるまま）。画面は今までどおり `fetchWeights` だけを使う
- 返す中身は GAS の getAll・索引と同じ名前の項目だけなので、GAS 経由と同じそろえ方（`parseWeightPayload`・`normalizeTrainingPlanIndex`）を通す。試験は `tests/weight-db.test.mjs`・`tests/daycare-training-db.test.mjs`
- `rpc('carelog_weight_read'` と `rpc('carelog_training_due_index'` が現れるのは `src/lib/db.ts` の1か所ずつだけ。結果は呼ぶ側のメモリにだけ渡す（dataCache・端末に置かない）

```ts
readExcretionFromDb(): Promise<{ residents: unknown[]; records: unknown[]; cfg?: unknown } | 'shadow' | null>
```

- 排便の記録（care-backend 0094 の `carelog_haiben_read`・2026-11-15・M1 順4）。読むだけ。切り替えの印（mode）が `'live'` で形が正しい時だけ中身を返す。mode が文字で live でない時は `'shadow'`（呼ぶ側が排便記録の GAS の getAll から読む）。それ以外（関数が無い・断られた・形が違う・印の無い応答・通信できない・待ちの上限 20秒）は null（呼ぶ側は GAS へ戻さず「読めない」として止める）。投げない
- db.ts が読み込まれた時に `setExcretionDbReader`（`excretionClient.ts`）で排便の読み口に置く。`excretionClient.ts` は db.ts を import しない。画面は今までどおり `fetchExcretion` だけを使う。GAS 経由と同じ `parseExcretionPayload` を通す。試験は `tests/excretion-db.test.mjs`
- `rpc('carelog_haiben_read'` が現れるのは `src/lib/db.ts` の1か所だけ。結果は `excretionClient.ts` のメモリにだけ渡す（dataCache・端末に置かない）。ログインし直した時は `clearExcretionCache` で捨てる
開発用の見本は `glance-preview.html`＋`src/dev/glancePreview.tsx`（架空データだけ・db／supabase／gasClient を import しない・vite build の入口に入れない＝`npx vite` で開いて見るだけ。端末に置くのは `cl_glanceRange`・`cl_glanceSort` だけ）

## src/lib/actor.ts

```ts
getActorId(): number | null
setActorId(id: number): void
clearActor(): void
resolveActor(staff: Staff[]): Staff | null   // 照合失敗（不在・inactive・不正値）は null
shouldReconfirm(): boolean                   // 日替わり or 最終操作から4時間
touchActivity(): void
subscribeActor(fn: (id: number | null) => void): () => void
                                             // 2026-10-10 追加（F46・F38）: 記録者の既定が変わった時（このタブ・別のタブ）の受け口。
                                             // App はこれで actorId と db.setEditor を取り直す（設定タブ・RecorderBar の切り替えが再読み込みなしで記録に届く）
```

## src/lib/gasClient.ts（読み取り専用。書込actionのコードパスを作らない）

```ts
export interface RosterEntry { id: string; name: string; kana?: string; room?: string; gender?: string; careLevel?: string }
pullRoster(url: string, token: string): Promise<RosterEntry[]>
pullStaffNames(url: string, token: string): Promise<string[]>
export interface SyncResult { before: number; after: number; added: number; deactivated: number; renamed: number; needsReview: number }
syncMasters(): Promise<{ residents: SyncResult; staff: SyncResult } | 'unconfigured'>
// LS.gasUrl / LS.gasToken（localStorage手入力）を読む。未設定なら 'unconfigured'。
// Supabase residents/staff スナップショットへ反映（source_id+氏名の二重照合・不一致は needs_review=true）。
// 増減両方向を master_sync_log に記録。応答本文を console に出さない。
```

2026-10-10 改訂（F43・F45・F49・F50・F51。上の型のうち変わった所。上の記述は当初の契約として残す）:

```ts
// 名簿の取得は POST 本文で読む（F45。GET は 9/23 から失敗していた）。合言葉を URL に載せない。取得失敗の理由は GasReadFail
export type GasReadFail = 'auth' | 'postOnly' | 'refused' | 'http' | 'format' | 'timeout' | 'network'
pullStaffNames(url: string, token: string): Promise<StaffEntry[]>   // 氏名と在籍（{ name, active }）だけ。コード上の現行の型（この改訂の前から）
syncMasters(opts?: SyncOptions): Promise<MasterSyncOutcome | 'unconfigured'>
export interface SyncOptions { confirmedDrop?: { residents: number; staff: number } }   // 人が確かめた「一度に外れる人数」
export interface MasterSyncOutcome { residents: SyncResult; staff: SyncResult; reviews: RosterReview[] }
export interface RosterReview { id: number; current: string; roster: string }   // 氏名が食い違って保留にした方。画面の state だけに持つ（localStorage・console に出さない）
export class MasterDropError extends Error { residents: number; staff: number }   // 在籍の2割以上か5人以上が一度に外れる時、どちらの表にも書かずに投げる（F43）
MASS_DROP_RATIO = 0.2 / MASS_DROP_COUNT = 5 / isMassDrop(dropped, base): boolean
planResidentSync(rows, entries): ResidentSyncPlan / planStaffSync(rows, names): StaffSyncPlan   // 計画（純関数）→歯止め→実行に分けた
adoptRosterName(id: number, current: string, rosterName: string): Promise<'adopted' | 'stale'>
                                             // 〔名簿の氏名を採用する〕（F51）。id・見ていた氏名・needs_review=true が条件。先に直されていれば 'stale'
hasMasterConnection(): boolean               // この端末に名簿の接続設定があるか（合言葉は返さない）
autoSyncMasters(now?: number): Promise<'unconfigured' | 'officeOnly' | 'fresh' | 'busy' | MasterSyncOutcome>
                                             // 自動同期（F50）。接続設定のある端末だけ、前回（他の端末の master_sync_log も見る）から60分たっていれば同期。
                                             // 失敗後は10分あける（AUTO_SYNC_INTERVAL_MS・AUTO_SYNC_RETRY_MS）。同じ端末のタブは Web Lock cl_masterSync で1本に
                                             // 0040（2026-10-22）: 事務・管理者のログインでない時（現場・役割が分からない時）は何も読まず書かずに 'officeOnly'。
                                             // syncMasters・adoptRosterName も同じ時は書く前に MASTER_OFFICE_ONLY_MSG で止める（DB でも residents・staff・台帳は事務・管理者だけ）
```

- 照合（F49）: 氏名照合の候補から退去済み（active=false）の行を外す（退去者と同じ氏名の新しい入居者は新しい行になる）。在籍中の同名は従来どおり保留
- 保留（F51）: source_id が一致して氏名だけが違う保留でも、部屋・介護度は名簿どおりに直す（氏名・かな・性別・在籍は変えない）
- 同期・採用の後は db.notifyMastersChanged() を呼ぶ（App の名簿・設定画面の一覧が取り直す）
- 職員名簿の読み先（2026-11-07）: syncMasters は役割の確かめの後、勤務表の正本（共通の Supabase の読み取り関数 `kv_get('staff')`・care-backend 0005／0007／0009）を先に読む。
  応答が ok:true・mode:'live'・氏名のある行が1件以上の時だけ使い、その時は GAS の職員名簿（pull）を呼ばない（職員名簿の接続設定も見ない）。
  関数が無い・断られた・通信の失敗・時間切れ・写しの期間（shadow）・形の違いは捨てて、今までどおり GAS から読む。書く関数は呼ばない。射影（氏名・在籍・入職順）と空上書き保護は同じ
- 職員名簿・入職日の読み先（2026-11-08・care-backend 0076）: 職員名簿は読む口 `carelog_staff_names()`（勤務表が live の時だけ name・active・status・order を返す）を先に読み、
  関数が無い・断られた・通信の失敗・時間切れの時だけ上の `kv_get('staff')` を試す（切り替える前と答えた時は GAS へ）。
  勤務表が live なのに形が違う・0件と答えた時は GAS（10/16 のままの古い一覧）へ戻さず、職員の同期だけを止めて職員の行を書き換えない（STAFF_LIST_DB_BROKEN_MSG・代表者の決定 2026-11-08）。
  入職日は読む口 `carelog_staff_hire_dates()`（職員マスタが live の時だけ・事務所・管理者だけ・GAS の list と同じ rows の name・hireDate・retireDate・legacyNo）を先に読み、
  mode:'live'・ok:true・rows が1件以上の時だけ使う（職員マスタの接続設定 stfm_cfg が無い端末でも読める）。live なのに形が違う・0件は GAS へ戻さず入職日を変えない（status 'db-broken'）。
  関数が無い・断られた・通信の失敗・切り替える前は、今までどおり職員マスタの GAS（stfm_cfg のある端末だけ）。
  どちらも GAS と同じ射影（projectStaffNames・projectStaffHireDates）を通す。GAS への戻り道は、写し返しを止めるまで消さない
- 利用者名簿の読み先（2026-11-08・care-backend 0078）: syncMasters は役割の確かめの後、読む口 `carelog_roster()`（入居者マスタが live の時だけ・事務所・管理者だけ・
  GAS の getRoster と同じ {roster:[…]} の id・name・kana・room・gender・careLevel・active だけ・退去も返す）を先に読み、mode:'live'・ok:true・取り出して1人以上の時だけ使う
  （その時は入居者マスタの GAS を呼ばない）。関数が無い・断られた・通信の失敗・時間切れ・切り替える前は今までどおり入居者マスタの GAS から読む。
  live なのに形が違う・0人と答えた時は GAS へ戻さず、利用者の行を書き換えない（職員は同期する・ROSTER_DB_BROKEN_MSG／職員も読めない時は ROSTER_DB_BROKEN_BOTH_MSG）。
  GAS と同じ射影（projectRoster）を通し、一斉の在籍解除の歯止め（isMassDrop）・空上書き保護・保留はそのまま効く。接続設定（cl_gasUrl・cl_gasToken）の無い端末は今までどおり同期しない

## src/hooks/useTimeline.ts

```ts
useTimeline(staffId: number | null): {
  days: DayData[]; loading: boolean; error: string | null;
  loadMore(): void; hasMore: boolean; refresh(): void;
  trimmed: boolean;        // DOM上限60日で新しい側/古い側を落とした状態
  resetToLatest(): void;
}
// 初期10日＋追加10日（fetchTimelineChunk）。日単位に組み替えて DayData[]（新しい日が先頭）。
// Realtime: subscribeChanges で表示ウィンドウ内の日だけ再取得。保持上限60日。
```

2026-10-10 改訂（F67・F14・F16）: 戻り値の型は `UseTimelineResult`（上と同じ項目）。純ロジックを名前つきで export した。

```ts
export interface TimelineIndex { shown: Map<string, Map<number, string>>; pinned: Set<number>; ongoing: Set<number> }
buildTimelineIndex(days: readonly DayData[]): TimelineIndex          // 画面に出している行の索引（表ごとの id → 出している日）
export type TimelineReloadScope = 'none' | 'all' | string[]
timelineReloadScope(table, row, win, idx): TimelineReloadScope     // 通知1件でどこを取り直すか
chunkRangesFor(from: string, to: string, days: readonly string[]): [string, string][]   // 取り直す日を含む10日チャンクの範囲
mergeChunkDays(days: readonly DayData[], fresh: ReadonlyMap<string, DayData>): DayData[] // 取り直した日を差し込む（変化の無い日は同じオブジェクト）
```

- Realtime の取り直しの規則: 自分の書込（isSelfWrite）と窓の外は除く。日の分かる変更は、その日を含む10日チャンクだけ取り直す。
  画面に出している行の変更は日付に関係なく取り直す（日付を窓の外へ直した変更を取りこぼさない）。
  継続・ピン留めの申し送り（とその既読）、外出（期間が窓に重なるもの）、行の分からない通知（物理削除・RESYNC）は窓全体

## src/components/ui.tsx が export する共通部品

```tsx
Chip({ children, tone?: 'plain'|'warn'|'danger'|'ok'|'info'|'accent', onClick?, className? })   // onClick 有りは縦ヒット44px化
LevelCell({ value: number | null, level: Level, digits?: number })   // 値+記号(LEVEL_MARK)+色bg。null は「—」
SectionCard({ title?, children, className? })
LoadingBlock({ label? })
ErrorBlock({ message, onRetry? })
EmptyBlock({ message, actionLabel?, onAction? })
ConfirmDialog({ open, title, body?, confirmLabel?, danger?, onConfirm, onCancel })
useToast(): { toast: ReactNode; show(msg: string, undo?: () => void, opts?: { since?: number }): void }   // Undo は8秒。出た直後（別の操作をするまで）は Command＋Z（Ctrl＋Z）でも押せる。窓・小窓・テンキー（data-undo-block）が出ている間は働かない（src/lib/undoKey.ts）
                                             // 保存を待ってから出す時は、処理の頭（await より前）で undoActionSeq() を取り since で渡す（待つ間に別の操作があれば、知らせは出すがキーの対象にしない）
SegmentPicker({ options: { value: string; label: string }[], value, onChange, ariaLabel? })
StaffPickerModal({ open, staff: Staff[], onPick(id: number), onClose?, title? })   // かな絞込付き・行高44px
ResidentPickerModal({ open, residents: Resident[], onPick(id: number | null), onClose, allowAll? })  // allowAll=「スタッフへ（全体）」= null
useToastHost(): { toast: ReactNode; show(msg: string, undo?: () => void): void }
                                             // 2026-10-10 追加（F64）: useToast と同じ呼び方。通知の state を小さな部品の中に持ち、出し入れで呼び出し側を描き直さない
                                             // （toast・show は作り直さない）。既存の useToast は変えない（2026-10-10 時点で差し替えた画面は無い＝日報も useToast のまま）
```

## 2026-10-10 追加の部品・純ロジック（多端末運用の監査の直し）

```ts
// src/lib/appVersion.ts（F28・F60）: アプリの版の印と、新しい版の公開・部品の取得失敗の見分け。業務データ・氏名を持たない
export interface BuildStamp { id: string; seq: number | null; at: string | null }   // dist/version.json と同じ形 {id, seq, at}
DEV_BUILD_ID = 'dev' / CLIENT_BUILD: BuildStamp / parseBuildStamp(raw): BuildStamp | null / isDevBuild(b) / buildLabel(b)
isOtherBuildPublished(local, remote): boolean      // 公開中の版が違うか（どちらかが dev なら比べない）
fetchPublishedBuild(fetchImpl?, now?): Promise<BuildStamp | null>   // version.json をキャッシュを使わずに取り直す
notePreloadError(now?) / isChunkLoadError(e, now?): boolean        // 画面の部品（チャンク）の取得失敗を描画の例外と見分ける
clientBuildAllowed(minBuild: string | null, build?): boolean       // app_settings.min_client_build（0023）と通し番号 seq で比べる。
                                                                   // 空・数字でない・0以下・dev・seq の無い版は止めない
// vite.config.ts: buildStamp(env?): BuildStamp（id＝コミット12桁・seq＝GITHUB_RUN_NUMBER・at）／versionJsonPlugin(stamp): Plugin（dist/version.json を出す）。
//   define __CL_BUILD__ で同じ印を焼き込む。deploy.yml が CL_BUILD_ID・CL_BUILD_SEQ を渡す

// src/lib/stoppedOps.ts（F02・F37）: listStoppedOps の中身を「何の記録の・どの日の・どんな値か」の文へ直す（読むだけ・氏名は呼び出し側が名簿から渡す・列名は出さない）
STOPPED_TABLE_LABEL / isStoppedDelete(op) / stoppedOpTitle(op) / stoppedOpReason(op) / stoppedOpLines(...) / stoppedOpNeedsCompare(op)
// 押しても必ず断られる件に、送るボタンを出さないための判定（2026-12-24。決まりは concurrent-entry.md 10.2。最後に決めるのはサーバー）
stoppedOpCannotFix(op, row): boolean                              // 誰が送っても直せない（取り消された記録の修正・いまの行に重ねると check に当たる修正）
stoppedOpStuck(op, row, today, role, taken?): 'cannotFix' | 'cannotFixPast' | 'pastDay' | 'leaveFirst' | 'taken' | null
                                                                  // null＝ボタンを出す。row は undefined＝くらべる前・null＝行が無い。taken は queuedOpTaken の答え。
                                                                  // cannotFixPast＝誰が送っても直せず、今の記録を直すのも現場ではできない過去の日・
                                                                  // pastDay＝現場のログインでの過去の日・leaveFirst＝先に帰宅を取り消せば送れる・
                                                                  // taken＝ほかの記録と重なっている（相手が変わればくらべ直して送れる）
stoppedOpStuckText(op, why): string                               // ボタンの代わりに出す文
stoppedOpLookFirst(op, today, role): boolean                      // 拒否で止まった件のうち、先に〔いまの記録とくらべる〕件
stoppedOpAgainText(op, 'conflict' | 'rejected'): string           // 送り直してまた止まった時の知らせ（op は送った後の件）。何と重なったのか・どこで直すか

// src/lib/presence.ts（F21〜F26。concurrent-entry.md §8）
PRESENCE_IDLE_MS = 180000（3分） / PRESENCE_SELF_OTHER = 'あなたの別の端末'
normalizePresence(row, now, opts?: { firstSeen?: number }) / othersFromState(state, selfKey, now, seen?: PresenceSeen)
presenceWho(p, nameOf, selfStaffId?) / presenceWhoNames(list, nameOf, unknown?, selfStaffId?) / cellBusyText(list, nameOf, selfStaffId?) /
rowBusyText(list, nameOf, selfStaffId?) / presenceSummaryText(entries, nameOf, max?, selfStaffId?)   // selfStaffId は末尾に足した省略可の引数
createActivityGate(idleMs?) / liveComposing(rows, touched, now, idleMs?) / latestComposing(byDay)   // 「操作している時だけ配る」の判定（latestComposing は最後に手を入れた日）

// src/lib/med.ts（F54）
rebaseMedSlotsDraft(p: { base, draft, latest }): MedSlotsRebase   // 服薬の時間帯の下書きを最新の版の上に当て直す（型 MedSlotsValue・MedSlotsRebase）

// src/hooks/useAuth.ts（F59）: 戻り値に offline: boolean を足した（圏外の起動で getSession が通信エラー＝ログインし直しではない）
//   { session, ready, offline, user, editable }。offline を解くのは session が入った時と SIGNED_OUT の時だけ

// src/components/RecorderBar.tsx（F38）
RecorderBar({ actorId: number | null, staff?: Staff[] | null, onPick?: (id: number) => void, className?: string })
                                             // 「記録者: 職員01〔変更〕」（未選択は〔選ぶ〕）。選ぶと actor.setActorId。時刻・日付で既定を外さない。print:hidden
                                             // バイタル一覧・食事一覧・バイタル一括・食事一括の操作バーに置く

// src/components/MasterSync.tsx（F50）
MasterAutoSync()                             // App に1つ置く。autoSyncMasters を回し、失敗した時だけ帯を出す（それ以外は何も描かない）
MasterSyncStatus()                           // 設定画面の「最終同期: 利用者 ◯日前・職員 ◯日前」。読めなければ何も出さない
```

## App.tsx の責務

認証ゲート（useAuth: 未ready=ローディング／未ログイン=/login）→ 入力解禁フラグ取得（getNativeInputEnabled・封鎖中は入力画面をディセーブル＋理由文）→ actor ゲート（resolveActor 失敗 or shouldReconfirm で StaffPickerModal）→ シェル（スティッキーヘッダ: 画面名・未送信n件・操作者チップ／タブ: <768px下部・≥1024px左レール、アイコン+文字、各56px）。

2026-10-10 改訂（多端末運用の監査の直し。上の流れは変えず、次を足した。帯はすべて print:hidden）:
- 圏外の起動（F59）: useAuth の offline の間はログイン画面・/login へ移さず、lazy でない OfflineGate（「ログインし直す必要はありません。電波が戻ってから1分ほどで自動で開きます」）を出す。
  401 の時の refreshSession が通信エラー（AuthRetryableFetchError）なら signOut({scope:'local'}) へ倒さない
- 古い版（F28③）: db.onClientBuildOutdated で受け皿 OutdatedPanel（「新しい版に更新してください」・〔更新〕はいつでも押せる）に画面を置き換える。ヘッダ・タブ・未送信の件数は外に残す
- 新しい版の帯（F28①）: 起動の少し後・5分ごと・画面に戻った時に version.json を取り直し、違えば「新しい版が公開されました」。〔更新〕は未送信0・端末に残せていない送信待ち無し・未保存の入力無しの時だけ出す（押した時にも確かめ直す）。自動の再読み込みはしない
- 画面ごとの例外の受け皿（Boundary・KindBoundary・PageFailure）: 部品（チャンク）の取得失敗（isChunkLoadError）と描画の例外を見分け、公開中の版が違えば「新しい版が公開されました」、同じ・確かめられなければ従来の通信の案内
- 送信待ち（F01・F27）: registerUnsaved(() => db.hasUnpersistedQueue(), 'input') を1回だけ登録。ヘッダの未送信は、端末に残せていない時に「▲ 未送信 n件・端末に残せていません」。queueUnreadableCount() が 0 でなければ「この端末に別の版の画面のタブが開いています…」の帯
- 記録者・名簿（F46・F47・F50）: actor.subscribeActor で actorId（と db.setEditor）を取り直す。名簿を読めた後だけ db.watchStaffRoster(staff, setStaff) を張る（staffError・staff=null の全画面の経路は通さない）。
  記録者の既定が取り直した名簿に無い時は黙って外さず、帯と〔設定を開く〕。<main> の中に <MasterAutoSync /> を1つ（lazy＋Suspense・読めなくても画面は止めない）
- 端末の時間帯（F36）: 起動時と画面に戻った時に deviceTimeZoneWarning() を見て、null でなければ常時の帯（入力は止めない・閉じる操作なし）
- 記録ハブの下の画面の復元（F68）: cl_recordTab（ui-design.md §9）

## supabase/migrations の契約

- `0001_init.sql`: 冪等DDL（create table if not exists / create index if not exists / drop policy if exists→create）。
  テーブル・列は types.ts と完全一致＋監査列（created_at/updated_at/deleted_at/deleted_by/import_key/raw_flags は db-design.md どおり）。
  RLS: 全表 select/insert/update を authenticated のみ・delete ポリシー無し。anon はポリシー不存在で全拒否。
  updated_at トリガで rev = rev + 1。部分unique（vitals routine・meals slot）。pg_trgm 拡張＋notes.body GIN。
  notes / fluid_intake / outings は `client_key text`（null許容）＋ 全体unique索引（`uq_*_client_key`）。
  deleted_at で絞らない＝削除済みの行もキーを押さえたままにし、再送を「もう届いている」と判定できる。
- `0002_timeline_rpc.sql`: `timeline_chunk(p_from date, p_to date, p_staff_id bigint)` → jsonb
  `{ notes（read_count・my_read 畳み込み・deleted除外）, vitals, meals, fluids, outings, import_days, pinned（期間内に有効な ongoing） }`。
  security invoker・`revoke execute from anon` ＋ `grant execute to authenticated`。
- `0003_sheet_ui.sql`: スプシ模倣UIの追加分（`vitals.symptom` / kind に `'symptom'` / `notes.color` / `notes.after16` /
  `attendance` 表＋RLS＋索引）。**追加のみ・既存の列とデータは触らない**。
- `0004_vitals_client_key.sql`: `vitals.client_key`＋全体unique索引。routine 以外の再送二重登録を DB 側で止める。
- `0005_meals_sheet_fluids.sql`: RPC `meals_sheet_fluids(p_from, p_to)` → 1名1日=1行に畳み、内訳を jsonb で返す。
  食事一覧が水分で行数上限を食い潰さないための集約（security invoker・anon revoke・期間ガード付き）。
- `0012_bath_records.sql`（2026-09-26）: app_settings に input_enabled_bath / med / incident（'false'）・bath_records 表（1人1日1件の部分unique・
  client_key 全体unique・rev／変更の記録トリガ・RLS＋restrictive の member_only（care-backend と同じ形）・delete ポリシーなし）・RPC `daycare_bath_plan(p_date)`（週間計画の写し kv_entries の
  care_schedule_v2 から、その日のデイの入浴予定。0行＝写しなし／source_id が null の1行＝予定なし）・Realtime 登録。
  **初回に1回だけ流す。2回目以降は Realtime の登録（add table）の文でエラーになりファイル全体が巻き戻るので、修正は新しい番号のファイルで流す**
- `0013_med_admin.sql`（2026-09-26）: med_slots 表（1人1件の部分unique・slots は morning/noon/evening/bedtime の配列を check）・
  med_admin 表（1人1日1時間帯1件の部分unique・頓服 prn は除く・slot/status の check・頓服は taken だけで使用時刻・薬・理由が必須の check）・
  client_key 全体unique・rev／変更の記録トリガ（med_admin は admin_on、med_slots は業務日付が無いので updated_at を渡す）・
  RLS＋restrictive の member_only・delete ポリシーなし・Realtime 登録（2表）。0012 と同じく**初回に1回だけ流す**（修正は新しい番号で）
- `0014_incidents.sql`（2026-09-26）: incidents 表（kind/office/place/types/severity/status/report_stage の check・事故は対象者必須・types は1つ以上・detail は jsonb のオブジェクト・
  closed_at（完了にした日時。check: status='closed' と closed_at の有無が一致）・
  client_key 全体unique・rev／変更の記録トリガ（occurred_on）・氏名の写しのトリガ・RLS＋restrictive の member_only・delete ポリシーなし・Realtime 登録）、
  app_settings に事業所の情報のキー（corp_name / office_name_facility・visit・daycare / office_no_facility・visit・daycare / office_address。値 ''・既存は触らない。
  値はチーフが本番で入れる）。0012 と同じく**初回に1回だけ流す**（修正は新しい番号で）
- `0015_auto_check.sql`（2026-09-27・代表指示）: pg_cron（pg_catalog）・bath_records.auto / med_admin.auto（boolean not null default false）・
  private.care_auto_med(時間帯)／care_auto_bath()（security definer・search_path=''・anon/authenticated から revoke。本体は日付を引数に取る
  care_auto_med_on / care_auto_bath_on、日本時間の日付は care_auto_today）・cron 4件（UTC: 与薬 朝 '50 23 * * *'＝JST 8:50／昼 '0 4 * * *'＝13:00／
  夕 '20 9 * * *'＝18:20／入浴 '30 3 * * *'＝12:30）。自動の記録は DB 側だけが作る（端末は作らない）。その日その時間帯（入浴はその日）に
  **取り消し済みを含めて**行があれば作らない。入院中（与薬は master_residents、入浴は写しと master_residents）・外泊の期間（帰着未定は継続中）・外出中（与薬のみ）・
  服薬の時間帯が無い人・在籍でない人・種類ごとの入力解禁が 'true' でない間は作らない。**0015 を当ててからアプリを公開する**
  （取得の列に auto を足したため、0015 未適用の DB では入浴・与薬・カルテの読み込みが失敗する）
- 自動の記録（auto=true・recorded_by=null）を職員が直す時、updateBath / updateMedAdmin は auto=false と recorded_by（直した職員）を一緒に送る
  （自動でない記録の送り方は変えない）。DB 側でも before update トリガ（trg_auto_off_*）が、自動の記録の区分・状態・理由・備考が
  変わる更新なら auto=false にする（古い画面からの更新でも外れる。取り消しでは外さない）。
  送信待ちの手動の追加が自然キーで衝突し、先に載っていた行が自動の記録（auto=true）なら、送る時にその行を rev 照合で
  送信待ちの中身（区分・理由・備考／状態・備考・記入者）と auto=false に update する（送信待ちの中身は書き換えない。手動の行どうしは従来どおり conflict）。
  0015 の旗の判定はアプリと同じ（lower(btrim(value)) が true/1/on/yes/enabled）。与薬の入院判定は入居者マスタの写しと週間計画の写しのどちらか。
  帰着未定の外出も外泊と同じく継続中。app_settings の daycare_closed_dates（'YYYY-MM-DD' のカンマ区切り）の日は入浴の自動を0件にする。与薬チェックの「未」は、朝・昼・夕は自動の時刻から15分・眠前は締め時刻を過ぎても記録が無いマス（1日の表・月次表とも）。月次表は自動の記録に「*」
- `0016_auto_check2.sql`（2026-09-27・代表指示・初回のみ）: 眠前も 21:00 に自動（cron care_auto_med_bedtime '0 12 * * *'。除外条件は朝・昼・夕と同じ）。
  bath_records.result に 'visit'（訪問介護で入浴・デイの入浴介助加算の対象外）。daycare_closed_dates は 'YYYY-MM-DD' に加えて毎年の 'MM-DD' も受け付け、
  休業日は 0件でなく予定者を visit・auto=true で入れる（private.care_auto_daycare_closed で判定）。値は空の時だけ '12-31,01-01,01-02,01-03' にする。
  **0016 を当ててからアプリを公開する**（visit は差し替え前の check では保存できない）。与薬チェックの「未」は4つの時間帯とも自動の時刻から15分（眠前は 21:15）。
  入浴の月次表は「訪」の記号と合計の「訪問」列（全＋シには数えない）
- `0041_daycare_stage1.sql`（2026-10-22・代表承認・冪等）: app_settings に input_enabled_daycare（'false'）・bath_records.cancel_reason の check に
  'absent'（同じ名前で差し替え）・daycare_days（1日1行・予定の写し plan_rows jsonb・plan_source kv/none/unknown・update は unknown の行だけ）・
  daycare_attendance（1人1日1件の部分unique・client_key 全体unique・欠席の理由と時刻の check・rev／変更の記録トリガ（day））・
  RPC daycare_plan(p_date)（予定1件ごとに1行・照合 match と重複 dup・bath_resident_id＝12:30 の自動の入浴が行を作る相手（cron と同じ規則）・
  氏名を返さない）・RPC daycare_open_day(p_day, p_staff)（今日だけ・security definer＋private.is_member() の確認。daycare_days に職員の
  直接の insert・update のポリシーは無い＝写しはこの関数だけが書く）・
  RLS＋restrictive の member_only・delete ポリシーなし・Realtime（daycare_attendance。「載っていなければ足す」一時の関数で冪等）。
  vitals・0011・cron・週間計画には触れない。**DB を先に当て、旗は false のまま公開する**（旗を true にする前に min_client_build を上げる）
- `0042_daycare_past_times_office.sql`（2026-10-22・代表者の決定・冪等）: daycare_attendance に BEFORE INSERT／UPDATE のトリガ
  trg_daycare_attendance_past_guard（関数 public.daycare_attendance_past_guard・security definer・0040 の residents_master_guard と同じ作法）。
  役割が field（現場）のログインの、業務日が JST の今日より前の行で、到着・帰宅の時刻が変わる書き込み（時刻つきの追加・時刻の修正・時刻を消す欠席・
  帰宅の取り消し・時刻の入った行の soft delete・業務日の移し替え）を 42501・'daycare_past_times_office_only: …' で止める。office・admin・役割 null
  （所有者・cron・service_role）と my_role() の無い DB は止めない。過去の日の欠席（時刻なし）・欠席の取り消し・備考・入浴は現場も書ける。
  ポリシー・既存の関数は変えない。画面（DaycarePage）は同じ規則で出し分ける（事務所だけ時刻を入れる・直す小窓）
- `0043_daycare_past_guard_more.sql`（2026-10-22・反証レビュー4巡目・冪等）: 0042 の関数 daycare_attendance_past_guard を差し替えるだけ
  （0042 は main に入ったので書き換えない）。現場のログインの、過去の日の時刻の入った行の別の方への付け替え（resident_id）と、取り消した
  時刻の入った行の戻し（deleted_at を空にする）も 42501。**0041 → 0042 → 0043 の順に当てる**
- 日報の発熱者（2026-10-22・代表者の決定）: `fetchDailyReport`・`fetchDailyReports` は発熱者・他症状者の問い合わせだけ `client_key` も読み、
  `DailyReport.daycareVitalIds`（観察のうちデイの測定 dc: の行 id）を添える（行には client_key を載せない）。日報の画面は読み込みで基準値を待ち、
  `dailyFeverObservations`（daycare.ts）で、その日に1回でも発熱（37.5℃以上・タイムラインの「▲発熱」と同じ判定）のあった方のデイの測定だけを
  全部載せる。日報で入れた発熱者はそのまま。温度板・カルテのグラフ・タイムラインは変えない（1日1点を選ぶ・温度で判定する作りで溢れない）
- **適用順は 0001 → 0002 → 0003 → 0004 → 0005**。0003〜0005 は互いに独立だが、
  0003 未適用のまま新UIを配ると「定時以外のバイタル保存」と「食事一覧の読み込み」が失敗する（意図的にフォールバックを作っていない）。
- 2026-10-10 追記: 0017〜0020 の契約は concurrent-entry.md §9（0017）・db-design.md、**0021〜0030（多端末運用の監査の直し）の要旨と適用の順番は
  db-design.md §4 の表**が正本（0026 はアプリの配信が先・0027〜0029 は DB が先・0030 はアプリより先）。0001〜0020 は本番に当たっているので書き換えず、
  直しは新しい番号で足す。流し直しの組（0010→0021・0017→0027・0002→0030）も同じ表
