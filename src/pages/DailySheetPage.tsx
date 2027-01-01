// 日報シート（現行スプレッドシート「申し送り」タブの再現・既定画面）。
// レイアウトの正本: docs/design/sheet-contracts.md §5 を上から順に実装する。
//   日付バー → ［1日ぶんの枠］ヘッダ（施設名・日勤/夜勤日報・出勤者1行・日付）→ 外出者 → 外泊者 →
//   発熱者 → 他症状者 → 日勤申し送り → 黒帯「↓16時以降の記録」→ デイサービス → 夜勤申し送り
//
// 2026-08-28 の追加指示（実物と見比べた管理者の指示。sheet-contracts.md §5 も更新済み）:
//   1) 日付はセルを押すと OS のカレンダーが開く（1〜31 の横並びボタンは撤去）
//   2) 既定は10日ごと表示（1〜10 / 11〜20 / 21〜月末）。1日ごとに太線で囲む
//   3) 別の日を選ぶと、10日表示のままその日へスクロールする（区切りをまたぐ日はその区切りを出す）
//   4) 「1日」表示を選んだ時だけ1日ぶんの表示になる（表示単位は端末ごとに記憶する）
//   5) 文字と余白を詰めてスプシの密度に寄せる（シートの中は --sheet-font で統一）
//   6) 施設長の右に出勤者が横1行（1行に15枠）
//   8) 申し送りのタイトル帯を実物の配色にする（sheet.css の --dsheet-c-*）
//   9) 付帯ブロックは常時表示（折りたたまない）
//  10) 「保存しました」は出さない。保存失敗・競合・未送信は残す
//
// 2026-08-28 の追加指示（第2次・管理者が実物と見比べて出したもの。CSS は sheet.css に用意済み）:
//  11) 付帯ブロック（外出者・外泊者・発熱者・他症状者）の空行は既定1行だけ。以降は「＋行」で足す
//  12) 日付セルは土曜＝濃い水色・日曜＝赤（.sheet-sat / .sheet-sun）。曜日は日付の文字
//      「(土)」「(日)」にも出るので、色は補助（色だけで意味を伝えない）
//  13) 日付ごとの枠の間に余白（sheet.css の .dsheet-day + .dsheet-day。この画面の追加作業は無し）
//  14) 日付セルはクリック・Enter・Space でカレンダーが開く（showPicker()。使えない環境では
//      従来どおりネイティブの日付入力として動く＝押せば入力・キーボードで日付を打てる）
//  15) 夜勤申し送りの記載内容は赤字の太字（.dsheet-night-body）
//  16) 1行おきに薄いグレーの縞（.sheet-alt）。しきい値の色・行の色（NoteColor）・土日の色を
//      持つセルはセル側が上に来る＝縞に負けない（縞は行の器、意味色はセル）
//
// 2026-10-31 の見やすさの改善（本人裁定・案C。sheet-contracts.md §0-2 の表の最後の行。すべて画面だけ＝紙は1pxも変えない）:
//  17) 日報の枠（.dsheet-legible）の中だけ、シートの文字 13→16px・行 23→26px・見出し 24→26px と列幅を差し替える（sheet.css）。
//      バイタル一覧・食事一覧は変えない
//  18) 上部を1段に: アプリの見出し（日報＋施設名）の右に日付バーと検索欄を並べる（表題行の置き場へ DailyHeaderBar を portal）。
//      倍率はここだけ「文字 100% ▾」の選択欄1つ（ZoomSelect）。紙には従来の日付バー（DailyTopBar）を出す
//  19) 日と日の間 32→16px（sheet.css。同日内のブロック間 12px より広い序列は保つ）
//  20) 0件の付帯ブロックは「外泊者 0名〔＋行〕｜他症状者 0名〔＋行〕」の1行にまとめる（SideFoldSummary・空行は隠すだけ＝紙は今のとおり）。
//      指示9（常時表示）は紙にだけ残る
//  21) 発熱者・他症状者の表だけ、器（.dsheet-hscroll）の中で横にずらす。表全体の最小幅は外出者の行の固定列で決める（SHEET_VIEW_MIN_W）
//  22) 倍率の保存値を一度だけ 100% に戻す（lib/zoom.ts の resetZoomOnce）
//
// 10日表示の取得（管理者指示「全件ロードしない」）:
//   fetchDailyReport は1日単位なので、日ごとに取りに行く。
//   ・同時に走らせるのは MAX_PARALLEL_LOADS 件まで（回線の細い現場で一斉に叩かない）
//   ・取得済みの日はこの画面が持つキャッシュから返す（区切りを行き来しても取り直さない）
//   ・自分が書き込んだ日はキャッシュを捨てる（編集前の内容を後から見せない）
//   ・失敗した日はその日の枠だけがエラー表示＋再試行になる（他の日は読めたまま＝部分表示）
//
// この画面の規律（contracts.md §共通規律 / sheet-contracts.md §8）:
//   - supabase へは触れず db.ts の関数だけを呼ぶ。個人情報を console・localStorage に出さない
//   - Tailwind は トークン由来クラスのみ。シートの寸法は sheet.css の CSS 変数を style で参照する
//   - 入力封鎖中（native_input_enabled=false）は編集不可＋理由文。閲覧・既読は可能
//   - 発熱者・他症状者のバイタルは saveVitalEdits（送信待ち → RPC apply_cell_edits の1本・2026-09-23 フェーズ2'）
//     で保存する。書くかどうかはサーバーが欄ごとに決め、送信待ち・止まっている行は pendingRow から読む。
//     サーバーに 0011 が無い間（cells:missing）はバイタルの入力だけを止める（申し送り・外出・出勤者は止めない）
//   - 破壊的操作（行の削除・値の消去）は確認、出勤者の取り消しは Undo
//   - 3状態（ローディング／エラー／空）を持つ。読み取り経路から書き込まない（既読は明示操作のみ）
//   - 「＋行」は空行を足すだけ。本文（申し送り）や値（発熱者・他症状者）が入るまで保存しない
//
// 部品の前提（src/components/sheet.tsx・sheet-contracts.md §4 の署名どおりに呼ぶ）:
//   SheetFrame({children, className?}) / ZoomBar() /
//   SheetCell({value, onCommit?, align?, width?, level?, tone?, placeholder?, multiline?, ariaLabel}) /
//   ColorPicker({value, onChange, ariaLabel})
//   ※ CollapsibleBlock（0件で畳む）は 2026-08-28 の指示9で使わなくなった（付帯ブロックは常時表示）。
//     部品は他画面のために sheet.tsx に残してある（削除しない）。
//   ※ SheetCell が描画する要素の種類（td/div）に依存しないよう、表は div の行で組み、
//     各セルは幅を持つ入れ物で包んでから SheetCell を置く。

import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, ReactNode } from 'react'
import {
  ConfirmDialog,
  ErrorBlock,
  LoadingBlock,
  ModalShell,
  ResidentPickerModal,
  StaffPickerModal,
  useToast,
} from '../components/ui'
// 行の色 → 背景色の対応は sheet.tsx の NOTE_COLOR_CLASS を唯一の正本として使う
// （見本＝ColorPicker の swatch と行の背景が食い違わないようにするため）
import {
  ColorPicker,
  NOTE_COLOR_CLASS,
  readSheetPref,
  SheetCell,
  SheetFrame,
  writeSheetPref,
  ZoomBar,
  ZoomSelect,
} from '../components/sheet'
import {
  DbError,
  discardPendingRow,
  fetchDailyReport,
  fetchLatestVital,
  FORBIDDEN_REASON,
  getAppSetting,
  notifyMastersChanged,
  subscribeMastersChanged,
  getNativeInputGate,
  insertNote,
  insertOuting,
  isQueuePersisted,
  newClientKey,
  pendingRow,
  saveAttendance,
  autoAddAttendance,
  fetchAttendanceForDay,
  hasPendingAttendance,
  saveVitalEdits,
  setOutingEnd,
  softDeleteOuting,
  isSelfWrite,
  subscribeChanges,
  deleteNote,
  deleteVitalEntry,
  MSG_VITAL_DELETE_OFFLINE,
  fetchNoteRows,
  noteDeleted,
  NOTES_PENDING_REASON,
  listUnsentNotes,
  stageNoteEdits,
  pendingNoteCkRows,
  isNoteRpcMissing,
  pendingNoteRows,
  queueSubscribe,
  saveNoteEdits,
  cachedMyRole,
  canUnlockNotes,
  fetchMyRole,
  isNoteLockedError,
  NOTE_LOCKED_MESSAGE,
  subscribeMyRole,
} from '../lib/db'
// 名簿と10日まとめ取りは読み込みの控え（裏での先読み・2026-10-17）を通す（同じ署名・毎回取りに行き、結果を控える）。
// 区切りを開く時は、変更通知で古くなっていない控えの日をこの画面の取り置きへ移して使う（取り置きの世代・捨てる契機は
// 今までどおり。この画面が日を捨てる時は控えにも古いの印を付ける＝区切りを戻った時に編集前の内容を見せない）
import {
  fetchAllResidents,
  fetchAllStaff,
  fetchDailyReports,
  fetchResidentsFromAll,
  fetchResidentTargets,
  fetchStaff,
  markDailyStale,
  peekDailyReport,
} from '../lib/cachedReads'
import { sameValue } from '../lib/dataCache'
import {
  dailyAfterLast,
  dailyBlockDays,
  dailyExtRoom,
  dailyMoveKind,
  dailySplitBlocks,
  dailyWindowDays,
  parseDailyUnit,
} from '../lib/dailyWindow'
import type { DailyUnit } from '../lib/dailyWindow'
import type {
  CellEditInput,
  DailyReport,
  NoteEditField,
  QueuedNoteInsert,
  NoteFirstSent,
  NoteMeta,
  NoteTarget,
  MyRole,
  PendingCellRow,
  PendingNoteRow,
  PresenceHere,
  VitalCellField,
} from '../lib/db'
import { followUpEdits, overlayNote, pendingNoteText, pendingSig, shouldSendBody } from '../lib/noteEdit'
import type { DraftFields } from '../lib/noteEdit'
import { UnsentNotes } from '../components/UnsentNotes'
import { CollapsibleBar } from '../components/CollapsibleBar'
import { NoteHistoryDialog } from '../components/NoteHistoryDialog'
import { focusOf, useCellPresence } from '../hooks/useCellPresence'
import type { CellPresence } from '../hooks/useCellPresence'
import { latestComposing, liveComposing, notePresence, PRESENCE_IDLE_MS, presenceWhoNames } from '../lib/presence'
import type { CellTarget } from '../lib/presence'
import { PresenceSummary, RowBusyMark } from '../components/presence'
import { ConflictResolver, focusAfterResolve, NoteConflictResolver } from '../components/ConflictResolver'
import type {
  ConflictResolution,
  ConflictTarget,
  NoteConflictResolution,
  NoteConflictTarget,
} from '../components/ConflictResolver'
import {
  CELLS_PENDING_REASON,
  fmtTimeValue,
  fmtVitalValue,
  pairOf,
  valuesForBoth,
  VITAL_FIELDS,
  VITAL_FIELD_NAME,
} from '../lib/conflict'
import {
  adoptPendingEdits,
  createRowQueue,
  editBases,
  editValues,
  hasEdits,
  isOlderRow,
  newlyClearedFields,
  reconcileOnLoad,
  recordFieldEdit,
  seenVers,
  settleSent,
} from '../lib/rowSync'
import type { Edits } from '../lib/rowSync'
import type { ConflictColumn, VitalField } from '../lib/conflict'
import { registerUnsaved } from '../lib/leaveGuard'
import {
  adoptDraftRows,
  DRAFT_TAB_ID,
  draftAgeLabel,
  goneMarksFor,
  legacyDraftId,
  markDraftsGone,
  newDraftId,
  parseDraftFile,
  unionDraftRows,
  writeTabRows,
} from '../lib/noteDrafts'
import type { DraftFile, DraftOrigin, DraftRow } from '../lib/noteDrafts'
import { getActorId, touchActivity } from '../lib/actor'
import { addDays, fmtTimeHM, normalizeVitalInput, todayIso, toHalfWidth } from '../lib/format'
import { useRetryWhenOnline } from '../lib/autoDay'
import { createBootBlock } from '../lib/bootBlock'
import type { BootBlock } from '../lib/bootBlock'
import { noteIsNextMorning, noteTimeFor, recordTimeFor, timeSortKey } from '../lib/nextMorning'
// 日報の4機能（2026-10-15 本人回答）: ロックの判定・同じ方の統合・検索・分類（純関数は lib、画面の部品は noteCategory.tsx）
import { lockState, msUntilNextLock } from '../lib/noteLock'
import { reporterLabel } from '../lib/reporterName'
import { groupNotesByResident, noteGroupLines, noteSectionOf } from '../lib/noteGroup'
import type { NoteGroupRow, NoteSection } from '../lib/noteGroup'
import { matchSearch, noteSearchText, parseSearchQuery } from '../lib/noteSearch'
import { normalizeCategories, scheduleColorPatch } from '../lib/noteCategory'
import { COLOR_HEX_CLASS, colorHexStyle } from '../lib/noteColor'
import { noteRowHex, pastSearchPath } from '../lib/decision'
import { plainText } from '../lib/richText'
import { DecisionDialog, DecisionRailButton, DecisionToggle, OfficeRailButton, OfficeToggle } from '../components/DecisionBoard'
import { useNavigate } from 'react-router-dom'
import { reporterPrimary } from '../lib/reporterPick'
// 発熱者・他症状者のバイタル欄の印（A1 平熱との差・A9 SpO2 の個別の下限）。平熱と目標は画面を開いた時に1回読んで控える
// （個別の目標は読み込みの控えを通す＝先読みがもう一度読まない・2026-10-29）
import { fetchUsualTemps, loadVitalThresholds } from '../lib/db'
import { judgeTemp, spo2LevelFor } from '../lib/vitalAlerts'
import { dailyFeverObservations, moveRowStatuses, rekeyHeld } from '../lib/daycare'
import { diaBpLevelBy, pulseLevelBy, sysBpLevelBy, vitalThresholds } from '../lib/vitalThresholds'
import type { VitalThresholds } from '../lib/vitalThresholds'
// 段階2d-2: 個人のバイタルの閾値（発熱者・他症状者の欄の印と、発熱者に載せるデイの測定の選び方）
import { thresholdsLookup } from '../lib/vitalLimits'
import type { ResidentVitalLimit } from '../lib/vitalLimits'
import { useVitalLimits } from '../hooks/useVitalLimits'
import { VitalLimitsFailedNote } from '../components/VitalLimitsFailedNote'
import type { ResidentTargets } from '../lib/vitalAlerts'
import {
  CategoryChips,
  CategoryExtractDialog,
  CategoryToggles,
  ImportanceToggles,
  NoteSearchBar,
} from '../components/noteCategory'
import type { ExtractItem } from '../components/noteCategory'
import {
  IMPORTANCE_LABEL,
  LS,
  NOTE_COLOR_LABEL,
  OUTING_KIND_LABEL,
  SHIFT_LABEL,
  VITAL_RANGE,
  hasNoteAlias,
  noteDisplayName,
} from '../lib/types'
import type {
  Attendance,
  Level,
  Note,
  NoteCategory,
  NoteColor,
  ImportDay,
  Outing,
  OutingKind,
  Resident,
  Shift,
  Staff,
  Vital,
} from '../lib/types'
// 日報の確認欄（その日の日報を読んだ ✔）と未読者欄（2026-11-19・0065）。画面だけ（print:hidden）
import { ReadCheckPanel, UnreadOnlyPanel, UnreadTrailDialog } from '../components/DailyReadCheck'
import { useReadChecks, useUnreadSource } from '../hooks/useReadChecks'
import type { ReadChecksState, UnreadSource } from '../hooks/useReadChecks'
import type { UnreadSummary, UnreadWho } from '../lib/readCheck'
import { buildCheckPanel, buildUnreadSummary } from '../lib/readCheck'
import { attendDisplayNames, attendRedDays, planAutoAttendance, quietAttendanceDay, undoAttendanceRows } from '../lib/attendanceAuto'
import { undoActionSeq } from '../lib/undoKey'
import type { ShowToast } from '../lib/undoKey'

// ══════════════════════════════════════════════════════════════
// 定数・文言
// ══════════════════════════════════════════════════════════════

/** 入力封鎖中（切替日D前）の理由文。ui-design.md §0.5 の定型文をそのまま使う */
const BLOCKED_REASON = '現在はスプレッドシートで記録する期間です（アプリ入力の開始日は施設で決定します）'
/**
 * 入力できるかどうかを**観測できなかった**時（getNativeInputGate が observed:false）の理由文。
 * db.ts が MSG.gateUnknown と DbError('gate-unknown') でこの状態を封鎖中と区別しているので、
 * 画面側も分ける。混同すると、実際には解禁済みかもしれない期間に
 * 「スプレッドシートで記録する期間です」という誤った運用事実を職員に伝えることになる。
 * 画面上部のバナーと行の一言はこの1か所から配る（同じ画面で2つの理由が食い違わないように）。
 */
const GATE_UNKNOWN_REASON =
  '入力できるかどうかを確認できませんでした（通信エラー）。安全のため入力は止めています。電波状態を確認してから「最新に更新」を押してください。'

/**
 * 「他の端末で記録が更新されました」を出す対象の表（この画面が描画するものだけ）。
 * db.ts の REALTIME_TABLES には日報が描画しない meals / fluid_intake も含まれるため、
 * 表名で絞らないと他端末の食事・水分の記録（1日に数百件入る）のたびに案内が出て、
 * 申し送り・出勤者が本当に変わった時の合図として機能しなくなる。
 * 同型の実装は useTimeline.ts の WATCHED_TABLES。
 *
 * note_reads は 2026-09-02 に外した。既読は1件の申し送りに何人も付き、
 * 1日に何十件も流れてくるうえ、増えるのは既読の人数だけで記録の内容は変わらない。
 * 案内を出し続けると、本当に記録が変わった時の合図がその中に埋もれる。
 */
/**
 * 画面を離れていた時間がこれを超えたら、戻った時に「最新に更新」の案内を出す。
 * 短い切替（別アプリを一瞬見る）で毎回出すと、案内そのものが軽んじられる。
 */
const AWAY_STALE_MS = 30_000

const WATCHED_TABLES = new Set(['notes', 'outings', 'vitals', 'attendance'])

/**
 * 表ごとの日付列。変更のあった行のこの列が「いま出している日」に入っている時だけ合図にする。
 * 購読は表ごと（日付では絞れない）なので、ここで絞らないと1か月前の記録を他端末で直しただけでも
 * 「最新に更新」の案内が出る＝画面に出ていない変更で職員の手を止めることになる。
 */
const DAY_COLUMNS: Record<string, readonly string[]> = {
  notes: ['note_on'],
  // 外出・外泊は開始日と帰着日のどちらかが表示中なら関係する（日をまたぐ行を落とさない）
  outings: ['start_on', 'end_on'],
  vitals: ['measured_on'],
  attendance: ['day'],
}

/**
 * 変更通知に添えられる行情報（db.ts の subscribeChanges の第2引数）。
 * 第2引数を渡さない版でも動くよう、受け取り側は省略可として扱う。
 */
interface ChangeInfo {
  event: string
  row: Record<string, unknown> | null
  /**
   * event='RESYNC'（取り直しの合図・db.ts F14）の理由。'resume'（画面に戻った）・'online'（電波が戻った）は、
   * この画面の自前の visibilitychange・online の処理と同じ時に来るので、そちらに任せて二重に扱わない
   */
  resync?: string
}

/**
 * 変更のあった行が、いま画面に出している日のものか。
 * 行情報が無い時（行を渡さない版・行が取れない削除イベント）と、日付列が1つも入っていない時は
 * **合図にする**＝判定できない変更は取り直す側（安全側）へ倒す。
 */
function touchesVisibleDay(
  table: string,
  info: ChangeInfo | undefined,
  days: readonly string[],
): boolean {
  const row = info?.row
  if (row == null) return true
  const cols = DAY_COLUMNS[table]
  if (cols === undefined) return true
  // 外出・外泊は「期間」で各日に出る（fetchDailyReport: start_on ≦ 日 ≦ end_on。帰着日が無ければ
  // 始まった日以降ずっと）。表示中の区切りをまたぐ外泊（例: 8/9〜8/22 を 11〜20 で表示中）も
  // 画面に出ているので、**期間が表示範囲と重なるか**で判定する（開始日・帰着日が範囲内かどうかでは
  // 取りこぼす。2026-09-03 レビュー指摘）
  if (table === 'outings') {
    const start = typeof row['start_on'] === 'string' ? row['start_on'].slice(0, 10) : null
    if (start === null) return true
    const end = typeof row['end_on'] === 'string' ? row['end_on'].slice(0, 10) : null
    const first = days.reduce((a, b) => (a === '' || b < a ? b : a), '')
    const last = days.reduce((a, b) => (b > a ? b : a), '')
    if (first === '' || last === '') return true
    return start <= last && (end === null || end >= first)
  }
  const known = cols.filter((c) => typeof row[c] === 'string')
  if (known.length === 0) return true
  return known.some((c) => days.includes(String(row[c]).slice(0, 10)))
}

/**
 * 外出・外泊がその日の枠に出るか（db.ts の fetchDailyReport・fetchDailyReports と同じ条件:
 * start_on ≦ 日 かつ（帰着日が無い＝帰着未定 か 帰着日 ≧ 日））。F15・F65 で使う
 */
function outingOnDay(start: string, end: string | null, day: string): boolean {
  return start <= day && (end === null || end >= day)
}

/**
 * 変更通知の行が当たる取り置きの日（F15・2026-10-10）。表示していない日の変更でも、その日の取り置きは捨てる
 * （捨てないと、日や区切りを戻した時に古い内容が案内なしに出る＝他の端末の申し送りを見落とす）。
 * 外出・外泊は「始まった日以降の取り置き全部」を当てる（通知の行は変更後の値だけ＝帰着を早めた時に、前の帰着日までの
 * 日に残る写しを当てられないため。外出の通知は1日に数件なので、多めに捨てても取り直しは小さい）。
 * 行が無い・日付列が読めない（判定できない）時は null＝呼び手は表示していない取り置きを全部捨てる（安全側）
 */
function cachedDaysHit(
  table: string,
  row: Record<string, unknown> | null | undefined,
  cached: readonly string[],
): string[] | null {
  if (row == null) return null
  const dayOf = (k: string): string | null => (typeof row[k] === 'string' ? String(row[k]).slice(0, 10) : null)
  if (table === 'outings') {
    const start = dayOf('start_on')
    if (start === null) return null
    return cached.filter((d) => d >= start)
  }
  const cols = DAY_COLUMNS[table]
  if (cols === undefined) return null
  const known = cols.map(dayOf).filter((d): d is string => d !== null)
  if (known.length === 0) return null
  return cached.filter((d) => known.includes(d))
}

/** 外出・外泊の1件の変更（登録＝before なし／帰着の記入＝両方／削除＝after なし）。F65 */
interface OutingChange {
  before: Outing | null
  after: Outing | null
}

/**
 * 外出・外泊の変更を、1日ぶんの一覧へ当てる（F65・2026-10-10）。日報は日ごとに一覧を持つので、自分の日の一覧だけを
 * 直すと、同じ画面の他の日（10日表示の外泊の続きの日）が古いまま残り、古い版から直すと同じ端末なのに「他の端末で
 * 先に更新されました」になっていた。その日に出る（outingOnDay）なら差し替え・足し、出ないなら外す。
 * 変わらない時は同じ配列を返す（描き直さない）
 */
function applyOutingChange(list: Outing[], change: OutingChange, day: string): Outing[] {
  const id = change.after?.id ?? change.before?.id
  if (id === undefined) return list
  const after = change.after
  const had = list.some((o) => o.id === id)
  const show = after !== null && outingOnDay(after.start_on, after.end_on, day)
  if (!had && !show) return list
  if (!show) return list.filter((o) => o.id !== id)
  if (had) return list.map((o) => (o.id === id ? after : o))
  return [...list, after]
}

/** 外出・外泊の変更で取り置きが古くなる最初の日（変更前と変更後の始まった日の早い方。以降の取り置きを捨てる） */
function outingChangeFrom(change: OutingChange): string | null {
  const starts = [change.before?.start_on, change.after?.start_on].filter((s): s is string => typeof s === 'string')
  if (starts.length === 0) return null
  return starts.reduce((a, b) => (b < a ? b : a))
}

/** 外出・外泊の変更を、表示中の各日の枠へ配る口（F65。親が1つ持ち、各日の枠が受け取る） */
interface OutingBus {
  subscribe: (fn: (change: OutingChange) => void) => () => void
  emit: (change: OutingChange) => void
}

function createOutingBus(): OutingBus {
  const fns = new Set<(change: OutingChange) => void>()
  return {
    subscribe(fn) {
      fns.add(fn)
      return () => {
        fns.delete(fn)
      }
    },
    emit(change) {
      for (const fn of [...fns]) fn(change)
    },
  }
}

/**
 * 名前を引く表に使う一覧（F48）。在籍を問わない全員（all）に、在籍者の一覧（active）を重ねる
 * （全員の一覧を読めない・読む前は在籍者だけ＝従来どおり。在籍者は新しく読んだ方を優先する）
 */
function mergeById<T extends { id: number }>(all: readonly T[] | null, active: readonly T[]): T[] {
  if (all === null || all.length === 0) return active as T[]
  const m = new Map<number, T>()
  for (const x of all) m.set(x.id, x)
  for (const x of active) m.set(x.id, x)
  return [...m.values()]
}

const ERR_LOAD =
  '申送を読み込めませんでした（通信エラー）。電波状態を確認してから、再試行してください。記録は消えていません'
const ERR_SAVE =
  '保存できませんでした（通信エラー）。電波状態を確認して、もう一度お試しください。入力は消えていません'
/**
 * 出勤者の保存に失敗した時の定型文。
 * この操作だけは失敗すると画面を保存前へ戻す（チップの並びを推測で残さない）ので、
 * 「入力は消えていません」とは書かず、選び直す行動まで書く。
 */
const ERR_SAVE_ATTENDANCE =
  '出勤者を保存できませんでした（通信エラー）。画面は保存前の状態に戻しました。電波状態を確認してから、もう一度選び直してください'
const ERR_CONFLICT =
  '他の端末で先に更新されました。入力は消えていません。「最新に更新」を押して内容を確認してから、もう一度お試しください'
/** 競合中のバイタルに入力が確定された時（くらべて選ぶまで保存しない＝5画面共通の規約） */
/** 保存が、ほかの端末の値と食い違って止まっている行にまとめられた時（送らない。くらべて選ぶへ誘導する） */
const ERR_BLOCKED_WRITE =
  '他の端末の値と食い違って止まっている保存があります。いまの入力もそこにまとめました（まだ送っていません・入力は消えていません）。「くらべて選ぶ」でどちらを残すか選んでください'
const ERR_CONFLICT_HOLD =
  '他の端末の値と食い違っているため、この入力はまだ保存していません。入力した値は「くらべて選ぶ」の画面に出ます。どちらを残すか選んでください'
/** 最新に更新しても食い違いが残っている時（競合のまま） */
const ERR_CONFLICT_STILL =
  '最新の内容を読み込みましたが、他の端末で先に入った値と食い違っています。入力した値は「くらべて選ぶ」の画面に出ます。どちらを残すか選んでください'
/** サーバーに受け付けられなかった保存（型・範囲の拒否）が送信待ちに残っている時 */
const ERR_REJECTED =
  'サーバーに受け付けられなかった保存があります（入力は消えていません）。値を確かめて「保存し直す」を押してください'
// 2026-10-15: 詳細の窓を外した（削除は行の「✕」だけ）ので、案内の行き先を「✕」に直した
const ERR_EMPTY_BODY = '本文は空にできません。行ごと消す場合は対象の欄の「✕」で削除してください'
const MSG_QUEUED = '⚠ 未送信（電波が戻ると自動で送信します）'
const MSG_NOT_PERSISTED =
  '▲ 送信待ちにしましたが端末に控えを残せませんでした。この画面を閉じずに電波の回復をお待ちください'
/** 送信待ちにした直後の一言。端末に控えを残せていない時は「自動で送信します」と言い切らない（F01） */
const queuedMsg = (): string => (isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED)
/**
 * 保存が成功した行の一言（旧 MSG_SAVED「✓ 保存しました」）は**出さない**（2026-08-28 指示10）。
 * 1行ごとに出すと行間が空いて実物の密度にならないため。
 * 代わりに、成功した時点でその行に残っている失敗・競合の一言を消す（saveOk）。
 * **失敗・競合・未送信は今までどおり出す**（記録が消えたと誤解させないため）。
 */
/** 応答を待つ間に日付を送った時。保存はできているが、今開いている日の記録ではない */
const MSG_SAVED_OTHER_DAY = '保存しました（表示中の日付が変わったため、この画面には出していません）'
/**
 * 応答待ちの行に、重ねて確定が来た時の案内。
 * 同じ行から2回 insert すると同じ内容の行が2本できるため受け付けないが、
 * 黙って捨てると「入力したのに消えた」になるので、必ず理由と次の行動を出す。
 */
const MSG_BUSY = '▲ 前の保存の応答を待っています。数秒後にもう一度お試しください（入力は消えていません）'
const MSG_BUSY_VITAL =
  '▲ 前の保存の応答を待っています。数秒待ってから、この欄をもう一度入力してください（先に確定した値は保存中です）'
/** 値が1つも無い行は作らない（空の観察・症状の行を記録に残さない） */
const MSG_EMPTY_VITAL =
  '▲ 値が入っていないため保存していません。時刻・体温・SpO2・血圧・脈・症状のいずれかを入力してください'
/**
 * 送信待ちに退避済み（locked）の行は取り消せない。
 * 画面から消しても退避した登録は残っていて、電波が戻ると同じ内容が登録される＝
 * 「取り消したのに後から出てくる」を作らないため（消去は保全ゲートの後ろ）。
 */
const MSG_LOCKED_DELETE = '送信待ちのため取り消せません。送信が終わってから、行の削除をしてください'

/** 保存済みの発熱者・他症状者の測定を消せない時（未送信・未解決の入力がある）。2026-10-09 */
const MSG_VITAL_DELETE_BUSY =
  'この方の発熱者・他症状者の欄に、まだ送れていない入力（または食い違いの解決待ち）があります。送信が終わるか「くらべて選ぶ」を済ませてから削除してください'
/** 消そうとした測定の値が、他の端末で直されていた時（消していない） */
const MSG_VITAL_DELETE_CHANGED =
  '他の端末で値が直されていたため、削除しませんでした。いまの値を表示しています。確かめてから、もう一度お試しください'
/** 日付・表示を切り替える前の確認で、書きかけが申し送りだけの時の文言（控えに残って戻ると表示される＝事実どおり） */
const LEAVE_NOTES_TITLE = '書きかけの申し送りがあります'
const LEAVE_NOTES_BODY =
  '書きかけの申し送りは、この端末に残ります（この日に戻ると表示されます）。表示を切り替えてよろしいですか。'

/** 未保存の下書きの種類（'notes'＝申し送りの書きかけだけ／'input'＝バイタル・外出などの入力がある） */
type DirtyKind = 'notes' | 'input'

/** 表の枠の下端と画面下のメインナビの間の余白（px・B1 の余白） */
const FRAME_BOTTOM_GAP_PX = 8

/** 位置合わせ（scrollToDay）の直後に届くスクロールを自分のものとみなす時間（ms・次のフレームまで＋余裕） */
const SELF_SCROLL_GRACE_MS = 120

/** 送信待ちの登録が拒否・競合で止まった行の一言（一覧で選ぶよう案内する。F1） */
const MSG_REG_STOPPED =
  '▲ 登録できなかった申し送りです。上の「送れていない申し送り」で「新しい行として登録」か「取り下げ」を選んでください'
/**
 * ピッカーで選んだのに、その行が画面から無くなっていた時の案内。
 * 黙って捨てると「対象を選んだのに空欄のまま」になるため、理由と次の行動を必ず出す。
 */
/** 控えから戻した書きかけで、一覧に無い記入者の名前が消えた時の一言（名前は端末に残さないため・2026-11-07・仮置き） */
const MSG_REPORTER_NAME_LOST = '▲ 書きかけに書いた記入者の名前は端末に残さないため消えました。記入者を選び直してください'
const MSG_PICK_LOST =
  '▲ 保存が完了したため選択を反映できませんでした。行の対象／記入者をもう一度選んでください'

/** 日報の読み込みで基準値を待つ上限（ms。詰まっても表示を止めない・その時は今の基準で選ぶ） */
const THRESHOLD_WAIT_MS = 1500

/** 3セット並べる発熱者ブロックの1行あたりの枠数（現行スプシの実測） */
const FEVER_SETS = 3

/**
 * 血圧セルの幅。この画面は上下を1つのセルに「151/91」とまとめて出すため、
 * バイタル一覧の血圧2列分（--w-sys ＋ --w-dia）を確保する。
 * 1列分（60px）ではしきい値の記号（↑↑ ↓↓）まで入らず truncate に食われる＝
 * 色だけで意味を伝えることになるため（sheet-contracts.md §8-8）。
 */
const W_BP = 'var(--dsheet-w-bp, calc(var(--w-sys) + var(--w-dia)))'

/**
 * 時刻の列の幅。印刷とこれまでの画面は脈と同じ --w-pulse。日報の画面だけ、見出し「1回目 時」が 16px で切れないよう
 * sheet.css の .dsheet-legible が --dsheet-w-time を持つ（2026-10-31）
 */
const W_TIME = 'var(--dsheet-w-time, var(--w-pulse))'
/**
 * 外出者・外泊者の「登録」の列の幅。印刷とこれまでの画面は記入者と同じ --w-reporter。日報の画面だけ「✓ 登録済」が
 * 16px で1行に収まるよう .dsheet-legible が --dsheet-w-reg を持つ（2026-10-31。申し送りの記入者の列は変えない）
 */
const W_REG = 'var(--dsheet-w-reg, var(--w-reporter))'

/** 発熱者の1セット（時 KT SpO2 BP P）の幅。時は W_TIME（印刷では脈と同じ --w-pulse） */
const W_FEVER_SET = `calc(${W_TIME} + var(--w-pulse) + var(--w-temp) + var(--w-spo2) + ${W_BP})`
/**
 * シート（器）の最小幅。いちばん列の多い発熱者ブロック（ブロック名＋氏名＋3セット）の固定列の合計に、
 * 1日ぶんの太線枠（--sheet-rule-bold × 2）を足した値。
 * **器の幅をこの確定値と画面幅だけで決める**ことで、幅の計算に中身の文字の長さが入らなくなる＝
 * 申し送りの長文でシート全体が横に伸びず、伸びるのは行の高さだけになる
 * （sheet-contracts.md §5「長文は行が伸びる（clamp しない）」）。
 */
const SHEET_MIN_W = `calc(var(--w-block) + var(--w-name) + ${W_FEVER_SET} * ${FEVER_SETS} + var(--sheet-rule-bold) * 2 + var(--dsheet-del-cols, 0px))`
/**
 * 器に当てる最小幅（2026-10-31 本人裁定・案C）。画面では日報の枠（.dsheet-legible）が --dsheet-sheet-min-w を持ち、
 * 発熱者・他症状者を除いた表の固定列で決まる（その2つは自分の器 .dsheet-hscroll の中で横にずらす＝sheet.css）。
 * 印刷ではその変数が無いので従来の SHEET_MIN_W のまま（紙の幅・改ページを変えない）
 */
const SHEET_VIEW_MIN_W = `var(--dsheet-sheet-min-w, ${SHEET_MIN_W})`
/**
 * 発熱者・他症状者の器の中の箱の最小幅（画面だけ・sheet.css の .dsheet-hscroll-in）。発熱者の固定列（ブロック名＋氏名＋3回分＋「✕」の列）の合計。
 * 他症状者も同じ箱に入れて、発熱者の1回目と列と線をそろえたまま一緒に横へずれる
 */
const FEVER_MIN_W = `calc(var(--w-block) + var(--w-name) + ${W_FEVER_SET} * ${FEVER_SETS} + var(--dsheet-del-cols, 0px))`
/**
 * 発熱者の各回の後ろに足した「✕」の列（DelColCell・2026-10-09）の幅の合計。画面だけ器の最小幅に足す
 * （足さないと、いちばん広い発熱者の行が器からはみ出し、.dsheet-body の content-visibility で切れて
 * 3回目の血圧・脈まで届かなくなる）。印刷では 0（列も紙に出さない＝紙の幅・倍率は従来どおり）
 */
/** 「✕」の列の幅（2026-10-09 本人指示「幅は狭くてもよいので、少しでも他の列に余力を振って」で 44px→24px×倍率） */
const DEL_COL_W = 'calc(1.5rem * var(--sheet-zoom, 1))'
const SHEET_DEL_COLS_CLASS = '[--dsheet-del-cols:calc(1.5rem*var(--sheet-zoom,1)*3)] print:[--dsheet-del-cols:0px]'
/**
 * 日報の画面だけ、血圧の列を 84px（倍率に追従）に縮める（2026-10-09 本人裁定「血圧の枠を左右に縮めて」）。
 * 一番長い表示「300/200↑↑」の実測 83px（文字100%・余白と罫線込み）に 1px の余裕。文字200% は rem で一緒に広がる。
 * バイタル一覧と共有の --w-sys・--w-dia には触らない（この器の中だけの変数）。印刷では従来の幅（--w-sys ＋ --w-dia）に戻す
 */
const SHEET_BP_W_CLASS = '[--dsheet-w-bp:calc(5.25rem*var(--sheet-zoom,1))] print:[--dsheet-w-bp:calc(var(--w-sys)+var(--w-dia))]'

/**
 * ブロックごとに最初から出しておく空の入力行の数。
 * 2026-08-28 の追加指示11で **すべて1行**にした（旧: 外出4・外泊2・発熱4・他症状4）。
 * 足りない時はブロック見出しの「＋行」で増やす。
 * 保存済みの行と「＋行」で足した行を合わせてこの数に満たなければ、空行で埋める
 * ＝保存済みの行がある日は空行を出さず、「＋行」を押した時だけ入力欄が増える。
 * 空行は値が入るまで保存しない（空データを作らない）ので、記録は増えない。
 */
const MIN_ROWS = { outing: 1, overnight: 1, fever: 1, symptom: 1, note: 1 } as const

/** 付帯ブロックの種類（0件の時に画面で1行にまとめる単位・2026-10-31） */
type SideKind = 'outing' | 'overnight' | 'fever' | 'symptom'
/** まとめた1行に並べる順と名前（表の上から下の順） */
const SIDE_FOLD_ORDER: readonly { kind: SideKind; title: string }[] = [
  { kind: 'outing', title: '外出者' },
  { kind: 'overnight', title: '外泊者' },
  { kind: 'fever', title: '発熱者' },
  { kind: 'symptom', title: '他症状者' },
]
/** 付帯ブロックの section の id（〔＋行〕で開いた後に、その空行へフォーカスを移すため） */
function foldSectionId(day: string, kind: SideKind): string {
  return `cl-side-${day}-${kind}`
}

/**
 * 0件の付帯ブロックを画面で畳むか（2026-10-31 本人裁定・純関数）。畳むのは次の全部がそろうブロックだけ:
 *   ・この日の表示の間に一度も画面に出ていない（shown に無い）。一度出たブロック（保存済みの行があった・〔＋行〕で開いた）は、
 *     その後に0件へ戻っても畳まない＝セルの中で打ちかけの文字（SheetCell の内部の下書き）がある間に、他の端末の削除などで
 *     ブロックごと隠れることが無い（2026-10-31 反証レビュー）。中のセルにフォーカスが入るのは出ている時だけなので、これに含まれる
 *   ・保存済みの行が0件
 *   ・その種類の書きかけの行が全部空（送信待ち locked・行の一言 status・値のどれも無い）
 *   ・発熱者・他症状者は、その種類の止まっている入力（競合・他の端末で取り消された入力の控え）が無い
 */
function foldedSides(x: {
  shown: ReadonlySet<SideKind>
  counts: Readonly<Record<SideKind, number>>
  outingDrafts: readonly OutingDraft[]
  vitalDrafts: readonly VitalDraft[]
  /** 止まっている入力の種類（HeldVital.base.kind） */
  heldKinds: readonly string[]
  status: Readonly<Record<string, unknown>>
}): Record<SideKind, boolean> {
  const outingClean = (d: OutingDraft) =>
    !d.locked &&
    x.status[d.key] === undefined &&
    d.residentId == null &&
    d.place.trim() === '' &&
    d.startAt === '' &&
    d.endText === '' &&
    d.companion.trim() === ''
  const vitalClean = (d: VitalDraft) =>
    !d.locked &&
    x.status[d.key] === undefined &&
    d.residentId == null &&
    d.symptom.trim() === '' &&
    !d.sets.some((v) => v.at || v.temp || v.spo2 || v.bp || v.pulse)
  const heldOf = (symptom: boolean) => x.heldKinds.some((k) => (k === 'symptom') === symptom)
  return {
    outing:
      !x.shown.has('outing') &&
      x.counts.outing === 0 &&
      x.outingDrafts.every((d) => d.kind !== 'outing' || outingClean(d)),
    overnight:
      !x.shown.has('overnight') &&
      x.counts.overnight === 0 &&
      x.outingDrafts.every((d) => d.kind !== 'overnight' || outingClean(d)),
    fever:
      !x.shown.has('fever') &&
      x.counts.fever === 0 &&
      !heldOf(false) &&
      x.vitalDrafts.every((d) => d.kind !== 'observation' || vitalClean(d)),
    symptom:
      !x.shown.has('symptom') &&
      x.counts.symptom === 0 &&
      !heldOf(true) &&
      x.vitalDrafts.every((d) => d.kind !== 'symptom' || vitalClean(d)),
  }
}

/**
 * 取り置きを上限まで減らす（Map の入れた順＝古い順に捨てる）。表示中の日は捨てない（2026-12-09 反証レビュー: 区切りを行き来した後に
 * 続きを足すと、表示中の日が先に捨てられ、1日の読み直しのたびにその区切りを取り直していた）
 */
function trimDayCache<T>(cache: Map<string, T>, visible: readonly string[]): void {
  if (cache.size <= MAX_CACHE_DAYS) return
  const keep = new Set(visible)
  for (const d of [...cache.keys()]) {
    if (cache.size <= MAX_CACHE_DAYS) break
    if (!keep.has(d)) cache.delete(d)
  }
}

/** 続きの日の見張り: 下の端がこの px 手前まで来たら足す・条件がそろうまで確かめ直す間隔と回数（2026-12-09） */
const MORE_MARGIN_PX = 240
const MORE_RETRY_MS = 400
const MORE_RETRY_MAX = 150

/** 同時に走らせる日報取得の上限（回線の細い現場で10日ぶんを一斉に叩かない） */
const MAX_PARALLEL_LOADS = 3
/** 画面が保持する取得済みの日の上限（超えたら古い順に捨てる）。表示の最大（3区切り＝33日）より多く持つ（表示中の日を捨てない・2026-12-09） */
const MAX_CACHE_DAYS = 40

/** 表示単位（10日 / 20日）。既定は10日（2026-08-28 指示2・4）。1日は 2026-12-09 本人指示で20日に変えた（lib/dailyWindow） */
type SheetUnit = DailyUnit

const VITAL_FIELD_LABEL: Record<'temp' | 'sys_bp' | 'dia_bp' | 'pulse' | 'spo2', string> = {
  temp: '体温',
  sys_bp: '血圧（上）',
  dia_bp: '血圧（下）',
  pulse: '脈拍',
  spo2: 'SpO2',
}

/**
 * セル内ボタン（対象・記入者・詳細・登録）の当たり判定。
 * 拡張量の判断は sheet.css の .sheet-hit（--sheet-hit-pad）に預ける＝共通部品 SheetCell と同じ。
 * この画面の行は .sheet-dense の中にあるので**拡張量は常に 0px**になる：申し送りの行は縦に連続していて、
 * 上下へ広げると隣の行とヒットが重なり「1つ下の行の編集・詳細が開く」＝記録の取り違えになるため
 * （sheet.css 冒頭の裁定3）。押しやすさは ZoomBar（125/150%）と aria-label で担保する。
 */
const CELL_HIT = 'sheet-hit'

/**
 * 行の中に置くボタンの高さ。
 * tokens.css の `:where(button,…){min-height:44px}` をそのままにすると、
 * 23px の申し送り行がボタン1つで 45px に広がり、スプシの密度が再現できない
 * （当たり判定は行の見た目を変えずに ::before で下方向へ広げる。詰まった行で 44px に届かない分は
 *  表示倍率 200% を選べば行高 44px になる＝ZOOM_STEPS の注記のとおり）。
 */
const ROW_BTN_STYLE: CSSProperties = { minHeight: 'var(--sheet-row-h-note)' }

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 参照の同一性を保つための空配列 */
const NO_RESIDENTS: Resident[] = []
const NO_STAFF: Staff[] = []
/** 今の時刻（端末の時計・0時からの分） */
function minutesNow(): number {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}
/** 未読の人がいない日（確認欄の赤い印を出さない） */
const NO_UNREAD: ReadonlySet<number> = new Set<number>()

// ══════════════════════════════════════════════════════════════
// 小さなヘルパ（純関数）
// ══════════════════════════════════════════════════════════════

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 利用者の表示名。マスタ未取得時も氏名を作らず ID 表記に落とす */
function residentName(r: Resident | undefined, id: number | null): string {
  if (r) return r.name
  return id == null ? '' : `利用者ID ${id}`
}

/**
 * 申し送りの対象の表示名（2026-09-01 指示）。
 * 「申し送りでの表示名」が設定されていればそれ、無ければマスタの氏名。
 * ★同じ画面でも申し送り以外（外出者・外泊者・発熱者・他症状者）は residentName のまま
 *   ＝マスタの氏名を出す。効かせる範囲を広げない。
 */
function noteTargetName(r: Resident | undefined, id: number | null): string {
  if (r) return noteDisplayName(r)
  return id == null ? '' : `利用者ID ${id}`
}

/**
 * 表の幅が画面より広い時（狭い画面）でも、行の下の一言・送れていない申し送りの一覧が画面の中に収まるようにする
 * （横にずらしても左端に留め、幅を画面に収める。広い画面では幅いっぱいのまま＝見た目は変わらない）
 */
/** 未読の日へ移った後、目的の日の頭に合わせ続ける時間（2026-11-19・その間に上の日が描かれて位置がずれるため） */
const JUMP_HOLD_MS = 2500
/** 指示・決定事項の〔リンク〕で記事へ移る時に、その記事の行が描かれるのを待って位置を合わせ続ける長さ（日の読み込みを待つため長め） */
const NOTE_JUMP_HOLD_MS = 6000

const NARROW_STICKY: CSSProperties = {
  position: 'sticky',
  left: 0,
  // 幅は日報の枠（表の表示領域）に収める（--dsheet-view-w は枠の実測の内幅。左のナビがある広い画面・大きい文字でも
  // 右端が枠の外に出ない＝F3）。実測が無い時は従来の画面幅基準
  maxWidth: 'calc(var(--dsheet-view-w, calc(100vw - 12px)) - 4px)',
}

/** 保存済みの申し送りで直せる欄（送った欄だけ書き、他はサーバーの値を温存する） */
type NotePatch = Partial<
  Pick<
    Note,
    | 'body'
    | 'resident_id'
    | 'importance'
    | 'color'
    | 'after16'
    | 'occurred_at'
    | 'reporter_id'
    | 'reporter_name'
    | 'role_tags'
    | 'shift'
    | 'categories'
    | 'color_hex'
    | 'decision'
    | 'decision_keep'
    | 'office_notice'
  >
>

/** 送信待ちの登録の行に、登録後の変更（notes#ck:<ck>）の値を重ねる（同じなら元の行のまま） */
function overlayDraft<T extends DraftFields>(d: T, v: Record<string, unknown>): T {
  const next = { ...d }
  if (typeof v.body === 'string') next.body = v.body
  if ('resident_id' in v) next.residentId = (v.resident_id as number | null) ?? null
  if ('reporter_id' in v) next.reporterId = (v.reporter_id as number | null) ?? null
  if ('reporter_name' in v) next.reporterName = typeof v.reporter_name === 'string' ? v.reporter_name : null
  if ('color' in v) next.color = (v.color as NoteColor | null) ?? null
  // 分類（2026-10-15）: 送信待ちの登録の行へ積んだ分類を重ねる（読めない値は重ねない）
  if ('categories' in v) {
    const c = normalizeCategories(v.categories)
    if (c !== null) next.categories = c
  }
  const same =
    next.body === d.body &&
    next.residentId === d.residentId &&
    next.reporterId === d.reporterId &&
    (next.reporterName ?? null) === (d.reporterName ?? null) &&
    next.color === d.color &&
    JSON.stringify(next.categories ?? []) === JSON.stringify(d.categories ?? [])
  return same ? d : next
}

/** 送信待ちに添える控え（どの日・区分・対象の行か。「送れていない申し送り」の一覧・〔新しい行として…〕に使う） */
function noteMetaOf(n: Note): NoteMeta {
  return { note_on: n.note_on, shift: n.shift, resident_id: n.resident_id, after16: n.after16 }
}

function staffName(s: Staff | undefined, id: number | null): string {
  if (s) return s.name
  return id == null ? '' : `職員ID ${id}`
}

/** 居室の数値順（数字が無い部屋は末尾）。VitalsGridPage と同じ並び方 */
function cmpResident(a: Resident, b: Resident): number {
  const na = Number((a.room ?? '').replace(/[^0-9]/g, ''))
  const nb = Number((b.room ?? '').replace(/[^0-9]/g, ''))
  const va = Number.isFinite(na) && (a.room ?? '') !== '' ? na : Number.MAX_SAFE_INTEGER
  const vb = Number.isFinite(nb) && (b.room ?? '') !== '' ? nb : Number.MAX_SAFE_INTEGER
  if (va !== vb) return va - vb
  return a.id - b.id
}

function outOfRange(field: keyof typeof VITAL_RANGE, v: number): boolean {
  const [lo, hi] = VITAL_RANGE[field]
  return v < lo || v > hi
}

/**
 * 書式・範囲のエラー文。**保存済みの行では打った文字が残らない**（セルはサーバーの値へ戻る）ので、
 * 「入力は消えていません」とは書かず、入れ直す行動まで書く（下書き行では入力は残る）。
 */
function rangeMsg(field: keyof typeof VITAL_RANGE): string {
  const [lo, hi] = VITAL_RANGE[field]
  return `▲ ${VITAL_FIELD_LABEL[field]}は ${lo}〜${hi} の範囲で入力してください（保存していません。もう一度入力してください）`
}

type NumResult = { ok: true; value: number | null } | { ok: false; message: string }

/** 数値セルの入力を正規化する。空文字は「消す」意思として null を返す */
function parseNum(raw: string, field: keyof typeof VITAL_RANGE): NumResult {
  const s = toHalfWidth(raw)
  if (s === '') return { ok: true, value: null }
  const v = normalizeVitalInput(s, field)
  if (v === null) {
    return {
      ok: false,
      message: `▲ ${VITAL_FIELD_LABEL[field]}は数字で入力してください（保存していません。もう一度入力してください）`,
    }
  }
  if (outOfRange(field, v)) return { ok: false, message: rangeMsg(field) }
  return { ok: true, value: v }
}

type BpResult = { ok: true; sys: number | null; dia: number | null } | { ok: false; message: string }

/** 「120/80」形式の血圧セル。片方だけの入力も受ける */
function parseBp(raw: string): BpResult {
  const s = toHalfWidth(raw).replace(/／/g, '/')
  if (s === '') return { ok: true, sys: null, dia: null }
  const parts = s.split('/')
  const sysRes = parseNum(parts[0] ?? '', 'sys_bp')
  if (!sysRes.ok) return { ok: false, message: sysRes.message }
  const diaRes = parseNum(parts[1] ?? '', 'dia_bp')
  if (!diaRes.ok) return { ok: false, message: diaRes.message }
  if (sysRes.value === null && diaRes.value === null) {
    return {
      ok: false,
      message: '▲ 血圧は「120/80」のように入力してください（保存していません。もう一度入力してください）',
    }
  }
  return { ok: true, sys: sysRes.value, dia: diaRes.value }
}

function fmtBp(sys: number | null, dia: number | null): string {
  if (sys == null && dia == null) return ''
  return `${sys ?? ''}/${dia ?? ''}`.replace(/\/$/, '')
}

type TimeResult = { ok: true; value: string | null } | { ok: false; message: string }

/** 「9:30」「0930」「9」→ 'HH:MM'。空文字は null（未記入） */
function parseHM(raw: string): TimeResult {
  const s = toHalfWidth(raw).replace(/[:：]/g, ':')
  if (s === '') return { ok: true, value: null }
  const m = /^(\d{1,2}):?(\d{2})?$/.exec(s)
  if (!m) {
    return {
      ok: false,
      message: '▲ 時刻は「9:30」のように入力してください（保存していません。もう一度入力してください）',
    }
  }
  const h = Number(m[1])
  const mi = m[2] === undefined ? 0 : Number(m[2])
  if (h > 23 || mi > 59) {
    return {
      ok: false,
      message: '▲ 時刻は 0:00〜23:59 で入力してください（保存していません。もう一度入力してください）',
    }
  }
  return { ok: true, value: `${pad2(h)}:${pad2(mi)}` }
}

type DayTimeResult = { ok: true; on: string | null; at: string | null } | { ok: false; message: string }

/** 「8/30 10:30」「10:30」→ 日付＋時刻。日付が無ければ基準日を使う */
function parseDayTime(raw: string, baseIso: string): DayTimeResult {
  const s = toHalfWidth(raw).replace(/[:：]/g, ':').replace(/\s+/g, ' ').trim()
  if (s === '') return { ok: true, on: null, at: null }
  const parts = s.split(' ')
  const first = parts[0] ?? ''
  if (first.includes('/')) {
    const md = /^(\d{1,2})\/(\d{1,2})$/.exec(first)
    if (!md) return { ok: false, message: '▲ 日時は「8/30 10:30」のように入力してください' }
    const year = Number(baseIso.slice(0, 4))
    const mm = Number(md[1])
    const dd = Number(md[2])
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
      return { ok: false, message: '▲ 日付が正しくありません。「8/30 10:30」のように入力してください' }
    }
    const time = parseHM(parts[1] ?? '')
    if (!time.ok) return { ok: false, message: time.message }
    return { ok: true, on: `${year}-${pad2(mm)}-${pad2(dd)}`, at: time.value }
  }
  const time = parseHM(first)
  if (!time.ok) return { ok: false, message: time.message }
  return { ok: true, on: baseIso, at: time.value }
}

/** 到着（日付＋時刻）の表示。基準日と同じ日なら時刻だけにする（スプシと同じ見せ方） */
function fmtDayTime(on: string | null, at: string | null, baseIso: string): string {
  if (on == null && at == null) return ''
  const time = fmtTimeHM(at)
  if (on == null || on === baseIso) return time
  const [, m, d] = on.split('-')
  return `${Number(m)}/${Number(d)} ${time}`.trim()
}

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土'] as const

/** 要約の行で日報のバイタルの欄を言う言葉（他の端末が入力中の欄。Presence） */
const DAILY_VITAL_WORD: Record<string, string> = {
  measured_at: '時刻',
  temp: '体温',
  spo2: 'SpO2',
  sys_bp: '血圧',
  dia_bp: '血圧',
  pulse: '脈',
  symptom: '症状',
}

/**
 * シート内の日付表記（実物と同じ「26年8月28日(金)」）。
 * format.ts の fmtDayLabel は「8/28（金）」で、実物の帳票とは書式が違うためここで組み立てる
 * （format.ts は変更禁止ファイル）。壊れた値はそのまま返す（画面を落とさない）。
 */
function fmtSheetDay(iso: string): string {
  if (!ISO_DATE_RE.test(iso)) return iso
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  const dt = new Date(y, m - 1, d)
  return `${pad2(y % 100)}年${m}月${d}日(${WEEKDAY[dt.getDay()]})`
}

/**
 * 記載欄のタイトル帯だけで使う短い日付（「8/28(金)」）。
 * 帯は1行の高さしか無く、「26年8月28日(金)」だと日付だけで折り返して
 * 欄の名前（夜勤申し送り 等）が2行目に落ちていた（2026-08-28 指示で簡略化）。
 * どの日かはヘッダの日付欄と枠（.dsheet-day）が示すので、帯は月日と曜日で足りる。
 * 壊れた値はそのまま返す（画面を落とさない）。
 */
/**
 * 取込台帳の時刻（ISO）を「M/D HH:MM」に。読めない値は空文字（表示しない）。
 * 鮮度の目安なので秒は出さない。端末の時間帯で出す（施設内の端末はすべて同じ地域）。
 */
function fmtStamp(iso: string | null | undefined): string {
  if (typeof iso !== 'string' || iso === '') return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function fmtSheetDayShort(iso: string): string {
  if (!ISO_DATE_RE.test(iso)) return iso
  const m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  const dt = new Date(Number(iso.slice(0, 4)), m - 1, d)
  return `${m}/${d}(${WEEKDAY[dt.getDay()]})`
}

/**
 * 土日の日付セルに付ける色（指示12・sheet.css の .sheet-sat / .sheet-sun）。
 * 平日は色を付けない。壊れた値でも落とさず「色なし」を返す。
 * 曜日は日付の文字（土）（日）にも出るので、この色はあくまで補助
 * （色だけで意味を伝えない＝介護現場要件4）。
 */
function weekendClass(iso: string): string {
  if (!ISO_DATE_RE.test(iso)) return ''
  const dt = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
  const d = dt.getDay()
  return d === 6 ? 'sheet-sat' : d === 0 ? 'sheet-sun' : ''
}

/**
 * 1行おきの縞（指示16・sheet.css の .sheet-alt）。
 * index は「保存済みの行 → 追加した行」を通した 0 始まりの並び順で、
 * 偶数行（画面の2行目・4行目…＝index が奇数）に縞を敷く。
 * **縞は行（器）が持ち、意味のある色はセルが持つ**ので、しきい値の色・行の色・土日の色は
 * セル側が上に描かれて縞に負けない。
 */
function altClass(index: number): string {
  return index % 2 === 1 ? 'sheet-alt' : ''
}

/** 保存済みの表示単位を既知値照合で読む（前の版の '1'〔1日〕・未知値・参照不能は既定の10日へ） */
function readUnit(): SheetUnit {
  return parseDailyUnit(readSheetPref(LS.sheetDays, 'daily'))
}

/**
 * 同時に走らせる非同期処理の数を絞る（10日ぶんの取得を一斉に投げない）。
 * 上限に達している間は待ち行列に並べ、1つ終わるごとに次を通す。
 */
function makeLimiter(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T,>(job: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    active += 1
    try {
      return await job()
    } finally {
      active -= 1
      const next = waiting.shift()
      if (next) next()
    }
  }
}

function errText(err: unknown): string {
  if (err instanceof DbError) return err.message
  return ERR_SAVE
}

/** 血圧セルに出す記号は、上下のうち重い方を採る（記号は LEVEL_MARK 側で付く）。t＝その方のその日の基準（段階2d-2） */
function bpLevel(sys: number | null, dia: number | null, t: VitalThresholds = vitalThresholds()): Level {
  const a = sysBpLevelBy(sys, t)
  const b = diaBpLevelBy(dia, t)
  const weight = (l: Level): number =>
    l === 'danger-high' || l === 'danger-low' ? 2 : l === 'warn-high' || l === 'warn-low' ? 1 : 0
  return weight(a) >= weight(b) ? a : b
}

// ══════════════════════════════════════════════════════════════
// 行モデル
// ══════════════════════════════════════════════════════════════

/** 行に添える一言（保存結果・入力エラー）。色だけでなく記号を必ず含める */
interface RowStatus {
  tone: 'ok' | 'warn' | 'danger'
  text: string
}

/**
 * バイタルの入力の控え（この画面のセルはサーバーの値を描くので、入力はここに残す）。
 * 構造規約 R-E〜R-G の共通の仕組み（src/lib/rowSync.ts）で扱う。edits は欄ごとの値と、
 * 編集を始めた時にセルに出ていた値（基準）。保存に成功した欄だけ欄単位で消える。
 * mode=pending  … 保存の順番待ち・応答待ち（止まっていない）
 * mode=conflict … 他の端末の値と食い違っている（くらべて選ぶまで保存しない）
 * mode=unsaved  … 食い違いは無いが、まだ保存していない（〔保存し直す〕で送る）
 * mode=orphan   … 行そのものが見当たらない（他の端末で取り消された）。値と〔新しい行として保存〕〔取り下げる〕を出す
 */
interface HeldVital {
  rowKey: string
  mode: 'pending' | 'conflict' | 'unsaved' | 'orphan'
  /** 最後に見えていた行（種別・利用者・日付と、くらべる画面の既定の値） */
  base: Vital
  edits: Edits<string>
}

/** 送信待ち（止まっている行・送信待ちの重ね表示）から「あなたの入力」として載せる欄（5項目・時刻・症状） */
const HELD_ADOPT_FIELDS: readonly string[] = [...VITAL_FIELDS, 'measured_at', 'symptom']

/** 保存済みのバイタル（発熱者・他症状者）の行の指し方。日報の行は行 id で指す */
function vitalTargetOf(id: number): { routine: false; id: number } {
  return { routine: false, id }
}

/**
 * 送信待ちで止まっている行（競合・拒否）の値を、その行の控えの「あなたの入力」として取り込む。
 * 控えに既に編集のある欄は控えの値を残す。基準は送信待ちの基準
 */
function adoptPendingVital(edits: Edits<string>, p: PendingCellRow): Edits<string> {
  // 血圧は組で取り込む（相方を「値＝基準」で送っていても落とさない＝第3段 #3）
  return adoptPendingEdits(HELD_ADOPT_FIELDS, edits, p)
}

/**
 * 保存済みバイタルの行のキー（画面の行 → 一言・くらべて選ぶボタンの出し先）。
 * 他症状者は1件1行、発熱者は同じ利用者の観察を id 順に最大3枠ずつ1行にまとめる（buildFeverRows と同じ）
 */
function vitalRowKey(v: Vital, observations: Vital[]): string {
  if (v.kind === 'symptom') return `s${v.id}`
  const mine = observations.filter((x) => x.resident_id === v.resident_id).sort((a, b) => a.id - b.id)
  const i = Math.max(0, mine.findIndex((x) => x.id === v.id))
  return `f${v.resident_id}-${Math.floor(i / FEVER_SETS)}`
}

/** 控えの値（利用者が実際に編集した欄だけ。時刻の欄を編集した時は measured_at も入る） */
function heldMine(c: HeldVital): Partial<Omit<Vital, 'id' | 'rev'>> {
  return editValues(c.edits) as Partial<Omit<Vital, 'id' | 'rev'>>
}

/** 控えの比べる列: 5項目＋利用者が編集した時刻（自動の時刻は比べない）＋症状 */
function heldFields(c: HeldVital): string[] {
  const out: string[] = [...VITAL_FIELDS]
  if (c.edits.measured_at !== undefined) out.push('measured_at')
  if (c.base.kind === 'symptom' || c.edits.symptom !== undefined) out.push('symptom')
  return out
}

/** 控えの値を「体温 37.2℃・測定時刻 9:05」の形にする */
function describeHeldValues(mine: Partial<Omit<Vital, 'id' | 'rev'>>, fields: string[]): string {
  const m = mine as Record<string, unknown>
  return fields
    .map((f) =>
      f === 'symptom'
        ? `症状「${String(m.symptom ?? '')}」`
        : f === 'measured_at'
          ? `測定時刻 ${fmtTimeValue(m.measured_at)}`
          : `${VITAL_FIELD_NAME[f as VitalField]} ${fmtVitalValue(f as VitalField, m[f])}`,
    )
    .join('・')
}

/** 食い違いの併記（「体温（先の値 37.0℃／あなたの入力 37.2℃）」） */
function describeHeldCols(columns: ConflictColumn<string>[]): string {
  const fmt = (f: string, v: unknown): string =>
    f === 'symptom'
      ? typeof v === 'string' && v !== ''
        ? `「${v}」`
        : '未入力'
      : f === 'measured_at'
        ? fmtTimeValue(v)
        : fmtVitalValue(f as VitalField, v)
  const name = (f: string): string =>
    f === 'symptom' ? '症状' : f === 'measured_at' ? '測定時刻' : VITAL_FIELD_NAME[f as VitalField]
  return columns
    .map((c) => `${name(c.field)}（先の値 ${fmt(c.field, c.theirs)}／あなたの入力 ${fmt(c.field, c.mine)}）`)
    .join('・')
}

/** 行が見当たらない控えの見出しの id（フォーカスの戻り先） */
function orphanId(day: string, vitalId: number): string {
  return `ds-orphan-${day}-${vitalId}`
}

/** バイタルの行の氏名の id（食い違いを解決した後のフォーカスの戻り先） */
function vitalNameId(day: string, rowKey: string): string {
  return `ds-vname-${day}-${rowKey}`
}

interface NoteDraft {
  key: string
  shift: Shift
  after16: boolean
  residentId: number | null
  /** 対象を一度でも選んだか（未選択と「全体」を区別する） */
  targetPicked: boolean
  body: string
  reporterId: number | null
  /**
   * 一覧に無い記入者の名前（2026-11-07 本人指示・0058）。職員（reporterId）を選んだ時は空。
   * 氏名なので端末の控え（cl_dailyDraft）には書かない（draftData が外す＝再読み込みすると、この名前だけ消える）
   */
  reporterName?: string | null
  /**
   * 一覧に無い記入者の名前を書いていたが、控えから戻したので名前が消えた印（名前そのものは控えに残さない・2026-11-07）。
   * この印のある書きかけは、記入者を選び直すまで登録しない（記入者の空いた行を黙って登録しない）
   */
  reporterNameLost?: boolean
  color: NoteColor | null
  /**
   * 分類（2026-10-15 本人回答・0032）。分類窓で選ぶ。登録の時に一緒に送る。省略＝選んでいない（[] と同じ）。
   * 控え（cl_dailyDraft）にも残る（6値だけ・readNoteDraft が既知値で読み直す）
   */
  categories?: NoteCategory[]
  /** 送信待ちに退避した行。同じ内容を二重に登録しないため編集を止める */
  locked: boolean
  /** 書きかけの行の印（端末の控え cl_dailyDraft の中で、別のタブの同じ行と見分ける・2026-09-29） */
  did?: string
  /** 別のタブの書きかけを引き継いだ時の元の行（noteDrafts.ts の DraftRow.from） */
  from?: DraftOrigin[]
  /**
   * 送信待ちの登録の行（locked）の登録の冪等キー（2026-09-29 第3巡）。この行へ加えた変更は notes#ck:<ck> に積み、
   * 登録の op の中身は書き換えない。端末の控え（cl_dailyDraft）には書かない（登録は cl_sendQueue にある）
   */
  ck?: string
  /**
   * その冪等キー（ck）で最初に送った登録の中身（本文・対象・記入者・色）。ck と一緒に控えへ残し、確定し直す時に
   * 基準として渡す（再読み込みの後も自分どうしで競合しない・R6-3）。旧版の読み手は知らない欄として読み飛ばす
   */
  firstSent?: NoteFirstSent
  /**
   * 記入者を本人が選んだ印（2026-09-29）。本文が空の書きかけを控えから戻す時、この印の無い記入者は読まない
   * （前の版が空き行に自動で入れた操作者と見分ける）。旧版の読み手は知らない欄として読み飛ばす
   */
  reporterPicked?: boolean
  /**
   * 送信待ちの登録の状態（syncRegistrationRows が送信待ちの実際から写す）。行の一言を再読み込みの後も出すため（F1）。
   * 省略＝送信待ち
   */
  regState?: 'pending' | 'conflict' | 'rejected'
  /** 送信待ちの登録が時間によるロック（0033）で止められた（行の一言を「ロック中のため…」にする・2026-10-15） */
  regLocked?: boolean
}

/** 送信待ちの登録の行の一言（再読み込みの後も、登録の送信待ちの実際から出す。F1） */
function registrationMark(draft: NoteDraft | null | undefined): RowStatus | undefined {
  if (!draft || !draft.locked || draft.ck === undefined) return undefined
  // ロックで止められた登録は理由をそのまま出す（事務所で解除できる。2026-10-15）
  if (draft.regState === 'rejected' && draft.regLocked === true) return { tone: 'danger', text: `▲ ${NOTE_LOCKED_MESSAGE}` }
  if (draft.regState === 'rejected' || draft.regState === 'conflict') return { tone: 'danger', text: MSG_REG_STOPPED }
  return { tone: 'warn', text: MSG_QUEUED }
}

interface VitalSetInput {
  at: string
  temp: string
  spo2: string
  bp: string
  pulse: string
}

function emptySet(): VitalSetInput {
  return { at: '', temp: '', spo2: '', bp: '', pulse: '' }
}

/**
 * 下書きの1枠に入っている値を、そのまま保存できる形へ。
 * 読めない値・範囲外の値は落とす（その値を確定したときに行へエラーを出しているため、
 * ここで二重に知らせない。保存されるのは読めた値だけ）。
 */
function setToPatch(s: VitalSetInput): Partial<Omit<Vital, 'id' | 'rev'>> {
  const patch: Partial<Omit<Vital, 'id' | 'rev'>> = {}
  const at = parseHM(s.at)
  if (at.ok && at.value !== null) patch.measured_at = at.value
  const temp = parseNum(s.temp, 'temp')
  if (temp.ok && temp.value !== null) patch.temp = temp.value
  const spo2 = parseNum(s.spo2, 'spo2')
  if (spo2.ok && spo2.value !== null) patch.spo2 = spo2.value
  const pulse = parseNum(s.pulse, 'pulse')
  if (pulse.ok && pulse.value !== null) patch.pulse = pulse.value
  const bp = parseBp(s.bp)
  if (bp.ok) {
    if (bp.sys !== null) patch.sys_bp = bp.sys
    if (bp.dia !== null) patch.dia_bp = bp.dia
  }
  return patch
}

/**
 * 保存に足る値が1つでもあるか（空行を作らないための判定・sheet-contracts.md §5
 * 「空行は送信しない＝空データを作らない」）。
 * 空欄を確定した時の patch は「消す意思」の null だけになるので、
 * 件数（Object.keys）では空行かどうかを判定できない。
 */
function hasVitalValue(fields: Partial<Vital>): boolean {
  const keys = ['measured_at', 'temp', 'sys_bp', 'dia_bp', 'pulse', 'spo2', 'symptom'] as const
  return keys.some((k) => fields[k] != null)
}

interface VitalDraft {
  key: string
  kind: 'observation' | 'symptom'
  residentId: number | null
  sets: VitalSetInput[]
  symptom: string
  locked: boolean
  /** 書きかけの行の印（NoteDraft.did と同じ） */
  did?: string
  /** 別のタブの書きかけを引き継いだ時の元の行（noteDrafts.ts の DraftRow.from） */
  from?: DraftOrigin[]
}

interface OutingDraft {
  key: string
  kind: OutingKind
  residentId: number | null
  place: string
  startAt: string
  endText: string
  companion: string
  locked: boolean
  /** 書きかけの行の印（NoteDraft.did と同じ） */
  did?: string
  /** 別のタブの書きかけを引き継いだ時の元の行（noteDrafts.ts の DraftRow.from） */
  from?: DraftOrigin[]
}

// ── 空の入力行を作る（「＋行」と、固定行数の補充から呼ぶ）──────

function emptyOutingDraft(key: string, kind: OutingKind): OutingDraft {
  return {
    key,
    kind,
    residentId: null,
    place: '',
    startAt: '',
    endText: '',
    companion: '',
    locked: false,
    did: newDraftId(),
  }
}

function emptyVitalDraft(key: string, kind: 'observation' | 'symptom'): VitalDraft {
  return {
    key,
    kind,
    residentId: null,
    // 発熱者は1行に3枠（時 KT SpO2 BP P）。他症状者は1枠
    sets: kind === 'observation' ? [emptySet(), emptySet(), emptySet()] : [emptySet()],
    symptom: '',
    locked: false,
    did: newDraftId(),
  }
}

function emptyNoteDraft(
  key: string,
  shift: Shift,
  after16: boolean,
  reporterId: number | null,
): NoteDraft {
  return {
    key,
    shift,
    after16,
    residentId: null,
    targetPicked: false,
    body: '',
    reporterId,
    color: null,
    locked: false,
    did: newDraftId(),
  }
}

// ══════════════════════════════════════════════════════════════
// 書きかけの行を端末へ一時保存する（LS.dailyDraft・2026-09-02 追加）
// ══════════════════════════════════════════════════════════════
//
// なぜ要るか: 下書き（noteDrafts / vitalDrafts / outingDrafts）は React state だけだったので、
//   対象・記入者・色を選んで本文を打つ前に画面を再読み込みすると跡形もなく消えていた。
//
// 規律（types.ts の LS.dailyDraft の注記どおり）:
//   ・持つのは 利用者ID・記入者ID・色・打った文字だけ。**氏名は持たない**
//   ・送信待ちに退避済み（locked）の行と、登録の応答待ちの行は控えを残さない
//     ＝復元しても二重登録にならない
//   ・壊れた値（JSON として読めない・形の無い値）は消して既定（空の行）から始める。
//     2026-10-10（F30）: **別の版の控え（v が 1 以外の数）は消さない**。読み飛ばすだけにし、その日の控えへの書き込みも
//     止める（入力は画面に残る）。同じ端末の新しい版のタブの書きかけを、古い版のタブが開いただけで消していたため
//     （旧: 未知の形式も消していた）。この版の中で読めない行は noteDrafts.ts が原文のまま残す
//   ・端末の保存が使えない（容量超過・プライベートモード）時も入力は続けられる＝失敗は無視する
//   ・2026-09-29（申し送りを消さない作り替え M3・L1）: 同じ端末の別のタブで食い合わないよう、タブごとに分けて持つ
//     （src/lib/noteDrafts.ts）。読み込みは全タブの和集合、書き換えるのは自分のタブの分だけ。登録できた・取り消した
//     行は印（gone）を付けて他のタブの控えから復活させない。24時間で黙って消すのはやめ、古い書きかけは
//     「〇日前の書きかけ」と行に出して残す（行の削除＝破棄した時だけ消える）。旧版が読む中身（v:1 の notes/vitals/
//     outings）も和集合で書き続ける（旧版へ戻しても「形が違う」で消されない）

/** 控えの形式の版（旧版と同じ 1 のまま。タブごとの分は tabs・gone に足した） */
const DAILY_DRAFT_VERSION = 1

/** 行の種類（控えの中の kind） */
type DailyDraftKind = 'note' | 'vital' | 'outing'

/** 控えは日ごとに分ける（`cl_dailyDraft:YYYY-MM-DD`） */
function dailyDraftKey(day: string): string {
  return `${LS.dailyDraft}:${day}`
}

function removeDailyDraft(day: string): void {
  try {
    window.localStorage.removeItem(dailyDraftKey(day))
  } catch {
    // 端末の保存が使えなくても入力は続けられる
  }
}

/** このタブが前回書いた行の中身（行の印 → 中身の JSON と、その中身になった時刻）。中身が変わった行だけ時刻を進める */
const dailyWritten = new Map<string, { json: string; at: number }>()

/** 控えに書く中身（画面のキー・送信待ちの印を除く） */
function draftData<T extends { key: string; did?: string; from?: DraftOrigin[]; locked: boolean }>(
  d: T,
): Omit<T, 'key' | 'did' | 'from'> {
  const { key: _key, did: _did, from: _from, ...rest } = d
  // 一覧に無い記入者の名前は氏名なので控えに書かない。書いていたことだけを印で残す（戻した時に選び直してもらう・2026-11-07）
  const r = rest as Record<string, unknown>
  if ('reporterName' in r) {
    if (typeof r.reporterName === 'string' && r.reporterName !== '') r.reporterNameLost = true
    delete r.reporterName
  }
  return rest
}

function noteHasInput(d: NoteDraft): boolean {
  // 分類だけを選んだ書きかけも入力として残す（2026-10-15）
  return d.body.trim() !== '' || d.targetPicked || (d.categories !== undefined && d.categories.length > 0)
}

function vitalHasInput(d: VitalDraft): boolean {
  return (
    d.residentId !== null ||
    d.symptom.trim() !== '' ||
    d.sets.some((s) => s.at || s.temp || s.spo2 || s.bp || s.pulse)
  )
}

function outingHasInput(d: OutingDraft): boolean {
  return (
    d.residentId !== null ||
    d.place.trim() !== '' ||
    d.startAt !== '' ||
    d.endText !== '' ||
    d.companion.trim() !== ''
  )
}

/** 控えの1行の中身を検める（読めない行は null） */
function readDailyData(kind: string, x: unknown): NoteDraft | VitalDraft | OutingDraft | null {
  if (kind === 'note') return readNoteDraft(x)
  if (kind === 'vital') return readVitalDraft(x)
  if (kind === 'outing') return readOutingDraft(x)
  return null
}

/** 旧版の控え（tabs の無い v:1）を行へ読み替える（行の印は中身から決まる＝同じ控えは同じ印） */
function legacyDailyRows(o: Record<string, unknown>): DraftRow<NoteDraft | VitalDraft | OutingDraft>[] {
  const at = typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : 0
  const out: DraftRow<NoteDraft | VitalDraft | OutingDraft>[] = []
  const add = (kind: DailyDraftKind, list: unknown): void => {
    if (!Array.isArray(list)) return
    list.forEach((x, i) => {
      const data = readDailyData(kind, x)
      if (data !== null) out.push({ did: legacyDraftId(kind, i, x), at, kind, data })
    })
  }
  add('note', o.notes)
  add('vital', o.vitals)
  add('outing', o.outings)
  return out
}

/**
 * 別の版の控え（v が 1 以外の数）を見た日（F30）。その日の控えへは書かない（上書きすると別の版の書きかけが消える）。
 * 読み直すたびに見直す（別の版のタブが控えを消した・この版の形へ戻した後は、また書ける）
 */
const foreignDailyDays = new Set<string>()

/**
 * 控えの原文の扱い（F30）。'broken'＝JSON として読めない・形の無い値（どの版も書かない＝消してよい）／
 * 'foreign'＝別の版の形（v が 1 以外の数。消さない・書かない）／'ok'＝この版の形
 */
function draftFileKind(o: Record<string, unknown> | null): 'broken' | 'foreign' | 'ok' {
  if (o === null) return 'broken'
  if (typeof o.v === 'number' && o.v !== DAILY_DRAFT_VERSION) return 'foreign'
  return o.v === DAILY_DRAFT_VERSION ? 'ok' : 'broken'
}

/** 控えの原文を読む（無い＝null。壊れた値は消して null、別の版の控えは消さずに null＝書き込みも止める・F30） */
function readDailyFile(day: string): DraftFile<NoteDraft | VitalDraft | OutingDraft> | null {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(dailyDraftKey(day))
  } catch {
    return null
  }
  foreignDailyDays.delete(day)
  if (raw === null || raw === '') return null
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    removeDailyDraft(day)
    return null
  }
  const o = asRecord(parsed)
  const kind = draftFileKind(o)
  if (kind === 'foreign') {
    // 別の版の書きかけ。読めないので戻さないが、消しも上書きもしない（その版のタブが戻せるように）
    foreignDailyDays.add(day)
    return null
  }
  if (kind === 'broken' || o === null) {
    removeDailyDraft(day)
    return null
  }
  return parseDraftFile(o, readDailyData, legacyDailyRows)
}

/**
 * 送信待ちに退避済み（locked）の行だけは保存しない（送信キューに既に載っており、
 * 復元すると二重登録になる）。
 * ★登録の**応答待ち**の行は保存する（2026-09-03 レビュー裁定）。応答待ちの行は
 *   送信キューにも無い唯一の状態なので、電波が悪く insert が固まっている最中に
 *   再読み込みされると、控えから外していた場合は本文が無言で消える。
 *   サーバーに届いていた場合は復元した下書きが保存済みの行と**並んで見える**ので、
 *   職員が目で気づいて取り消せる（重複 ＞ 無言消失。multi-device-sync 原則5）。
 * 2026-09-29: 書き換えるのは自分のタブの分だけ。前に書いた行が無くなった（登録できた・取り消した・送信待ちへ移った）
 * 時は印を付けて、他のタブの控えから復活させない。入力の無い空行は控えに残さない
 */
function writeDailyDraft(
  day: string,
  notes: NoteDraft[],
  vitals: VitalDraft[],
  outings: OutingDraft[],
): boolean {
  const now = Date.now()
  const rows: DraftRow<NoteDraft | VitalDraft | OutingDraft>[] = []
  const add = <T extends NoteDraft | VitalDraft | OutingDraft>(kind: DailyDraftKind, d: T, has: boolean): void => {
    // 送信待ちの行は書かない（登録は送信キュー、登録後の変更は cl_sendQueue2 の notes#ck:<ck> にある）
    if (d.locked || !has || d.did === undefined) return
    const data = draftData(d) as unknown as NoteDraft | VitalDraft | OutingDraft
    const json = JSON.stringify(data)
    const prev = dailyWritten.get(d.did)
    const at = prev !== undefined && prev.json === json ? prev.at : now
    dailyWritten.set(d.did, { json, at })
    rows.push(d.from !== undefined ? { did: d.did, at, kind, data, from: d.from } : { did: d.did, at, kind, data })
  }
  for (const d of notes) add('note', d, noteHasInput(d))
  for (const d of vitals) add('vital', d, vitalHasInput(d))
  for (const d of outings) add('outing', d, outingHasInput(d))
  const file = readDailyFile(day)
  const keep = new Set(rows.map((r) => r.did))
  // このタブから無くなった行（登録できた・取り消した・送信待ちへ移った）と、その行が引き継いだ元の版に印を付ける
  const removed = (file?.tabs[DRAFT_TAB_ID]?.rows ?? []).filter((r) => !keep.has(r.did))
  const next = writeTabRows(markDraftsGone(file, goneMarksFor(removed, now), now), DRAFT_TAB_ID, rows, now)
  return writeDailyFile(day, next, now)
}

/** 控えのタブ（行が画面から外れた後の入力を残す場所。このタブの書き戻しでは消えない＝和集合で次に開いた時に戻る） */
const KEPT_TAB_ID = `${DRAFT_TAB_ID}-kept`

/**
 * 画面から外れた（日付を送った・行が置き換わった）後に届いた申し送りの入力を、その日の書きかけの控えへ直接残す
 * （第5巡・捨てる分岐をゼロにする）。画面の状態を通さないので、書きかけを持つ画面が閉じた後でも残せる。
 * 同じ印（did）の行は新しい版で置き換える（元の行の版より新しいので、和集合ではこちらが出る）。残せた時 true
 */
function keepNoteDraftRow(day: string, draft: NoteDraft): boolean {
  const now = Date.now()
  const did = draft.did ?? newDraftId()
  // 冪等キー（ck）は残す＝この書きかけを確定し直しても同じキーで送る（届いていれば二重にならない・R5-1/R5-2）
  const data = draftData({ ...draft, locked: false, regState: undefined }) as unknown as NoteDraft
  const file = readDailyFile(day)
  const kept = (file?.tabs[KEPT_TAB_ID]?.rows ?? []).filter((r) => r.did !== did)
  const row: DraftRow<NoteDraft | VitalDraft | OutingDraft> =
    draft.from !== undefined ? { did, at: now, kind: 'note', data, from: draft.from } : { did, at: now, kind: 'note', data }
  return writeDailyFile(day, writeTabRows(file, KEPT_TAB_ID, [...kept, row], now), now)
}

/** 控えのファイルを書く（和集合を旧版の読み手の形にも写す）。読み直して確かめ、残せた時 true */
function writeDailyFile(day: string, next: DraftFile<NoteDraft | VitalDraft | OutingDraft>, now: number): boolean {
  // 別の版の控えがある日は書かない（消さない・上書きしない。入力は画面に残る・F30）
  if (foreignDailyDays.has(day)) return false
  const union = unionDraftRows(next)
  if (union.length === 0 && Object.keys(next.gone).length === 0) {
    removeDailyDraft(day)
    return true
  }
  const pick = (kind: DailyDraftKind): unknown[] => union.filter((r) => r.kind === kind).map((r) => r.data)
  const out = {
    v: DAILY_DRAFT_VERSION,
    // 旧版は savedAt から24時間で消すので、書くたびに今の時刻にする（旧版へ戻しても書きかけを消させない）
    savedAt: now,
    notes: pick('note'),
    vitals: pick('vital'),
    outings: pick('outing'),
    tabs: next.tabs,
    gone: next.gone,
  }
  try {
    const json = JSON.stringify(out)
    window.localStorage.setItem(dailyDraftKey(day), json)
    // 読み直して確かめる（残せたかを呼び手へ返す）
    return window.localStorage.getItem(dailyDraftKey(day)) === json
  } catch {
    // 容量超過・保存が使えない端末。控えが残らなくても画面の入力はそのまま続けられる
    return false
  }
}

// ── 控えの検査（受け取った値を信じない。既知の形の行だけを戻す）──

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

/** ID は number か null。それ以外（文字列・NaN・欠落）は undefined＝壊れている */
function asIdOrNull(v: unknown): number | null | undefined {
  if (v === null) return null
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return undefined
}

function readNoteDraft(v: unknown): NoteDraft | null {
  const o = asRecord(v)
  if (o === null) return null
  const shift = asStr(o.shift)
  if (shift === null || !(shift in SHIFT_LABEL)) return null
  const body = asStr(o.body)
  if (body === null) return null
  if (typeof o.after16 !== 'boolean' || typeof o.targetPicked !== 'boolean') return null
  const residentId = asIdOrNull(o.residentId)
  const readReporter = asIdOrNull(o.reporterId)
  if (residentId === undefined || readReporter === undefined) return null
  // 本文が空の書きかけの記入者は、本人が選んだ印（reporterPicked）が無ければ読まない（前の版が空き行に自動で入れた
  // 操作者＝本人が選んだ値ではない。本文がある書きかけは本人が選んだ可能性があるので、そのまま戻す・2026-09-29 本人裁定）
  const reporterPicked = o.reporterPicked === true
  const reporterId = body.trim() === '' && !reporterPicked ? null : readReporter
  const rawColor = o.color
  const color: NoteColor | null | undefined =
    rawColor === null
      ? null
      : typeof rawColor === 'string' && rawColor in NOTE_COLOR_LABEL
        ? (rawColor as NoteColor)
        : undefined
  if (color === undefined) return null
  const out: NoteDraft = {
    // キーは復元する画面で採り直す（控えのキーは、その画面が新しく採るキーと衝突しうる）
    key: '',
    shift: shift as Shift,
    after16: o.after16,
    residentId,
    targetPicked: o.targetPicked,
    body,
    reporterId,
    color,
    // 控えに残るのは未送信の行だけ（locked の行は書き出していない）
    locked: false,
  }
  if (reporterPicked && reporterId !== null) out.reporterPicked = true
  // 一覧に無い記入者の名前を書いていた印（名前は戻らない・2026-11-07）。職員を選んでいた行には付けない
  if (o.reporterNameLost === true && reporterId === null) out.reporterNameLost = true
  // 分類（2026-10-15）。6値の配列だけを読む（読めない値は無かったことにする＝書きかけそのものは戻す）
  const cats = normalizeCategories(o.categories)
  if (cats !== null && cats.length > 0) out.categories = cats
  // 前に登録を試みた冪等キー（確定し直す時に同じキーで送る＝届いていれば二重にならない・R5-1/R5-2）
  if (typeof o.ck === 'string' && /^[\w.:-]{1,100}$/.test(o.ck)) {
    out.ck = o.ck
    // その冪等キーで最初に送った中身（知っている形の欄だけ読む・R6-3）
    const fs = asRecord(o.firstSent)
    if (fs !== null) {
      const f: NoteFirstSent = {}
      if (typeof fs.body === 'string' && fs.body.length <= 10000) f.body = fs.body
      if (fs.resident_id === null || (typeof fs.resident_id === 'number' && Number.isInteger(fs.resident_id))) f.resident_id = fs.resident_id
      if (fs.reporter_id === null || (typeof fs.reporter_id === 'number' && Number.isInteger(fs.reporter_id))) f.reporter_id = fs.reporter_id
      if (fs.color === null || typeof fs.color === 'string') f.color = fs.color
      const fsCats = normalizeCategories(fs.categories)
      if (fsCats !== null) f.categories = fsCats
      if (Object.keys(f).length > 0) out.firstSent = f
    }
  }
  // 前の版が書いた「確かめ待ち」の印（verifyKey 等）は読まない＝普通の書きかけとして戻す（消さない）
  return out
}

function readVitalSet(v: unknown): VitalSetInput | null {
  const o = asRecord(v)
  if (o === null) return null
  const at = asStr(o.at)
  const temp = asStr(o.temp)
  const spo2 = asStr(o.spo2)
  const bp = asStr(o.bp)
  const pulse = asStr(o.pulse)
  if (at === null || temp === null || spo2 === null || bp === null || pulse === null) return null
  return { at, temp, spo2, bp, pulse }
}

function readVitalDraft(v: unknown): VitalDraft | null {
  const o = asRecord(v)
  if (o === null) return null
  const kind = asStr(o.kind)
  if (kind !== 'observation' && kind !== 'symptom') return null
  const residentId = asIdOrNull(o.residentId)
  if (residentId === undefined) return null
  const symptom = asStr(o.symptom)
  if (symptom === null) return null
  if (!Array.isArray(o.sets)) return null
  // 枠の数は新しく作る行（emptyVitalDraft）と同じにそろえる＝控えの数がずれても表の列が崩れない
  const want = kind === 'observation' ? FEVER_SETS : 1
  const sets: VitalSetInput[] = []
  for (let i = 0; i < want; i++) {
    const s = i < o.sets.length ? readVitalSet(o.sets[i]) : emptySet()
    if (s === null) return null
    sets.push(s)
  }
  return { key: '', kind, residentId, sets, symptom, locked: false }
}

function readOutingDraft(v: unknown): OutingDraft | null {
  const o = asRecord(v)
  if (o === null) return null
  const kind = asStr(o.kind)
  if (kind === null || !(kind in OUTING_KIND_LABEL)) return null
  const residentId = asIdOrNull(o.residentId)
  if (residentId === undefined) return null
  const place = asStr(o.place)
  const startAt = asStr(o.startAt)
  const endText = asStr(o.endText)
  const companion = asStr(o.companion)
  if (place === null || startAt === null || endText === null || companion === null) return null
  return {
    key: '',
    kind: kind as OutingKind,
    residentId,
    place,
    startAt,
    endText,
    companion,
    locked: false,
  }
}

/** 復元した書きかけの行の「〇日前の書きかけ」の印（1日未満は null） */
interface RestoredDrafts {
  notes: NoteDraft[]
  vitals: VitalDraft[]
  outings: OutingDraft[]
  /** 行の印 → 最後に直した時刻（「〇日前の書きかけ」を出すため） */
  ages: Map<string, number>
}

/**
 * 端末に残した控えを読む（全タブの和集合）。
 * 壊れた値は**消して null を返す**（壊れた控えで画面が開けなくなるのを防ぐ）。別の版の控えは消さずに null（F30）。
 * 行ごとに形が違うものは、その行だけ戻さずに残りを戻す（読めるものは戻す。読めない行は控えに原文のまま残る）。
 * 2026-09-29: 期限（24時間）では消さない（L1）。読んだ行はこのタブの行として引き継ぐ（中身が同じ間は時刻を進めない）
 */
function readDailyDraft(day: string): RestoredDrafts | null {
  const file = readDailyFile(day)
  if (file === null) return null
  // このタブの行として引き継ぐ（新しい印を振る。元の行には印を付けない＝元のタブが後から直した入力を消さない）
  const rows = adoptDraftRows(unionDraftRows(file))
  if (rows.length === 0) return null
  const out: RestoredDrafts = { notes: [], vitals: [], outings: [], ages: new Map() }
  for (const r of rows) {
    const d = { ...r.data, did: r.did, from: r.from }
    dailyWritten.set(r.did, { json: JSON.stringify(draftData(d)), at: r.at })
    out.ages.set(r.did, r.at)
    if (r.kind === 'note') out.notes.push(d as NoteDraft)
    else if (r.kind === 'vital') out.vitals.push(d as VitalDraft)
    else if (r.kind === 'outing') out.outings.push(d as OutingDraft)
  }
  return out
}

/**
 * 端末に残っている控えのうち、壊れたもの（JSON として読めない・形の無い値）を消す（画面を開いた時に1度）。
 * 2026-09-29: 期限（24時間）で消すのはやめた（L1。古い書きかけは「〇日前の書きかけ」と出して残し、
 * 利用者が行を削除＝破棄した時だけ消す）。壊れた控えは復元にも使えないので従来どおり消す。
 * 2026-10-10（F30）: 別の版の控え（v が 1 以外の数）は消さない（同じ端末の新しい版のタブ・旧ビルドへ戻した後の書きかけ）
 */
function sweepDailyDrafts(): void {
  try {
    const prefix = `${LS.dailyDraft}:`
    const stale: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key === null || !key.startsWith(prefix)) continue
      let parsed: unknown = null
      try {
        parsed = JSON.parse(window.localStorage.getItem(key) ?? '')
      } catch {
        stale.push(key) // 読めない控えは復元にも使えない
        continue
      }
      if (draftFileKind(asRecord(parsed)) === 'broken') stale.push(key)
    }
    for (const key of stale) {
      window.localStorage.removeItem(key)
    }
  } catch {
    // 端末の保存が使えない（プライベートモード等）。掃除できなくても画面は成立する
  }
}

/** 発熱者ブロックの1行（同じ利用者の観察を最大3枠ずつまとめる） */
interface FeverRow {
  key: string
  residentId: number
  slots: (Vital | null)[]
}

function buildFeverRows(list: Vital[], order: Map<number, number>): FeverRow[] {
  const byResident = new Map<number, Vital[]>()
  for (const v of list) {
    const arr = byResident.get(v.resident_id)
    if (arr) arr.push(v)
    else byResident.set(v.resident_id, [v])
  }
  const rows: FeverRow[] = []
  const ids = Array.from(byResident.keys()).sort(
    (a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER),
  )
  for (const id of ids) {
    const arr = (byResident.get(id) ?? []).slice().sort((a, b) => a.id - b.id)
    for (let i = 0; i < arr.length; i += FEVER_SETS) {
      const slots: (Vital | null)[] = []
      for (let j = 0; j < FEVER_SETS; j++) slots.push(arr[i + j] ?? null)
      rows.push({ key: `f${id}-${i / FEVER_SETS}`, residentId: id, slots })
    }
  }
  return rows
}

/**
 * 追加した観察（発熱者）が入る行のキー。buildFeverRows と同じ規則で
 * 「同じ利用者の N 件目は N / FEVER_SETS 行目」に入る。
 * list は**この1件を足す前**の一覧（並びは id 昇順で、追加した行が最後に来る前提）。
 */
function feverRowKey(v: Vital, list: Vital[]): string {
  const before = list.filter((x) => x.resident_id === v.resident_id && x.id !== v.id).length
  return `f${v.resident_id}-${Math.floor(before / FEVER_SETS)}`
}

// ══════════════════════════════════════════════════════════════
// 共通の見た目（div で組む表。SheetCell の描画要素に依存しない）
// ══════════════════════════════════════════════════════════════

function Row({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`flex items-stretch border-b border-border ${className}`}
      style={{ minHeight: 'var(--sheet-row-h-note)' }}
    >
      {children}
    </div>
  )
}

function HeadRow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`flex items-stretch border-b border-border-strong bg-surface2 font-bold text-ink2 ${className}`}
      style={{ minHeight: 'var(--sheet-head-h)' }}
    >
      {children}
    </div>
  )
}

/**
 * 幅を持つセルの入れ物。width は sheet.css の CSS 変数（または 'auto'）で渡す。
 * pad=false は「中身が自分で左右余白を持つ」時に使う（SheetCell・PickerCell・行内ボタンを入れる枠）。
 * **左右余白は入れ物か中身のどちらか一方だけが持つ**（どちらも 4px）。
 * 二重に取ると、その列だけ中身が 8px 右へずれて列見出し（HeadCell＝4px）と左端が食い違い、
 * 狭い列（血圧 60px・脈 50px）では末尾のしきい値記号（↑↑ ↓↓）が truncate に食われて
 * 色だけの表示になる＝色だけで意味を伝えることになるため。
 */
function Cell({
  width,
  grow = false,
  pad = true,
  bare = false,
  children,
  className = '',
}: {
  width?: string
  grow?: boolean
  pad?: boolean
  /** 右の罫線を引かない（中身が自分で列の罫線を持つ時。まとめた行の内容欄・2026-10-20） */
  bare?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={`min-w-0 ${bare ? '' : 'border-r border-border'} ${pad ? 'px-1' : ''} ${grow ? 'flex-1' : 'shrink-0'} ${className}`}
      style={grow ? undefined : { width }}
    >
      {children}
    </div>
  )
}

function HeadCell({ width, grow = false, children }: { width?: string; grow?: boolean; children: ReactNode }) {
  return (
    <Cell width={width} grow={grow} className="flex items-center">
      <span className="truncate">{children}</span>
    </Cell>
  )
}

/**
 * 行に添える一言（保存結果・入力エラー・封鎖の理由）。
 * - ライブリージョンは常設し、中身だけ差し替える（ui.tsx の Toast と同じ作法。
 *   role="status" は要素ごと現れた時の読み上げが保証されないため）
 * - 折り返す（truncate しない）。競合・保存失敗の文は「次にどうすればよいか」まで
 *   書いてあり、1行に切り詰めると対処手順が画面から消える
 * - 折り返す幅は日報の枠の内幅（NARROW_STICKY）。器は表の行の幅なので、狭い画面・大きい文字では
 *   枠の外まで1行で伸びて横スクロールが要った（375px・文字200%）。印刷では従来どおり行の幅で折り返す
 * - sticky にするのは文言がある時だけ（空の行まで sticky にすると、iPhone の WebKit では行の数だけ合成レイヤーが
 *   でき、横スクロールが重くなる＝実測で sticky 要素 11→506・2026-09-29）。空の時は高さ0の常設の読み上げ枠のまま
 */
function StatusText({ status }: { status?: RowStatus }) {
  const cls = !status
    ? ''
    : status.tone === 'danger'
      ? 'text-danger'
      : status.tone === 'warn'
        ? 'text-warn'
        : 'text-ok'
  return (
    <span
      role="status"
      aria-live="polite"
      className={`block whitespace-normal break-words print:!static print:!max-w-none ${cls}`}
      style={status ? NARROW_STICKY : undefined}
    >
      {status ? status.text : ''}
    </span>
  )
}

/** ピッカーを開くセル（対象・記入者・氏名）。読み上げのため aria-label を必ず付ける */
function PickerCell({
  width,
  grow = false,
  text,
  label,
  disabled,
  onClick,
  onDelete,
  deleteLabel,
  deleteScreenOnly = false,
  wrap = false,
}: {
  width?: string
  grow?: boolean
  text: string
  label: string
  disabled: boolean
  onClick: () => void
  /**
   * この行ごと消す（省略＝消せない）。渡すとセルの右端に「✕」が出る。
   * 2026-09-05 指示: 申し送りの行を消すのに、詳細の窓まで開くのは手間が多すぎる。
   * 出勤者の枠（AttendCell）と同じ作法に揃える。
   * ★保存済みの行では確認ダイアログを挟む（呼び出し側の onDelete が受け持つ）。
   */
  onDelete?: () => void
  deleteLabel?: string
  /**
   * 「✕」を紙に出さない（2026-10-09 外出者・外泊者・発熱者・他症状者の行に足した分）。
   * 申し送りの対象欄の「✕」は従来どおり（印刷の見た目を変えないため省略＝false）
   */
  deleteScreenOnly?: boolean
  /**
   * 欄の幅に入らない名前を「…」にせず折り返す（画面だけ・2026-11-01 本人指示「対象の枠は氏名の長さ程度に」）。
   * 欄を氏名の長さまで詰めたので、「スタッフへ（全体）」や長い氏名は2行になる（取り違え防止の情報は切らない）。
   * 紙は従来どおり1行で「…」（.dsheet-pick-wrap の規則は @media screen の中だけ）
   */
  wrap?: boolean
}) {
  return (
    // 余白はこの中のボタン（px-1）だけが持つ。入れ物にも取ると中身が 8px ずれて
    // 列見出しと左端が合わなくなる（sheet-contracts.md §1「セルは 0 マージンで詰める」）
    <Cell width={width} grow={grow} pad={false} className="flex items-center">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        style={ROW_BTN_STYLE}
        className={`${CELL_HIT} min-w-0 flex-1 rounded-sm px-1 text-left ${
          disabled ? 'text-ink2' : 'text-link'
        }`}
      >
        {/* truncate（overflow:hidden）はボタン自身に付けない。付けると当たり判定を広げる
            ::before が切り取られて拡張が死ぬため、内側の span に持たせる */}
        <span className={wrap ? 'dsheet-pick-wrap block truncate' : 'block truncate'}>
          {text === '' ? <span aria-hidden="true">—</span> : text}
        </span>
      </button>
      {onDelete && !disabled ? (
        <button
          type="button"
          onClick={onDelete}
          aria-label={deleteLabel ?? 'この行を削除'}
          style={ROW_BTN_STYLE}
          className={`${CELL_HIT} shrink-0 rounded-sm px-1 text-ink2${deleteScreenOnly ? ' print:hidden' : ''}`}
        >
          <span aria-hidden="true">✕</span>
        </button>
      ) : null}
    </Cell>
  )
}

/**
 * 保存済みの外出・外泊の行を消す「✕」（氏名欄の右端）。PickerCell の「✕」と同じ見た目・当たり判定にそろえる。
 * 保存済みの行は対象を選び直せない（保存後の項目更新 API が無い）ので、氏名はボタンにせず文字のまま出す
 */
function RowDeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      style={ROW_BTN_STYLE}
      className={`${CELL_HIT} shrink-0 rounded-sm px-1 text-ink2 print:hidden`}
    >
      <span aria-hidden="true">✕</span>
    </button>
  )
}

/** 外出者・外泊者・発熱者・他症状者の行の「✕」の読み上げ名（2026-10-09 指示。氏名があれば「◯◯さんの」を添える） */
function rowDeleteLabel(name: string): string {
  return name === '' ? 'この行を削除' : `${name}さんのこの行を削除`
}

/**
 * 行を1つ足すボタン（実物のスプシは固定行数だが、足りない時は増やせる＝現状の実装を維持）。
 * 見出しの中に置くので行の高さに収める（sheet-dense-btn）。読み上げ名にはブロック名を入れる
 * （同じ「＋行」が画面に何個も並ぶため、どのブロックを足すのか分かるようにする）。
 */
function AddRowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      // dsheet-add-btn: 画面では白地・太枠・影でボタンと分かる形にする（特に夜勤の濃い帯の上・2026-10-09 指示・sheet.css）
      className={`${CELL_HIT} sheet-dense-btn dsheet-add-btn shrink-0 rounded-sm border border-primary px-1 font-bold text-primary`}
    >
      ＋行
    </button>
  )
}

/**
 * 行の左端の件数セル（実物と同じ「0名」の位置）。件数はブロックの1行目だけに出す
 * ＝スプシの結合セルの見え方に合わせる。2行目以降は空欄。
 */
function LeadCell({ text }: { text: string }) {
  return (
    <Cell width="var(--w-block)" className="flex items-center">
      <span className="tabular truncate text-ink2">{text}</span>
    </Cell>
  )
}

/**
 * 付帯ブロックの枠（外出者・外泊者・発熱者・他症状者）。
 * 2026-08-28 の指示9で「常時表示・折りたたみなし」になったため CollapsibleBlock は使わない
 * （0件でも枠と空行を出す＝実物のスプシと同じ）。
 * 2026-10-31（本人裁定）から、画面では0件のブロックを隠して1行（SideFoldSummary）にまとめる（folded）。紙は従来どおり出す。
 * 見出し行は［ブロック名＋＋行］＋列見出しで、下罫線を太線にする（指示「見出しは黒枠・太線」）。
 */
function SheetBlock({
  title,
  head,
  onAdd,
  sectionId,
  folded = false,
  children,
}: {
  title: string
  /** 列見出し（HeadCell を並べる）。左端のブロック名セルはこの部品が描く */
  head: ReactNode
  /** 省略＝行を足せない（入力封鎖中） */
  onAdd?: () => void
  /** section の id（まとめた1行の〔＋行〕で開いた後のフォーカスの行き先を探す・foldSectionId） */
  sectionId?: string
  /** 0件のため画面では隠す（まとめた1行に出る・2026-10-31）。印刷では出す（sheet.css の .dsheet-fold は @media screen だけ） */
  folded?: boolean
  children: ReactNode
}) {
  return (
    <section id={sectionId} aria-label={title} className={folded ? 'dsheet-fold' : undefined}>
      <HeadRow className="dsheet-head">
        <Cell width="var(--w-block)" className="flex items-center gap-1">
          <span className="truncate">{title}</span>
          {onAdd ? <AddRowButton label={`${title}に1行追加`} onClick={onAdd} /> : null}
        </Cell>
        {head}
      </HeadRow>
      {children}
    </section>
  )
}

/**
 * 0件の付帯ブロックをまとめた1行（2026-10-31 本人裁定）。「外泊者 0名〔＋行〕｜他症状者 0名〔＋行〕」。
 * 〔＋行〕はそのブロックを空行1本つきで開く（onOpen 省略＝入力封鎖中は出さない）。画面だけ（紙は全ブロックを出す）。
 * 1つも無い時は何も描かない（行の高さも取らない）
 */
function SideFoldSummary({
  items,
}: {
  items: readonly { kind: SideKind; title: string; onOpen?: () => void }[]
}) {
  if (items.length === 0) return null
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 border-b border-border-strong bg-surface2 px-1 font-bold text-ink2 print:hidden"
      style={{ minHeight: 'var(--sheet-head-h)' }}
    >
      {items.map((x, i) => (
        <span key={x.kind} className="inline-flex items-center gap-1">
          {i > 0 ? (
            <span aria-hidden="true" className="text-ink3">
              ｜
            </span>
          ) : null}
          <span>
            {x.title} <span className="tabular text-ink">0名</span>
          </span>
          {x.onOpen ? <AddRowButton label={`${x.title}に1行追加`} onClick={x.onOpen} /> : null}
        </span>
      ))}
    </div>
  )
}

/**
 * 申し送りのタイトル帯（実物の配色。指示8）。
 * 色の意味は必ず文字（日勤申し送り／デイサービス／夜勤申し送り）が持ち、
 * 色は「実物と同じ場所を探せる」ための補助に留める（色だけで意味を伝えない）。
 */
type NoteTone = 'note' | 'late' | 'care' | 'night'

const NOTE_TONE_CLASS: Record<NoteTone, string> = {
  note: 'dsheet-title-note',
  // 日勤申し送り（16時以降）の帯は、画面だけ鮮やかな水色（2026-12-08 本人指示・sheet.css の .dsheet-title-late）。紙はピンクのまま
  late: 'dsheet-title-note dsheet-title-late',
  care: 'dsheet-title-care',
  night: 'dsheet-title-night',
}

/** 日報の申し送りの4欄（表示の順＝lockSig の文字の順）と、区分の値（2026-10-15 仕様 §2） */
const NOTE_SECTION_ORDER: readonly { sec: NoteSection; shift: Shift; after16: boolean }[] = [
  { sec: 'day', shift: 'day', after16: false },
  { sec: 'late', shift: 'day', after16: true },
  { sec: 'daycare', shift: 'daycare', after16: false },
  { sec: 'night', shift: 'night', after16: false },
]

/**
 * その日の4欄がロックの時刻を過ぎたかの印（'1'／'0' を4つ。例 '1100'＝日勤・16時以降が過ぎた）。
 * 親はこの文字が変わった時だけ日の枠を描き直す（1分ごとに10日分を描き直さない）
 */
function lockSigOf(day: string, now: number): string {
  return NOTE_SECTION_ORDER.map((x) => (lockState(day, x.shift, x.after16, now).locked ? '1' : '0')).join('')
}

/** 分類で抽出の一覧の区分の名前（表題帯の名前と同じ） */
const NOTE_SECTION_LABEL: Record<NoteSection, string> = {
  day: '日勤申し送り',
  late: '日勤申し送り（16時以降）',
  daycare: 'デイサービス',
  night: '夜勤申し送り',
}

/**
 * 検索で合った記録の id（語が無ければ null＝絞らない）。haystacks は記録ごとの比べる文字（noteSearchText の結果を
 * 記録の id で控えたもの）。語を変えるたびに作り直すのは照合だけ（比べる文字は作り直さない）
 */
function searchMatchedIds(
  notes: readonly Note[],
  haystacks: ReadonlyMap<number, string>,
  terms: readonly string[],
): Set<number> | null {
  if (terms.length === 0) return null
  const out = new Set<number>()
  for (const n of notes) if (matchSearch(haystacks.get(n.id) ?? '', terms)) out.add(n.id)
  return out
}

/** 表題帯に出すロックの状態（2026-10-15 本人回答・仕様 §2） */
interface NoteLockView {
  /** ロックの時刻を過ぎた（画面の判定・猶予なし） */
  locked: boolean
  /** この端末で解除している（事務所・管理者だけ。再読み込みで戻る） */
  unlocked: boolean
  /** ロックの時刻の書き方（'17:00'・'19:00'・'24:00'・'翌8:00'） */
  label: string
}

function NoteTitleBand({
  day,
  title,
  tone,
  count,
  shown = null,
  onAdd,
  lock,
  onToggleUnlock,
}: {
  day: string
  title: string
  tone: NoteTone
  count: number
  /** 検索で絞り込んでいる時の、合った記録の数（null＝絞り込んでいない） */
  shown?: number | null
  onAdd?: () => void
  lock?: NoteLockView
  /** 〔ロック解除〕〔ロックに戻す〕（事務所・管理者のログインの時だけ渡る。渡らない時はボタンを描かない） */
  onToggleUnlock?: () => void
}) {
  return (
    <div
      // dsheet-note-title: スクロールしても日付の行の下に残り、欄が終わると押し出される（sheet.css・2026-10-09 指示）
      className={`dsheet-note-title flex flex-wrap items-center gap-1 px-1 font-bold ${NOTE_TONE_CLASS[tone]}`}
      style={{ minHeight: 'var(--sheet-row-h-note)' }}
    >
      {/* 帯の先頭の日付（曜日）は画面では出さない（日付の行の日付の枠が目立つようになったため・2026-11-07 本人指示）。紙は今のまま */}
      <span className="tabular hidden print:inline">{fmtSheetDayShort(day)}</span>
      <span>{title}</span>
      {/* 検索で絞り込んでいる時は「n件中m件」（記録の件数で数える＝同じ方の統合で数が変わらない）。
          紙は絞り込まずに全部を刷るので「中m件」は画面だけ */}
      <span className="tabular">
        {count}件{shown === null ? null : <span className="print:hidden">中{shown}件</span>}
      </span>
      {onAdd ? <AddRowButton label={`${title}に1行追加`} onClick={onAdd} /> : null}
      {/* ロックの印（画面だけ。紙には出さない）。記号と文字で伝える（色に頼らない） */}
      {lock && lock.locked ? (
        <span className="dsheet-lock-mark print:hidden" data-note-lock={lock.unlocked ? 'unlocked' : 'locked'}>
          {lock.unlocked ? `🔓 解除中（この端末だけ・${lock.label}でロック）` : `🔒 ロック中（${lock.label}）`}
        </span>
      ) : null}
      {lock && lock.locked && onToggleUnlock ? (
        <button
          type="button"
          onClick={onToggleUnlock}
          aria-pressed={lock.unlocked}
          aria-label={lock.unlocked ? `${title}をロックに戻す` : `${title}のロックを解除する（この端末だけ。再読み込みで戻ります）`}
          className={`${CELL_HIT} sheet-dense-btn dsheet-add-btn shrink-0 rounded-sm border border-primary px-1 font-bold text-primary print:hidden`}
        >
          {lock.unlocked ? 'ロックに戻す' : 'ロック解除'}
        </button>
      ) : null}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// ページ本体
// ══════════════════════════════════════════════════════════════

export interface DailySheetPageProps {
  /** App.tsx が保持していれば渡す（省略時はこの画面で取得する） */
  residents?: Resident[]
  staff?: Staff[]
  /** 操作者（記入者）の staff_id。省略時は cl_staffId から読む */
  actorId?: number | null
  /** 入力解禁フラグ。省略時はこの画面の表示ごとに取得する（前提情報は毎回取り直す） */
  inputEnabled?: boolean
}

type Phase = 'loading' | 'ready' | 'error'

type PickTarget =
  | { for: 'noteTarget'; key: string }
  | { for: 'noteReporter'; key: string }
  | { for: 'vitalTarget'; key: string }
  | { for: 'outingTarget'; key: string }
  | { for: 'attendance'; role: 'manager' | 'staff' }

interface ConfirmState {
  title: string
  body: string
  confirmLabel: string
  onConfirm: () => void
}

/** 1日ぶんの枠（DaySheet）へ渡すもの。マスタ・取得口・通知は親が1つだけ持つ */
interface DaySheetProps {
  day: string
  residents: Resident[]
  staff: Staff[]
  /**
   * 名前を引く表に使う一覧（退職者・退居者も含む全員＋在籍者。F48）。記入者・出勤者・対象を選ぶ候補と行の並びは
   * 在籍者の residents・staff のまま
   */
  nameResidents: Resident[]
  nameStaff: Staff[]
  actorId: number | null
  /** 入力解禁（false＝閲覧のみ。理由文は blockedReason） */
  enabled: boolean
  blockedReason: string
  /** サーバーに欄ごとの保存の仕組み（0011）がまだ無い＝サーバー側の更新待ち（バイタルの入力だけを止める） */
  cellsMissing: boolean
  /** 保存済みの申し送りを直す仕組み（0017）がまだ無い（保存済みの申し送りの変更だけを止める。新規登録は止めない） */
  notesMissing: boolean
  /** 「最新に更新」で増える。増えるとこの日を取り直す（下書きは消さない） */
  reloadToken: number
  /**
   * 段階2d-2: 個人のバイタルの閾値を取り直す（親の useVitalLimits の refresh＝欄の印と同じ行を使う・反証 中1）。
   * 読めない時は前に読めた行（無ければ null）を返す。例外は投げない
   */
  refreshLimits: () => Promise<readonly ResidentVitalLimit[] | null>
  /** 1日ぶんの日報を取る（取得済みならキャッシュから返る） */
  loadDay: (day: string) => Promise<DailyReport>
  /** 自分がこの日へ書き込んだ（変更通知の抑制＋取り置きの破棄） */
  onWrite: (day: string) => void
  /**
   * 未保存の下書きの有無を親へ伝える（日を移る前の確認に使う）。'notes'＝書きかけは申し送りだけ（端末の控えに残り、
   * 戻ると表示される）／'input'＝バイタル・外出などの入力がある（従来の確認の文言）／false＝無し
   */
  onDirty: (day: string, dirty: DirtyKind | false) => void
  /**
   * この日で申し送りを書いている（この起動中にこの画面で手を入れた書きかけがある）ことを親へ伝える。
   * 親はこれを Presence として配り、他の端末の「いま書いている場所」を受け取る。
   * residentId=null は「対象未選択のまま書きかけ」、at は最後に手を入れた時刻（親が最後に手を入れた日を選ぶ）。
   * 書いていなければ null（控えから戻しただけの行・送信待ちの行・3分手を入れていない行は数えない＝F21）
   */
  onComposing: (day: string, value: { residentId: number | null; at: number } | null) => void
  /**
   * 他の端末で先に更新されていた（競合）。親が「最新に更新」の帯を出す（F15・F10。ERR_CONFLICT が案内する
   * 〔最新に更新〕を画面に出す。Realtime の通知は届く保証が無いため、通知を待たずに出す）
   */
  onStale: () => void
  /** 外出・外泊の登録・帰着・削除の結果を親へ伝える（取り置きの破棄と、同じ画面の他の日への配り直し・F65） */
  onOutingChanged: (change: OutingChange) => void
  /** 外出・外泊の変更を受け取る口（他の日の枠で登録・帰着・削除した結果をこの日の一覧へ当てる・F65） */
  outingBus: OutingBus
  /** この日の枠に出している外出・外泊の id（null＝枠が外れた）。他の端末の変更の案内に使う（F16） */
  onOutingIds: (day: string, ids: number[] | null) => void
  /** いまこの日の申し送りを書いている**他の**職員（Presence。この端末の分は含まない） */
  othersHere: PresenceHere[]
  /** バイタルの欄を他の端末が入力中かの表示と、この端末が欄に入った／離れたの通知（Presence） */
  presence: CellPresence
  /** 施設長として選べる職員のID。null＝絞らない（全員から選べる） */
  managerStaffId: number | null
  /** 取得が終わった（親が選択日の位置合わせをやり直す） */
  onLoaded: (day: string) => void
  /** 日付セルのカレンダーで別の日が選ばれた */
  onPickDay: (iso: string) => void
  show: ShowToast
  /**
   * この日の4欄（日勤・16時以降・デイ・夜勤の順）がロックの時刻を過ぎたかの印（'1'＝過ぎた・'0'＝まだ。例 '1100'）。
   * 親が1分ごと・画面に戻った時・次のロックの時刻に作り直し、変わった時だけこの枠を描き直す（2026-10-15 仕様 §2）
   */
  lockSig: string
  /** ログインの役割が事務所・管理者（〔ロック解除〕を出す）。現場・分からない時は false＝ボタンを描かない */
  canUnlock: boolean
  /** 検索の語（parseSearchQuery の結果。空＝絞らない・仕様 §1）。親が語の変わった時だけ作り直す */
  searchTerms: readonly string[]
  /** この日の画面に出している申し送り（分類で抽出の一覧に使う）。null＝枠が外れた */
  onNotesShown: (day: string, notes: readonly Note[] | null) => void
  /** 確認欄（表示中の日の ✔ と勤務表・2026-11-19）。画面が1つだけ持って配る */
  readChecks: ReadChecksState
  /** 今日（端末の暦の日付）。確認欄が「まだ来ていない日」を見分ける */
  today: string
  /** 未読者欄の数え方での、この日の未読の人（読み終える前・数えない日は空） */
  unreadIds: ReadonlySet<number>
  /** 昨日までの未読者（確認欄の下の〔未読者〕に出す） */
  unreadSummary: UnreadSummary | null
  unreadSource: UnreadSource
  /** 〔未読者〕の日付を押した: その日の申送へ移る */
  onPickUnread: (day: string, who?: UnreadWho) => void
  /** この日の確認欄の下に〔未読者〕を出す */
  showUnread: boolean
  /** 今の時刻（0時からの分）。確認欄には読む番が来た人（出勤の30分前から）だけを並べる */
  nowMin: number
  /** 増えたら出勤者の欄だけを読み直す（ほかの端末の出勤者の欄の変更・帯の代わり。2026-11-20） */
  attendanceTick: number
}

/**
 * 日報ページ（外枠）。
 * 受け持つのは「どの日を出すか」と、全ての日で共通のもの
 * （利用者・職員・施設名・入力解禁フラグ・変更通知・トースト・取得のキャッシュ）。
 * 1日ぶんの中身と保存は DaySheet が持つ＝10日表示でも20日表示でも同じ部品を並べるだけになる。
 */
export function DailySheetPage({
  residents: propResidents,
  staff: propStaff,
  actorId: propActorId,
  inputEnabled: propInputEnabled,
}: DailySheetPageProps = {}) {
  const [day, setDay] = useState(() => todayIso())
  /** 表示単位。既定は10日（指示2・4）。端末ごとに記憶する（日付は記憶しない） */
  const [unit, setUnit] = useState<SheetUnit>(readUnit)
  /**
   * 表示の並びの起点（その日の区切りから並べる）と、下に足した続きの区切りの数（2026-12-09 本人指示）。
   * 表示中の日へ移る時は並びを変えない（その日の頭へ送るだけ）＝前後の日が消えて位置が飛ばない。端末には残さない
   */
  const [win, setWin] = useState<{ base: string; ext: number }>(() => ({ base: todayIso(), ext: 0 }))
  const [phase, setPhase] = useState<Phase>('loading')
  const [reload, setReload] = useState(0)
  const [residents, setResidents] = useState<Resident[]>(propResidents ?? NO_RESIDENTS)
  const [staff, setStaff] = useState<Staff[]>(propStaff ?? NO_STAFF)
  const [enabled, setEnabled] = useState<boolean>(propInputEnabled ?? false)
  /**
   * 施設長として選べる職員のID（app_settings.manager_staff_id）。
   * 施設長は1名なので、その1名だけを選べるようにする（誤って別の職員を登録しないため）。
   * ★氏名はコードに持たない。設定が無い・その職員が名簿に居ない時は**全員から選べる**
   *   （固定に失敗して誰も選べなくなる、という状態を作らない）。
   */
  const [managerStaffId, setManagerStaffId] = useState<number | null>(null)
  /** 入力できるかどうかを観測できなかった（通信エラー）。封鎖の理由文とは分けて案内する */
  const [gateUnknown, setGateUnknown] = useState(false)
  /** このアカウントは記録アプリを使えない（許可リストに無い・無効。F61）。封鎖・通信エラーとは別の理由文を出す */
  const [forbidden, setForbidden] = useState(false)
  /**
   * 名前を引く表に使う、在籍を問わない全員（F48）。null＝まだ読めていない（在籍者だけで引く＝従来どおり）。
   * 退職者が書いた過去の申し送り・退居した方の過去日の記録が「職員ID n」「利用者ID n」と出ないようにする
   */
  const [allStaff, setAllStaff] = useState<Staff[] | null>(null)
  const [allResidents, setAllResidents] = useState<Resident[] | null>(null)
  /** サーバーに欄ごとの保存の仕組み（0011）がまだ無い＝サーバー側の更新待ち（バイタルの入力だけを止める） */
  const [cellsMissing, setCellsMissing] = useState(false)
  const [notesMissing, setNotesMissing] = useState(false)
  const [stale, setStaleState] = useState(false)
  /**
   * 「最新に更新」の帯を出した回数（起動の早取り・2026-10-29）。帯を出す（true）たびにその場で進める（描画の後に写す ref では、
   * 通知→マスタの応答の間に描画が挟まらず取りこぼす）。マスタの読み込みが、起動中に帯が出たかを見分けるのに使う
   */
  const staleMarkRef = useRef(0)
  const setStale = useCallback((v: boolean) => {
    if (v) staleMarkRef.current += 1
    setStaleState(v)
  }, [])
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  /**
   * 一度でもマスタを読めたか。読めた後は、取り直しに失敗しても画面を差し替えない
   * （枠ごと消すと、その中で書きかけの行まで失われるため。失敗は帯で知らせて再試行させる）。
   */
  const [everReady, setEverReady] = useState(false)

  const { toast, show } = useToast()

  const actorId = propActorId !== undefined ? propActorId : getActorId()

  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // 発熱者・他症状者のバイタル欄の印（A1・A9）に使う平熱と個別の目標。表の読み込みとは別に読む（待たせない・失敗しても
  // 表は出す＝印が今の基準だけになる）。平熱は選んだ日について1回（db.ts が日ごとに控える）、目標と基準値は開いた時に1回。
  // 欄には文脈（VitalMarksContext）で渡す＝1日ぶんの枠（DaySheetMemo）を描き直さず、バイタルの欄だけが描き直る
  const [vitalMarks0, setVitalMarks] = useState<VitalMarks>(NO_VITAL_MARKS)
  // 段階2d-2: 個人の閾値（開いた時に1回読む。読めない時は施設の基準で印を出し、その旨を出す）
  const limits = useVitalLimits()
  // 〔個人の基準を読み直す〕: 読めた行が変わったら、各日の枠で発熱者に載せるデイの測定も選び直す（下書きは消さない）。
  // 欄の印だけが新しい行に替わり、選び方が古い行のまま残らないように（2d-2 の直しの確認 中1）
  const retryLimits = useCallback(() => {
    const before = limits.rows
    void limits.refresh().then((rows) => {
      if (rows !== before) setReload((n) => n + 1)
    })
  }, [limits.rows, limits.refresh])
  const vitalMarks = useMemo<VitalMarks>(() => ({ ...vitalMarks0, limitsFor: limits.lookup }), [vitalMarks0, limits.lookup])
  useEffect(() => {
    let alive = true
    void loadVitalThresholds().then(() => {
      if (alive) setVitalMarks((m) => ({ ...m }))
    })
    fetchResidentTargets()
      .then((targets) => {
        if (alive) setVitalMarks((m) => ({ ...m, targets }))
      })
      .catch(() => {
        // 読めない時は施設の基準（SpO2 93%・90%）で印を出す
      })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    let alive = true
    void fetchUsualTemps(day).then((usual) => {
      if (alive) setVitalMarks((m) => ({ ...m, usual }))
    })
    return () => {
      alive = false
    }
  }, [day])

  // 端末に残った期限切れの控えを掃除する（開いている日だけでなく、全ての日ぶんを1度だけ見る）
  useEffect(() => {
    sweepDailyDrafts()
  }, [])

  // ── 共有マスタ（利用者・職員・施設名・入力解禁）────────────
  /** 親（App）から職員名簿をもらっているか。もらっている時は名簿の取り直しを App に任せる（F47） */
  const hasPropStaff = propStaff !== undefined
  const propStaffRef = useRef(propStaff)
  propStaffRef.current = propStaff
  useEffect(() => {
    let alive = true
    setPhase('loading')
    void (async () => {
      try {
        const given = propStaffRef.current
        const [rs, st, gate, mgr] = await Promise.all([
          // 在籍者は全員の名簿から切り出す（下の loadNameLists の全員の名簿と同じ取得に相乗り＝residents 表を1回だけ読む・2026-10-29）
          propResidents ? Promise.resolve(propResidents) : fetchResidentsFromAll(),
          given ? Promise.resolve(given) : fetchStaff(),
          // 入力解禁フラグは「観測できた値」と「観測できなかった」を区別するため、
          // 親から既知値をもらっていても必ず自分で取り直す（前提情報は毎回取り直す規範）。
          // 親（App.tsx）は取得失敗時も false を渡してくるので、prop を観測済みとして扱うと
          // 通信障害を「スプレッドシートで記録する期間です」と誤って案内してしまう
          getNativeInputGate(),
          getAppSetting('manager_staff_id').catch(() => null),
        ])
        if (!alive || !aliveRef.current) return
        const list = (Array.isArray(rs) ? rs : []).filter((r) => r != null && r.active !== false)
        setResidents(list.slice().sort(cmpResident))
        setStaff((Array.isArray(st) ? st : []).filter((s) => s != null))
        setEnabled(gate.value === true)
        setGateUnknown(!gate.observed)
        setForbidden(gate.forbidden === true)
        setCellsMissing(gate.cells === 'missing')
        setNotesMissing(gate.notes === 'missing')
        const mgrId = Number(mgr)
        setManagerStaffId(Number.isInteger(mgrId) && mgrId > 0 ? mgrId : null)
        // 起動の早取り（下の bootRef）で日報を先に取りに行った後、マスタがそろうまでに表示中の日への変更通知・
        // 画面復帰・電波の復帰で帯が出ていたら、先に読んだ日報（届いていない分も）を捨てて、各日の枠に取り直させる。
        // 早取りの前は、帯をここで消しても日報はこの後に取りに行くので新しい内容が出ていた（その動きのまま＝帯は出さない）
        bootRef.current?.masterReady()
        setStale(false)
        setPhase('ready')
        setEverReady(true)
      } catch {
        if (!alive || !aliveRef.current) return
        setPhase('error')
      }
    })()
    return () => {
      alive = false
    }
    // propInputEnabled は依存に入れない（初期 state 専用）。
    // 親（App.tsx）の入力解禁フラグは起動直後に false→true へ切り替わるので、依存に入れると
    // その一瞬で再取得が走り、読み込み済みの画面が「読み込んでいます…」へ戻ってしまう。
    // propStaff も依存に入れない（F47）。App が名簿を取り直して渡し直すたびにここが走ると、出ている
    // 「他の端末で記録が更新されました」の帯まで消してしまう。渡し直された名簿は下の effect で受ける
  }, [reload, propResidents, hasPropStaff])

  useRetryWhenOnline(phase === 'error', () => setReload((n) => n + 1))

  // App が取り直した職員名簿（F47）を受ける。中身が同じなら App は渡し直さない（db.ts watchStaffRoster）
  useEffect(() => {
    // 名簿として読めない値（読み込み前の null など）では、今の名簿を空にしない
    if (!Array.isArray(propStaff)) return
    setStaff(propStaff.filter((s) => s != null))
  }, [propStaff])

  /**
   * 名前を引く表の一覧（在籍を問わない全員・F48）を読む。読めなくても画面は止めない（在籍者だけで引く）。
   * 名簿が変わった合図（マスタ同期の後・〔最新に更新〕）でも取り直す（F47）
   */
  const loadNameLists = useCallback(() => {
    void fetchAllStaff()
      .then((list) => {
        if (aliveRef.current && Array.isArray(list)) setAllStaff(list.filter((s) => s != null))
      })
      .catch(() => undefined)
    void fetchAllResidents()
      .then((list) => {
        if (aliveRef.current && Array.isArray(list)) setAllResidents(list.filter((r) => r != null))
      })
      .catch(() => undefined)
  }, [])
  // 開いた時に1回（〔最新に更新〕は notifyMastersChanged の合図で下の購読が取り直す＝二重に取らない）
  useEffect(() => {
    loadNameLists()
  }, [loadNameLists])
  useEffect(
    () =>
      subscribeMastersChanged(() => {
        loadNameLists()
        // App から名簿をもらっていない時（単独で開いた時）は、選ぶ候補の名簿もここで取り直す（失敗したら今のまま）
        if (propStaffRef.current !== undefined) return
        void fetchStaff()
          .then((st) => {
            if (aliveRef.current && Array.isArray(st)) setStaff(st.filter((s) => s != null))
          })
          .catch(() => undefined)
      }),
    [loadNameLists],
  )
  const nameStaff = useMemo(() => mergeById(allStaff, staff), [allStaff, staff])
  const nameResidents = useMemo(() => mergeById(allResidents, residents), [allResidents, residents])
  /** 〔指示・決定事項〕の窓（0071・2026-12-08 本人指示） */
  const [decisionOpen, setDecisionOpen] = useState(false)
  /** 〔事務連絡〕の窓（0072・2026-12-09 本人指示） */
  const [officeOpen, setOfficeOpen] = useState(false)
  // 窓の〔過去分〕で検索画面へ移る（2026-12-09 本人指示）
  const navigate = useNavigate()

  // ── 日ごとの取得（キャッシュ＋同時実行の上限）──────────────
  const cacheRef = useRef(new Map<string, DailyReport>())
  const limiterRef = useRef(makeLimiter(MAX_PARALLEL_LOADS))
  /** 進行中のまとめ取り（同じ区切りを二重に取りに行かない） */
  const inFlightRef = useRef(new Map<string, Promise<void>>())
  /**
   * 取り置きの世代（F15・2026-10-10）。取り置きを捨てるたびに進め、取りに行った時と世代が変わった日の応答は
   * 取り置きに入れない（捨てた直後に、捨てる前に走り出していた取得が古い内容を書き戻していた）。
   * 全体（〔最新に更新〕・記録者の変更）と日ごと（変更通知・自分の書込）の2段で持つ＝1日の破棄で他の日の応答まで捨てない
   */
  const cacheGenAllRef = useRef(0)
  const cacheGenDayRef = useRef(new Map<string, number>())
  const cacheGen = useCallback(
    (d: string): string => `${cacheGenAllRef.current}:${cacheGenDayRef.current.get(d) ?? 0}`,
    [],
  )
  /**
   * 取りに行っている最中の日（F15 手直し・2026-10-10。日 → 走っている取得の数）。まだ取り置きに無い日も、変更通知が当たれば
   * 世代を進める（進めないと、通知より前の内容を読んだ遅い応答がそのまま取り置きに入り、その日へ戻った時に案内なしで古い
   * 内容が出た）。まとめ取り・1日の取り直しの両方で数える
   */
  const loadingDaysRef = useRef(new Map<string, number>())
  const beginLoading = useCallback((days: readonly string[]): (() => void) => {
    const m = loadingDaysRef.current
    for (const d of days) m.set(d, (m.get(d) ?? 0) + 1)
    return () => {
      for (const d of days) {
        const n = (m.get(d) ?? 1) - 1
        if (n <= 0) m.delete(d)
        else m.set(d, n)
      }
    }
  }, [])
  /** 変更通知を当てる候補の日（取り置きにある日と、取りに行っている最中の日） */
  const knownDays = useCallback(
    (): string[] => [...new Set([...cacheRef.current.keys(), ...loadingDaysRef.current.keys()])],
    [],
  )
  /** 1日ぶんの取り置きを捨てる（取りには行かない＝次に開いた時に取り直す）。読み込みの控えのその日にも古いの印を付ける */
  const dropCachedDay = useCallback((d: string) => {
    cacheRef.current.delete(d)
    cacheGenDayRef.current.set(d, (cacheGenDayRef.current.get(d) ?? 0) + 1)
    markDailyStale(d)
  }, [])
  /** 取り置きを全部捨てる（走っているまとめ取りも使い回さない＝〔最新に更新〕を押した直後の古い応答を入れない） */
  const dropAllCached = useCallback(() => {
    cacheRef.current.clear()
    inFlightRef.current.clear()
    cacheGenAllRef.current += 1
    markDailyStale(null)
  }, [])

  // 記録者が変わると既読の見え方（my_read）が変わるので、取り置きは捨てる。
  // ★変わった時だけ・layout effect で捨てる（2026-10-10）。各日の枠（子）の読み込み effect は親の useEffect より先に走るので、
  //   useEffect だと子が前の記録者の取り置きを読んでから捨てることになる。また開いた時にも捨てると、走り出したまとめ取りの
  //   応答が世代の違いで捨てられ、1日ずつ取り直すことになる（F15 の世代番号と組み合わせた時の要求の増加を防ぐ）
  const actorSeenRef = useRef(actorId)
  useLayoutEffect(() => {
    if (actorSeenRef.current === actorId) return
    actorSeenRef.current = actorId
    dropAllCached()
  }, [actorId, dropAllCached])

  /**
   * いま表示している区切りぶんを**まとめて**取りに行く（1回だけ・重複起動はまとめる）。
   * 以前は日ごとに 5要求 × 10日 = 50要求を投げていた（2026-09-05 実測）。
   * まとめると 5要求で済み、区切りの行き来・画面の出入りが目に見えて軽くなる。
   */
  const loadBlock = useCallback(
    async function loadOne(days: readonly string[]): Promise<void> {
      // 20日表示・続きの区切りを足した時は、10日区切りごとに分けて取る（2026-12-09。1回の取得は今までと同じ10日区切りまで＝
      // 件数の上限〔MAX_ROWS〕に今以上近づけない）。区切りごとの相乗り・世代の扱いは下の今までの流れのまま。
      // 1つが失敗しても他の区切りは取り終えるまで待ち、その後に失敗を返す（各日の枠は1日ずつ取り直す・F63）
      const groups = dailySplitBlocks(days)
      if (groups.length > 1) {
        const settled = await Promise.allSettled(groups.map((g) => loadOne(g)))
        const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        if (failed) throw failed.reason
        return
      }
      // 読み込みの控え（裏での先読み）に、取り置きに無い日が全部そろっていて変更通知で古くなっていなければ、取り置きへ移して
      // 先に出す（取りに行くのを待たない）。そろっていない時は今までどおり取りに行く
      const missing = days.filter((d) => !cacheRef.current.has(d))
      const hits = new Map<string, DailyReport>()
      for (const d of missing) {
        const hit = peekDailyReport(actorId, d)
        if (hit !== undefined) hits.set(d, hit)
      }
      if (missing.length > 0 && hits.size === missing.length) {
        const gens = new Map(missing.map((d) => [d, cacheGen(d)]))
        for (const [d, r] of hits) cacheRef.current.set(d, r)
        // 持ち過ぎない（古い順に捨てる。まとめ取りの後と同じ上限・表示中の日は捨てない）
        trimDayCache(cacheRef.current, visibleDaysRef.current)
        // 裏で取り直して、先に出した控えと中身が違う日があれば「他の端末で記録が更新されました」の帯で知らせる
        // （表は差し替えない＝この画面の約束どおり。取り直した結果は取り置きに入れない＝世代〔F15〕の外に置く）。
        // その間にこの画面が捨てた・書いた日は比べない（この画面の今までの流れが受け持つ）
        void fetchDailyReports(missing, actorId)
          .then((fresh) => {
            if (!aliveRef.current) return
            for (const [d, shown] of hits) {
              if (cacheGen(d) !== gens.get(d)) continue
              const f = fresh.get(d)
              if (f !== undefined && !sameValue(f, shown)) {
                setStale(true)
                return
              }
            }
          })
          .catch(() => undefined) // 取り直せなかった（圏外など）。電波が戻った時の帯は今までどおり出る
        return
      }
      const want = missing
      if (want.length === 0) return
      const key = want.join(',')
      const running = inFlightRef.current.get(key)
      if (running) return running
      // 取りに行った時の世代（応答が返るまでに捨てられた日は、取り置きに入れない＝F15）
      const gens = new Map(want.map((d) => [d, cacheGen(d)]))
      let p: Promise<void> | null = null
      const endLoading = beginLoading(want)
      p = (async () => {
        try {
          const reports = await limiterRef.current(() => fetchDailyReports(want, actorId))
          const cache = cacheRef.current
          for (const d of want) {
            const report = reports.get(d)
            if (report && cacheGen(d) === gens.get(d)) cache.set(d, report)
          }
          // 古い順に捨てる（Map は挿入順。持ち過ぎて端末のメモリを食わない・表示中の日は捨てない）
          trimDayCache(cache, visibleDaysRef.current)
        } finally {
          endLoading()
          // 自分の登録だけを外す（〔最新に更新〕の後に同じ鍵で走り出した新しい取得を消さない）
          if (inFlightRef.current.get(key) === p) inFlightRef.current.delete(key)
        }
      })()
      inFlightRef.current.set(key, p)
      return p
    },
    [actorId, beginLoading, cacheGen],
  )

  const loadDay = useCallback(
    async (dayIso: string): Promise<DailyReport> => {
      const hit = cacheRef.current.get(dayIso)
      if (hit) return hit
      // 表示中の、その日の10日区切りをまとめて取る（1日だけ欠けている時もこの1回で埋まる）。20日表示・続きを足した時も
      // ほかの区切りの取得を待たない（2026-12-09 反証レビュー: 今日の区切りが次の区切りの通信を待っていた）
      const visible = visibleDaysRef.current
      const head = dailyBlockDays(dayIso)[0]
      const chunk = visible.includes(dayIso) ? visible.filter((d) => dailyBlockDays(d)[0] === head) : [dayIso]
      try {
        await loadBlock(chunk)
      } catch {
        // まとめ取りが失敗した（通信・件数の上限）。区切りの全部の日を「読み込めません」にせず、下で1日ずつ取り直す（F63）
      }
      const after = cacheRef.current.get(dayIso)
      if (after) return after
      // まとめ取りで埋まらなかった日だけ、従来どおり1日で取り直す（安全側の後詰め）
      const gen = cacheGen(dayIso)
      const endLoading = beginLoading([dayIso])
      let report: DailyReport
      try {
        report = await limiterRef.current(() => fetchDailyReport(dayIso, actorId))
      } finally {
        endLoading()
      }
      // 取りに行っている間に捨てられた日は取り置きに入れない（画面には今回の結果を出す・F15）
      if (cacheGen(dayIso) === gen) cacheRef.current.set(dayIso, report)
      return report
    },
    [actorId, beginLoading, cacheGen, loadBlock],
  )

  const handleWrite = useCallback(
    (dayIso: string) => {
      // 自分の書込かどうかは db.ts の isSelfWrite が**行単位**で見分ける（時刻の抑制窓は廃止）
      touchActivity()
      // 書き換えた日は取り置きを捨てる（区切りを行き来した時に編集前の内容を見せない）
      dropCachedDay(dayIso)
    },
    [dropCachedDay],
  )

  const visibleDays = useMemo(() => dailyWindowDays(win.base, unit, win.ext), [win, unit])
  // 確認欄（✔ と勤務表）は表示中の日の分をまとめて読む（日ごとに読みに行かない）。〔最新に更新〕で読み直す
  const readChecks = useReadChecks(visibleDays, reload)

  // ── ログインの役割（2026-10-15 仕様 §2。〔ロック解除〕は事務所・管理者だけ）──────────────
  // 起動時に問い合わせ、ログインし直した（db.ts が控えを捨てた）時に問い合わせ直す。分からない（null）は現場と同じ扱い
  const [myRole, setMyRole] = useState<MyRole | null>(() => cachedMyRole() ?? null)
  useEffect(() => {
    let alive = true
    const load = () => {
      void fetchMyRole().then((r) => {
        if (alive && aliveRef.current) setMyRole(r)
      })
    }
    load()
    const unsub = subscribeMyRole(() => {
      // ログインし直す間は分からない＝現場と同じ扱いへ戻してから取り直す（前のログインの役割でボタンを残さない）
      if (alive && aliveRef.current) setMyRole(null)
      load()
    })
    return () => {
      alive = false
      unsub()
    }
  }, [])
  const canUnlock = canUnlockNotes(myRole)

  // ── 時間によるロックの時計（2026-10-15 仕様 §2）──────────────────────────────
  // 1分ごと・画面に戻った時・次のロックの時刻に見直す（開いたまま時刻を越えても1分以内にロック表示へ変わる）。
  // 各日の枠へは4欄の印（lockSigOf）だけを渡す＝印が変わった日だけ描き直す
  const [lockNow, setLockNow] = useState(() => Date.now())
  useEffect(() => {
    let next: number | undefined
    const tick = () => {
      if (aliveRef.current) setLockNow(Date.now())
    }
    const schedule = () => {
      if (next !== undefined) window.clearTimeout(next)
      const wait = msUntilNextLock(
        visibleDays.flatMap((d) => NOTE_SECTION_ORDER.map((x) => ({ day: d, shift: x.shift, after16: x.after16 }))),
      )
      // 次のロックの時刻ちょうど（+0.5秒）にも見直す。1分より先なら1分ごとの見直しに任せる
      if (wait !== null && wait < 60_000) next = window.setTimeout(tick, wait + 500)
    }
    schedule()
    const timer = window.setInterval(() => {
      tick()
      schedule()
    }, 60_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        tick()
        schedule()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(timer)
      if (next !== undefined) window.clearTimeout(next)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [visibleDays, lockNow])

  // ── 検索（2026-10-15 仕様 §1）と分類で抽出（§3）──────────────────────────────
  // 検索語はこの画面の state だけに持つ（localStorage に置かない＝業務データに近い）。打鍵ごとに10日分を描き直さないよう、
  // 各日の枠へは遅らせた値（useDeferredValue）から作った語の並びを渡す（同じ語なら同じ参照＝枠は描き直さない）
  const [searchText, setSearchText] = useState('')
  const deferredSearch = useDeferredValue(searchText)
  const searchTerms = useMemo(() => parseSearchQuery(deferredSearch), [deferredSearch])
  /** 各日の枠が出している申し送り（分類で抽出の一覧・検索の件数に使う） */
  const notesShownRef = useRef(new Map<string, readonly Note[]>())
  const [notesShownTick, setNotesShownTick] = useState(0)
  const handleNotesShown = useCallback((d: string, list: readonly Note[] | null) => {
    const m = notesShownRef.current
    if (list === null) {
      if (!m.has(d)) return
      m.delete(d)
    } else {
      if (m.get(d) === list) return
      m.set(d, list)
    }
    setNotesShownTick((n) => n + 1)
  }, [])
  const [extractOpen, setExtractOpen] = useState(false)
  /**
   * 検索欄の置き場（App の表題行の右端・id は App.tsx と同じ 'cl-daily-header-slot'）。見つからない時（この画面だけを
   * 開いた時）は日付バーの右端に置く（畳んでも隠さない）
   */
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setHeaderSlot(document.getElementById('cl-daily-header-slot'))
  }, [])

  // ── いま誰がどの日の申し送りを書いているか（Presence・DBには書かない）──────
  //
  // 現場では「他者がいつ記載しているか把握できない」ために、同じ入居者・同じ出来事を
  // 二人がそれぞれ書き進めてしまう（2026-09-05 聞き取り）。打鍵中の文字は配らず、
  // 「どの日の・誰について書いているか」だけを配って、書く前に気づけるようにする。
  /** 各日の「書いている」（最後に手を入れた時刻つき）。DaySheet から届く */
  const composingRef = useRef(new Map<string, { residentId: number | null; at: number }>())
  /** 最後に配ると決めた居場所（変わった時だけ描き直す＝打鍵のたびに Presence を更新しない） */
  const composingPickRef = useRef<{ day: string; residentId: number | null } | null>(null)
  const [composingTick, setComposingTick] = useState(0)
  const handleComposing = useCallback(
    (dayIso: string, value: { residentId: number | null; at: number } | null) => {
      const cur = composingRef.current
      if (value !== null) cur.set(dayIso, value)
      else cur.delete(dayIso)
      const next = latestComposing(cur)
      const prev = composingPickRef.current
      if (next?.day === prev?.day && next?.residentId === prev?.residentId) return
      composingPickRef.current = next
      setComposingTick((n) => n + 1)
    },
    [],
  )

  // 申し送りを書いている（この起動中に手を入れた書きかけがある）間だけ、その日・その対象を居場所として配る。
  // 見ているだけの端末・控えから戻しただけの書きかけ・送信待ちの行では配らない（F21・2026-10-10 本人回答「操作している時だけ」）。
  // 複数の日で書いている時は、最後に手を入れた日を配る（以前は Map の先頭＝区切りの中の過去の日の書きかけが今日の入力を隠した）。
  // バイタルの欄に入っている間は、その欄を配る（欄単位の「入力中」表示）。
  // 受け取り（参加）は全端末で行い、記録する職員を選んでいない端末も参加する（相手の画面には「別の端末」）
  const presenceIdle = useMemo(() => {
    return latestComposing(composingRef.current)
    // composingRef は ref。書きかけの変化は composingTick で受ける
  }, [composingTick])
  // 名前の引き当ては在籍を問わない名簿で行う（F48。退職扱いになった職員の端末の表示を「他の職員」にしない）
  const presence = useCellPresence({ actorId, idle: presenceIdle, staff: nameStaff })
  /** 申し送りを書いている他の端末（バイタルの欄を入力中の端末は除く＝申し送りの表示は従来どおり） */
  const othersHere: PresenceHere[] = useMemo(() => notePresence(presence.others), [presence.others])

  /**
   * 変更通知の絞り込みと、まとめ取りの範囲に使う「いま出している日」。
   * 購読の effect の依存に入れると、日を送るたびに購読を張り直すことになる
   * （張り直しの間に届いた変更を取りこぼす）ので ref で参照する。
   * ★useLayoutEffect で書く（F63・2026-10-10）。新しい区切りの各日の枠（子）の読み込み effect は、親の useEffect より
   *   先に走る。useEffect で書くと子が前の区切りを読んで、1日ずつ10回取りに行っていた（まとめ取りが効かない）。
   *   layout effect は全部の passive effect より先に走るので、子は新しい区切りを読む
   */
  const visibleDaysRef = useRef<string[]>(visibleDays)
  useLayoutEffect(() => {
    visibleDaysRef.current = visibleDays
  }, [visibleDays])

  /**
   * 起動の早取り（2026-10-29 本人指示）。開いた時だけ、表示する区切りの日報を、上のマスタ（利用者・職員・入力解禁・施設長）の
   * 読み込みと並べて取りに行く。日報の取得が使うのは表示する日（今日と表示単位）と記録者だけで、マスタの値は使わない
   * （以前はマスタがそろってから各日の枠が取りに行き、通信を1往復ぶん余計に待っていた）。
   * 取りに行くのは、下の変更通知のチャンネルが参加した時（参加の前に読むと、読まれた時点から参加までに他の端末が書いた行を
   * 見落とすため）。参加より先にマスタがそろった・待ち時間が過ぎた時は早取りをせず、今までどおり各日の枠が取りに行く
   * （順番の決まりは lib/bootBlock）。
   * 各日の枠は今までどおり loadDay → loadBlock で取りに行き、同じ区切りの取得が走っていればそれに相乗りし、済んでいれば
   * 取り置きから出す（要求は増えない。読み込みの段階・世代・エラーの表示は各日の枠の流れのまま）。
   * 読み込みの控えに全部の日がある時は始めない（控えで先に出す流れと裏の取り直しは、今までどおり各日の枠が始める）。
   * 始めてからマスタがそろうまで（マスタの読み込みの失敗と再試行をまたぐ）に帯が出たら、マスタの読み込みが先に読んだ分を捨てる
   */
  const bootRef = useRef<BootBlock | null>(null)
  /** この画面の変更通知のチャンネルが参加したか（下の購読が付ける） */
  const changesJoinedRef = useRef(false)
  const dropAllCachedRef = useRef(dropAllCached)
  dropAllCachedRef.current = dropAllCached
  const loadBlockRef = useRef(loadBlock)
  loadBlockRef.current = loadBlock
  const bootActorRef = useRef(actorId)
  bootActorRef.current = actorId
  useEffect(() => {
    const boot = createBootBlock({
      start: () => {
        const days = visibleDaysRef.current
        const who = bootActorRef.current
        if (days.every((d) => cacheRef.current.has(d) || peekDailyReport(who, d) !== undefined)) return false
        // 失敗は各日の枠が今までどおり受け持つ（同じ区切りをもう一度まとめて取り、だめなら1日ずつ）
        void loadBlockRef.current(days).catch(() => undefined)
        return true
      },
      staleMark: () => staleMarkRef.current,
      drop: () => dropAllCachedRef.current(),
    })
    bootRef.current = boot
    if (changesJoinedRef.current) boot.joined()
    return () => {
      boot.stop()
      if (bootRef.current === boot) bootRef.current = null
    }
  }, [])

  /** 表示中の各日の枠に出している外出・外泊の id（F16。他の端末がその行を直したら、日付に関係なく案内する） */
  const outingIdsRef = useRef(new Map<string, number[]>())
  const handleOutingIds = useCallback((d: string, ids: number[] | null) => {
    if (ids === null) outingIdsRef.current.delete(d)
    else outingIdsRef.current.set(d, ids)
  }, [])

  /**
   * 表示していない日の取り置きを捨てる（F15）。hit が null（判定できない変更・画面復帰・通信復帰）なら表示外を全部、
   * 日の並びなら当たった日のうち表示外だけ。表示中の日は案内の帯で知らせる（入力中の表を勝手に差し替えない）
   */
  const dropHiddenCached = useCallback(
    (hit: readonly string[] | null) => {
      const visible = visibleDaysRef.current
      // 判定できない時は、取り置きにある日と取りに行っている最中の日を全部（F15 手直し）
      const days = hit ?? knownDays()
      for (const d of days) if (!visible.includes(d)) dropCachedDay(d)
    },
    [dropCachedDay, knownDays],
  )

  // 変更通知は自動で取り込まず「最新に更新」の案内だけ出す（編集中の入力を勝手に差し替えない）
  useEffect(() => {
    let unsub: (() => void) | null = null
    try {
      changesJoinedRef.current = false
      unsub = subscribeChanges((table, info?: ChangeInfo) => {
        if (!aliveRef.current) return
        // この画面が描画する表の変更だけを合図にする（食事・水分・既読の記録では出さない）
        if (typeof table !== 'string' || !WATCHED_TABLES.has(table)) return
        // 画面に戻った・電波が戻った時の取り直しの合図は、下の自前の処理（visibilitychange・online）が受け持つ
        // （同じ時に来るので二重に扱わない・F14）。つながり直した（reconnect）合図は「判定できない変更」として扱う
        if (info?.event === 'RESYNC' && info.resync !== undefined && info.resync !== 'reconnect') return
        // 自分の書込は案内を出さない（画面へ反映済み）。
        // ★行で見分ける（2026-09-05 修正）。以前は「自分の書込から3秒間の通知を捨てる」
        //   時刻だけの判定で、同じ3秒に届いた**他端末の変更まで捨てて**いた。
        //   捨てた通知は再生されないので、次の通知か手動更新まで案内が出なかった
        if (isSelfWrite(table, info?.row)) return
        // 表示していない日の取り置きのうち、この変更が当たる日を捨てる（F15。取りには行かず、次に開いた時に取り直す）
        // 候補は取り置きにある日と、取りに行っている最中の日（手直し。取得中の日へ当たった通知でも世代を進め、通知より前の
        // 内容を読んだ遅い応答を取り置きに入れない）
        dropHiddenCached(cachedDaysHit(table, info?.row, knownDays()))
        // ほかの端末が出勤者の欄に足した・直した（自動入力が端末ごとに毎朝何度も足す）時は、帯を出さずにその日の出勤者の欄だけ読み直す
        // （2026-11-20 代表者の指示「帯が何度も出てじゃまになっている」）。読み直せない時は日の枠が帯を出す（onStale）
        const quietDay = quietAttendanceDay(table, info, visibleDaysRef.current)
        if (quietDay !== null) {
          // 表示中の日の取り置きも捨てる（区切りを行き来して戻った時に、読み直す前の出勤者の欄を出さない）
          dropCachedDay(quietDay)
          setAttendanceTicks((prev) => new Map(prev).set(quietDay, (prev.get(quietDay) ?? 0) + 1))
          return
        }
        // 表示中の外出・外泊の行が直された時は、日付に関係なく案内する（帰着を早めた時など、変更後の期間が表示中の日に
        // 当たらなくても、画面には変更前の期間で出ている・F16）
        const rowId = table === 'outings' ? info?.row?.id : undefined
        if (typeof rowId === 'number' && [...outingIdsRef.current.values()].some((ids) => ids.includes(rowId))) {
          setStale(true)
          return
        }
        // 画面に出していない日の変更では案内を出さない（判定できない時は出す＝安全側）
        if (!touchesVisibleDay(table, info, visibleDaysRef.current)) return
        setStale(true)
      }, {
        // 参加できた＝この後に書かれた行は通知で届く。起動の早取りはここから始める（参加の前には取りに行かない）
        onJoined: () => {
          if (!aliveRef.current) return
          changesJoinedRef.current = true
          bootRef.current?.joined()
        },
      })
    } catch {
      unsub = null
    }

    /**
     * 画面復帰・通信復帰では案内を出す（2026-09-05 追加）。
     * Realtime は配信保証が無く、離席中・圏外の間に届いた変更は落ちる。
     * 落ちたことは検知できないので、戻ってきたら「最新に更新」を促す。
     * この画面は自動で差し替えない（入力中の表を勝手に入れ替えない）ので、案内までに留める。
     * 短い切替で毎回出さないよう、離れていた時間がしきい値を超えた時だけにする。
     * 表示していない日の取り置きも捨てる（離れていた間の変更は通知が落ちている＝戻した日に古い内容を出さない・F15）
     */
    let hiddenAt = 0
    const onVisible = () => {
      if (typeof document === 'undefined') return
      if (document.visibilityState === 'hidden') {
        if (hiddenAt === 0) hiddenAt = Date.now()
        return
      }
      const away = hiddenAt === 0 ? 0 : Date.now() - hiddenAt
      hiddenAt = 0
      if (away >= AWAY_STALE_MS && aliveRef.current) {
        dropHiddenCached(null)
        setStale(true)
      }
    }
    const onOnline = () => {
      if (!aliveRef.current) return
      dropHiddenCached(null)
      setStale(true)
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline)

    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline)
      if (unsub) {
        try {
          unsub()
        } catch {
          // 解除できなくても表示に影響しない
        }
      }
    }
    // dropHiddenCached は変わらない（張り直さない）
  }, [dropHiddenCached, dropCachedDay, knownDays])

  // ── 外出・外泊の変更を同じ画面の他の日へ配る（F65）──────────────
  /** 各日の枠が受け取る口（画面にいる間1つ） */
  const outingBusRef = useRef<OutingBus>(createOutingBus())
  const handleOutingChanged = useCallback(
    (change: OutingChange) => {
      // 期間に掛かる取り置きを捨てる（表示していない日も＝区切りを行き来した時に古い外泊の人数・帰着を出さない）
      const from = outingChangeFrom(change)
      if (from !== null) for (const d of [...cacheRef.current.keys()]) if (d >= from) dropCachedDay(d)
      // 表示中の各日の一覧へ当てる（自分の日も含む。同じ行の版がそろうので、他の日の行から直しても偽の競合にならない）
      outingBusRef.current.emit(change)
    },
    [dropCachedDay],
  )
  /** 競合の時の「最新に更新」の帯（DaySheet の ERR_CONFLICT が案内するボタンを出す・F15/F10） */
  const handleStale = useCallback(() => {
    if (aliveRef.current) setStale(true)
  }, [])
  /** 日ごとの「出勤者の欄だけ読み直す」合図（ほかの端末の出勤者の欄の変更・帯の代わり。2026-11-20） */
  const [attendanceTicks, setAttendanceTicks] = useState<ReadonlyMap<string, number>>(() => new Map())

  // ── 日付が変わったか（F18。日報は自動で切り替えず、帯で知らせる）──────────
  /** 今日（端末の暦の日付）。1分ごとと画面に戻った時に見直す（同じ値なら描き直さない） */
  const [today, setToday] = useState(todayIso)
  /** 今の時刻（0時からの分）。未読者に名前を出すのを、休み明けの出勤の時刻より後にするため（1分ごとに見直す） */
  const [nowMin, setNowMin] = useState(minutesNow)
  /** 日付が変わったことを確かめ済みの今日（〔今日を開く〕・日付や表示の切り替えで、帯を閉じる） */
  const [ackToday, setAckToday] = useState(today)
  // 未読者（確認欄の下の〔未読者〕・2026-11-19 代表者の指示）。昨日までの日報を、日勤は翌日の勤務・夜勤はその日の夜勤入りで数える
  const unreadSource = useUnreadSource(today, reload, readChecks.version)
  // 〔未読者〕は表示中の日のうち1つの確認欄の下だけに出す（10日表示で同じボタンを並べない）。今日以前で一番新しい日
  const unreadHost = useMemo(() => {
    const past = visibleDays.filter((d) => d <= today)
    return past.length > 0 ? past[past.length - 1] : null
  }, [visibleDays, today])
  const unreadSummary = useMemo(
    () =>
      unreadSource.ready && !unreadSource.failed && !unreadSource.missing && unreadSource.today === today
        ? buildUnreadSummary({
            today,
            staff,
            duty: unreadSource.duty,
            checks: unreadSource.checks,
            rosterKeys: unreadSource.roster,
            dayKeys: unreadSource.dayKeys,
            nowMin,
          })
        : null,
    [unreadSource, today, staff, nowMin],
  )
  useEffect(() => {
    const check = () => {
      if (aliveRef.current) {
        setToday(todayIso())
        setNowMin(minutesNow())
      }
    }
    const timer = window.setInterval(check, 60_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  // ── 未保存の下書きを持つ日（画面から外れる前に確認する）──────
  const dirtyRef = useRef(new Map<string, DirtyKind | false>())
  const handleDirty = useCallback((dayIso: string, dirty: DirtyKind | false) => {
    dirtyRef.current.set(dayIso, dirty)
  }, [])

  // ── 選んだ日へスクロール（指示3）────────────────────────
  const dayElsRef = useRef(new Map<string, HTMLElement>())

  /**
   * 日報の枠（SheetFrame＝表の横スクロールの領域）の内幅を測り、表の中身へ --dsheet-view-w で渡す（F3）。
   * 送れていない申し送り・行の下の送信待ちの印（NARROW_STICKY）の最大幅に使う＝左のナビがある広い画面・大きい文字でも
   * 右端が枠の外に出ない。枠は表の中身の親（SheetFrame が children をそのまま置く）
   */
  const sheetViewCleanupRef = useRef<(() => void) | null>(null)
  // 表の枠の下端を、画面下のメインナビの上端まで広げる（B1 の余白・2026-09-29）。ナビの高さ（文字の大きさ・
  // iPhone の下端の安全域で変わる）を測って --dsheet-below に書き、sheet.css が日報の画面だけ main の下余白に使う
  // ＝枠の高さの上限（sheet-frame-fit）が、その下余白を差し引いて画面いっぱいになる。ナビが無い広い画面は余白だけ
  useEffect(() => {
    const root = document.documentElement
    const bottomNav = (): HTMLElement | null =>
      [...document.querySelectorAll<HTMLElement>('nav[aria-label="メインナビゲーション"]')].find((n) => {
        const cs = window.getComputedStyle(n)
        return cs.display !== 'none' && cs.position === 'fixed' && n.getBoundingClientRect().top > window.innerHeight / 2
      }) ?? null
    const write = () => {
      const nav = bottomNav()
      const next = `${Math.round((nav === null ? 0 : nav.getBoundingClientRect().height) + FRAME_BOTTOM_GAP_PX)}px`
      if (root.style.getPropertyValue('--dsheet-below') !== next) root.style.setProperty('--dsheet-below', next)
    }
    write()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(write) : null
    for (const n of document.querySelectorAll('nav[aria-label="メインナビゲーション"]')) ro?.observe(n)
    window.addEventListener('resize', write)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', write)
      root.style.removeProperty('--dsheet-below')
    }
  }, [])

  const measureSheetView = useCallback((inner: HTMLDivElement | null) => {
    sheetViewCleanupRef.current?.()
    sheetViewCleanupRef.current = null
    const frame = inner?.parentElement
    sheetFrameRef.current = frame ?? null
    if (!inner || !frame) return
    const write = () => {
      const next = `${Math.max(0, frame.clientWidth)}px`
      if (inner.style.getPropertyValue('--dsheet-view-w') !== next) inner.style.setProperty('--dsheet-view-w', next)
    }
    write()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(write) : null
    ro?.observe(frame)
    window.addEventListener('resize', write)
    sheetViewCleanupRef.current = () => {
      ro?.disconnect()
      window.removeEventListener('resize', write)
    }
  }, [])
  /**
   * 位置合わせの目的地と期限。日ごとの取得が終わるたびに高さが変わるので、
   * 期限内は取得完了のたびに位置を取り直す。利用者が自分でスクロールしたら打ち切る
   * （操作を奪わない）。なめらかスクロールにはしない＝何度も走るため。
   */
  const pendingScrollRef = useRef<{ day: string; until: number } | null>(null)
  /** 日報の枠（中だけがスクロールする要素）。下の端の続きの日の見張りの基準にする */
  const sheetFrameRef = useRef<HTMLElement | null>(null)
  /** 日の並びの下の端（続きの日のボタン）。ここが見えたら続きの区切りを足す */
  const moreRef = useRef<HTMLDivElement | null>(null)
  /** 日を移した後に、利用者が自分でスクロールしたか（続きの日を自動で足す条件） */
  const userScrolledRef = useRef(false)


  /** 自分の位置合わせで起きたスクロールを、利用者のスクロールと取り違えないための期限（performance.now の値） */
  const selfScrollUntilRef = useRef(0)

  const scrollToDay = useCallback((iso: string) => {
    const el = dayElsRef.current.get(iso)
    if (!el) return
    try {
      // この直後のスクロール（次のフレームで届く）は自分のもの＝位置合わせを打ち切らない
      selfScrollUntilRef.current = performance.now() + SELF_SCROLL_GRACE_MS
      el.scrollIntoView({ block: 'start', inline: 'nearest' })
    } catch {
      // 位置合わせに失敗しても内容は表示されている（画面を落とさない）
    }
  }, [])

  // 位置合わせの目的地を決め直す（日・表示単位を変えた時と、シートが最初に出た時）。
  // 描く前（layout effect）にその日の頭へ送る（2026-12-09 本人指示「12/10 から › で 12/20 に飛ぶ」）。以前は次のフレームまで
  // 待っていたため、並びを入れ替えた時に枠の中身が縮んで起きたスクロール（利用者の操作ではない）で位置合わせが打ち切られ、
  // 前の区切りの下端の位置のまま（新しい区切りの終わりの日の辺り）に残っていた。ここで送れば、その直後のスクロールは
  // 自分の位置合わせの猶予（SELF_SCROLL_GRACE_MS）に入る。中身が届いて高さが変わる分は今までどおり次のフレームと取得の後に取り直す
  useLayoutEffect(() => {
    pendingScrollRef.current = { day, until: Date.now() + 5000 }
    userScrolledRef.current = false
    scrollToDay(day)
    const raf = window.requestAnimationFrame(() => {
      if (pendingScrollRef.current?.day === day) scrollToDay(day)
    })
    return () => window.cancelAnimationFrame(raf)
  }, [day, unit, everReady, scrollToDay])

  // 利用者が自分でスクロールしたら位置合わせを打ち切る（2026-09-29 作り替え）。以前は window に wheel・touchmove を
  // 付けていたが、touchmove の受け手があると iPhone ではスクロール中の指の動きのたびに主スレッドで当たり判定
  // （HitTest）が走り、縦のスクロールが重くなっていた。代わりに、画面に触れた（pointerdown）時と、自分の位置合わせの
  // 直後を除くスクロールで打ち切る（どちらも1回の操作で数回しか来ない）
  useEffect(() => {
    const cancel = () => {
      pendingScrollRef.current = null
    }
    const onScroll = (e: Event) => {
      if (performance.now() < selfScrollUntilRef.current) return // 自分の位置合わせのスクロール
      // 利用者が日報の枠を自分で動かした（続きの日を自動で足すのは、これがある時だけ・開いた直後に勝手に増やさない）。
      // 枠の中の横スクロールの器・ページ全体のスクロールは数えない
      if (e.target === sheetFrameRef.current) userScrolledRef.current = true
      if (pendingScrollRef.current === null) return
      cancel()
    }
    window.addEventListener('pointerdown', cancel, { passive: true })
    // 日報は枠（SheetFrame）の中でスクロールする＝枠のスクロールは window へ上がってこないので、捕捉の段階で受ける
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      window.removeEventListener('pointerdown', cancel)
      window.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [])

  const handleLoaded = useCallback(
    (iso: string) => {
      const pending = pendingScrollRef.current
      if (pending === null) return
      if (Date.now() > pending.until) {
        pendingScrollRef.current = null
        return
      }
      // 目的の日より上にある日が読み込まれると位置がずれるので取り直す
      if (iso === pending.day || iso < pending.day) {
        window.requestAnimationFrame(() => {
          if (pendingScrollRef.current?.day === pending.day) scrollToDay(pending.day)
        })
      }
    },
    [scrollToDay],
  )

  // ── 日付・表示単位の移動（未保存の下書きがあれば確認する）────
  const askLeave = useCallback((leaving: string[], apply: () => void) => {
    const kinds = leaving.map((d) => dirtyRef.current.get(d) ?? false).filter((k): k is DirtyKind => k !== false)
    if (kinds.length === 0) {
      apply()
      return
    }
    // 書きかけが申し送りだけの時は事実どおりに伝える（端末の控えに残り、その日に戻ると表示される）。
    // バイタル・外出などの入力がある時は従来の文言のまま
    const notesOnly = kinds.every((k) => k === 'notes')
    setConfirm({
      title: notesOnly ? LEAVE_NOTES_TITLE : '未保存の入力があります',
      body: notesOnly
        ? LEAVE_NOTES_BODY
        : '保存していない行があります。表示を切り替えると、その入力は破棄されます。切り替えてよろしいですか。',
      confirmLabel: '切り替える',
      onConfirm: () => {
        setConfirm(null)
        apply()
      },
    })
  }, [])

  const goDay = useCallback(
    (next: string, onApplied?: () => void) => {
      if (!ISO_DATE_RE.test(next) || next === day) return
      // 表示中の日・表示の次の日へは並びを保ったまま移る（2026-12-09 本人指示「12/10 から › で 12/11 へ」）。
      // 並べ直すのはそれ以外の日だけ（外れる日に書きかけがあれば確かめる）
      const move = dailyMoveKind(visibleDays, next, unit, win.ext)
      const nextDays = move.kind === 'rebuild' ? dailyWindowDays(next, unit, 0) : visibleDays
      // 表示中の日・次の日へ移る時は外れる日が無い（確かめの窓は出ない）
      const leaving = visibleDays.filter((d) => !nextDays.includes(d))
      askLeave(leaving, () => {
        onApplied?.()
        if (move.kind === 'append') setWin((w) => ({ base: w.base, ext: w.ext + 1 }))
        else if (move.kind === 'rebuild') setWin({ base: next, ext: 0 })
        setDay(next)
        // 日付を選び直した＝日付が変わったことは確かめた（過去の日を見に行った時に、帯を出し続けない・F18）
        setAckToday(todayIso())
      })
    },
    [askLeave, day, unit, visibleDays, win.ext],
  )
  /** 日付バーの操作。表示中の日を選んだ時（〔今日〕を今日に押した時など）は、その日の頭へ送る（2026-12-08 本人指示〔今日〕をいつも出す） */
  const goBarDay = useCallback(
    (next: string) => {
      if (next === day) scrollToDay(next)
      else goDay(next)
    },
    [day, goDay, scrollToDay],
  )

  /**
   * 〔未読者〕の日付を押した: その日へ移り、その日の申送の頭を見せる（すぐ読めるように・2026-11-19 代表者の指示）。
   * 日が変わる時は、日を変えた時の位置合わせ（上の effect）がその日の頭へ送る。未保存の入力があれば確認の窓の後に移る。
   * もう表示中の日なら、その日の頭へ送るだけ。
   */
  /**
   * 未読の日への移動（〔未読者〕の日付・赤い氏名枠の日付）。2026-11-19 代表者の指示「未確認日のトップに飛ぶ」:
   * 移った後に、上にある日の中身が描かれて（content-visibility の仮の高さが本当の高さに変わって）目的の日が下へずれ、
   * その日の確認欄の辺りに着いていた。移ってから JUMP_HOLD_MS の間、目的の日の頭の位置を毎フレーム見て、ずれたら合わせ直す。
   * 利用者が画面に触れた・キーを押したら打ち切る（読み始めた所を動かさない。wheel・touchmove の受け手は付けない＝iPhone の重さの規約）
   */
  /**
   * day＝移り終えたかを見る日（今表示している日の基準）。noteDay・noteId がある時は、日の頭ではなくその申し送りの行へ合わせる
   * （指示・決定事項の〔リンク〕・2026-12-08 本人指示）。hold＝合わせ続ける長さ
   */
  const jumpRef = useRef<{ day: string; until: number; hold?: number; noteDay?: string; noteId?: number; seen?: boolean } | null>(
    null,
  )
  const [jumpTick, setJumpTick] = useState(0)
  /** 今表示している日（移る先の日を確認の窓で待っている間は、まだ前の日） */
  const curDayRef = useRef(day)
  curDayRef.current = day
  /**
   * 誰の未読として開いた日か（2026-11-20 代表者の指示）。その人の ✔ がその日に付いたら、画面の下に「他の未読日を読む」の窓を出し、
   * ほかの未読の日を続けて開けるようにする。全部読み終えたら〔本日に戻る〕。誰の分か分からない移動・本日に戻った時・窓を閉じた時は消す
   */
  const [unreadTrail, setUnreadTrail] = useState<(UnreadWho & { day: string }) | null>(null)
  const goUnreadDay = useCallback(
    (next: string, who?: UnreadWho) => {
      if (!ISO_DATE_RE.test(next)) return
      // 移った時に覚える（未保存の書きかけの確認で〔キャンセル〕したら、今の窓の続きを残す）
      const trail = who ? { id: who.id, name: who.name, day: next } : null
      jumpRef.current = { day: next, until: Date.now() + JUMP_HOLD_MS }
      if (next === day) {
        setUnreadTrail(trail)
        pendingScrollRef.current = { day: next, until: Date.now() + 5000 }
        scrollToDay(next)
      } else goDay(next, () => setUnreadTrail(trail))
      setJumpTick((n) => n + 1)
    },
    [day, goDay, scrollToDay],
  )
  /**
   * 指示・決定事項の窓の〔リンク〕: その記事の行へ直接移る（2026-12-08 本人指示）。表示中の日ならその場で、
   * ほかの日ならその日へ移ってから（未保存の書きかけがあれば確認の窓の後に）、行が描かれるのを待って画面の中ほどへ送る
   */
  const goDecisionNote = useCallback(
    (noteDay: string, noteId: number) => {
      if (!ISO_DATE_RE.test(noteDay)) return
      const here = visibleDays.includes(noteDay)
      jumpRef.current = { day: here ? day : noteDay, until: Date.now() + NOTE_JUMP_HOLD_MS, hold: NOTE_JUMP_HOLD_MS, noteDay, noteId }
      if (!here) goDay(noteDay)
      setJumpTick((n) => n + 1)
    },
    [day, goDay, visibleDays],
  )
  // 続けて読む窓（確認の窓と同じ、画面の中央に開く窓・2026-11-20 代表者の指示。日の枠の中には差し込まない）
  const pickTrail = useCallback((n: string) => goUnreadDay(n, unreadTrail ?? undefined), [goUnreadDay, unreadTrail])
  const trailToday = useCallback(() => {
    setUnreadTrail(null)
    goUnreadDay(today)
  }, [goUnreadDay, today])
  const closeTrail = useCallback(() => setUnreadTrail(null), [])
  useEffect(() => {
    if (jumpTick === 0) return
    const j0 = jumpRef.current
    if (j0 === null) return
    // 別の区切りへ移る時は、書きかけの確認の窓を待つことがある。目的の日に切り替わってから（この effect が day で
    // やり直された時から）時間を数え始める（反証 low: 窓に長く留まると期限が切れていた）
    if (j0.day === day) j0.until = Date.now() + (j0.hold ?? JUMP_HOLD_MS)
    let raf = 0
    let lastTop: number | null = null
    const stop = () => {
      // 目的の日に移る前（確認の窓のボタンを押した時など）は打ち切らない
      if (jumpRef.current !== null && curDayRef.current !== jumpRef.current.day) return
      jumpRef.current = null
      window.cancelAnimationFrame(raf)
    }
    /** 申し送りの行へ移る時はその行（検索で隠れている行は使わない）、それ以外は日の頭 */
    const targetEl = (): HTMLElement | null => {
      const j = jumpRef.current
      if (j === null) return null
      if (j.noteId !== undefined && j.noteDay !== undefined) {
        const el = document.getElementById(`cl-note-row-${j.noteDay}-${j.noteId}`)
        if (el !== null && el.closest('.dsheet-search-hide') !== null) {
          setSearchText('')
          return null
        }
        return el
      }
      return dayElsRef.current.get(j.day) ?? null
    }
    const targetTop = (): number | null => {
      const el = targetEl()
      return el ? el.getBoundingClientRect().top : null
    }
    const scrollTarget = () => {
      const j = jumpRef.current
      if (j === null) return
      if (j.noteId === undefined) {
        scrollToDay(j.day)
        return
      }
      const el = targetEl()
      if (el === null) return
      try {
        selfScrollUntilRef.current = performance.now() + SELF_SCROLL_GRACE_MS
        el.scrollIntoView({ block: 'center', inline: 'nearest' })
        if (!j.seen) {
          // 着いた行を少しの間だけ枠で囲む（どの記事かを目で見つけやすく・画面だけ）。読み上げはフォーカスで伝える
          j.seen = true
          el.focus({ preventScroll: true })
          el.classList.add('dsheet-jump-hit')
          window.setTimeout(() => el.classList.remove('dsheet-jump-hit'), 2400)
        }
      } catch {
        // 位置合わせに失敗しても画面は落とさない
      }
    }
    const step = () => {
      const j = jumpRef.current
      if (j === null || Date.now() > j.until) {
        jumpRef.current = null
        return
      }
      const top = j.day === curDayRef.current ? targetTop() : null
      if (top !== null && (lastTop === null || Math.abs(top - lastTop) > 2)) {
        scrollTarget()
        lastTop = targetTop()
      }
      raf = window.requestAnimationFrame(step)
    }
    // 利用者のスクロール（ホイール・トラックパッドも）: 自分の位置合わせの直後を除くスクロールで、目的の日が合わせた位置から
    // 動いていれば打ち切る（上の日が描かれた時のスクロールの錨合わせは目的の日を動かさないので打ち切らない）。
    // wheel・touchmove の受け手は付けない（iPhone の重さの規約）
    const onScroll = () => {
      if (jumpRef.current === null || lastTop === null) return
      if (performance.now() < selfScrollUntilRef.current) return
      const top = targetTop()
      if (top !== null && Math.abs(top - lastTop) > 2) stop()
    }
    raf = window.requestAnimationFrame(step)
    window.addEventListener('pointerdown', stop, { passive: true })
    window.addEventListener('keydown', stop)
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('pointerdown', stop)
      window.removeEventListener('keydown', stop)
      window.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [jumpTick, day, scrollToDay])

  const goUnit = useCallback(
    (next: SheetUnit) => {
      if (next === unit) return
      // 表示単位を変えたら、表示中の日の区切りから並べ直す（足した続きは外す）
      const nextDays = dailyWindowDays(day, next, 0)
      const leaving = visibleDays.filter((d) => !nextDays.includes(d))
      askLeave(leaving, () => {
        setWin({ base: day, ext: 0 })
        setUnit(next)
        writeSheetPref(LS.sheetDays, 'daily', next)
        setAckToday(todayIso())
      })
    },
    [askLeave, day, unit, visibleDays],
  )

  /**
   * 続きの日（2026-12-09 本人指示「12/10 以降へのスクロールでも次の日がスムーズに表示」）。表示の最後の日の次の日。
   * まだ区切りを足せる時は、並びの下に次の10日区切りを足す（今の位置・表示中の日は変えない）。足せない時（33日まで並べた）は
   * その日の区切りから並べ直す（外れる日に書きかけがあれば確かめる）
   */
  const moreDay = dailyAfterLast(visibleDays)
  /** 紙に出す日（押して移った日の区切りから表示単位の分。10日表示は今までどおりその日の区切り） */
  const printDays = useMemo(() => dailyWindowDays(day, unit, 0), [day, unit])
  const canAppend = dailyExtRoom(unit, win.ext) > 0
  const goMore = useCallback(() => {
    if (moreDay === null) return
    if (canAppend) setWin((w) => ({ base: w.base, ext: w.ext + 1 }))
    else goDay(moreDay)
  }, [canAppend, goDay, moreDay])

  // 下の端まで読んだら、続きの区切りを足す（ボタンを押さなくても続けて読める）。見張りは IntersectionObserver だけ
  // （scroll・wheel・touchmove の受け手は付けない＝iPhone の重さの規約）。足すのは、利用者が枠をスクロールしていて、
  // 位置合わせの最中でなく、表示中の日を読み込み終えている時だけ（開いた直後・取得の途中に勝手に増やさない）。
  // 足せる区切りが尽きたら止まる（並べ直しはボタンを押した時だけ）
  useEffect(() => {
    const target = moreRef.current
    const root = sheetFrameRef.current
    if (!everReady || !canAppend || target === null || root === null || typeof IntersectionObserver !== 'function') return
    let io: IntersectionObserver | null = null
    let timer = 0
    let tries = 0
    // 下の端が見えている間、条件がそろうまで少し待って確かめ直す（見えたままでは見張りの知らせが二度来ないため。
    // 取得の途中・位置合わせの最中に見えた時もここで拾う）。見えなくなった・回数を使い切った・外した時は止める
    const attempt = () => {
      timer = 0
      if (!target.isConnected) return
      const r = root.getBoundingClientRect()
      const t = target.getBoundingClientRect()
      if (t.top > r.bottom + MORE_MARGIN_PX || t.bottom < r.top) return
      const pending = pendingScrollRef.current
      const busy = (pending !== null && Date.now() <= pending.until) || loadingDaysRef.current.size > 0
      if (userScrolledRef.current && !busy) {
        setWin((w) => (dailyExtRoom(unit, w.ext) > 0 ? { base: w.base, ext: w.ext + 1 } : w))
        return
      }
      tries += 1
      if (tries < MORE_RETRY_MAX) timer = window.setTimeout(attempt, MORE_RETRY_MS)
    }
    try {
      io = new IntersectionObserver(
        (entries) => {
          if (timer !== 0) window.clearTimeout(timer)
          timer = 0
          if (!entries.some((e) => e.isIntersecting)) return
          tries = 0
          attempt()
        },
        { root, rootMargin: `0px 0px ${MORE_MARGIN_PX}px 0px` },
      )
      io.observe(target)
    } catch {
      // 見張りを付けられない端末でも、下の端のボタンで続きを出せる
    }
    return () => {
      io?.disconnect()
      if (timer !== 0) window.clearTimeout(timer)
    }
  }, [everReady, canAppend, unit, visibleDays])

  /**
   * 〔最新に更新〕（stale の帯・入力できるか確かめられない時の帯）。取り置きを全部捨て、走っているまとめ取りも
   * 使い回さずに取り直す（F15）。App の職員名簿・名前の表も取り直す合図を出す（F47。マスタ同期の後の名簿が届く）
   */
  const refreshAll = useCallback(() => {
    dropAllCached()
    setStale(false)
    setReload((n) => n + 1)
    notifyMastersChanged()
  }, [dropAllCached])

  /** 日付が変わったのに、今日の枠が表示に無い（F18。〔今日を開く〕の帯を出す。入力は止めない） */
  const dayRolled = today !== ackToday && !visibleDays.includes(today)

  /**
   * 各日の枠へ渡す Presence と「書いている他の端末」を、その日の中身が変わった時だけ作り直す（F64・2026-10-10）。
   * 他の端末が食事一括で欄を移るたび（同じチャンネルで配られる）・トーストが出る／消えるたびに、日報の10日ぶん全部を
   * 描き直していた（各日の枠は memo で包んであり、渡すものが同じなら描き直さない）。比べるのは、その日のバイタルの欄の
   * 要素と申し送りの要素（時刻 at は除く＝60秒ごとの配り直しでは変わらない）。名前の表・記録者が変わった時は作り直す
   * （「誰が入力中」の文言が変わるため）。描画中に ref へ控えるだけ（同じ入力なら同じ結果＝描き直しても害は無い）
   */
  const dayPresenceRef = useRef(
    new Map<string, { sig: string; names: Staff[]; actor: number | null; value: CellPresence }>(),
  )
  const presenceForDay = (d: string): CellPresence => {
    const sig = JSON.stringify(
      presence.others
        .filter((p) => p.day === d && p.cell !== undefined && p.cell.table === 'vitals')
        .map(({ at: _at, ...rest }) => rest),
    )
    const hit = dayPresenceRef.current.get(d)
    if (hit && hit.sig === sig && hit.names === nameStaff && hit.actor === actorId) return hit.value
    // 欄に入る・離れる（enter・touch）は変わらない関数。cellBusy・rowBusy はこの日の要素だけで答えが決まる
    const value: CellPresence = { ...presence }
    dayPresenceRef.current.set(d, { sig, names: nameStaff, actor: actorId, value })
    return value
  }
  const dayOthersRef = useRef(new Map<string, { sig: string; value: PresenceHere[] }>())
  const othersForDay = (d: string): PresenceHere[] => {
    const list = othersHere.filter((o) => o.day === d)
    const sig = JSON.stringify(list.map(({ at: _at, ...rest }) => rest))
    const hit = dayOthersRef.current.get(d)
    if (hit && hit.sig === sig) return hit.value
    dayOthersRef.current.set(d, { sig, value: list })
    return list
  }

  const blockedReason = forbidden ? FORBIDDEN_REASON : gateUnknown ? GATE_UNKNOWN_REASON : BLOCKED_REASON

  /** 表題行の右端の検索欄と〔分類で抽出〕（2026-10-15 仕様 §1・§3） */
  const searchBar = (
    <NoteSearchBar
      value={searchText}
      onChange={setSearchText}
      onOpenExtract={() => setExtractOpen(true)}
      summary={searchTerms.length > 0 ? '絞り込み中' : ''}
    />
  )

  /** 分類で抽出の一覧（表示中の日の申し送り。窓を開いている間だけ作る・2026-10-15 仕様 §3） */
  const extractItems = useMemo((): ExtractItem[] => {
    if (!extractOpen) return []
    void notesShownTick // 各日の枠の申し送りが変わった合図（中身は ref）
    const resById = new Map(nameResidents.map((r) => [r.id, r]))
    const stById = new Map(nameStaff.map((x) => [x.id, x]))
    const out: ExtractItem[] = []
    for (const d of visibleDays) {
      const list = notesShownRef.current.get(d)
      if (!list) continue
      for (const x of NOTE_SECTION_ORDER) {
        for (const n of list) {
          if (noteSectionOf(n) !== x.sec) continue
          out.push({
            key: `${d}:${n.id}`,
            day: d,
            noteId: n.id,
            dayLabel: fmtSheetDayShort(d),
            sectionLabel: NOTE_SECTION_LABEL[x.sec],
            target: n.resident_id === null ? 'スタッフへ（全体）' : noteTargetName(resById.get(n.resident_id), n.resident_id),
            categories: n.categories ?? [],
            body: n.body,
            reporter: reporterLabel(n, (id) => staffName(stById.get(id), id)),
          })
        }
      }
    }
    return out
  }, [extractOpen, nameResidents, nameStaff, notesShownTick, visibleDays])

  /** 抽出の一覧の行を押した: 窓を閉じて、その申し送りの行へスクロールする（検索で隠れていれば検索を消してから） */
  const jumpToNote = useCallback((it: ExtractItem) => {
    setExtractOpen(false)
    const id = `cl-note-row-${it.day}-${it.noteId}`
    const go = (tries: number) => {
      window.requestAnimationFrame(() => {
        const el = document.getElementById(id)
        if (el === null || (el.closest('.dsheet-search-hide') !== null && tries > 0)) {
          if (tries > 0) {
            if (el !== null) setSearchText('')
            go(tries - 1)
          }
          return
        }
        try {
          // 自分の位置合わせ（日付の位置合わせを打ち切らないための印）
          selfScrollUntilRef.current = performance.now() + SELF_SCROLL_GRACE_MS
          el.scrollIntoView({ block: 'center', inline: 'nearest' })
          el.focus({ preventScroll: true })
        } catch {
          // 位置合わせに失敗しても一覧は閉じている（画面を落とさない）
        }
      })
    }
    go(3)
  }, [])

  // 3状態（初回だけ画面ごと差し替える。2回目以降は下の帯で知らせる＝書きかけを消さない）
  if (phase === 'loading' && !everReady) {
    return <LoadingBlock label="申送を読み込んでいます…" />
  }

  if (phase === 'error' && !everReady) {
    return <ErrorBlock message={ERR_LOAD} onRetry={() => setReload((n) => n + 1)} />
  }

  return (
    <VitalMarksContext.Provider value={vitalMarks}>
    <div className="space-y-4">
      {/* 日付バー（前後日・カレンダー・表示単位・表示倍率）。狭い画面・1行に収まらない時は畳める（2026-09-29）。
          表題行に置ける時（App の中）は、画面では表題行の1段（下の DailyHeaderBar）を使い、ここは紙に出すだけにする
          （2026-10-31 本人裁定・案C。表題行は紙に出ないので、紙の見た目は従来の日付バーのまま＝原則2）。
          hidden は class で付ける（hidden 属性にすると space-y の間隔の数え方が変わり、紙の余白が動く） */}
      <div className={headerSlot === null ? undefined : 'dsheet-printbar hidden print:block'}>
        <DailyTopBar
          day={day}
          unit={unit}
          onGo={goBarDay}
          onUnit={goUnit}
          // 表題行に置けない時だけ、日付バーの右端に置く（畳んでも隠さない＝狭い画面でも検索に辿り着ける）
          search={headerSlot === null ? searchBar : null}
        />
      </div>
      {/* 表題行（App のヘッダ）に、日付バーと検索欄・〔分類で抽出〕を1段で置く（2026-10-31 本人裁定・案C。検索欄の場所は
          2026-10-15 仕様 §1 のとおり右端）。ヘッダは上に残るので、スクロールしても日を移せる・検索できる */}
      {headerSlot !== null
        ? createPortal(<DailyHeaderBar day={day} unit={unit} onGo={goBarDay} onUnit={goUnit} search={searchBar} />, headerSlot)
        : null}

      {limits.failed ? <VitalLimitsFailedNote className="" onRetry={retryLimits} /> : null}

      {phase === 'error' && everReady && (
        <div className="flex flex-wrap items-center gap-gap rounded-md border border-danger bg-danger-bg p-3">
          <p className="flex-1 text-base text-ink">
            <span aria-hidden="true">▲ </span>
            {ERR_LOAD}
          </p>
          <button
            type="button"
            // 取り置きも捨てて取り直す（取り置きのある日は再試行しても古いまま出ていた・F15）
            onClick={refreshAll}
            className="min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary"
          >
            再試行
          </button>
        </div>
      )}

      {/* 日付が変わった（F18・2026-10-10）。日報は自動で今日へ切り替えない（前日の夜勤の続きを書いていることがある）。
          入力は止めず、帯で知らせて〔今日を開く〕を出す。画面だけ（紙には出さない） */}
      {dayRolled && (
        <div className="flex flex-wrap items-center gap-gap rounded-md border border-warn bg-warn-bg p-3 print:hidden">
          <p className="flex-1 text-base text-ink">
            <span aria-hidden="true">▲ </span>
            日付が変わりました（いまは {fmtSheetDayShort(today)}。表示中は {fmtSheetDayShort(day)}）。今日の記録は今日の申送に書いてください。
          </p>
          <button
            type="button"
            onClick={() => goDay(today)}
            className="min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary"
          >
            今日を開く
          </button>
        </div>
      )}

      {/* 許可リストに無い・無効なアカウント（F61）。封鎖・通信エラーとは別に、ログインし直す・管理者へ連絡する案内を出す */}
      {forbidden && (
        <p className="rounded-md border border-danger bg-danger-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {FORBIDDEN_REASON}
        </p>
      )}
      {gateUnknown && !forbidden && (
        <div className="flex flex-wrap items-center gap-gap rounded-md border border-info bg-info-bg p-3">
          <p className="flex-1 text-base text-ink">
            <span aria-hidden="true">ⓘ </span>
            {/* 行に出す一言（blockedReason）と同じ文言を1か所から出す＝画面内で理由が食い違わない */}
            {GATE_UNKNOWN_REASON}
          </p>
          {/* 文言が案内する〔最新に更新〕をここにも置く（stale の帯が出ていない時でも押せる・F15） */}
          <button
            type="button"
            onClick={refreshAll}
            className="min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary print:hidden"
          >
            最新に更新
          </button>
        </div>
      )}
      {!enabled && !gateUnknown && !forbidden && (
        <p className="rounded-md border border-warn bg-warn-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {BLOCKED_REASON}
        </p>
      )}
      {enabled && !gateUnknown && cellsMissing && (
        <p className="rounded-md border border-warn bg-warn-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {CELLS_PENDING_REASON}
        </p>
      )}
      {enabled && !gateUnknown && notesMissing && (
        <p className="rounded-md border border-warn bg-warn-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {NOTES_PENDING_REASON}
        </p>
      )}
      {stale && (
        <div className="flex flex-wrap items-center gap-gap rounded-md border border-info bg-info-bg p-3">
          <p className="flex-1 text-base text-ink">
            <span aria-hidden="true">ⓘ </span>
            他の端末で記録が更新されました。最新の内容に切り替えられます（入力中の行は保存してから押してください）。
          </p>
          <button
            type="button"
            onClick={refreshAll}
            className="min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary"
          >
            最新に更新
          </button>
        </div>
      )}

      {/* 要約の行と表の枠は間を詰めて1つにまとめる（B1 の余白・2026-09-29。上の操作の行との間も半分に）。
          表の見える高さを増やすため。要約の行は無い時も1行の高さを取る（出ても表を押し下げない＝従来どおり） */}
      <div className="dsheet-stack !mt-2 space-y-1">
        {/* 他の端末が入力中のバイタルの欄の要約（誰が・どこを）。無い時も1行の高さを取る＝出ても表を押し下げない */}
        <PresenceSummary
          text={presence.summary((p) => {
            if (p.cell.table !== 'vitals' || !visibleDays.includes(p.day)) return null
            const kind = p.cell.kind
            if (kind !== 'observation' && kind !== 'symptom') return null
            // 名前は在籍を問わない一覧で引く（F48。過去日の退居された方の行も氏名で出す）
            const r = nameResidents.find((x) => x.id === p.residentId)
            const when = p.day === day ? '' : ` ${fmtSheetDay(p.day)}`
            const word = DAILY_VITAL_WORD[p.cell.field] ?? ''
            return `${residentName(r, p.residentId)}${when} ${kind === 'observation' ? '発熱者' : '他症状者'} ${word}`.trim()
          })}
        />

        {/* 日報の表は枠の中で縦にも横にもスクロールする（2026-09-29 本人承認 B1・バイタル一覧と同じ sheet-frame-fit）。
            枠が縦のスクロールの器になるので、日付の行は CSS の sticky（top: 0）で枠の上に残る＝スクロールのたびに
            位置を計算し直す処理が要らない（iPhone で縦のスクロールが重かった原因）。印刷では高さの上限だけを外し、
            従来どおり全部の行を紙へ流す（横の扱いは従来の枠のまま＝紙の見た目・改ページを変えない） */}
        {/* dsheet-legible: 日報の画面だけ文字 16px・行 26px と列幅を差し替える（2026-10-31 本人裁定・sheet.css。印刷は従来のまま） */}
        {/* 枠の左に〔指示・決定事項〕の縦長のボタン（0071・2026-12-08 本人指示）。枠は中だけがスクロールするので、
            枠の外に置いたボタンはスクロールしても同じ位置に残る。画面だけ（紙は今までどおり枠だけ） */}
        <div className="dsheet-frame-wrap">
        <DecisionRailButton onOpen={() => setDecisionOpen(true)} />
        {/* その下に〔事務連絡〕（0072・2026-12-09 本人指示・緑の地） */}
        <OfficeRailButton onOpen={() => setOfficeOpen(true)} />
        <SheetFrame className="dsheet-frame dsheet-legible sheet-frame-fit print:!max-h-none">
          {/* 器の幅は「画面幅」か「固定列の合計（SHEET_MIN_W・画面では SHEET_VIEW_MIN_W＝2026-10-31）」の広い方で決める。
              w-max（＝width: max-content）にすると器の幅が中身の最大コンテンツ幅になり、
              申し送りの長文1件でシート全体が横に伸びて本文が1行のまま折り返さなくなる
              （sheet-contracts.md §5「長文は行が伸びる（clamp しない）」が成立しない）。
              狭い画面では固定列の合計まで SheetFrame 側が横スクロールする。
              sheet-dense＝「行が縦に連続する場所」の印。sheet.css がこの中の
              当たり判定の拡張量（--sheet-hit-pad）を 0 にする＝隣接行の誤タップを防ぐ */}
          <div className={`sheet-dense ${SHEET_DEL_COLS_CLASS} ${SHEET_BP_W_CLASS}`} ref={measureSheetView} style={{ minWidth: SHEET_VIEW_MIN_W }}>
            {visibleDays.map((d) => (
              <section
                key={d}
                ref={(el) => {
                  if (el) dayElsRef.current.set(d, el)
                  else dayElsRef.current.delete(d)
                }}
                aria-label={`${fmtSheetDay(d)} の申送`}
                aria-current={d === day ? 'date' : undefined}
                // 紙に出すのは、押して移った日の区切りから表示単位の分だけ（続きを足しても紙は今までと同じ日数・2026-12-09）
                className={printDays.includes(d) ? 'dsheet-day' : 'dsheet-day print:hidden'}
              >
                <DaySheetMemo
                  day={d}
                  residents={residents}
                  staff={staff}
                  nameResidents={nameResidents}
                  nameStaff={nameStaff}
                  actorId={actorId}
                  enabled={enabled}
                  blockedReason={blockedReason}
                  cellsMissing={cellsMissing}
                  notesMissing={notesMissing}
                  reloadToken={reload}
                  refreshLimits={limits.refresh}
                  loadDay={loadDay}
                  onWrite={handleWrite}
                  onDirty={handleDirty}
                  onComposing={handleComposing}
                  onStale={handleStale}
                  onOutingChanged={handleOutingChanged}
                  outingBus={outingBusRef.current}
                  onOutingIds={handleOutingIds}
                  othersHere={othersForDay(d)}
                  presence={presenceForDay(d)}
                  managerStaffId={managerStaffId}
                  onLoaded={handleLoaded}
                  onPickDay={goDay}
                  show={show}
                  lockSig={lockSigOf(d, lockNow)}
                  canUnlock={canUnlock}
                  searchTerms={searchTerms}
                  onNotesShown={handleNotesShown}
                  readChecks={readChecks}
                  today={today}
                  unreadIds={unreadSummary?.byDay.get(d) ?? NO_UNREAD}
                  unreadSummary={unreadSummary}
                  unreadSource={unreadSource}
                  onPickUnread={goUnreadDay}
                  showUnread={d === unreadHost}
                  nowMin={nowMin}
                  attendanceTick={attendanceTicks.get(d) ?? 0}
                />
              </section>
            ))}
            {/* 続きの日（2026-12-09 本人指示）。下の端まで読むと自動で足す。押しても足せる。紙には出さない */}
            {moreDay !== null && (
              <div ref={moreRef} className="flex justify-center py-4 print:hidden">
                <button
                  type="button"
                  onClick={goMore}
                  aria-label={`${fmtSheetDay(moreDay)} から先の申送を表示する`}
                  className="min-h-tap rounded-md border border-border-strong bg-surface px-4 text-base text-ink"
                >
                  {fmtSheetDayShort(moreDay)} から先を表示
                </button>
              </div>
            )}
          </div>
        </SheetFrame>
        </div>
      </div>

      <DecisionDialog
        open={decisionOpen}
        onClose={() => setDecisionOpen(false)}
        targetLabel={(id) => (id === null ? 'スタッフへ（全体）' : noteTargetName(nameResidents.find((r) => r.id === id), id))}
        onPickDay={goDay}
        onJumpNote={(n) => goDecisionNote(n.note_on, n.id)}
        onPast={() => {
          setDecisionOpen(false)
          navigate(pastSearchPath('decision'))
        }}
      />
      <DecisionDialog
        kind="office"
        open={officeOpen}
        onClose={() => setOfficeOpen(false)}
        targetLabel={(id) => (id === null ? 'スタッフへ（全体）' : noteTargetName(nameResidents.find((r) => r.id === id), id))}
        onPickDay={goDay}
        onJumpNote={(n) => goDecisionNote(n.note_on, n.id)}
        onPast={() => {
          setOfficeOpen(false)
          navigate(pastSearchPath('office_notice'))
        }}
      />

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ''}
        body={confirm?.body}
        confirmLabel={confirm?.confirmLabel}
        danger
        onConfirm={() => confirm?.onConfirm()}
        onCancel={() => setConfirm(null)}
      />
      {/* 共有の確認の窓（未保存の入力があります 等）が開いている間は出さない（同じ重なり順で後に描く窓が上に来て、確認の窓が裏に隠れる・反証 medium）。
          確認の窓で〔キャンセル〕したら、窓はまた開く（unreadTrail は移れた時に変わる） */}
      {unreadTrail !== null && confirm === null && visibleDays.includes(unreadTrail.day) && (
        <UnreadTrailDialog
          trail={unreadTrail}
          summary={unreadSummary}
          checks={readChecks.checks}
          onPick={pickTrail}
          onToday={trailToday}
          onClose={closeTrail}
        />
      )}
      <CategoryExtractDialog
        open={extractOpen}
        onClose={() => setExtractOpen(false)}
        items={extractItems}
        onJump={jumpToNote}
        rangeLabel={
          visibleDays.length === 1
            ? fmtSheetDayShort(visibleDays[0])
            : `${fmtSheetDayShort(visibleDays[0])}〜${fmtSheetDayShort(visibleDays[visibleDays.length - 1])}`
        }
      />
      {toast}
    </div>
    </VitalMarksContext.Provider>
  )
}

// ══════════════════════════════════════════════════════════════
// 1日ぶんの日報（太線で囲まれる単位）
// ══════════════════════════════════════════════════════════════

function DaySheet({
  day,
  residents,
  staff,
  nameResidents,
  nameStaff,
  actorId,
  enabled,
  blockedReason,
  cellsMissing,
  reloadToken,
  refreshLimits,
  loadDay,
  onWrite,
  onDirty,
  onComposing,
  onStale,
  onOutingChanged,
  outingBus,
  onOutingIds,
  othersHere,
  presence,
  managerStaffId,
  onLoaded,
  onPickDay,
  show,
  lockSig,
  canUnlock,
  searchTerms,
  onNotesShown,
  readChecks,
  today,
  unreadIds,
  unreadSummary,
  unreadSource,
  onPickUnread,
  showUnread,
  nowMin,
  attendanceTick,
}: DaySheetProps) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [reload, setReload] = useState(0)

  const [notes, setNotes] = useState<Note[]>([])
  /** サーバーの行の最新（基準に使う。保存の応答を待たずに次の保存が読むので ref にも持つ） */
  const notesRef = useRef<Note[]>([])
  notesRef.current = notes
  /**
   * 申し送りの送信待ち・止まった変更（行 id → 送信待ち。2026-09-29）。端末（cl_sendQueue2）が正本で、
   * 未送信件数の通知のたびに引き直す。画面は notes にこの値を重ねて出す
   */
  const [pendingNotes, setPendingNotes] = useState<Map<number, PendingNoteRow>>(() => pendingNoteRows())
  const pendingNotesRef = useRef(pendingNotes)
  /** くらべて選ぶ画面で開いている申し送り（null＝閉じている） */
  const [resolveNote, setResolveNote] = useState<NoteConflictTarget | null>(null)
  /** 変更の記録を開いている申し送り */
  const [historyNote, setHistoryNote] = useState<{ id: number; label: string } | null>(null)
  const [observations, setObservations] = useState<Vital[]>([])
  const [symptoms, setSymptoms] = useState<Vital[]>([])
  const [outings, setOutings] = useState<Outing[]>([])
  /** この日の取込台帳（null＝まだ取り込まれていない）。鮮度の表示に使う */
  const [importDay, setImportDay] = useState<ImportDay | null>(null)
  const [attendance, setAttendance] = useState<Attendance[]>([])

  const [noteDrafts, setNoteDrafts] = useState<NoteDraft[]>([])
  /** 登録の応答が来た時の書きかけ（応答待ちの間に直した欄を捨てない＝M1） */
  const noteDraftsRef = useRef<NoteDraft[]>([])
  noteDraftsRef.current = noteDrafts
  /** 登録できた書きかけの行 → 登録できた行の id（行が置き換わる時の打ちかけの行き先） */
  const savedFromDraftRef = useRef(new Map<string, { id: number; meta: NoteMeta; body: string }>())
  /**
   * この画面で見た書きかけの行（行キー → 最後の版）。行が画面から外れた後に届いた入力の宛先（登録の冪等キー）と、
   * 書きかけとして残す時の日・区分・対象を知るため（第5巡・捨てる分岐をゼロにする）
   */
  const seenDraftsRef = useRef(new Map<string, NoteDraft>())
  for (const d of noteDrafts) seenDraftsRef.current.set(d.key, d)
  const [vitalDrafts, setVitalDrafts] = useState<VitalDraft[]>([])
  const [outingDrafts, setOutingDrafts] = useState<OutingDraft[]>([])

  const [status, setStatus] = useState<Record<string, RowStatus>>({})
  /**
   * この日の表示の間に一度でも画面に出た付帯ブロック（保存済みの行があった・まとめた1行の〔＋行〕で開いた・2026-10-31）。
   * 出たブロックは畳み直さない（foldedSides）＝入力中に隠れない。この日の枠の中だけの表示の状態
   * （端末には残さない＝日・業務データに紐づくため原則11の対象外）
   */
  const [shownSides, setShownSides] = useState<ReadonlySet<SideKind>>(() => new Set())
  /**
   * 読み込みで基準値の待ちを打ち切った後に、違う基準値が届いた（発熱者は前の基準で選んだまま）。自動では読み直さず、
   * 日の見出しに〔最新に更新〕で選び直す旨を出す（自動の読み直しは失敗の繰り返し・入力中の行のずれを起こすため＝反証レビュー6巡目 中1・軽2）
   */
  const [thresholdsLate, setThresholdsLate] = useState(false)
  /**
   * 競合したバイタル（行の id → 行のキー・競合した時に見ていた行・あなたの入力）。
   * この画面のセルはサーバーの値を描くので、入力はここに控え、くらべて選ぶ画面で見せる
   */
  const [vitalConflicts, setVitalConflicts] = useState<Record<number, HeldVital>>({})
  const vitalConflictsRef = useRef(vitalConflicts)
  /**
   * 保存に成功した行（id → 行）。順番待ちの次の仕事が、再描画を待たずに最新の rev で計算し直すため
   * （画面の一覧は再描画の後でしか変わらないので、続けて送ると古い rev で競合になっていた＝再審 B）。
   * 読み込みの結果がこれより古い rev の時は、こちらを残す（指摘 L2）
   */
  const savedVitalRef = useRef(new Map<number, Vital>())
  /** 控えを ref と state の両方へ同時に書く（保存処理は再描画を待たずに ref を読む） */
  const writeHeld = useCallback((next: Record<number, HeldVital>) => {
    vitalConflictsRef.current = next
    setVitalConflicts(next)
  }, [])
  /** くらべて選ぶ画面で開いているバイタルの id（null＝閉じている） */
  const [compareVitalId, setCompareVitalId] = useState<number | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  /**
   * この端末で〔ロック解除〕した欄（2026-10-15 仕様 §2。事務所・管理者のログインだけ）。画面の上の切替で、
   * 保存しない（再読み込み・日の枠の差し替えで戻る）。サーバーの判定は役割で決まる（office・admin は止めない）
   */
  const [unlocked, setUnlocked] = useState<ReadonlySet<NoteSection>>(() => new Set())
  const unlockedRef = useRef(unlocked)
  unlockedRef.current = unlocked
  /** いまその欄がロック中か（保存の直前に今の時刻で見る＝表示の更新を待たない。解除した欄は false） */
  const isLockedNow = useCallback(
    (shift: Shift, after16: boolean): boolean =>
      lockState(day, shift, after16).locked && !unlockedRef.current.has(noteSectionOf({ shift, after16 })),
    [day],
  )
  const toggleUnlock = useCallback((sec: NoteSection) => {
    setUnlocked((cur) => {
      const next = new Set(cur)
      if (next.has(sec)) next.delete(sec)
      else next.add(sec)
      return next
    })
  }, [])
  const [residentPick, setResidentPick] = useState<PickTarget | null>(null)
  const [staffPick, setStaffPick] = useState<PickTarget | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)

  const aliveRef = useRef(true)
  const seqRef = useRef(0)
  /**
   * この枠が受け持つ日。登録の応答が返るまでに枠が別の日へ差し替わっていないかを確かめる
   * （応答を無条件に今の state へ足すと、別の日の記録がこの枠に現れる）。
   */
  const dayRef = useRef(day)
  /** 登録の応答待ちの行。二重に登録しないための鍵（同じ行から2回 insert しない） */
  const savingRef = useRef(new Set<string>())
  /**
   * 応答待ちの行が増減した合図。ref の出入りだけでは再描画も端末の控えの置き直しも起きないので、
   * 控え（cl_dailyDraft）から応答待ちの行を外す・戻すためにこの数を進める。
   */
  /**
   * 出勤者の最新の一覧。保存は応答が返ってから画面へ反映するので、
   * 連続操作（✕を続けて押す等）の2件目は state ではなくこの ref を基準に組み直す
   * （render 時の値を prev にすると、1件目の結果を知らないまま送って取り消しが巻き戻る）。
   */
  const attendanceRef = useRef<Attendance[]>([])
  /** 出勤者の保存を日付ごとに直列化する（MealsSheetPage の chainRef と同型） */
  const attendanceChainRef = useRef(new Map<string, Promise<void>>())
  /**
   * 発熱者の最新の一覧。保存直後に「保存済み行が使うキー」を組み立てるため、
   * setObservations の反映を待たずに「同じ人の何件目か」を数える。
   */
  const observationsRef = useRef<Vital[]>([])
  /** 他症状者の最新の一覧（止まったバイタルの保存し直しで、画面に出ている最新の行を引くため） */
  const symptomsRef = useRef<Vital[]>([])
  /**
   * 端末に残した書きかけの控え（LS.dailyDraft）を戻した日。
   * 戻す前に控えを消さないための鍵でもある＝取得が終わる前は端末の控えに触らない。
   */
  const restoredDayRef = useRef<string | null>(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    dayRef.current = day
  }, [day])

  // 保存処理から読む最新値（setState の反映を待たずに使う）
  useEffect(() => {
    observationsRef.current = observations
    symptomsRef.current = symptoms
  }, [observations, symptoms])

  // 同じ画面の他の日の枠（または自分）で登録・帰着・削除した外出・外泊を、この日の一覧へ当てる（F65。期間で各日に出る
  // 行なので、自分の日だけ直すと他の日の外泊者の人数・帰着が古いまま残り、古い版から直すと偽の競合になっていた）
  useEffect(
    () =>
      outingBus.subscribe((change) => {
        savedSeqRef.current += 1
        setOutings((cur) => applyOutingChange(cur, change, day))
      }),
    [outingBus, day],
  )
  // この日の枠に出している外出・外泊の id を親へ伝える（他の端末がその行を直した時に、日付に関係なく案内する・F16）
  useEffect(() => {
    onOutingIds(
      day,
      outings.map((o) => o.id),
    )
  }, [day, outings, onOutingIds])
  useEffect(() => () => onOutingIds(day, null), [day, onOutingIds])

  /**
   * 出勤者の一覧を差し替える。**ref と state を必ず同時に**書く
   * （直列化した次の保存は再描画を待たずに走るので、ref を後追いで同期すると古い値を基準にしてしまう）。
   */
  const applyAttendance = useCallback((rows: Attendance[]) => {
    attendanceRef.current = rows
    setAttendance(rows)
  }, [])

  /** 登録の応答を今の画面へ足してよいか（日付を送っていたら足さない＝取り違えを作らない） */
  const stillOnDay = useCallback((dayAtStart: string): boolean => dayRef.current === dayAtStart, [])

  const nextKey = useCallback((prefix: string) => {
    seqRef.current += 1
    return `${prefix}${seqRef.current}`
  }, [])

  const setRowStatus = useCallback((key: string, s: RowStatus | null) => {
    setStatus((prev) => {
      if (s === null) {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      return { ...prev, [key]: s }
    })
  }, [])

  /**
   * 端末に残した書きかけの控えを戻す（この日について1度だけ）。
   * 下書きが1つも無い時だけ入れる＝「最新に更新」で取り直した時に、
   * いま打っている行を控えで上書きしない。戻した行は送信待ちではない（locked=false）。
   */
  const restoreDrafts = useCallback(() => {
    if (restoredDayRef.current === day) return
    restoredDayRef.current = day
    const saved = readDailyDraft(day)
    if (saved === null) return
    // キーはこの画面で採り直す（控えのキーは、この後に採るキーと衝突しうる）
    const notes = saved.notes.map((d) => ({ ...d, key: nextKey('nd') }))
    const vitals = saved.vitals.map((d) => ({ ...d, key: nextKey('vd') }))
    const outings = saved.outings.map((d) => ({ ...d, key: nextKey('od') }))
    setNoteDrafts((prev) => (prev.length === 0 ? notes : prev))
    setVitalDrafts((prev) => (prev.length === 0 ? vitals : prev))
    setOutingDrafts((prev) => (prev.length === 0 ? outings : prev))
    // 1日以上前の書きかけは、その行に「〇日前の書きかけ」と出す（黙って消さない・L1。不要なら行を削除して破棄する）
    const now = Date.now()
    for (const d of [...notes, ...vitals, ...outings]) {
      const label = d.did === undefined ? null : draftAgeLabel(saved.ages.get(d.did) ?? 0, now)
      if (label !== null) {
        setRowStatus(d.key, { tone: 'warn', text: `▲ ${label}です（まだ保存されていません）。不要なら行を削除すると破棄します` })
      }
    }
  }, [day, nextKey, setRowStatus])

  // ── 読み込み ───────────────────────────────────────────────

  // 読み直しの間も今の中身を出したままにするか（2026-11-20 代表者の指示「確認欄でチェックを入れた後に別の場所にスクロールする」への直し）。
  // 確認欄で自分以外の名前を押すと記録する職員が切り替わり、取り置きを捨てて表示中の日をすべて読み直す（loadDay が変わる）。
  // その間「読み込んでいます」に差し替えていたので、日の高さが縮んで画面が別の場所へずれていた。
  // 同じ日・〔最新に更新〕でも読み直しでもない（記録者が替わった・ほかの端末の更新で取り置きを捨てた）時は、読み終えるまで今の中身を出しておく
  const phaseRef = useRef<Phase>('loading')
  phaseRef.current = phase
  const loadKeyRef = useRef<string | null>(null)
  /**
   * 申し送り・外出をこの画面で書き換えた回数（足す・直す・消す・ほかの日の枠からの外泊の知らせ・出勤者の欄）。中身を出したまま読み直す間に
   * 書き換えたら、その読み込みの結果で上書きせずに読み直す（反証 low: 直した本文が戻る・消した行がまた出る）
   */
  const savedSeqRef = useRef(0)
  /** 次の読み直しも今の中身を出したまま行う（上の保存と行き違った時の読み直し） */
  const keepNextRef = useRef(false)
  useEffect(() => {
    let alive = true
    const loadKey = `${day}|${reload}|${reloadToken}`
    const keep = phaseRef.current === 'ready' && (loadKeyRef.current === loadKey || keepNextRef.current)
    keepNextRef.current = false
    loadKeyRef.current = loadKey
    if (!keep) setPhase('loading')
    const seq0 = savedSeqRef.current
    void (async () => {
      try {
        // 1日ぶんだけを取りに行く（10日表示でも全件ロードしない）。
        // 取得済みの日は親のキャッシュから即返る＝区切りを行き来しても取り直さない。
        // 基準値も待つ（発熱者に載せるデイの測定を、いまの基準で選ぶため。読めない時は今の基準のまま・起動中は控えから即返る）。
        // 待つのは上限まで（基準値の取得が詰まっても日報の表示を止めない＝反証レビュー4巡目 F5）
        let thresholdsDone = false
        // 段階2d-2: 個人の閾値も同じ上限まで待つ（発熱の判定がその方の基準になるため）。親の部品で取り直す＝欄の印と同じ行を使い、
        // 読めない時は前に読めた行で選ぶ（どちらも無い時は施設の基準で選び、親が「読めませんでした」を出す＝反証 中1）
        let loadedLimits: readonly ResidentVitalLimit[] | null = null
        const limitsP = refreshLimits().then((rows) => {
          loadedLimits = rows
        })
        const thresholds = Promise.all([loadVitalThresholds(), limitsP]).then(() => {
          thresholdsDone = true
        })
        let waitTimer: ReturnType<typeof setTimeout> | null = null
        const [report] = await Promise.all([
          loadDay(day),
          Promise.race([thresholds, new Promise<void>((r) => (waitTimer = setTimeout(r, THRESHOLD_WAIT_MS)))]),
        ])
        if (waitTimer !== null) clearTimeout(waitTimer)
        if (!alive || !aliveRef.current) return
        if (keep && savedSeqRef.current !== seq0) {
          // 読み直しの間に保存した行がこの結果に入っていないかもしれない＝今の中身のまま、もう一度読み直す
          keepNextRef.current = true
          setReload((n) => n + 1)
          return
        }
        setThresholdsLate(false)

        const safeNotes = Array.isArray(report?.notes) ? report.notes.filter((n) => n != null) : []
        setNotes(
          safeNotes
            .slice()
            // 夜勤明けに前日の夜勤の欄へ書いた申し送り（「翌」）は、その日の夜の記録の後ろ（F34）
            .sort(
              (a, b) =>
                (timeSortKey(a.occurred_at, noteIsNextMorning(a)) ?? '').localeCompare(
                  timeSortKey(b.occurred_at, noteIsNextMorning(b)) ?? '',
                ) || a.id - b.id,
            ),
        )
        // 申し送りの送信待ちを引き直す（読み直した行に、送信待ちの本文を重ねて出す＝M2）
        pendingNotesRef.current = pendingNoteRows()
        setPendingNotes(pendingNotesRef.current)
        // 保存・くらべて選ぶの直後に、それより前の取り置き（古い rev）で描き直さない（指摘 L2・全画面共通の防御）
        const newer = (v: Vital): Vital => {
          const saved = savedVitalRef.current.get(v.id)
          return saved && isOlderRow(saved, v) ? saved : v
        }
        // 送信待ちの値を db.ts（pendingRow）から読んで行に重ねる（〔最新に更新〕・再マウントの後も送信待ちの値を出し、
        // その欄を直す時の基準にする）。止まっている行（競合・拒否）は重ねず、下の裁きで控えに取り込む
        const queuedIds = new Set<number>()
        const withPending = (v: Vital): Vital => {
          const p = pendingRow('vitals', vitalTargetOf(v.id))
          if (p === null || p.state !== 'pending') return v
          queuedIds.add(v.id)
          const pick: Record<string, unknown> = {}
          for (const f of HELD_ADOPT_FIELDS) if (f in p.values) pick[f] = p.values[f]
          return Object.keys(pick).length > 0 ? ({ ...v, ...pick } as Vital) : v
        }
        // デイの測定（dc: の行）は、その日に1回でも発熱（37.5℃以上）のあった方だけ全部載せる（2026-10-22 代表者の決定）。
        // 日報で直している最中の行（止まった控え・送信待ち）は隠さない（反証レビュー4巡目 F1・F9）
        const obsAll = Array.isArray(report?.observations) ? report.observations.filter((v) => v != null).map(newer).map(withPending) : []
        const editing = new Set<number>()
        for (const v of obsAll) if (vitalConflictsRef.current[v.id] !== undefined || pendingRow('vitals', vitalTargetOf(v.id)) !== null) editing.add(v.id)
        const usedThresholds = JSON.stringify(vitalThresholds())
        const pickFever = (rows: readonly ResidentVitalLimit[] | null) => {
          const look = thresholdsLookup(rows, vitalThresholds())
          return dailyFeverObservations(obsAll, report?.daycareVitalIds, editing, (rid) => look(rid, day))
        }
        const obs = pickFever(loadedLimits)
        // 上限が先に来た時は、届いた後で、施設の基準値が選ぶのに使った基準と違うか、個人の閾値で選び方が変わる時だけ一言を出す
        // （読み直さない・失敗では何もしない。個人の閾値は選んだ行が変わらなければ黙る＝反証 軽7）
        const pickedIds = obs.map((v) => v.id).join(',')
        if (!thresholdsDone) {
          void thresholds.then(() => {
            if (alive && aliveRef.current && (JSON.stringify(vitalThresholds()) !== usedThresholds || pickFever(loadedLimits).map((v) => v.id).join(',') !== pickedIds)) setThresholdsLate(true)
          })
        }
        const sym = Array.isArray(report?.symptoms)
          ? report.symptoms.filter((v) => v != null).map(newer).map(withPending)
          : []
        setObservations(obs)
        setSymptoms(sym)
        // 控え（止まっている行）の行キーを今の並びで付け直す。デイの測定の出し入れで、同じ方の日報の行の位置が変わり、
        // 古いキーのままだと〔くらべて選ぶ〕と一言が出なくなるため（反証レビュー5巡目 中1）。一言も新しいキーへ移す
        const { next: heldNext, moves: keyMoves, stay: keyStay } = rekeyHeld(vitalConflictsRef.current, (id) => {
          const v = obs.find((x) => x.id === id) ?? sym.find((x) => x.id === id)
          return v === undefined ? null : vitalRowKey(v, obs)
        })
        if (heldNext !== null) writeHeld(heldNext)
        // 送信待ちの行に「送信待ち」の印（一言）を付け、送信が済んだ行からは外す。
        // 競合・失敗など、ほかの一言が出ている行はそちらを優先する
        const queuedKeys = new Set<string>()
        for (const v of [...obs, ...sym]) if (queuedIds.has(v.id)) queuedKeys.add(vitalRowKey(v, obs))
        setStatus((prev0) => {
          const prev = moveRowStatuses(prev0, keyMoves, keyStay)
          const next = { ...prev }
          for (const [k, st] of Object.entries(prev)) if (st?.text === MSG_QUEUED && !queuedKeys.has(k)) delete next[k]
          // 「最新に更新を押して」の一言は、読み直した（押した）ので外す（押した後も残って同じ案内を出し続けない・F15/F65）
          for (const [k, st] of Object.entries(prev)) if (st?.text === `▲ ${ERR_CONFLICT}`) delete next[k]
          for (const k of queuedKeys) if (next[k] === undefined) next[k] = { tone: 'warn', text: MSG_QUEUED }
          return next
        })
        setOutings(Array.isArray(report?.outings) ? report.outings.filter((o) => o != null) : [])
        setImportDay(report?.importDay ?? null)
        applyAttendance(
          Array.isArray(report?.attendance) ? report.attendance.filter((a) => a != null) : [],
        )
        // 端末に残した書きかけの控えを戻す（この日を初めて読めた時だけ）。
        // setPhase('ready') と同じ更新にまとめる＝空行の補充より先に下書きが入り、
        // 復元した行のぶんまで空行が増えない（補充は「保存済み＋下書き」の数で決まる）
        restoreDrafts()
        // 送信待ちの登録（再読み込み前に登録した分・他のタブの分）を、この日の行として出す（第3巡）
        syncRegistrationRef.current?.()
        setPhase('ready')
      } catch {
        if (!alive || !aliveRef.current) return
        // 失敗しても入力中の下書きは消さない（安全側フォールバック）。
        // **この日の枠だけ**がエラー表示になり、他の日は読めたまま残る（部分表示）
        setPhase('error')
      } finally {
        // 成否にかかわらず高さが確定したことを親へ伝える（選択日の位置合わせのため）
        if (alive && aliveRef.current) onLoaded(day)
      }
    })()
    return () => {
      alive = false
    }
  }, [day, reload, reloadToken, loadDay, applyAttendance, onLoaded, restoreDrafts, writeHeld, refreshLimits])

  // 名前を引く表は在籍を問わない一覧から作る（F48。退職者が書いた過去の申し送り・退居された方の過去日の記録が
  // 「職員ID n」「利用者ID n」になっていた）。選ぶ候補（ピッカー）と行の並び（residentOrder）は在籍者のまま
  const residentById = useMemo(() => {
    const m = new Map<number, Resident>()
    for (const r of nameResidents) m.set(r.id, r)
    return m
  }, [nameResidents])

  const staffById = useMemo(() => {
    const m = new Map<number, Staff>()
    for (const s of nameStaff) m.set(s.id, s)
    return m
  }, [nameStaff])

  const residentOrder = useMemo(() => {
    const m = new Map<number, number>()
    residents.forEach((r, i) => m.set(r.id, i))
    return m
  }, [residents])

  // ── 書き込みの共通処理 ─────────────────────────────────────

  /**
   * 自分の書き込みの印。親へ渡して、この日の取り置き（キャッシュ）を捨てる＝区切りを戻った時に編集前の内容を見せない。
   * ※変更通知（他の端末で更新）を出さないのは、この印ではなく db.ts の isSelfWrite（行と版で見分ける）の役目
   *   （時刻の抑制窓は 2026-09-05 に廃止。申し送りの取り消しの印も db.ts が付ける・F11）
   */
  const markSelfWrite = useCallback(() => {
    onWrite(day)
  }, [day, onWrite])

  /** 保存が通った時に、その行に残っている失敗・競合の一言を消す（成功の一言は出さない＝指示10） */
  const saveOk = useCallback(
    (key: string) => {
      setRowStatus(key, null)
    },
    [setRowStatus],
  )

  /** 編集の可否。封鎖中・読み込み中は書かせない（理由は行に出す） */
  const guard = useCallback(
    (key: string): boolean => {
      if (!enabled) {
        setRowStatus(key, { tone: 'warn', text: `▲ ${blockedReason}` })
        return false
      }
      return true
    },
    [blockedReason, enabled, setRowStatus],
  )

  /**
   * 保存済みの申し送りの編集の可否（封鎖中は書かせない）。サーバー側の更新待ち（0017 が無い）の間も入力は捨てず、
   * 送信待ちに積んで保存する（修正依頼2。関数が入り次第 db.ts が送る）
   */
  const guardNote = guard

  /**
   * 申し送りの送信待ちを引き直す。送れた（送信待ちから消えた）この日の行は、サーバーから読み直して画面を最新にする
   * （H2。送った後も古い値のまま次の編集の基準にしない）
   */
  /** 送信待ちの登録の行のそろえ直し（下で定義。毎回の描画の最新を呼ぶ） */
  const syncRegistrationRef = useRef<(() => void) | null>(null)
  const refreshPendingNotes = useCallback(() => {
    syncRegistrationRef.current?.()
    const next = pendingNoteRows()
    const prev = pendingNotesRef.current
    if (pendingSig(next) === pendingSig(prev)) return // 変わっていない（件数の通知は頻繁に来る）
    const cleared = [...prev.keys()].filter((id) => !next.has(id) && notesRef.current.some((n) => n.id === id))
    pendingNotesRef.current = next
    setPendingNotes(next)
    if (cleared.length === 0) return
    void fetchNoteRows(cleared)
      .then((rows) => {
        if (!aliveRef.current) return
        const got = new Map(rows.map((r) => [r.id, r]))
        savedSeqRef.current += 1
        setNotes((cur) =>
          cur
            // 読み直して見つからない＝取り消された（自分の削除が届いた・他の端末が消した）
            .filter((n) => !cleared.includes(n.id) || got.has(n.id))
            .map((n) => got.get(n.id) ?? n),
        )
      })
      .catch(() => {
        // 読み直せなかった。次の〔最新に更新〕で直る（送れた値はサーバーにある）
      })
  }, [])

  useEffect(() => queueSubscribe(() => refreshPendingNotes()), [refreshPendingNotes])

  /**
   * 送信待ちの登録の行（書きかけの行・locked・ck）を送信待ちの実際にそろえる（2026-09-29 第3巡）。
   * ・この日の送信待ちの登録（cl_sendQueue の insert。他のタブ・前の起動の分も）を行として出す（再読み込み後も出る）
   * ・登録が送れた（送信待ちから消えた）行は外して、この日を読み直す（登録できた行と、登録後の変更の重ね表示へ切り替える）
   * ・登録後の変更（notes#ck:<ck>）を行に重ねる
   */
  const syncRegistrationRows = (): void => {
    const unsent = listUnsentNotes()
    const inserts = new Map<string, QueuedNoteInsert>()
    for (const u of unsent) if (u.kind === 'insert') inserts.set(u.op.qid, u.op)
    const ckRows = pendingNoteCkRows()
    let landed = false
    setNoteDrafts((prev) => {
      let changed = false
      const out: NoteDraft[] = []
      for (const d of prev) {
        if (d.locked && d.ck !== undefined && !inserts.has(d.ck)) {
          changed = true
          landed = true
          continue
        }
        const ckv = d.locked && d.ck !== undefined ? ckRows.get(d.ck)?.values : undefined
        let next = ckv !== undefined ? overlayDraft(d, ckv) : d
        // 登録の送信待ちの状態を写す（行の一言を再読み込みの後も出す・F1）
        const st = d.locked && d.ck !== undefined ? inserts.get(d.ck)?.state : undefined
        if (st !== undefined && (next.regState ?? 'pending') !== st) next = { ...next, regState: st }
        // ロックで止められた登録か（行の一言を「ロック中のため…」にする・2026-10-15）
        const lk = d.locked && d.ck !== undefined ? inserts.get(d.ck)?.locked === true : false
        if (lk !== (next.regLocked === true)) next = { ...next, regLocked: lk }
        if (next !== d) changed = true
        out.push(next)
      }
      for (const op of inserts.values()) {
        if (op.note_on !== day || out.some((d) => d.ck === op.qid) || op.shift === null) continue
        changed = true
        out.push({
          key: nextKey('nd'),
          shift: op.shift,
          after16: op.after16,
          residentId: op.resident_id,
          targetPicked: true,
          body: op.body,
          reporterId: op.reporter_id,
          reporterName: op.reporter_name,
          color: op.color,
          locked: true,
          ck: op.qid,
          regState: op.state,
          regLocked: op.locked,
          did: newDraftId(),
        })
      }
      return changed ? out : prev
    })
    if (landed) setReload((n) => n + 1)
  }
  syncRegistrationRef.current = syncRegistrationRows

  /** バイタルの編集の可否。封鎖中に加え、サーバー側の更新待ち（0011 が無い）の間も書かせない（理由は行に出す） */
  const guardVital = useCallback(
    (key: string): boolean => {
      if (!guard(key)) return false
      if (cellsMissing) {
        setRowStatus(key, { tone: 'warn', text: `▲ ${CELLS_PENDING_REASON}` })
        return false
      }
      return true
    },
    [cellsMissing, guard, setRowStatus],
  )

  const askConfirm = useCallback((s: ConfirmState) => setConfirm(s), [])

  // ── 未保存の下書き（親が日付・表示単位の切替前に確認する）─────

  // 書きかけの申し送りがあるか（日付を切り替える時の確認の文言を出し分ける）
  const hasNoteDraftContent = useMemo(
    () => noteDrafts.some((d) => d.body.trim() !== '' || d.targetPicked),
    [noteDrafts],
  )
  // 申し送り以外（バイタル・外出）の書きかけがあるか
  const hasOtherDraftContent = useMemo(() => {
    const vitalDirty = vitalDrafts.some(
      (d) =>
        d.residentId !== null ||
        d.symptom.trim() !== '' ||
        d.sets.some((s) => s.at || s.temp || s.spo2 || s.bp || s.pulse),
    )
    const outingDirty = outingDrafts.some(
      (d) =>
        d.residentId !== null ||
        d.place.trim() !== '' ||
        d.startAt !== '' ||
        d.endText !== '' ||
        d.companion.trim() !== '',
    )
    return vitalDirty || outingDirty
  }, [vitalDrafts, outingDrafts])

  // 書きかけの有無を親へ伝える。枠から外れる時（別の区切りへ移る・表示単位を切り替える）は
  // 親が確認ダイアログを出す。外れた時に「書きかけ無し」へ戻す（後片付け）
  // 競合・未保存で止まっているバイタルの入力も「書きかけ」として数える（端末には残らないので、
  // 日付・表示単位を切り替える前の確認＝askLeave の対象にする。端末の控え（cl_dailyDraft）の
  // 置き直しは従来どおり書きかけの有無だけで決める）
  const hasHeldVitals = Object.keys(vitalConflicts).length > 0
  useEffect(() => {
    // 申し送りの書きかけだけ＝'notes'（端末の控えに残る）。それ以外の入力がある・止まっているバイタルがある＝'input'
    const otherDirty = hasHeldVitals || hasOtherDraftContent
    onDirty(day, otherDirty ? 'input' : hasNoteDraftContent ? 'notes' : false)
  }, [day, hasNoteDraftContent, hasOtherDraftContent, hasHeldVitals, onDirty])

  /**
   * いまこの日で書いている対象を親へ伝える（Presence の中身）。打っている文字そのものは伝えない（居場所だけ）。
   * 2026-10-10（F21・本人回答「操作している時だけ」）: 数えるのは、この起動中にこの画面で手を入れた（対象・記入者・色を
   * 選んだ・本文を打った）書きかけの行で、最後に手を入れてから PRESENCE_IDLE_MS（3分）以内のものだけ。控えから戻した
   * だけの行（前の職員の書きかけ）と、送信待ち・止まった登録の行（locked）は数えない。手を入れた時刻はメモリだけに持ち、
   * 書きかけの控え（cl_dailyDraft）には書かない。名前は配る端末のいまの記録者（手を入れた人）で出る
   */
  const touchedRef = useRef(new Map<string, number>())
  /** 最後に手を入れた行（同じ行を打ち続けている間は描き直さない＝打鍵のたびに Presence を更新しない） */
  const lastTouchedRef = useRef<string | null>(null)
  const [composeTick, setComposeTick] = useState(0)
  const touchNoteRow = useCallback((key: string) => {
    const now = Date.now()
    const prev = touchedRef.current.get(key)
    touchedRef.current.set(key, now)
    if (lastTouchedRef.current === key && prev !== undefined && now - prev < PRESENCE_IDLE_MS) return
    lastTouchedRef.current = key
    setComposeTick((n) => n + 1)
  }, [])
  const liveNote = useMemo(
    () => liveComposing(noteDrafts, touchedRef.current, Date.now()),
    // touchedRef は ref。手を入れた変化と3分の経過は composeTick で受ける
    [noteDrafts, composeTick],
  )
  // 最後に手を入れてから3分たったら見直す（操作が無いまま「書いています」を配り続けない）
  useEffect(() => {
    if (liveNote === null) return
    const latest = Math.max(liveNote.at, touchedRef.current.get(lastTouchedRef.current ?? '') ?? 0)
    const wait = Math.max(0, latest + PRESENCE_IDLE_MS - Date.now()) + 50
    const timer = window.setTimeout(() => setComposeTick((n) => n + 1), wait)
    return () => window.clearTimeout(timer)
  }, [liveNote])
  const liveResidentId = liveNote?.residentId ?? null
  const liveAt = liveNote?.at ?? null
  useEffect(() => {
    onComposing(day, liveAt === null ? null : { residentId: liveResidentId, at: liveAt })
  }, [day, liveAt, liveResidentId, onComposing])

  /**
   * 書きかけの行を端末へ一時保存する（2026-09-02 追加）。
   * ・書きかけがある間は、行が変わるたびに控えを置き直す（再読み込みで消えない）
   * ・書きかけが無くなったら控えを消す（保存し終えた内容を端末に残さない）
   * ・**復元を済ませるまでは端末の控えに触らない**（restoredDayRef）。
   *   触ると、取得が終わる前の「下書きが空」の状態で控えを消してしまい、復元できなくなる
   */
  useEffect(() => {
    if (restoredDayRef.current !== day) return
    // 書きかけが無くなった時も、消すのは自分のタブの分だけ（他のタブの書きかけは残す・2026-09-29 M3）
    writeDailyDraft(day, noteDrafts, vitalDrafts, outingDrafts)
  }, [day, noteDrafts, vitalDrafts, outingDrafts])

  useEffect(
    () => () => {
      onDirty(day, false)
      onComposing(day, null)
    },
    [day, onDirty, onComposing],
  )

  // ── 出勤者 ─────────────────────────────────────────────────

  /**
   * 保存する一覧を「実行する時点の一覧（prev）」から組み立てる関数。
   * null を返すと何も送らない（すでに同じ状態＝送る必要が無い時）。
   */
  type AttendancePlan = { rows: Attendance[]; undoLabel: string | null } | null

  /** 直列化した保存の呼び出し口（Undo から呼ぶために ref で持つ。定義の循環を避ける） */
  const enqueueAttendanceRef = useRef<(dayIso: string, build: (prev: Attendance[]) => AttendancePlan) => void>(
    () => undefined,
  )

  const persistAttendance = useCallback(
    async (dayIso: string, rows: Attendance[], prev: Attendance[], undoLabel: string | null, since: number) => {
      setRowStatus('attendance', null)
      const next = rows.map((a, i) => ({ ...a, sort: i }))
      try {
        // 抑制の印は「送る前」に付ける（saveAttendance は内部で読み直し→追加→更新→非表示を
        // 順に実行するので、応答を待ってから付けると自分の書き込み由来の変更通知に反応して
        // 「他の端末で記録が更新されました」と誤って案内してしまう）
        markSelfWrite()
        const res = await saveAttendance(
          dayIso,
          next.map((a) => ({ staff_id: a.staff_id, role: a.role, sort: a.sort })),
          // 取り消してよいのは「この端末が画面に持っていた人」だけ。
          // 読み込み後に他端末が足した出勤者は、この端末からは見えていないので触らせない。
          // roles＝画面が見ていた役割（F70）。この端末が変えていない役割は、他の端末が変えていれば書き戻さない
          {
            baseline: prev.map((a) => a.staff_id),
            roles: Object.fromEntries(prev.map((a) => [a.staff_id, a.role])) as Record<number, 'manager' | 'staff'>,
          },
        )
        // 応答を待つ間に日付を送られていたら、別の日の一覧を今の画面へ入れない
        if (!aliveRef.current || dayRef.current !== dayIso) return
        // 送信待ちに退避した時も画面は操作したとおりにする（巻き戻すと「選んだのに消えた」になる）。
        // 電波が戻れば同じ内容が自動で送られる＝この行に未送信の一言を残しておく
        savedSeqRef.current += 1
        applyAttendance(next)
        if (res === 'queued') setRowStatus('attendance', { tone: 'warn', text: queuedMsg() })
        if (undoLabel !== null) {
          show(undoLabel, () => {
            // 戻す操作も同じ列に並べる（戻した内容が、後から届いた保存で上書きされないように）。
            // baseline は戻す時点の一覧から組み直す＝直列化後の実際の前状態になる。
            // 送る一覧は「外す前の一覧」ではなく、戻す時点の一覧にこの操作の分だけを戻したもの（2026-11-19 反証 medium1:
            // その間に自動入力・ほかの端末が足した人を外さない。外すと取り消し済みになり、二度と自動では入らない）
            enqueueAttendanceRef.current(dayIso, (cur) => ({ rows: undoAttendanceRows(prev, next, cur), undoLabel: null }))
          }, { since })
        }
      } catch (err) {
        // 一部だけサーバーへ載った失敗は巻き戻さない（載った分を「保存されていない」と見せない）。
        // 巻き戻す時は「入力は消えていません」と書かない＝画面の実挙動と文言をそろえる
        const partial = err instanceof DbError && err.partial
        if (!aliveRef.current || dayRef.current !== dayIso) return
        if (!partial) applyAttendance(prev)
        const text = err instanceof DbError ? err.message : ERR_SAVE_ATTENDANCE
        setRowStatus('attendance', { tone: 'danger', text: `▲ ${text}` })
      }
    },
    [applyAttendance, markSelfWrite, setRowStatus, show],
  )

  /**
   * 出勤者の保存を日付ごとに直列化する（MealsSheetPage の enqueue と同型）。
   * 応答を待つ間に積まれた操作は、**前の応答の結果（attendanceRef）を基準に組み直す**。
   * 直列化しないと、例えば [A,B,C] から A の✕→（応答前に）B の✕ と押した時、
   * 2件目が古い一覧を送って A の取り消しが巻き戻る（sort が復活する）。
   */
  const enqueueAttendance = useCallback(
    (dayIso: string, build: (prev: Attendance[]) => AttendancePlan) => {
      // 順番待ち・応答待ちの間に別の操作をしたら、知らせを Command＋Z の対象にしない（lib/undoKey.ts）
      const since = undoActionSeq()
      const chain = attendanceChainRef.current
      const job = async () => {
        if (!aliveRef.current) return
        // 日付を送った後に前の操作が流れてきても、別の日の一覧を書き換えない
        if (dayRef.current !== dayIso) return
        const prev = attendanceRef.current
        const plan = build(prev)
        if (plan === null) return
        await persistAttendance(dayIso, plan.rows, prev, plan.undoLabel, since)
      }
      const prevChain = chain.get(dayIso) ?? Promise.resolve()
      const nextChain = prevChain
        .catch(() => undefined)
        .then(job)
        .catch(() => undefined)
      chain.set(dayIso, nextChain)
    },
    [persistAttendance],
  )

  useEffect(() => {
    enqueueAttendanceRef.current = enqueueAttendance
  }, [enqueueAttendance])

  const addAttendance = useCallback(
    (staffId: number, role: 'manager' | 'staff') => {
      enqueueAttendance(day, (prev) => {
        const replacing =
          role === 'manager' && prev.some((a) => a.role === 'manager' && a.staff_id !== staffId)
        const cleaned = prev.filter(
          (a) => a.staff_id !== staffId && !(role === 'manager' && a.role === 'manager'),
        )
        return {
          rows: [...cleaned, { day, staff_id: staffId, role, sort: cleaned.length }],
          // 施設長の入れ替えは既存の行を取り消す＝破壊的操作なので、
          // 「出勤者から外す」と同じ Undo の導線に乗せる（1タップで戻せないようにしない）
          undoLabel: replacing ? '施設長を入れ替えました' : null,
        }
      })
    },
    [day, enqueueAttendance],
  )

  const removeAttendance = useCallback(
    (staffId: number) => {
      enqueueAttendance(day, (prev) => {
        // すでに外れている（応答待ちの間に2回押した）時は送らない
        if (!prev.some((a) => a.staff_id === staffId)) return null
        return { rows: prev.filter((a) => a.staff_id !== staffId), undoLabel: '出勤者から外しました' }
      })
    },
    [day, enqueueAttendance],
  )

  // 出勤者の欄の自動入力（今日の日報だけ・2026-11-19 代表者の指示。2026-11-07 の決定「勤務表から日報の出勤者の欄への
  // 自動の書き写しはしない」を置き換えた）。勤務表で施設の勤務がある人を、出勤時刻の30分前から足す（lib/attendanceAuto.ts）。
  // 足すだけ（取り消した人を戻さない＝db.ts の autoAddAttendance が既にある行を飛ばす）。1分ごとの見直し（nowMin）と読み込みのたびに見直す。
  // 手で足す・外す保存と同じ列に並べる（応答待ちの間の一覧で並びを決めない）。この画面で一度送れた人は送り直さない（毎分の問い合わせを作らない）
  const autoTriedRef = useRef<{ day: string; ids: Set<number> }>({ day: '', ids: new Set() })
  const autoBusyRef = useRef(false)
  const todayFac = day === today && readChecks.shiftLoadedDay(day) ? (readChecks.fac?.get(today) ?? null) : null
  useEffect(() => {
    if (day !== today || phase !== 'ready' || !enabled || todayFac === null || autoBusyRef.current) return
    // その日の出勤者に送信待ち（圏外で手で足した・外した）がある間は、書き込みも読み直しもしない（反証 low2:
    // サーバーの一覧だけで画面を差し替えると送信待ちの人が一時的に消える）。送れた後の見直し（次の分）でまた試す
    if (hasPendingAttendance(day)) return
    if (autoTriedRef.current.day !== day) autoTriedRef.current = { day, ids: new Set() }
    const tried = autoTriedRef.current.ids
    const first = planAutoAttendance({
      day,
      today,
      nowMin,
      staff,
      duty: todayFac,
      existing: attendanceRef.current,
      managerStaffId,
      skip: tried,
    })
    if (first.length === 0) return
    autoBusyRef.current = true
    const chain = attendanceChainRef.current
    const job = async () => {
      if (!aliveRef.current || dayRef.current !== day) return
      // 列の順番が来た時の一覧で決め直す（前の保存の結果を基準にする）
      if (hasPendingAttendance(day)) return
      const rows = planAutoAttendance({ day, today, nowMin, staff, duty: todayFac, existing: attendanceRef.current, managerStaffId, skip: tried })
      if (rows.length === 0) return
      const landed = await autoAddAttendance(day, rows)
      if (landed === null) return // 封鎖中・通信できない＝黙って次の分でまた試す
      // 送れた人は覚える（入った人も、既に行があって飛ばした人も。送り直さない）
      for (const r of rows) tried.add(r.staff_id)
      if (!aliveRef.current || dayRef.current !== day) return
      markSelfWrite()
      // その日の出勤者を読み直す（日の枠ごとの読み直しは画面が一度消えるので、出勤者の欄だけを取り直す）。
      // 入った行が0件でも読み直す（ほかの端末が先に足した・取り置きの古い一覧から描いた時に、欄が空のまま残らないように。
      // 送れた人は覚えるので、読み直しは1人につき1回まで）
      try {
        const fresh = await fetchAttendanceForDay(day)
        if (aliveRef.current && dayRef.current === day && !hasPendingAttendance(day)) {
          savedSeqRef.current += 1
          applyAttendance(fresh)
        }
      } catch {
        // 読めない時は今の一覧のまま（次の読み込み・〔最新に更新〕で出る）
      }
    }
    const prevChain = chain.get(day) ?? Promise.resolve()
    const nextChain = prevChain
      .catch(() => undefined)
      .then(job)
      .catch(() => undefined)
      .finally(() => {
        autoBusyRef.current = false
      })
    chain.set(day, nextChain)
  }, [day, today, nowMin, phase, enabled, todayFac, staff, managerStaffId, attendance, applyAttendance, markSelfWrite])

  // ほかの端末の出勤者の欄の変更（親が帯の代わりに attendanceTick を増やす・2026-11-20 代表者の指示「帯が何度も出てじゃまになっている」）。
  // 出勤者の欄だけを取り直す（日の枠ごとの読み直しは画面が一度消える）。手で足す・外す保存と同じ列に並べる（応答待ちの一覧と行き違わない）。
  // 送信待ちがある・読み込み中・読めなかった時は、今までどおり帯を出す（黙って古いまま残さない）
  const attendanceTickRef = useRef(attendanceTick)
  useEffect(() => {
    if (attendanceTickRef.current === attendanceTick) return
    attendanceTickRef.current = attendanceTick
    if (phaseRef.current !== 'ready' || hasPendingAttendance(day)) {
      onStale()
      return
    }
    const chain = attendanceChainRef.current
    const job = async () => {
      if (!aliveRef.current || dayRef.current !== day) return
      if (hasPendingAttendance(day)) {
        onStale()
        return
      }
      try {
        const fresh = await fetchAttendanceForDay(day)
        if (!aliveRef.current || dayRef.current !== day) return
        if (hasPendingAttendance(day)) {
          onStale()
          return
        }
        savedSeqRef.current += 1
        applyAttendance(fresh)
      } catch {
        onStale()
      }
    }
    const prevChain = chain.get(day) ?? Promise.resolve()
    chain.set(
      day,
      prevChain
        .catch(() => undefined)
        .then(job)
        .catch(() => undefined),
    )
  }, [attendanceTick, day, onStale, applyAttendance])

  // ── 申し送り ───────────────────────────────────────────────

  const addNoteDraft = useCallback(
    (shift: Shift, after16: boolean) => {
      // 封鎖中は書けない行を増やさない。理由だけを知らせる
      // （封鎖中と「確認できていない」を取り違えた案内をしない＝blockedReason が出し分ける）
      if (!enabled) {
        show(blockedReason)
        return
      }
      const key = nextKey('nd')
      // 記入者は空欄で始める（本人が選ぶまで自分を入れない・2026-09-29 本人裁定）
      setNoteDrafts((prev) => [...prev, emptyNoteDraft(key, shift, after16, null)])
    },
    [blockedReason, enabled, nextKey, show],
  )

  const patchNoteDraft = useCallback(
    (key: string, patch: Partial<NoteDraft>) => {
      // 控え（ref）も同時に直す＝描画を待たずに、次の確定・応答の後の積み直しがこの値を読む（第4巡 R4-1・二重登録の防止）
      noteDraftsRef.current = noteDraftsRef.current.map((d) => (d.key === key ? { ...d, ...patch } : d))
      const seen = seenDraftsRef.current.get(key)
      if (seen !== undefined) seenDraftsRef.current.set(key, { ...seen, ...patch })
      setNoteDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)))
      // 対象・記入者・色を選んだ・本文を確定した＝この行に手を入れた（「書いています」を配る・F21）
      touchNoteRow(key)
    },
    [touchNoteRow],
  )

  const patchNote = useCallback((id: number, patch: Partial<Note>) => {
    savedSeqRef.current += 1
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)))
  }, [])

  /**
   * 下書き行が保存されて id が付いた時、開いたままのピッカーの行き先を新しいキーへ移す。
   * 張り替えないと、選んだ対象・記入者が消えた下書きのキー宛のまま届いて無言で捨てられる
   * （対象・記入者が未設定のまま記録が残ってしまう）。
   */
  const rebindPick = useCallback((fromKey: string, toKey: string) => {
    setResidentPick((cur) =>
      cur !== null && cur.for === 'noteTarget' && cur.key === fromKey ? { ...cur, key: toKey } : cur,
    )
    setStaffPick((cur) =>
      cur !== null && cur.for === 'noteReporter' && cur.key === fromKey
        ? { ...cur, key: toKey }
        : cur,
    )
  }, [])

  /**
   * 保存済みの申し送りの部分更新（送った項目だけ書き、他は温存する）。
   * 2026-09-29（C1・M2）: rev 照合ではなく送信待ち → apply_note_edits（欄ごとの判定）。基準は「編集を始めた時に
   * 見ていた値」（bases で渡せる。省くと画面に出している値＝サーバーの行に送信待ちの値を重ねた値。第4巡 R4-4）。競合した入力は
   * 端末（送信待ちの「競合」）に残り、行の下の〔くらべて選ぶ〕で選ぶ（再読み込み・画面移動でも消えない）
   */
  const updateNoteCell = useCallback(
    async (note: Note, patch: NotePatch, bases?: Partial<Record<keyof NotePatch, unknown>>) => {
      const key = `n${note.id}`
      if (!guardNote(key)) return
      const rawNote = notesRef.current.find((n) => n.id === note.id) ?? note
      // 時間によるロック（2026-10-15 仕様 §2）: ロック中の欄の行は直さない（画面は読み取り専用にしてあるが、編集の途中で
      // 時刻を越えた時の確定・打ちかけがここへ来る）。打った本文は捨てずに行の一言に残す（写して書き直せる）
      // 指示・決定事項の印と保護・事務連絡の印だけの更新はロックの後も送る（サーバーの notes_lock_guard も止めない・0071・0072）
      const decisionOnly = Object.keys(patch).every((k) => k === 'decision' || k === 'decision_keep' || k === 'office_notice')
      if (!decisionOnly && isLockedNow(rawNote.shift, rawNote.after16)) {
        const typed = typeof patch.body === 'string' && patch.body.trim() !== '' ? `（入力した内容：${patch.body.trim()}）` : ''
        setRowStatus(key, { tone: 'danger', text: `▲ ${NOTE_LOCKED_MESSAGE}${typed}` })
        return
      }
      setRowStatus(key, null)
      const raw = rawNote as unknown as Record<string, unknown>
      // 見ていた値＝画面に出していた値（送信待ちの値を重ねた値）。送信待ちがあれば続きの入力として重なり、別のタブの入力と
      // 食い違う時は db.ts が分けて持つ（第3巡）。送信待ちが無い欄はサーバーの値そのもの
      const shown = overlayNote(rawNote, pendingNotesRef.current.get(note.id)?.values) as unknown as Record<string, unknown>
      const edits: CellEditInput<NoteEditField> = {}
      for (const [f, v] of Object.entries(patch)) {
        if (v === undefined) continue
        const b = bases !== undefined && Object.prototype.hasOwnProperty.call(bases, f) ? bases[f as keyof NotePatch] : shown[f]
        edits[f as NoteEditField] = { value: v, base: b ?? null }
      }
      try {
        // 抑制の印は送る前に付ける（応答後だと、自分の書き込み由来の変更通知に反応して
        // 「他の端末で記録が更新されました」と誤って案内してしまう）
        markSelfWrite()
        const res = await saveNoteEdits({ id: note.id }, edits, { meta: noteMetaOf(raw as unknown as Note) })
        refreshPendingNotes()
        if (res === 'queued') {
          // 送信待ちの値は行に重ねて出す（値を巻き戻さない）。印は行の下の帯が出す
          return
        }
        if (res.row !== null) patchNote(note.id, res.row)
        if (res.conflicts.length > 0 || res.held === true) return // 行の下の帯が〔くらべて選ぶ〕を出す
        saveOk(key)
      } catch (err) {
        setRowStatus(key, { tone: 'danger', text: `▲ ${errText(err)}` })
      }
    },
    [guardNote, isLockedNow, markSelfWrite, patchNote, refreshPendingNotes, saveOk, setRowStatus],
  )

  /**
   * 送信待ちの登録（冪等キー ck）の行へ加えた変更を、送信待ち（notes#ck:<ck>）に積む（2026-09-29 第3巡・チーフ裁定）。
   * 登録の op の中身は書き換えない。基準は見ていた値（初めての変更なら登録で送った値）。積めた（端末に残せた）時 true
   */
  const stageIntoRegistration = useCallback(
    async (key: string, ck: string, follow: Record<string, { value: unknown; base: unknown }>): Promise<boolean> => {
      const edits: CellEditInput<NoteEditField> = {}
      for (const [f, e] of Object.entries(follow)) edits[f as NoteEditField] = { value: e.value, base: e.base }
      const draft = noteDraftsRef.current.find((d) => d.key === key)
      const meta: NoteMeta | undefined = draft
        ? { note_on: day, shift: draft.shift, resident_id: draft.residentId, after16: draft.after16 }
        : undefined
      const ok = await stageNoteEdits({ clientKey: ck }, edits, meta ? { meta } : undefined)
      refreshPendingNotes()
      return ok
    },
    [day, refreshPendingNotes],
  )

  /**
   * 送信待ちの登録の行（書きかけの行・locked・ck あり）を直す（本文・対象・記入者・色）。画面の書きかけにも写す（出している値）
   */
  const editRegistrationRow = useCallback(
    (draft: NoteDraft, patch: NotePatch, seen: Partial<Record<keyof NotePatch, unknown>>) => {
      const ck = draft.ck
      if (ck === undefined) return
      // ロック中の欄の送信待ちの登録へは積まない（サーバーに止められる）。打った本文は一言に残す（2026-10-15）
      if (isLockedNow(draft.shift, draft.after16)) {
        const typed = typeof patch.body === 'string' && patch.body.trim() !== '' ? `（入力した内容：${patch.body.trim()}）` : ''
        setRowStatus(draft.key, { tone: 'danger', text: `▲ ${NOTE_LOCKED_MESSAGE}${typed}` })
        return
      }
      const follow: Record<string, { value: unknown; base: unknown }> = {}
      for (const [f, v] of Object.entries(patch)) follow[f] = { value: v, base: (seen as Record<string, unknown>)[f] ?? null }
      void stageIntoRegistration(draft.key, ck, follow).then((ok) => {
        if (!aliveRef.current) return
        const dp: Partial<NoteDraft> = {}
        if (patch.body !== undefined) dp.body = patch.body
        if (patch.resident_id !== undefined) dp.residentId = patch.resident_id
        if (patch.reporter_id !== undefined) dp.reporterId = patch.reporter_id
        if (patch.reporter_name !== undefined) dp.reporterName = patch.reporter_name
        if (patch.color !== undefined) dp.color = patch.color
        if (patch.categories !== undefined) dp.categories = patch.categories
        patchNoteDraft(draft.key, dp)
        setRowStatus(draft.key, { tone: 'warn', text: ok ? MSG_QUEUED : MSG_NOT_PERSISTED })
      })
    },
    [isLockedNow, patchNoteDraft, setRowStatus, stageIntoRegistration],
  )

  /**
   * 行・書きかけが画面に無い時（登録できて置き換わった・日付を送って画面から外れた）に届いた申し送りの本文を捨てない
   * （第5巡・捨てる分岐をゼロにする）。宛先: 登録できた行 → notes#<id>／送信待ちの登録 → notes#ck:<ck>／
   * 保存済みの行 n<id> → notes#<id>／分からない・積めなかった → 書きかけ（画面が開いていれば行に、あわせてその日の控えに）
   */
  const keepNoteBody = useCallback(
    (key: string, text: string, base: string | undefined): void => {
      const value = text.trim()
      if (value === '') return
      const snap = seenDraftsRef.current.get(key)
      const asDraft = (): void => {
        const src = snap ?? emptyNoteDraft(key, 'day', false, null)
        // 送信待ちの登録の行を書きかけとして残す時は、別の行・別の印にする（登録の行と取り違えない）
        const fresh = src.locked
        const draft: NoteDraft = {
          ...src,
          key: fresh ? nextKey('nd') : src.key,
          did: fresh || src.did === undefined ? newDraftId() : src.did,
          body: value,
          locked: false,
          ck: undefined,
          firstSent: undefined,
          regState: undefined,
        }
        if (aliveRef.current) {
          noteDraftsRef.current = [...noteDraftsRef.current.filter((d) => d.key !== draft.key), draft]
          setNoteDrafts((prev) => [...prev.filter((d) => d.key !== draft.key), draft])
        }
        // 画面の状態を通さずに、その日の控えへも残す（画面が閉じる途中でも残る）
        keepNoteDraftRow(day, draft)
      }
      const stage = (target: NoteTarget, b: unknown, meta: NoteMeta | undefined): void => {
        if (typeof b === 'string' && b.trim() === value) return // 直していない
        void stageNoteEdits(target, { body: { value, base: b ?? null } }, meta ? { meta } : undefined)
          .then((ok) => {
            refreshPendingNotes()
            if (!ok) asDraft() // 端末に残せなかった: 書きかけとして残す
          })
          .catch(() => asDraft())
      }
      const saved = savedFromDraftRef.current.get(key)
      if (saved !== undefined) {
        stage({ id: saved.id }, base ?? saved.body, saved.meta)
        return
      }
      if (snap !== undefined && snap.locked && snap.ck !== undefined) {
        const meta: NoteMeta = { note_on: day, shift: snap.shift, resident_id: snap.residentId, after16: snap.after16 }
        stage({ clientKey: snap.ck }, (base ?? snap.body).trim(), meta)
        return
      }
      const m = /^n(\d+)$/.exec(key)
      if (m !== null) {
        stage({ id: Number(m[1]) }, base, undefined)
        return
      }
      asDraft()
    },
    [actorId, day, nextKey, refreshPendingNotes],
  )

  /**
   * 確定しないまま編集が終わった本文（行が置き換わった・画面から外れた）を捨てない（修正依頼7。SheetCell の onAbandon）。
   * 登録できた行 → notes#<id>／送信待ちの登録の行 → notes#ck:<ck>／まだ送っていない書きかけ → 書きかけ
   */
  const abandonNoteBody = useCallback(
    (key: string, value: string, base: string) => {
      const text = value.trim()
      if (text === '') return
      const saved = savedFromDraftRef.current.get(key)
      if (saved !== undefined) {
        // 登録できて行が置き換わった: 登録できた行への変更として送る（基準は登録した本文）
        const note = notesRef.current.find((n) => n.id === saved.id)
        if (note) {
          if (shouldSendBody(value, note.body, pendingNotesRef.current.get(note.id)?.values)) {
            void updateNoteCell(note, { body: text }, { body: note.body })
          }
          return
        }
        keepNoteBody(key, text, saved.body) // 行が画面に無い: 登録できた行（notes#<id>）へ積む（第5巡）
        return
      }
      const draft = noteDraftsRef.current.find((d) => d.key === key)
      if (draft) {
        if (draft.locked && draft.ck !== undefined) {
          // 基準は trim 済みにそろえる（登録で送った値と同じ形。第4巡 R4-3）
          if (text !== draft.body.trim()) editRegistrationRow(draft, { body: text }, { body: base.trim() })
          return
        }
        if (!draft.locked) {
          patchNoteDraft(key, { body: value })
          // 画面が閉じる途中でも残す（書きかけの控えの書き戻しは、画面が閉じると走らない・第5巡）。登録の応答待ちの行は
          // 除く（応答の後の積み直しが持つ）。登録が拒否された行の冪等キー（ck）は残す＝確定し直しても同じキーで送る（R5-1）
          if (!savingRef.current.has(key)) keepNoteDraftRow(day, { ...draft, body: value })
          return
        }
        if (text !== draft.body.trim()) keepNoteBody(key, text, base) // 宛先の無い送信待ちの行: 書きかけとして残す
        return
      }
      const note = notesRef.current.find((n) => `n${n.id}` === key)
      // 比べる相手は画面に出している本文（送信待ちの本文を重ねた値・L1。commitNoteBody と同じ）
      if (note) {
        if (shouldSendBody(value, note.body, pendingNotesRef.current.get(note.id)?.values)) {
          void updateNoteCell(note, { body: text }, { body: base })
        }
        return
      }
      keepNoteBody(key, text, base) // 行が画面に無い（第5巡）
    },
    [day, editRegistrationRow, keepNoteBody, patchNoteDraft, updateNoteCell],
  )

  /** 書きかけの行を直す（送信待ちの登録の行なら登録後の変更として積む） */
  const patchDraftOrRegistration = useCallback(
    (key: string, patch: Partial<NoteDraft>) => {
      const d = noteDraftsRef.current.find((x) => x.key === key)
      if (d?.locked === true && d.ck !== undefined) {
        const np: NotePatch = {}
        const seen: Partial<Record<keyof NotePatch, unknown>> = {}
        if (patch.color !== undefined) {
          np.color = patch.color
          seen.color = d.color
        }
        if (patch.residentId !== undefined) {
          np.resident_id = patch.residentId
          seen.resident_id = d.residentId
        }
        if (patch.reporterId !== undefined) {
          np.reporter_id = patch.reporterId
          seen.reporter_id = d.reporterId
        }
        if (patch.reporterName !== undefined && (patch.reporterName ?? null) !== (d.reporterName ?? null)) {
          np.reporter_name = patch.reporterName ?? null
          seen.reporter_name = d.reporterName ?? null
        }
        if (patch.categories !== undefined) {
          np.categories = patch.categories
          seen.categories = d.categories ?? []
        }
        if (Object.keys(np).length > 0) editRegistrationRow(d, np, seen)
        return
      }
      patchNoteDraft(key, patch)
    },
    [editRegistrationRow, patchNoteDraft],
  )

  /** 下書き行の保存（本文が入った時点で1回だけ insert する） */
  const saveNoteDraft = useCallback(
    async (draft: NoteDraft, body: string) => {
      const key = draft.key
      if (!guard(key)) return
      // 応答待ちの間に同じ行から2回目を送らない（同じ内容の行が2本できるのを防ぐ）。
      // 受け付けない時は理由を出す（入力は下書きに残っている）
      if (savingRef.current.has(key)) {
        // 応答待ち（登録・登録後の変更を積む間）の入力は書きかけに入れる（patchNoteDraft は控え（ref）も同時に直す＝
        // 応答の後の積み直しがこの値を読める。第4巡 R4-1）
        patchNoteDraft(key, { body })
        setRowStatus(key, { tone: 'warn', text: MSG_BUSY })
        return
      }
      // 時間によるロック（2026-10-15 仕様 §2）: ロック中の欄には登録しない。入力は書きかけに残し、理由を行に出す
      // （事務所で解除してから確定し直せば送る）。画面は猶予なしで判定する（サーバーは30分の猶予）
      if (isLockedNow(draft.shift, draft.after16)) {
        patchNoteDraft(key, { body })
        setRowStatus(key, { tone: 'danger', text: `▲ ${NOTE_LOCKED_MESSAGE}` })
        return
      }
      // 控えから戻した書きかけで、一覧に無い記入者の名前が消えた行は、記入者を選び直すまで登録しない（2026-11-07・文言は仮置き）
      const cur0 = noteDraftsRef.current.find((d) => d.key === key) ?? draft
      if (cur0.reporterNameLost === true && cur0.reporterId === null && (cur0.reporterName ?? null) === null) {
        patchNoteDraft(key, { body })
        setRowStatus(key, { tone: 'danger', text: MSG_REPORTER_NAME_LOST })
        return
      }
      savingRef.current.add(key)
      setRowStatus(key, null)
      // 登録の冪等キー（登録を押した後の変更は notes#ck:<ck> に積む＝登録の op の中身は書き換えない・第3巡）
      // 前に同じ行で登録を試みた冪等キー（拒否・応答なしの後に戻った書きかけ）があれば同じキーで送る＝届いていれば
      // 二重に登録しない（R5-1/R5-2）
      const ck = draft.ck ?? newClientKey()
      // 確定した本文を書きかけにも入れておく（応答待ちの間も行に本文を出し、失敗した時もこの本文から続けられる。
      // 応答待ちの間に直した本文は、この後の書きかけに入る＝応答の後はクロージャの古い本文で上書きしない）
      // その冪等キーで最初に送った中身（食い違いの基準）。初めて送るキーならこの中身、前に送ったキーなら控えが持つ値
      // （書きかけの控えに ck と一緒に残し、戻した書きかけを確定し直す時に渡す＝自分どうしで競合しない・R6-3）
      const firstSent: NoteFirstSent | undefined =
        draft.ck !== undefined
          ? draft.firstSent
          : {
              body: body.trim(),
              resident_id: draft.residentId,
              reporter_id: draft.reporterId,
              color: draft.color,
              categories: draft.categories ?? [],
            }
      patchNoteDraft(key, { body, ck, firstSent })
      /** 登録で送った欄（応答待ちの間に直した欄の見分けと、登録後の変更の基準に使う） */
      const sentFields = {
        body: body.trim(),
        residentId: draft.residentId,
        targetPicked: draft.targetPicked,
        reporterId: draft.reporterId,
        reporterName: draft.reporterId === null ? (draft.reporterName ?? null) : null,
        color: draft.color,
        categories: draft.categories ?? [],
      }
      const sentAsRow = {
        body: sentFields.body,
        resident_id: sentFields.residentId,
        reporter_id: sentFields.reporterId,
        reporter_name: sentFields.reporterName,
        color: sentFields.color,
        categories: sentFields.categories,
      }
      /**
       * 応答の後、書きかけのいまと「登録で送った値（landed）」の差分を宛先へ積む（第4巡 R4-1）。積む（await）間に同じ行へ
       * 確定した入力（応答待ちの印で書きかけにだけ入る）も拾うため、読み直して差分が無くなるまで積む。一度積んだ欄を
       * 登録で送った値へ戻した時は、その値を積む。積めなかった（端末に残せなかった）時 false
       */
      const stageUntilSettled = async (
        stage: (edits: Record<string, { value: unknown; base: unknown }>) => Promise<boolean>,
        landed: Pick<Note, 'body' | 'resident_id' | 'reporter_id' | 'reporter_name' | 'color' | 'categories'>,
      ): Promise<boolean> => {
        const landedRec = landed as unknown as Record<string, unknown>
        const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
        const staged: Record<string, unknown> = {}
        for (let round = 0; round < 10; round += 1) {
          const now = noteDraftsRef.current.find((d) => d.key === key)
          const follow = now === undefined ? {} : followUpEdits(sentFields, now, landed)
          const edits: Record<string, { value: unknown; base: unknown }> = {}
          for (const [f, e] of Object.entries(follow)) {
            if (!(f in staged) || !same(staged[f], e.value)) edits[f] = { value: e.value, base: e.base }
          }
          for (const f of Object.keys(staged)) {
            if (!(f in follow) && !same(staged[f], landedRec[f])) edits[f] = { value: landedRec[f] ?? null, base: landedRec[f] ?? null }
          }
          if (Object.keys(edits).length === 0) return true
          if (!(await stage(edits))) return false
          for (const [f, e] of Object.entries(edits)) staged[f] = e.value
        }
        return false // 打ち続けて差分が収まらない: 書きかけを外さない（呼び手が送信待ちの登録の行として残す）
      }
      try {
        markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
        const res = await insertNote({
          note_on: day,
          shift: draft.shift,
          facility: null,
          category: null,
          resident_id: draft.residentId,
          role_tags: [],
          importance: 'normal',
          body: body.trim(),
          // 記録日が今日のとき（と、前日の夜勤の欄に夜勤明けより前に書いた時）だけ現在時刻を入れる
          // （それ以外の過去日に誤った時刻を残さない・F34）
          // 申し送りに入れる時刻（F34・2026-10-10 本人裁定）。帰属は暦の日付のまま。前日の夜勤の欄に夜勤明けより前に
          // 書いた時は今の時刻（画面では「翌」を付けて夜の記録の後ろに並べる）。規則は nextMorning.ts（フォームと同じ関数）
          occurred_at: noteTimeFor(day, draft.shift, new Date()),
          ongoing: false,
          ended_at: null,
          reporter_id: draft.reporterId,
          // 一覧に無い記入者の名前（0058）。職員を選んだ行・書いていない行は送らない
          ...(draft.reporterId === null && (draft.reporterName ?? null) !== null ? { reporter_name: draft.reporterName } : {}),
          color: draft.color,
          after16: draft.after16,
          // 分類（2026-10-15）。選んでいない書きかけは送らない（サーバーの既定値 {}）
          ...(draft.categories !== undefined && draft.categories.length > 0 ? { categories: draft.categories } : {}),
        }, { clientKey: ck, ...(draft.ck !== undefined ? { firstSent: draft.firstSent ?? null } : {}) })
        // 応答待ちの間に直した本文・対象・記入者・色（M1）。書きかけの値はクロージャの古い本文ではなく、いまの書きかけから
        if (res === 'queued') {
          // 登録は送信待ち（op は書き換えない）。応答待ちの間の変更は notes#ck:<ck> に積む（基準＝登録で送った値）。
          // 積めたと確かめてから、行を「送信待ちの登録の行」にする（外す→積むの順を作らない）
          const ok = await stageUntilSettled((edits) => stageIntoRegistration(key, ck, edits), sentAsRow)
          if (!ok) {
            // 積み切れなかった（端末に残せなかった）: 最後の値を書きかけの控えにも残してから送信待ちの登録の行にする
            // （同じ冪等キーを持たせる＝戻して確定し直しても、登録が届いていれば二重にならない・R5-2）
            const cur = noteDraftsRef.current.find((d) => d.key === key)
            // 新しい印（did）で残す＝この後に付く「登録済み」の印に覆われない（元の行とは別の行として戻る。重複は許す・R6-2）
            if (cur !== undefined) keepNoteDraftRow(day, { ...cur, ck, did: newDraftId() })
          }
          patchNoteDraft(key, { locked: true, ck })
          setRowStatus(key, { tone: 'warn', text: ok && isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED })
          return
        }
        // 登録できた: 応答待ちの間に直した欄は、登録できた行への変更として積み（残せたと確かめてから）書きかけを外す
        const okLanded = await stageUntilSettled(async (follow) => {
          const edits: CellEditInput<NoteEditField> = {}
          for (const [f, e] of Object.entries(follow)) edits[f as NoteEditField] = { value: e.value, base: e.base }
          const ok = await stageNoteEdits({ id: res.id }, edits, { meta: noteMetaOf(res) })
          refreshPendingNotes()
          return ok
        }, res)
        if (!okLanded) {
          // 端末に残せなかった: 書きかけは外さない（登録はできているので、同じ登録を二度しないよう送信待ちの登録の行にする）
          patchNoteDraft(key, { locked: true, ck })
          setRowStatus(key, { tone: 'warn', text: MSG_NOT_PERSISTED })
          return
        }
        // 行が n<id> の行へ置き換わる時に打ちかけていた本文は、この行への変更として送る（修正依頼7・abandonNoteBody）
        savedFromDraftRef.current.set(key, { id: res.id, meta: noteMetaOf(res), body: res.body })
        // 控え（ref）からも同時に外す＝描画の前に同じ行で確定しても、外した書きかけから二度目の登録をしない
        noteDraftsRef.current = noteDraftsRef.current.filter((d) => d.key !== key)
        setNoteDrafts((prev) => prev.filter((d) => d.key !== key))
        if (!stillOnDay(day)) {
          // 応答を待つ間に日付を送られた。保存はできているので、今の画面には足さずに伝える
          show(MSG_SAVED_OTHER_DAY)
          return
        }
        // 同じ id が既に入っていれば入れ替える（再読込と行き違っても行が2つにならない）
        notesRef.current = [...notesRef.current.filter((n) => n.id !== res.id), res]
        savedSeqRef.current += 1
        setNotes((prev) => [...prev.filter((n) => n.id !== res.id), res])
        // 保存中に開いたままのピッカーを、保存済みの行のキーへ移す（選択を取りこぼさない）
        rebindPick(key, `n${res.id}`)
        saveOk(`n${res.id}`)
      } catch (err) {
        // 書きかけには確定した本文と、応答待ちの間に直した値が入っている（クロージャの古い本文で上書きしない）。
        // サーバーのロック（0033）で止められた時は「ロック中のため…」（DbError の文言）がそのまま出る
        setRowStatus(key, { tone: 'danger', text: `▲ ${isNoteLockedError(err) ? NOTE_LOCKED_MESSAGE : errText(err)}` })
        // 画面が閉じた後の拒否: 書きかけの控えの書き戻しは走らないので、その日の控えへ直接残す（第5巡）
        if (!aliveRef.current) {
          const cur = noteDraftsRef.current.find((d) => d.key === key)
          if (cur !== undefined) keepNoteDraftRow(day, cur)
        }
      } finally {
        savingRef.current.delete(key)
      }
    },
    [
      day,
      guard,
      isLockedNow,
      markSelfWrite,
      patchNoteDraft,
      rebindPick,
      refreshPendingNotes,
      saveOk,
      setRowStatus,
      show,
      stageIntoRegistration,
      stillOnDay,
    ],
  )

  const commitNoteBody = useCallback(
    (key: string, value: string, base?: string) => {
      // 書きかけ・行は控え（ref）から読む（描画の時点の値を読むと、登録の応答の直後・描画の前の確定で、外した書きかけから
      // 二度目の登録をしてしまう）
      const draft = noteDraftsRef.current.find((d) => d.key === key)
      if (draft) {
        if (draft.locked) {
          // 送信待ちの登録の行: 登録後の変更として積む（登録の op は書き換えない・第3巡）
          // 基準は見ていた値を前後の空白を除いて比べる形にそろえる（登録で送った値・積んだ値は trim 済み。第4巡 R4-3）
          if (value.trim() !== '' && value.trim() !== draft.body.trim()) {
            if (draft.ck !== undefined) editRegistrationRow(draft, { body: value.trim() }, { body: (base ?? draft.body).trim() })
            else keepNoteBody(key, value, base) // 宛先の無い送信待ちの行: 書きかけとして残す（第5巡）
          }
          return
        }
        if (value.trim() === '') {
          patchNoteDraft(key, { body: value })
          return
        }
        void saveNoteDraft(draft, value)
        return
      }
      // 書きかけが登録できて外れた直後（行がまだ n<id> に描き替わる前）の確定は、登録できた行への変更にする
      // （abandonNoteBody と同じ。二度目の登録にも、入力の取りこぼしにもしない）
      const saved = savedFromDraftRef.current.get(key)
      const note = notesRef.current.find((n) => (saved !== undefined ? n.id === saved.id : `n${n.id}` === key))
      if (!note) {
        // 行が画面に無い（日付を送った・読み直しで外れた）: 宛先へ積む。分からなければ書きかけに残す（第5巡）
        keepNoteBody(key, value, base ?? saved?.body)
        return
      }
      if (value.trim() === '') {
        setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_EMPTY_BODY}` })
        return
      }
      // 比べる相手は画面に出している本文（送信待ちの本文を重ねた値＝修正依頼5）。元の本文へ打ち直した時も送る
      // （送信待ちの本文を元の本文で置き換える。サーバーが元の本文のままなら、サーバー側で「もう載っている」になる）
      if (!shouldSendBody(value, note.body, pendingNotesRef.current.get(note.id)?.values)) return
      // 基準は編集を始めた時の本文（SheetCell が渡す）。送信待ちがあれば、その基準（先勝ち）を db.ts が保つ
      void updateNoteCell(note, { body: value.trim() }, base === undefined ? undefined : { body: base })
    },
    [editRegistrationRow, keepNoteBody, patchNoteDraft, saveNoteDraft, setRowStatus, updateNoteCell],
  )

  const deleteNoteRow = useCallback(
    (key: string) => {
      const draft = noteDrafts.find((d) => d.key === key)
      if (draft) {
        // 送信待ちに退避済みの行は消さない（消しても後から登録されて復活するため）
        if (draft.locked) {
          setRowStatus(key, { tone: 'warn', text: `▲ ${MSG_LOCKED_DELETE}` })
          return
        }
        setNoteDrafts((prev) => prev.filter((d) => d.key !== key))
        setRowStatus(key, null)
        // 書きかけを取り消した時は戻せるようにする（1タップで入力を失わせない）
        if (draft.body.trim() !== '') {
          show('入力中の行を取り消しました', () => setNoteDrafts((prev) => [...prev, { ...draft, did: newDraftId() }]))
        }
        return
      }
      const note = notes.find((n) => `n${n.id}` === key)
      if (!note) return
      if (!guardNote(key)) return
      // ロック中の欄の行は消さない（画面は「✕」を出していない。時刻を越えた直後の押し違いの守り・2026-10-15）
      if (isLockedNow(note.shift, note.after16)) {
        setRowStatus(key, { tone: 'danger', text: `▲ ${NOTE_LOCKED_MESSAGE}` })
        return
      }
      askConfirm({
        title: 'この行を削除しますか',
        body: '削除すると一覧から消えます（記録は復元できません）。よろしければ「削除する」を押してください。',
        confirmLabel: '削除する',
        onConfirm: () => {
          setConfirm(null)
          void (async () => {
            try {
              markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
              // 取り消すのは「見た本文」と「見た行」（対象・重要度・色・継続・終了）のままの時だけ（サーバーが判定。
              // 他の端末が本文以外を直していても取り消さない＝F09）
              const raw = notesRef.current.find((n) => n.id === note.id) ?? note
              const res = await deleteNote({ id: note.id }, raw, { meta: noteMetaOf(raw) })
              refreshPendingNotes()
              if (res !== 'queued' && !noteDeleted(res)) {
                // 止まった削除は行の下の帯が〔くらべて選ぶ〕を出す（直された本文を黙って消さない）。
                // 行はいまのサーバーの本文に描き直す（削除しようとした時に見ていた本文のままにしない）
                if (res.row !== null) patchNote(note.id, res.row)
                return
              }
              if (res !== 'queued') {
                savedSeqRef.current += 1
                setNotes((prev) => prev.filter((n) => n.id !== note.id))
              }
              setExpanded(null)
              // 送信待ちに退避した削除も一覧からは外す（押した操作のとおりに見せる）。
              // 行が無くなるので一言は行ではなくトーストで出す（電波が戻れば自動で送られる）
              show(res === 'queued' ? queuedMsg() : '削除しました')
            } catch (err) {
              setRowStatus(key, { tone: 'danger', text: `▲ ${errText(err)}` })
            }
          })()
        },
      })
    },
    [askConfirm, guardNote, isLockedNow, markSelfWrite, noteDrafts, notes, patchNote, refreshPendingNotes, setRowStatus, show],
  )

  // 既読にする操作は日報から外した（2026-10-15 本人回答。詳細の窓をやめ、分類の窓には既読を入れない）。
  // 既読の仕組み（note_reads・タイムラインの既読）は残す

  // ── 発熱者・他症状者 ───────────────────────────────────────

  const addVitalDraft = useCallback(
    (kind: 'observation' | 'symptom') => {
      // 封鎖中と「確認できていない」で理由文を出し分ける（blockedReason）
      if (!enabled) {
        show(blockedReason)
        return
      }
      // サーバー側の更新待ち（0011 が無い）の間はバイタルの行を足させない
      if (cellsMissing) {
        show(CELLS_PENDING_REASON)
        return
      }
      const key = nextKey('vd')
      setVitalDrafts((prev) => [...prev, emptyVitalDraft(key, kind)])
    },
    [blockedReason, cellsMissing, enabled, nextKey, show],
  )

  const patchVitalDraft = useCallback((key: string, patch: Partial<VitalDraft>) => {
    setVitalDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  }, [])

  /** 追加した空行の取り消し。書きかけがある行は Undo を出す */
  const removeVitalDraft = useCallback(
    (key: string) => {
      const draft = vitalDrafts.find((d) => d.key === key)
      // 送信待ちに退避済みの行は消さない（消しても後から登録されて復活するため）
      if (draft?.locked) {
        setRowStatus(key, { tone: 'warn', text: `▲ ${MSG_LOCKED_DELETE}` })
        return
      }
      setVitalDrafts((prev) => prev.filter((d) => d.key !== key))
      setRowStatus(key, null)
      if (!draft) return
      const dirty =
        draft.symptom.trim() !== '' ||
        draft.sets.some((s) => s.at || s.temp || s.spo2 || s.bp || s.pulse)
      if (dirty) show('入力中の行を取り消しました', () => setVitalDrafts((prev) => [...prev, { ...draft, did: newDraftId() }]))
    },
    [setRowStatus, show, vitalDrafts],
  )

  const replaceVital = useCallback((v: Vital) => {
    const put = (prev: Vital[]) => {
      const i = prev.findIndex((x) => x.id === v.id)
      if (i < 0) return [...prev, v]
      const next = prev.slice()
      next[i] = v
      return next
    }
    if (v.kind === 'symptom') setSymptoms(put)
    else setObservations(put)
  }, [])

  /** 保存済みバイタルの1セル更新。空文字での消去は確認を挟む */
  /** 行ごとの1本の順番待ち（構造規約 R-F）。セルの確定・保存し直し・3択・新しい行として保存はここを通す */
  const vitalQueue = useMemo(() => createRowQueue(), [])
  /** その行の、いま分かっている最新（保存の応答と読み込みのうち版の新しい方） */
  const latestVital = useCallback((id: number, fallback: Vital): Vital => {
    const a = [...observationsRef.current, ...symptomsRef.current].find((x) => x.id === id)
    const b = savedVitalRef.current.get(id)
    const best = a && b ? (b.rev > a.rev ? b : a) : (a ?? b)
    return best ?? fallback
  }, [])

  /**
   * 保存が競合になった行だけを取り直し、最新の値で状態と一言（先の値／あなたの入力）を出し直す（指摘 U1d）。
   * 取り直せない時は、値を出さない固定の文言のまま（古い値を先の値として見せない）。
   * 行が見当たらなければ「行が無い控え」にする（最新に更新した後の裁きと同じ）
   */
  const refreshVitalAfterConflict = useCallback(
    async (id: number) => {
      let latest: Vital | null
      try {
        const got = await fetchLatestVital({ routine: false, id })
        latest = got?.row ?? null
      } catch {
        return
      }
      if (!aliveRef.current) return
      const c = vitalConflictsRef.current[id]
      if (!c || c.mode !== 'conflict') return
      if (latest === null) {
        writeHeld({ ...vitalConflictsRef.current, [id]: { ...c, mode: 'orphan' } })
        setRowStatus(c.rowKey, null)
        return
      }
      savedVitalRef.current.set(latest.id, latest)
      replaceVital(latest)
      const r = reconcileOnLoad(heldFields(c), c.edits, latest as unknown as Record<string, unknown>)
      const rest = { ...vitalConflictsRef.current }
      if (r.status === 'conflict') {
        rest[id] = { ...c, mode: 'conflict', base: latest, edits: r.edits }
        setRowStatus(c.rowKey, { tone: 'danger', text: `▲ ${ERR_CONFLICT_STILL}（${describeHeldCols(r.conflicts)}）` })
      } else if (r.status === 'unsaved') {
        rest[id] = { ...c, mode: 'unsaved', base: latest, edits: r.edits }
        setRowStatus(c.rowKey, {
          tone: 'warn',
          text: `▲ 他の端末の更新を読み込みました（食い違いはありません）。${describeHeldValues(editValues(r.edits) as Partial<Omit<Vital, 'id' | 'rev'>>, r.unsaved)} はまだ保存していません。「保存し直す」を押すと保存します`,
        })
      } else {
        delete rest[id]
        setRowStatus(c.rowKey, null)
      }
      writeHeld(rest)
    },
    [replaceVital, setRowStatus, writeHeld],
  )

  /**
   * 1行のバイタルの控えを保存する仕事（構造規約 R-E〜R-F・共通の仕組み src/lib/rowSync.ts）。
   * 行ごとの順番待ちで動き、動き出した時点の控えを saveVitalEdits で送る（送信待ち → RPC apply_cell_edits の1本）。
   * ・送るのは控えの欄と、その基準（編集を始めた時にセルに出ていた値）だけ。書くかどうかはサーバーが欄ごとに決める
   * ・書けた欄・もう載っていた欄だけを消す（保存中に確定した後の値は残り、続けて送られる＝再審 B）
   * ・書かなかった欄（他の端末が先に変えていた）は控えに残して競合に、行が取り消されていたら「行が無い控え」にする
   * ・控えを消すのは保存成功・送信待ちへ渡した時だけ。競合・例外では残す（R-D）
   */
  /**
   * いまの行キー（控えがあればその行キー、無ければいまの並びで作る）。保存の応答を待つ間や、消す確認の小窓を開いている間に
   * 読み込みが行キーを付け直すことがあるため、一言を出す直前・控えを書く直前に引き直す（反証レビュー6巡目 軽3）
   */
  const currentRowKey = useCallback((id: number, fallback: string): string => {
    const held = vitalConflictsRef.current[id]
    if (held !== undefined) return held.rowKey
    const v = observationsRef.current.find((x) => x.id === id) ?? symptomsRef.current.find((x) => x.id === id)
    return v === undefined ? fallback : vitalRowKey(v, observationsRef.current)
  }, [])

  const saveVitalJob = useCallback(
    async (id: number) => {
      const c = vitalConflictsRef.current[id]
      if (!c || c.mode === 'conflict' || c.mode === 'orphan') return
      const edits = c.edits
      if (!hasEdits(edits)) {
        // 送るものが無い（R-C）
        const rest = { ...vitalConflictsRef.current }
        delete rest[id]
        writeHeld(rest)
        setRowStatus(c.rowKey, null)
        return
      }
      const target = vitalTargetOf(id)
      // 送信待ちで止まっている行を、読み直しで食い違いが無くなったのを確かめてから送り直す時は、控えの基準で送る（rebase）
      const heldRow = pendingRow('vitals', target)
      const rebase = heldRow !== null && heldRow.state === 'conflict'
      writeHeld({ ...vitalConflictsRef.current, [id]: { ...c, mode: 'pending' } })
      setRowStatus(c.rowKey, null)
      try {
        markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
        const res = await saveVitalEdits(target, edits as CellEditInput<VitalCellField>, { rebase })
        const key = currentRowKey(id, c.rowKey)
        const cur = vitalConflictsRef.current[id]
        if (res === 'queued') {
          // 送信待ちへ渡し終えた。送信が済むまで、その値を行に重ねて出す（送信待ちの後に確定する値は送った内容が基準）
          const after = { ...latestVital(id, c.base), ...editValues(edits) } as Vital
          replaceVital(after)
          const remain = settleSent(cur?.edits ?? {}, edits, after as unknown as Record<string, unknown>)
          const rest = { ...vitalConflictsRef.current }
          if (cur && hasEdits(remain)) rest[id] = { ...cur, base: after, edits: remain }
          else delete rest[id]
          writeHeld(rest)
          setRowStatus(key, { tone: 'warn', text: queuedMsg() })
          return
        }
        if (res.held === true) {
          // ほかの端末の値と食い違って止まっている行へまとめた（送っていない）。競合として見せる。
          // 止まっている値を控えに載せ、その1行だけ取り直して先の値と並べる
          if (cur) {
            const p = pendingRow('vitals', target)
            writeHeld({
              ...vitalConflictsRef.current,
              [id]: { ...cur, mode: 'conflict', edits: p ? adoptPendingVital(cur.edits, p) : cur.edits },
            })
          }
          setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_BLOCKED_WRITE}` })
          await refreshVitalAfterConflict(id)
          return
        }
        const row = res.row
        if (row) {
          savedVitalRef.current.set(id, row)
          replaceVital(row)
        }
        // 書けた欄・もう載っていた欄だけ消す（R-F）。送った後に確定した欄は残り、その時に積まれた仕事が続けて送る
        const done = new Set<string>([...res.applied, ...res.settled])
        const doneEdits: Edits<string> = {}
        for (const [f, e] of Object.entries(edits)) if (e && done.has(f)) doneEdits[f] = e
        const after = (row ?? latestVital(id, c.base)) as unknown as Record<string, unknown>
        const held = cur ?? c
        const remain = settleSent(held.edits, doneEdits, after)
        const rest = { ...vitalConflictsRef.current }
        if (res.conflicts.length > 0 && res.conflicts.every((x) => x.reason === 'missing')) {
          // 行が他の端末で取り消されていた: 「行が無い控え」として欄の下に値とボタンを出す（最新に更新した後と同じ）
          rest[id] = { ...held, mode: 'orphan', edits: remain }
          writeHeld(rest)
          setRowStatus(key, null)
          return
        }
        if (res.conflicts.length > 0) {
          // 書かなかった欄がある: 控えは残して競合へ（R-D。「入力は消えていません」が本当になる）。
          // 応答に載ったいまのサーバーの値と、あなたの入力を並べる
          const columns: ConflictColumn<string>[] = res.conflicts.map((x) => ({
            field: x.field,
            theirs: x.server ?? null,
            mine: x.mine,
          }))
          rest[id] = { ...held, mode: 'conflict', base: row ?? held.base, edits: remain }
          writeHeld(rest)
          setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_CONFLICT_STILL}（${describeHeldCols(columns)}）` })
          return
        }
        if (cur && hasEdits(remain)) rest[id] = { ...cur, base: row ?? cur.base, edits: remain }
        else delete rest[id]
        writeHeld(rest)
        saveOk(key)
      } catch (err) {
        // 例外: 控えは残す（R-D）。〔保存し直す〕でもう一度送れる
        const cur = vitalConflictsRef.current[id]
        if (cur) writeHeld({ ...vitalConflictsRef.current, [id]: { ...cur, mode: 'unsaved' } })
        setRowStatus(currentRowKey(id, c.rowKey), { tone: 'danger', text: `▲ ${errText(err)}` })
      }
    },
    [currentRowKey, latestVital, markSelfWrite, refreshVitalAfterConflict, replaceVital, saveOk, setRowStatus, writeHeld],
  )

  /** 1行の保存を順番待ちに積む（積んだ時点の値は持ち越さず、動き出した時に最新から計算し直す） */
  const enqueueVitalSave = useCallback(
    (id: number) => {
      void vitalQueue(String(id), () => saveVitalJob(id))
    },
    [saveVitalJob, vitalQueue],
  )

  /** 未保存で控えている入力を、最新の行に対して保存し直す（〔保存し直す〕） */
  const saveHeldVital = useCallback(
    (id: number) => {
      const c = vitalConflictsRef.current[id]
      if (!c || c.mode !== 'unsaved') return
      if (!guardVital(c.rowKey)) return
      writeHeld({ ...vitalConflictsRef.current, [id]: { ...c, mode: 'pending' } })
      enqueueVitalSave(id)
    },
    [enqueueVitalSave, guardVital, writeHeld],
  )

  /**
   * 保存済みバイタルのセルの確定（構造規約 R-E・R-B）。basePatch は「編集を始めた時にセルに出ていた値」
   * （SheetCell が渡す）。変わった欄だけを控えに入れ、行ごとの順番待ちで送る。
   * 記録済みの値を空にする時は、控えに入れる**前に**確認を出す（何の値を消すかを明記）。
   * 取りやめたら控えに入れない（〔保存し直す〕のたびに同じ確認が出ない＝再審 T6）
   */
  const updateVitalCell = useCallback(
    (
      v: Vital,
      patch: Partial<Omit<Vital, 'id' | 'rev'>>,
      rowKey: string,
      _clearing: boolean,
      label: string,
      basePatch?: Partial<Omit<Vital, 'id' | 'rev'>>,
    ) => {
      if (!guardVital(rowKey)) return
      const held = vitalConflictsRef.current[v.id]
      const prev = held?.edits ?? {}
      const shown = v as unknown as Record<string, unknown>
      const basePart = (basePatch ?? {}) as Record<string, unknown>
      const baseOf = (f: string): unknown => (f in basePart ? basePart[f] : shown[f])
      let edits = prev
      for (const [f, value] of Object.entries(patch)) {
        if (value === undefined) continue
        // 血圧の上と下は組で送る（F4。片側だけ直しても、相方の「いまの値のまま」を一緒に送って組で確かめさせる）
        const other = pairOf(f)
        edits = recordFieldEdit(edits, f, value, baseOf(f), other ? { base: baseOf(other) } : undefined)
      }
      if (edits === prev) return // 何も変わっていない（開いて閉じただけ・同じ値。血圧は変わった側だけ）
      // 表示中の値を空にする欄は、控えに入れる前に確認する（共通の判定 newlyClearedFields）
      const newlyCleared = newlyClearedFields(prev, edits, shown)
      const apply = () => {
        const cur = vitalConflictsRef.current[v.id]
        // 確認の小窓を開いている間に行キーが付け直されていれば、いまのキーを使う（反証レビュー6巡目 軽3）
        const key = currentRowKey(v.id, rowKey)
        const mode = cur?.mode === 'conflict' ? 'conflict' : cur?.mode === 'unsaved' ? 'unsaved' : 'pending'
        // 確定の後に他の編集が重なっていても、今回の欄だけを重ねる（控えの基準は recordFieldEdit が保つ）
        let merged = cur?.edits ?? {}
        for (const f of Object.keys(edits)) {
          const e = edits[f]
          if (e && (prev[f] === undefined || prev[f]?.ver !== e.ver)) merged = { ...merged, [f]: e }
        }
        writeHeld({
          ...vitalConflictsRef.current,
          [v.id]: { rowKey: key, mode, base: cur?.base ?? v, edits: merged },
        })
        if (mode === 'conflict') {
          // 競合中は、くらべて選ぶで選ぶまで保存しない（5画面共通の規約）
          setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_CONFLICT_HOLD}` })
          return
        }
        if (mode === 'unsaved') {
          writeHeld({ ...vitalConflictsRef.current, [v.id]: { ...vitalConflictsRef.current[v.id], mode: 'pending' } })
        }
        enqueueVitalSave(v.id)
      }
      if (newlyCleared.length > 0) {
        const what = describeHeldValues(v as unknown as Partial<Omit<Vital, 'id' | 'rev'>>, newlyCleared)
        askConfirm({
          title: `${label}の値を消しますか`,
          body: `保存済みの ${what} を空にします。よろしければ「消す」を押してください。取りやめると、この欄は元の値のままです。`,
          confirmLabel: '消す',
          onConfirm: () => {
            setConfirm(null)
            apply()
          },
        })
        return
      }
      apply()
    },
    [askConfirm, enqueueVitalSave, guardVital, setRowStatus, writeHeld],
  )

  /**
   * 保存済みの発熱者・他症状者の測定1件を消す（「✕」・2026-10-09 本人裁定「1回分ずつ消せるようにして」）。
   * 確認ダイアログ → RPC delete_vital（0020）。見た8欄のままの時だけサーバーが取り消す（見ていない値を消さない）。
   * 送信待ちには乗せない（db.ts の deleteVitalEntry の説明）。電波が無い・関数が無い時は消さずに一言を出す。
   * その行（発熱者は同じ方の発熱者の行すべて）に未送信・未解決の入力がある間は消さない:
   *   送信待ちの値を重ねた表示は「見た値」にならない・発熱者は id 順に3回ずつ束ねるので、1回分消すと後の回が
   *   詰まり、控え（rowKey）と行が合わなくなる
   */
  const deleteSavedVital = useCallback(
    (v: Vital, rowKey: string, what: string) => {
      if (!guardVital(rowKey)) return
      const busy = (): boolean => {
        const held = Object.values(vitalConflictsRef.current)
        if (v.kind === 'symptom') {
          return vitalConflictsRef.current[v.id] !== undefined || pendingRow('vitals', vitalTargetOf(v.id)) !== null
        }
        return (
          held.some((h) => h.base.kind === 'observation' && h.base.resident_id === v.resident_id) ||
          observationsRef.current.some(
            (o) => o.resident_id === v.resident_id && pendingRow('vitals', vitalTargetOf(o.id)) !== null,
          )
        )
      }
      if (busy()) {
        setRowStatus(rowKey, { tone: 'warn', text: `▲ ${MSG_VITAL_DELETE_BUSY}` })
        return
      }
      // 電波が無いと分かっている時は確認を出さずに止める（押しても何も消えない）
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setRowStatus(rowKey, { tone: 'warn', text: `▲ ${MSG_VITAL_DELETE_OFFLINE}` })
        return
      }
      askConfirm({
        title: 'この測定を削除しますか',
        body: `${what}の測定を削除します。削除すると一覧から消えます（記録は復元できません）。よろしければ「削除する」を押してください。`,
        confirmLabel: '削除する',
        onConfirm: () => {
          setConfirm(null)
          // 同じ行の保存と重ねない（行ごとの順番待ち）
          void vitalQueue(String(v.id), async () => {
            if (busy()) {
              setRowStatus(rowKey, { tone: 'warn', text: `▲ ${MSG_VITAL_DELETE_BUSY}` })
              return
            }
            try {
              markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
              const res = await deleteVitalEntry(v)
              if (res.status === 'conflict' && res.reason === 'changed') {
                // 他の端末が値を直していた: 消さずに、いまの値で描き直す
                if (res.row !== null) {
                  savedVitalRef.current.set(res.row.id, res.row)
                  replaceVital(res.row)
                }
                setRowStatus(rowKey, { tone: 'danger', text: `▲ ${MSG_VITAL_DELETE_CHANGED}` })
                return
              }
              const drop = (prev: Vital[]) => prev.filter((x) => x.id !== v.id)
              if (v.kind === 'symptom') setSymptoms(drop)
              else setObservations(drop)
              savedVitalRef.current.delete(v.id)
              setRowStatus(rowKey, null)
              show(
                res.status === 'applied'
                  ? '削除しました'
                  : res.status === 'settled'
                    ? '他の端末で先に削除されていました'
                    : 'この測定は見つかりませんでした（他の端末で削除された可能性があります）',
              )
            } catch (err) {
              setRowStatus(rowKey, { tone: 'danger', text: `▲ ${errText(err)}` })
            }
          })
        },
      })
    },
    [askConfirm, guardVital, markSelfWrite, replaceVital, setRowStatus, show, vitalQueue],
  )

  // 最新に更新した後の裁き（構造規約 R-E・共通の裁き reconcileOnLoad）:
  // ・食い違う欄が残れば競合のまま（控えの基準は書き換えない）
  // ・食い違いが無く未保存の欄が残れば「未保存」として控えを残し、〔保存し直す〕を出す
  // ・全部載っていれば控えを外す
  // ・行そのものが見当たらない時は「行が無い控え」として欄の下に値とボタンを出す（再審 指摘10）
  useEffect(() => {
    const cur = vitalConflictsRef.current
    const ids = Object.keys(cur).map(Number)
    const all = [...observations, ...symptoms]
    let changed = false
    const next = { ...cur }
    // 送信待ちで止まっている行（競合・拒否）を、その行の「あなたの入力」として控えに載せる（db.ts の送信待ちが正）。
    // 止まっている値は送信待ちに残したまま（〔くらべて選ぶ〕の3択・〔保存し直す〕で解決する）。
    // もう同じ値が載っていれば、観測できたのでここで送信待ちから外す。この日に見えている行の分だけ
    const adoptIds = new Set<number>()
    for (const fresh of all) {
      const id = fresh.id
      // 保存の順番待ちの控えは順番待ちが裁く。行が無い控えはそのまま（取り消された行が画面に残っている間も）
      if (next[id]?.mode === 'pending' || next[id]?.mode === 'orphan') continue
      const p = pendingRow('vitals', vitalTargetOf(id))
      if (p === null || p.state === 'pending') continue
      const base: HeldVital = next[id] ?? { rowKey: vitalRowKey(fresh, observations), mode: 'conflict', base: fresh, edits: {} }
      const c: HeldVital = { ...base, edits: adoptPendingVital(base.edits, p) }
      adoptIds.add(id)
      changed = true
      if (p.state === 'rejected') {
        // サーバーに受け付けられなかった保存: 値を控えに取り込み、〔保存し直す〕で送り直せるようにする
        next[id] = { ...c, mode: 'unsaved' }
        setRowStatus(c.rowKey, { tone: 'danger', text: `▲ ${ERR_REJECTED}` })
        continue
      }
      if (p.conflicts.length > 0 && p.conflicts.every((x) => x.reason === 'missing')) {
        // 行が他の端末で取り消されていた（取り置きの古い行がまだ画面にある）: 「行が無い控え」にする
        next[id] = { ...c, mode: 'orphan' }
        setRowStatus(c.rowKey, null)
        continue
      }
      const r = reconcileOnLoad(heldFields(c), c.edits, fresh as unknown as Record<string, unknown>)
      if (r.status === 'clean') {
        // もう同じ値がサーバーに載っている（止まっていた分は届いたのと同じ）。送信待ちから外す
        // 突き合わせた欄の、見た版だけを外す（第3段 #9）
        void discardPendingRow('vitals', vitalTargetOf(id), heldFields(c).filter((f) => f in p.values), p.vers)
        delete next[id]
        setRowStatus(c.rowKey, null)
      } else if (r.status === 'conflict') {
        next[id] = { ...c, mode: 'conflict', base: fresh, edits: r.edits }
        setRowStatus(c.rowKey, {
          tone: 'danger',
          text: `▲ ${ERR_CONFLICT_STILL}（${describeHeldCols(r.conflicts)}）`,
        })
      } else {
        next[id] = { ...c, mode: 'unsaved', base: fresh, edits: r.edits }
        setRowStatus(c.rowKey, {
          tone: 'warn',
          text: `▲ 他の端末の更新を読み込みました（食い違いはありません）。${describeHeldValues(editValues(r.edits) as Partial<Omit<Vital, 'id' | 'rev'>>, r.unsaved)} はまだ保存していません。「保存し直す」を押すと保存します`,
        })
      }
    }
    for (const id of ids) {
      if (adoptIds.has(id)) continue
      const c = cur[id]
      // 行が無い控え・保存の順番待ちの控えは、ここでは裁かない（順番待ちが最新から計算し直す）
      if (c.mode === 'orphan' || c.mode === 'pending') continue
      const fresh = all.find((v) => v.id === id)
      if (!fresh) {
        next[id] = { ...c, mode: 'orphan' }
        changed = true
        continue
      }
      // まだ取り直していない（版が同じ）間は判定しない
      if (fresh.rev === c.base.rev) continue
      const r = reconcileOnLoad(heldFields(c), c.edits, fresh as unknown as Record<string, unknown>)
      changed = true
      if (r.status === 'conflict') {
        next[id] = { ...c, mode: 'conflict', base: fresh, edits: r.edits }
        setRowStatus(c.rowKey, {
          tone: 'danger',
          text: `▲ ${ERR_CONFLICT_STILL}（${describeHeldCols(r.conflicts)}）`,
        })
      } else if (r.status === 'unsaved') {
        next[id] = { ...c, mode: 'unsaved', base: fresh, edits: r.edits }
        setRowStatus(c.rowKey, {
          tone: 'warn',
          text: `▲ 他の端末の更新を読み込みました（食い違いはありません）。${describeHeldValues(editValues(r.edits) as Partial<Omit<Vital, 'id' | 'rev'>>, r.unsaved)} はまだ保存していません。「保存し直す」を押すと保存します`,
        })
      } else {
        delete next[id]
        setRowStatus(c.rowKey, null)
      }
    }
    if (changed) writeHeld(next)
  }, [observations, symptoms, setRowStatus, writeHeld])

  /** 未保存で控えている入力を、最新の行に対して保存し直す（〔保存し直す〕） */
  const resaveHeldVital = useCallback((id: number) => saveHeldVital(id), [saveHeldVital])

  /** 行が見当たらない控えを、新しい行として保存する（〔新しい行として保存〕。行ごとの順番待ちを通す） */
  const saveOrphanAsNew = useCallback(
    (id: number) => {
      void vitalQueue(String(id), async () => {
        const c = vitalConflictsRef.current[id]
        if (!c || c.mode !== 'orphan') return
        const kind = c.base.kind
        if (kind === 'routine') return // 日報に定時の行は出ない（発熱者・他症状者だけ）
        const fields = heldFields(c)
        const vals = valuesForBoth(fields, editValues(c.edits)) as Record<string, unknown>
        if (Object.keys(vals).length === 0) return
        // 時刻は利用者が入れた時刻があればそれを使う。無ければ今日の分は今の時刻・前日の分は夜勤明けより前だけ今の
        // 時刻（「翌」・F34）・それ以外の過去日は空（両方残すと同じ。規則は nextMorning.ts）
        const at = typeof vals.measured_at === 'string' ? vals.measured_at : recordTimeFor(c.base.measured_on)
        const edits: CellEditInput<VitalCellField> = {}
        for (const f of VITAL_FIELDS) if (typeof vals[f] === 'number') edits[f] = { value: vals[f], base: null }
        if (at !== null) edits.measured_at = { value: at, base: null }
        if (kind === 'symptom' && typeof vals.symptom === 'string') edits.symptom = { value: vals.symptom, base: null }
        const target = { routine: false as const, clientKey: newClientKey(), residentId: c.base.resident_id, day: c.base.measured_on, kind }
        try {
          markSelfWrite()
          const old = vitalTargetOf(id)
          // 取り消された行へ向けて止まっている送信待ち。新しい行が書けた・送信待ちに確保できた後で外す（F5）
          const oldPending = pendingRow('vitals', old)
          // その行の送信待ちにある値のある欄も、新しい行へ（基準 null＝F4）
          for (const [f, v] of Object.entries(oldPending?.values ?? {})) {
            if (!HELD_ADOPT_FIELDS.includes(f) || (f === 'symptom' && kind !== 'symptom')) continue
            if (edits[f as VitalCellField] === undefined && v !== null && v !== undefined) edits[f as VitalCellField] = { value: v, base: null }
          }
          const res = await saveVitalEdits(target, edits, { asNew: true, fill: { recorded_by: actorId } })
          if (res !== 'queued' && (res.conflicts.length > 0 || res.held === true)) {
            show(`▲ ${ERR_CONFLICT}`)
            onStale() // 文言が案内する〔最新に更新〕を出す（F15）
            return
          }
          const sent: Record<string, unknown> = {}
          for (const [f, e] of Object.entries(edits)) if (e) sent[f] = e.value
          await discardPendingRow('vitals', old, undefined, seenVers(oldPending, sent))
          const rest = { ...vitalConflictsRef.current }
          delete rest[id]
          writeHeld(rest) // 保存成功・送信待ちへ渡し終えた（R-D）
          if (res === 'queued') {
            show(queuedMsg())
            return
          }
          setReload((n) => n + 1)
        } catch (err) {
          // 拒否された（例外）: 控えは画面に残し、元の送信待ちも残す（R-D・F5）。この冪等キーの送信待ちは外す
          // （日報に出せない行を残さない）
          void discardPendingRow('vitals', target)
          show(`▲ ${errText(err)}`)
        }
      })
    },
    [actorId, markSelfWrite, onStale, show, vitalQueue, writeHeld],
  )

  /** 行が見当たらない控えを取り下げる（〔取り下げる〕＝利用者の明示的な取り下げ・R-D） */
  const dropOrphan = useCallback(
    (id: number) => {
      // 利用者の明示的な取り下げ。送信待ちで止まっていた値も、画面が見せていた版だけ外す（第3段 #9）
      const c = vitalConflictsRef.current[id]
      const target = vitalTargetOf(id)
      void discardPendingRow('vitals', target, undefined, seenVers(pendingRow('vitals', target), editValues(c?.edits ?? {})))
      const rest = { ...vitalConflictsRef.current }
      delete rest[id]
      writeHeld(rest)
    },
    [writeHeld],
  )

  /**
   * くらべて選ぶの送信（〔先の値を残す〕〔自分の値で直す〕〔両方残す〕）。通常の保存と同じ行ごとの順番待ちに通し、
   * 送る前と後に自分の書込の印を付ける（その間の変更通知・取り置きで、選び直した後の行を古い値で描き直さない＝指摘 L2）。
   * 送信待ちで止まっている値の取り下げ・送り直しは ConflictResolver が db.ts へ頼む
   */
  const runResolverJob = useCallback(
    (id: number, job: () => Promise<void>) =>
      vitalQueue(String(id), async () => {
        markSelfWrite()
        try {
          await job()
        } finally {
          markSelfWrite()
        }
      }),
    [markSelfWrite, vitalQueue],
  )

  /** くらべて選ぶ画面で選んだ結果: その行を最新で描き直し、競合の控えと一言を消す */
  const onVitalResolved = useCallback(
    (r: ConflictResolution) => {
      const id = compareVitalId
      setCompareVitalId(null)
      if (id === null) return
      const c = vitalConflictsRef.current[id]
      if (!c) return
      if (r.choice === 'reload') {
        if (r.latest === null) {
          // 先の記録が見つからない（取り消された等）。控えは消さず「行が無い控え」として欄の下に出す
          writeHeld({ ...vitalConflictsRef.current, [id]: { ...c, mode: 'orphan' } })
          focusAfterResolve(orphanId(day, id))
        } else {
          // 〔最新を読み込む〕の経路でもフォーカスをその行の氏名へ移す（再審 指摘8）
          focusAfterResolve(vitalNameId(day, c.rowKey))
        }
        // 控えは残したまま最新に取り直す（取り直した後の裁きで「未保存」なら〔保存し直す〕で送れる）
        markSelfWrite()
        setReload((n) => n + 1)
        return
      }
      // 送信待ちで止まっていた値の取り下げ・送り直しは ConflictResolver が済ませている
      const rest = { ...vitalConflictsRef.current }
      delete rest[id]
      writeHeld(rest)
      if (r.choice === 'both') {
        // 両方残すで足した行を出すため、この日の取り置きを捨ててから読み直す
        markSelfWrite()
        setReload((n) => n + 1)
      }
      const latest = r.latest as Vital | null
      if (latest) {
        replaceVital(latest)
        savedVitalRef.current.set(latest.id, latest)
      }
      // 〔くらべて選ぶ〕が消えるので、フォーカスをその行の氏名へ移す（body へ落とさない）
      focusAfterResolve(vitalNameId(day, c.rowKey))
      if (r.queued) {
        setRowStatus(c.rowKey, { tone: 'warn', text: queuedMsg() })
        return
      }
      setRowStatus(c.rowKey, null)
    },
    [compareVitalId, day, markSelfWrite, replaceVital, setRowStatus, writeHeld],
  )

  // 止まっている入力（競合・未保存・行が無い控え）を、アプリ内の画面移動・再読み込み・タブを閉じる時の確認に登録する
  useEffect(() => registerUnsaved(() => Object.keys(vitalConflictsRef.current).length > 0), [])

  /** 新しいバイタル行（発熱者・他症状者）を1件登録する */
  const insertVitalRow = useCallback(
    async (
      rowKey: string,
      residentId: number,
      kind: 'observation' | 'symptom',
      fields: Partial<Omit<Vital, 'id' | 'rev' | 'resident_id' | 'measured_on' | 'kind'>>,
      draftKey: string | null,
    ) => {
      if (!guardVital(rowKey)) return
      // 値が1つも無い行は作らない（空欄の確定＝null だけの patch で空行ができるのを防ぐ）
      if (!hasVitalValue(fields)) {
        setRowStatus(rowKey, { tone: 'warn', text: MSG_EMPTY_VITAL })
        return
      }
      // 応答待ちの行に重ねて確定が来た場合。保存済みの枠は入力欄に値が残らないので、
      // 黙って捨てずに「もう一度入力してほしい」ことを伝える
      if (savingRef.current.has(rowKey)) {
        setRowStatus(rowKey, { tone: 'warn', text: MSG_BUSY_VITAL })
        return
      }
      savingRef.current.add(rowKey)
      setRowStatus(rowKey, null)
      // 新しい行は冪等キー（client_key）で指す（同じ入力を何度送っても1行に収まる）
      const target = { routine: false as const, clientKey: newClientKey(), residentId, day, kind }
      try {
        markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
        // 入っている欄だけを送る
        const edits: CellEditInput<VitalCellField> = {}
        const src = fields as Record<string, unknown>
        for (const f of ['measured_at', 'temp', 'sys_bp', 'dia_bp', 'pulse', 'spo2', 'symptom'] as const) {
          const val = src[f]
          if (val !== null && val !== undefined && val !== '') edits[f] = { value: val, base: null }
        }
        const res = await saveVitalEdits(target, edits, { fill: { recorded_by: actorId } })
        if (res === 'queued') {
          if (draftKey !== null) patchVitalDraft(draftKey, { locked: true })
          setRowStatus(rowKey, { tone: 'warn', text: isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED })
          return
        }
        // 書かずに止めた（新しい冪等キーなので通常は来ない。止まっている行へまとめた時も同じ）。
        // 更新の競合と同じ扱い＝下書きを残す
        const saved = res.row
        if (res.conflicts.length > 0 || res.held === true || saved === null) {
          setRowStatus(rowKey, { tone: 'danger', text: `▲ ${ERR_CONFLICT}` })
          onStale() // 文言が案内する〔最新に更新〕を出す（F15）
          return
        }
        if (draftKey !== null) setVitalDrafts((prev) => prev.filter((d) => d.key !== draftKey))
        if (!stillOnDay(day)) {
          // 応答を待つ間に日付を送られた。保存はできているので、今の画面には足さずに伝える
          show(MSG_SAVED_OTHER_DAY)
          return
        }
        // 下書き行はいま消したので、保存済み行が使うキーへ付け替える。
        // rowKey（＝下書きのキー）のままだと「✓ 保存しました」を描画する行がもう無く、
        // 新規の発熱者・他症状者だけ保存の結果が一切出ない（申し送り・外出は付け替え済み）。
        // 数え直す一覧は replaceVital の反映前＝この1件を足す前のものを使う
        const savedKey =
          draftKey === null
            ? rowKey
            : kind === 'symptom'
              ? `s${saved.id}`
              : feverRowKey(saved, observationsRef.current)
        replaceVital(saved)
        saveOk(savedKey)
      } catch (err) {
        // 拒否された（例外）: 入力は下書きの行に残っている（ロックしていない）ので、この冪等キーの送信待ちは外す
        // （まだ行の無い新しい行は日報に出せず、送信待ちに残すと見えないまま「未送信」に数え続けるため）
        void discardPendingRow('vitals', target)
        setRowStatus(rowKey, { tone: 'danger', text: `▲ ${errText(err)}` })
      } finally {
        savingRef.current.delete(rowKey)
      }
    },
    [
      actorId,
      day,
      guardVital,
      markSelfWrite,
      onStale,
      patchVitalDraft,
      replaceVital,
      saveOk,
      setRowStatus,
      show,
      stillOnDay,
    ],
  )

  // ── 外出・外泊 ─────────────────────────────────────────────

  const addOutingDraft = useCallback(
    (kind: OutingKind) => {
      // 封鎖中と「確認できていない」で理由文を出し分ける（blockedReason）
      if (!enabled) {
        show(blockedReason)
        return
      }
      const key = nextKey('od')
      setOutingDrafts((prev) => [...prev, emptyOutingDraft(key, kind)])
    },
    [blockedReason, enabled, nextKey, show],
  )

  const patchOutingDraft = useCallback((key: string, patch: Partial<OutingDraft>) => {
    setOutingDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  }, [])

  /** 追加した空行の取り消し。書きかけがある行は Undo を出す */
  const removeOutingDraft = useCallback(
    (key: string) => {
      const draft = outingDrafts.find((d) => d.key === key)
      // 送信待ちに退避済みの行は消さない（消しても後から登録されて復活するため）
      if (draft?.locked) {
        setRowStatus(key, { tone: 'warn', text: `▲ ${MSG_LOCKED_DELETE}` })
        return
      }
      setOutingDrafts((prev) => prev.filter((d) => d.key !== key))
      setRowStatus(key, null)
      if (!draft) return
      const dirty =
        draft.place.trim() !== '' ||
        draft.startAt !== '' ||
        draft.endText !== '' ||
        draft.companion.trim() !== ''
      if (dirty) show('入力中の行を取り消しました', () => setOutingDrafts((prev) => [...prev, { ...draft, did: newDraftId() }]))
    },
    [outingDrafts, setRowStatus, show],
  )

  /** 下書きの外出・外泊を登録する（対象＋いずれかの記入がそろった時点） */
  const saveOutingDraft = useCallback(
    async (draft: OutingDraft) => {
      const key = draft.key
      if (draft.residentId == null) return
      if (!guard(key)) return
      // 応答待ちの間に「登録」を押し直された場合（入力は下書きに残っている）
      if (savingRef.current.has(key)) {
        setRowStatus(key, { tone: 'warn', text: MSG_BUSY })
        return
      }
      const start = parseHM(draft.startAt)
      if (!start.ok) {
        setRowStatus(key, { tone: 'danger', text: start.message })
        return
      }
      const end = parseDayTime(draft.endText, day)
      if (!end.ok) {
        setRowStatus(key, { tone: 'danger', text: end.message })
        return
      }
      savingRef.current.add(key)
      setRowStatus(key, null)
      try {
        markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
        const res = await insertOuting({
          resident_id: draft.residentId,
          kind: draft.kind,
          start_on: day,
          start_at: start.value,
          end_on: end.on,
          end_at: end.at,
          companion: draft.companion.trim() === '' ? null : draft.companion.trim(),
          // 外出先・宿泊先は行き先の自由記述として note 列へ入れる
          note: draft.place.trim() === '' ? null : draft.place.trim(),
          recorded_by: actorId,
        })
        if (res === 'queued') {
          patchOutingDraft(key, { locked: true })
          setRowStatus(key, { tone: 'warn', text: isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED })
          return
        }
        setOutingDrafts((prev) => prev.filter((d) => d.key !== key))
        // 期間で各日に出る行なので、同じ画面の他の日（外泊の続きの日）にも配り、期間に掛かる取り置きを捨てる（F65）
        onOutingChanged({ before: null, after: res })
        if (!stillOnDay(day)) {
          // 応答を待つ間に日付を送られた。保存はできているので、今の画面には足さずに伝える
          show(MSG_SAVED_OTHER_DAY)
          return
        }
        // 同じ id が既に入っていれば入れ替える（再読込と行き違っても行が2つにならない）
        savedSeqRef.current += 1
        setOutings((prev) => [...prev.filter((o) => o.id !== res.id), res])
        saveOk(`o${res.id}`)
      } catch (err) {
        setRowStatus(key, { tone: 'danger', text: `▲ ${errText(err)}` })
      } finally {
        savingRef.current.delete(key)
      }
    },
    [
      actorId,
      day,
      guard,
      markSelfWrite,
      onOutingChanged,
      patchOutingDraft,
      saveOk,
      setRowStatus,
      show,
      stillOnDay,
    ],
  )

  /** 帰着（到着日時）の後追い記入。end_on / end_at だけを送る */
  const commitOutingEnd = useCallback(
    (o: Outing, raw: string) => {
      const key = `o${o.id}`
      if (!guard(key)) return
      const parsed = parseDayTime(raw, day)
      if (!parsed.ok) {
        setRowStatus(key, { tone: 'danger', text: parsed.message })
        return
      }
      if (parsed.on === null) {
        setRowStatus(key, {
          tone: 'danger',
          text: '▲ 到着は空にできません。「10:30」または「8/30 10:30」のように入力してください',
        })
        return
      }
      const endOn = parsed.on
      const endAt = parsed.at
      setRowStatus(key, null)
      void (async () => {
        try {
          markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
          const res = await setOutingEnd(o.id, o.rev, endOn, endAt)
          if (res === 'conflict') {
            setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_CONFLICT}` })
            // 文言が案内する〔最新に更新〕を出す（他の端末の変更の通知は届く保証が無い＝通知を待たない・F10/F15）
            onStale()
            return
          }
          if (res === 'queued') {
            // 記入したとおりに帰着を出したまま送信待ちにする（値を巻き戻さない）
            const shown = { ...o, end_on: endOn, end_at: endAt }
            savedSeqRef.current += 1
            setOutings((prev) => prev.map((x) => (x.id === o.id ? shown : x)))
            // 同じ画面の他の日（外泊の続きの日）にも同じ値を配る（F65。版は変えない＝送信待ちと同じ版）
            onOutingChanged({ before: o, after: shown })
            setRowStatus(key, { tone: 'warn', text: queuedMsg() })
            return
          }
          savedSeqRef.current += 1
          setOutings((prev) => prev.map((x) => (x.id === o.id ? res : x)))
          // 帰着を延ばした・早めた結果を、同じ画面の他の日へ配る（新しい版がそろう＝他の日の行から直しても偽の競合にならない・F65）
          onOutingChanged({ before: o, after: res })
          saveOk(key)
        } catch (err) {
          setRowStatus(key, { tone: 'danger', text: `▲ ${errText(err)}` })
        }
      })()
    },
    [day, guard, markSelfWrite, onOutingChanged, onStale, saveOk, setRowStatus],
  )

  /**
   * 外出・外泊の行を消す（氏名欄の「✕」・2026-10-09 指示。申し送りの deleteNoteRow と同じ作法）。
   * 書きかけ（空の行を含む）は取り消し（removeOutingDraft＝送信待ちの行は消さない）。
   * 保存済みは確認ダイアログを挟み、rev 照合の soft delete で消す（読んだ後に他の端末が直していれば消さない）
   */
  const deleteOutingRow = useCallback(
    (key: string) => {
      if (outingDrafts.some((d) => d.key === key)) {
        removeOutingDraft(key)
        return
      }
      const o = outings.find((x) => `o${x.id}` === key)
      if (!o) return
      if (!guard(key)) return
      askConfirm({
        title: 'この行を削除しますか',
        body: '削除すると一覧から消えます（記録は復元できません）。よろしければ「削除する」を押してください。',
        confirmLabel: '削除する',
        onConfirm: () => {
          setConfirm(null)
          void (async () => {
            try {
              markSelfWrite() // この日の取り置きを捨てる（自分の書込の通知は db.ts の isSelfWrite が行と版で見分ける・F11）
              const res = await softDeleteOuting(o.id, o.rev)
              if (res === 'conflict') {
                // 他の端末が先に直した（帰着の記入など）。消さずに知らせ、文言が案内する〔最新に更新〕を出す（F10/F15）
                setRowStatus(key, { tone: 'danger', text: `▲ ${ERR_CONFLICT}` })
                onStale()
                return
              }
              // 送信待ちに退避した削除も一覧からは外す（押した操作のとおりに見せる。電波が戻れば自動で送られる）
              savedSeqRef.current += 1
              setOutings((prev) => prev.filter((x) => x.id !== o.id))
              // 同じ画面の他の日（外泊の続きの日）からも外す（F65）
              onOutingChanged({ before: o, after: null })
              setRowStatus(key, null)
              show(res === 'queued' ? queuedMsg() : '削除しました')
            } catch (err) {
              setRowStatus(key, { tone: 'danger', text: `▲ ${errText(err)}` })
            }
          })()
        },
      })
    },
    [askConfirm, guard, markSelfWrite, onOutingChanged, onStale, outingDrafts, outings, removeOutingDraft, setRowStatus, show],
  )

  // ── ピッカーの結果を配る ───────────────────────────────────

  const onPickResident = useCallback(
    (id: number | null) => {
      const target = residentPick
      setResidentPick(null)
      if (!target) return
      if (target.for === 'noteTarget') {
        // 控え（ref）から読む（描画の前に書きかけが登録できた行へ置き換わっていても、行き先を取り違えない）
        const draft = noteDraftsRef.current.find((d) => d.key === target.key)
        if (draft) {
          patchDraftOrRegistration(target.key, { residentId: id, targetPicked: true })
          return
        }
        // まとめた行（同じ方の記録・2026-10-15）の対象欄: まとめた記録の全部を選び直す（記録ごとに送る）
        if (target.key.startsWith('gids:')) {
          const ids = target.key.slice(5).split(',').map(Number)
          const list = notesRef.current.filter((n) => ids.includes(n.id))
          if (list.length === 0) show(MSG_PICK_LOST)
          for (const n of list) void updateNoteCell(n, { resident_id: id })
          return
        }
        const note = notesRef.current.find((n) => `n${n.id}` === target.key)
        if (note) void updateNoteCell(note, { resident_id: id })
        // 行き先が見つからない（開いている間に行が保存・削除された）。黙って捨てない
        else show(MSG_PICK_LOST)
        return
      }
      if (id == null) return // 以下のブロックは「全体」を持たない
      if (target.for === 'vitalTarget') {
        patchVitalDraft(target.key, { residentId: id })
        return
      }
      if (target.for === 'outingTarget') {
        // 登録は行末の「登録」を押した時だけ（途中の記入を取りこぼさない）
        patchOutingDraft(target.key, { residentId: id })
      }
    },
    [
      patchDraftOrRegistration,
      patchOutingDraft,
      patchVitalDraft,
      residentPick,
      show,
      updateNoteCell,
    ],
  )

  const onPickStaff = useCallback(
    (id: number) => {
      const target = staffPick
      setStaffPick(null)
      if (!target) return
      if (target.for === 'attendance') {
        addAttendance(id, target.role)
        return
      }
      if (target.for === 'noteReporter') {
        // 控え（ref）から読む（onPickResident と同じ）
        const draft = noteDraftsRef.current.find((d) => d.key === target.key)
        if (draft) {
          patchDraftOrRegistration(target.key, { reporterId: id, reporterName: null, reporterNameLost: false, reporterPicked: true })
          return
        }
        const note = notesRef.current.find((n) => `n${n.id}` === target.key)
        // 名前もいつも空にして送る（送信待ちに書いた名前が残っていても、職員と名前が両方残らない・0058）
        if (note) void updateNoteCell(note, { reporter_id: id, reporter_name: null })
        // 行き先が見つからない（開いている間に行が保存・削除された）。黙って捨てない
        else show(MSG_PICK_LOST)
      }
    },
    [addAttendance, patchDraftOrRegistration, show, staffPick, updateNoteCell],
  )

  /**
   * 〔記入者を消す〕（申し送りの記入者を選ぶ時だけ出す・2026-09-29 本人裁定）。書きかけは記入者を空に、
   * 保存済みの行は記入者を空にする変更を送信待ち → apply_note_edits で送る（選ぶ時と同じ経路）
   */
  const onClearReporter = useCallback(() => {
    const target = staffPick
    setStaffPick(null)
    if (!target || target.for !== 'noteReporter') return
    const draft = noteDraftsRef.current.find((d) => d.key === target.key)
    if (draft) {
      patchDraftOrRegistration(target.key, { reporterId: null, reporterName: null, reporterNameLost: false, reporterPicked: false })
      return
    }
    const note = notesRef.current.find((n) => `n${n.id}` === target.key)
    if (note) void updateNoteCell(note, { reporter_id: null, reporter_name: null })
    else show(MSG_PICK_LOST)
  }, [patchDraftOrRegistration, show, staffPick, updateNoteCell])

  /**
   * 一覧に無い名前を記入者にする（応援・実習生など・2026-11-07 本人指示・0058）。書きかけは名前を持ち（端末の控えには残さない）、
   * 保存済みの行は「職員を空・名前を書く」変更を選び直しと同じ経路で送る
   */
  const onFreeReporter = useCallback(
    (name: string) => {
      const target = staffPick
      setStaffPick(null)
      if (!target || target.for !== 'noteReporter') return
      const draft = noteDraftsRef.current.find((d) => d.key === target.key)
      if (draft) {
        patchDraftOrRegistration(target.key, { reporterId: null, reporterName: name, reporterNameLost: false, reporterPicked: true })
        return
      }
      const note = notesRef.current.find((n) => `n${n.id}` === target.key)
      if (note) void updateNoteCell(note, { reporter_id: null, reporter_name: name })
      else show(MSG_PICK_LOST)
    },
    [patchDraftOrRegistration, show, staffPick, updateNoteCell],
  )

  /**
   * 申し送りの記入者を選ぶ窓に先に出す職員＝この日の出勤者の欄に名前を入れた職員（2026-11-07 代表者の決定）。
   * 夜勤の行は今までどおり全員（夜勤の記入者は空欄のまま・出勤者の欄に夜勤の区別が無い）。出勤者が0人の日も全員
   */
  const reporterPick =
    staffPick?.for === 'noteReporter'
      ? reporterPrimary(
          noteDraftsRef.current.find((d) => d.key === staffPick.key)?.shift ??
            notesRef.current.find((n) => `n${n.id}` === staffPick.key)?.shift ??
            null,
          staff,
          attendance,
          day,
        )
      : null

  // ── 表示用の仕分け ─────────────────────────────────────────

  /**
   * 画面に出す申し送り＝サーバーの行に送信待ちの値を重ねたもの（2026-09-29・M2。〔最新に更新〕・再読み込みの後も
   * 送信待ちの本文を出す）。notes（サーバーの生の値）は基準に使うので書き換えない。
   * 送信待ちの削除（止まっていないもの）は押した操作のとおり一覧から外す（止まった削除は印つきで残す）
   */
  const shownNotes = useMemo(
    () =>
      notes
        .filter((n) => {
          const p = pendingNotes.get(n.id)
          return !(p && p.state === 'pending' && Object.prototype.hasOwnProperty.call(p.values, 'deleted_at'))
        })
        .map((n) => overlayNote(n, pendingNotes.get(n.id)?.values)),
    [notes, pendingNotes],
  )
  const dayNotes = useMemo(() => shownNotes.filter((n) => n.shift === 'day' && !n.after16), [shownNotes])
  const lateNotes = useMemo(() => shownNotes.filter((n) => n.shift === 'day' && n.after16), [shownNotes])
  const careNotes = useMemo(() => shownNotes.filter((n) => n.shift === 'daycare'), [shownNotes])
  const nightNotes = useMemo(() => shownNotes.filter((n) => n.shift === 'night'), [shownNotes])
  const noteIdSet = useMemo(() => new Set(notes.map((n) => n.id)), [notes])

  // ── 検索（2026-10-15 仕様 §1）: 記録ごとの比べる文字は記録・名簿が変わった時だけ作る（語を打つたびに作り直さない）。
  //    対象は本文・対象者の表示名と氏名・記入者名（全体連絡は「スタッフへ（全体）」）
  const searchHaystacks = useMemo(() => {
    const m = new Map<number, string>()
    for (const n of shownNotes) {
      const r = n.resident_id === null ? undefined : residentById.get(n.resident_id)
      const target = n.resident_id === null ? 'スタッフへ（全体）' : noteTargetName(r, n.resident_id)
      const reporter = reporterLabel(n, (id) => staffById.get(id)?.name ?? null) || null
      m.set(n.id, noteSearchText([n.body, target, r?.name, reporter]))
    }
    return m
  }, [shownNotes, residentById, staffById])
  const searchMatched = useMemo(
    () => searchMatchedIds(shownNotes, searchHaystacks, searchTerms),
    [shownNotes, searchHaystacks, searchTerms],
  )
  // 分類で抽出の一覧の材料（この日の画面に出している申し送り）を親へ渡す。枠が外れたら外す
  useEffect(() => {
    onNotesShown(day, phase === 'ready' ? shownNotes : null)
  }, [day, onNotesShown, phase, shownNotes])
  useEffect(() => () => onNotesShown(day, null), [day, onNotesShown])

  /** 欄のロックの表示（lockSig は親が時刻で作る。解除はこの枠の状態） */
  const lockViewOf = (i: number): NoteLockView => {
    const x = NOTE_SECTION_ORDER[i]
    return { locked: lockSig[i] === '1', unlocked: unlocked.has(x.sec), label: lockState(day, x.shift, x.after16).label }
  }
  const lockViews = [lockViewOf(0), lockViewOf(1), lockViewOf(2), lockViewOf(3)]
  /** 〔ロック解除〕（事務所・管理者のログインの時だけ渡す＝現場のログインには DOM にも出さない） */
  const unlockFor = (i: number): (() => void) | undefined =>
    canUnlock ? () => toggleUnlock(NOTE_SECTION_ORDER[i].sec) : undefined

  const feverRows = useMemo(
    () => buildFeverRows(observations, residentOrder),
    [observations, residentOrder],
  )
  const symptomRows = useMemo(
    () =>
      symptoms
        .slice()
        .sort(
          (a, b) =>
            (residentOrder.get(a.resident_id) ?? Number.MAX_SAFE_INTEGER) -
              (residentOrder.get(b.resident_id) ?? Number.MAX_SAFE_INTEGER) || a.id - b.id,
        ),
    [symptoms, residentOrder],
  )
  const outRows = useMemo(() => outings.filter((o) => o.kind === 'outing'), [outings])
  const stayRows = useMemo(() => outings.filter((o) => o.kind === 'overnight'), [outings])

  // ── 0件の付帯ブロックを画面で1行にまとめる（2026-10-31 本人裁定）──────────
  // 条件は foldedSides（純関数）。空行（MIN_ROWS）は作ったまま CSS で隠す（.dsheet-fold・画面だけ）＝紙は今のとおり全ブロック＋空行。
  // 空行は値が入るまで保存しない・書きかけにも数えないので、記録・書きかけの判定・切り替え前の確認（leaveGuard）は変わらない
  const folded = useMemo(
    (): Record<SideKind, boolean> =>
      foldedSides({
        shown: shownSides,
        counts: { outing: outRows.length, overnight: stayRows.length, fever: feverRows.length, symptom: symptomRows.length },
        outingDrafts,
        vitalDrafts,
        heldKinds: Object.values(vitalConflicts).map((c) => c.base.kind),
        status,
      }),
    [shownSides, outRows.length, stayRows.length, feverRows.length, symptomRows.length, outingDrafts, vitalDrafts, vitalConflicts, status],
  )
  // 画面に出たブロックを控える（次の描画からは0件に戻っても畳まない＝入力中のセルごと隠れない・2026-10-31 反証レビュー）
  useEffect(() => {
    if (phase !== 'ready') return
    const add = SIDE_FOLD_ORDER.map((x) => x.kind).filter((k) => !folded[k] && !shownSides.has(k))
    if (add.length === 0) return
    setShownSides((cur) => {
      const next = new Set(cur)
      for (const k of add) next.add(k)
      return next
    })
  }, [phase, folded, shownSides])
  /** まとめた1行の〔＋行〕: そのブロックを開き（空行1本はもう作ってある）、その空行の氏名の欄へフォーカスを移す */
  const unfold = useCallback(
    (kind: SideKind) => {
      setShownSides((cur) => new Set(cur).add(kind))
      window.requestAnimationFrame(() => {
        const sec = document.getElementById(foldSectionId(day, kind))
        const btn = sec?.querySelector<HTMLButtonElement>('button[aria-label="対象の利用者を選ぶ"]:not(:disabled)')
        btn?.focus()
      })
    },
    [day],
  )

  const manager = attendance.find((a) => a.role === 'manager') ?? null
  const workers = attendance.filter((a) => a.role !== 'manager')
  // 未読の人の赤い氏名枠（今日の日報の出勤者・施設長の欄だけ・2026-11-19 代表者の指示）。前日までの日報に ✔ の無い日があり、
  // 今の時刻がその人の今日の出勤時刻（30分前ではなく出勤時刻そのもの）以降の人。決まりは lib/attendanceAuto.ts の attendRedDays
  const attendRed = useMemo(
    () =>
      attendRedDays({
        day,
        today,
        nowMin,
        ids: attendance.map((a) => a.staff_id),
        people: unreadSummary?.people,
        duty: unreadSource.duty?.get(today) ?? readChecks.fac?.get(today) ?? null,
      }),
    [day, today, nowMin, attendance, unreadSummary, unreadSource.duty, readChecks.fac],
  )

  // 確認欄に並べる人（2026-11-19 代表者の指示・lib/readCheck.ts の buildCheckPanel）。夜勤入りの人は当日の日報から、
  // 日勤の人は前日までの日報に並ぶ。デイ職員（主の区分が通所）は並べない
  const checkPanel = useMemo(
    () =>
      buildCheckPanel({
        day,
        today,
        staff,
        duty: readChecks.fac,
        checkedIds: readChecks.checks.get(day) ?? new Set<number>(),
        rosterKeys: readChecks.rosterKeys,
        dayKeys: readChecks.dayKeys,
        nowMin,
      }),
    [day, today, staff, readChecks.fac, readChecks.checks, readChecks.rosterKeys, readChecks.dayKeys, nowMin],
  )

  /** この日に保存されている記録の数（0 のときは空状態の一言を出す） */
  const savedRows =
    notes.length + observations.length + symptoms.length + outings.length + attendance.length

  // ── 空行の補充（実物のスプシは固定行数）───────────────────
  // 保存済み＋「＋行」で足した行が MIN_ROWS に満たない間だけ、空の入力行を足す。
  // 空行は値が入るまで保存しない（空データを作らない）ので、記録は増えない。
  useEffect(() => {
    if (phase !== 'ready') return
    const needOuting =
      MIN_ROWS.outing - outRows.length - outingDrafts.filter((d) => d.kind === 'outing').length
    const needStay =
      MIN_ROWS.overnight -
      stayRows.length -
      outingDrafts.filter((d) => d.kind === 'overnight').length
    if (needOuting <= 0 && needStay <= 0) return
    const add: OutingDraft[] = []
    for (let i = 0; i < needOuting; i++) add.push(emptyOutingDraft(nextKey('od'), 'outing'))
    for (let i = 0; i < needStay; i++) add.push(emptyOutingDraft(nextKey('od'), 'overnight'))
    setOutingDrafts((prev) => [...prev, ...add])
  }, [phase, outRows.length, stayRows.length, outingDrafts, nextKey])

  useEffect(() => {
    if (phase !== 'ready') return
    const needFever =
      MIN_ROWS.fever - feverRows.length - vitalDrafts.filter((d) => d.kind === 'observation').length
    const needSymptom =
      MIN_ROWS.symptom - symptomRows.length - vitalDrafts.filter((d) => d.kind === 'symptom').length
    if (needFever <= 0 && needSymptom <= 0) return
    const add: VitalDraft[] = []
    for (let i = 0; i < needFever; i++) add.push(emptyVitalDraft(nextKey('vd'), 'observation'))
    for (let i = 0; i < needSymptom; i++) add.push(emptyVitalDraft(nextKey('vd'), 'symptom'))
    setVitalDrafts((prev) => [...prev, ...add])
  }, [phase, feverRows.length, symptomRows.length, vitalDrafts, nextKey])

  // 申し送りは「保存済みの行の下に、いつでも空行が1本ある」形にする
  // （セルに直接書き込む運用なので、記入のたびに「＋行」を押させない）。
  // 付帯ブロックと違って**保存済みの件数は数に入れない**＝末尾の空行が消えない
  useEffect(() => {
    if (phase !== 'ready') return
    const add: NoteDraft[] = []
    const fill = (shift: Shift, after16: boolean) => {
      const have = noteDrafts.filter((d) => d.shift === shift && d.after16 === after16).length
      for (let i = have; i < MIN_ROWS.note; i++) {
        // 記入者は空欄で始める（どの帯も。本人が選ぶまで自分を入れない・2026-09-29 本人裁定）
        add.push(emptyNoteDraft(nextKey('nd'), shift, after16, null))
      }
    }
    fill('day', false)
    fill('day', true)
    fill('daycare', false)
    fill('night', false)
    if (add.length === 0) return
    setNoteDrafts((prev) => [...prev, ...add])
  }, [phase, noteDrafts, nextKey])

  const vitalConflictIds = useMemo(() => {
    const out: Record<string, { id: number; mode: HeldVital['mode'] }[]> = {}
    for (const [id, c] of Object.entries(vitalConflicts)) {
      // 行が無い控えは欄の下にまとめて出す（OrphanVitals）。保存の順番待ちの控えにはボタンを出さない
      if (c.mode === 'orphan' || c.mode === 'pending') continue
      const list = out[c.rowKey] ?? []
      list.push({ id: Number(id), mode: c.mode })
      out[c.rowKey] = list
    }
    return out
  }, [vitalConflicts])

  /** 申し送りの対象の表示名（全体連絡は「スタッフへ（全体）」） */
  const noteTargetLabel = useCallback(
    (id: number | null): string => (id === null ? 'スタッフへ（全体）' : noteTargetName(residentById.get(id), id)),
    [residentById],
  )
  const openNoteResolve = useCallback(
    (note: Note) => setResolveNote({ id: note.id, label: `${fmtSheetDay(day)}・${noteTargetLabel(note.resident_id)}` }),
    [day, noteTargetLabel],
  )
  const openNoteHistory = useCallback(
    (note: Note) => setHistoryNote({ id: note.id, label: noteTargetLabel(note.resident_id) }),
    [noteTargetLabel],
  )
  /** くらべて選んだ・一覧で選んだ後: 送信待ちを引き直し、その行を読み直す */
  const onNoteResolved = useCallback(
    (r: NoteConflictResolution) => {
      const id = resolveNote?.id ?? null
      setResolveNote(null)
      refreshPendingNotes()
      if (id === null) return
      setRowStatus(`n${id}`, null)
      if (r.latest !== null) patchNote(id, r.latest)
      void fetchNoteRows([id])
        .then((rows) => {
          if (!aliveRef.current) return
          const row = rows[0]
          if (row) patchNote(id, row)
          else if (!r.queued) {
            savedSeqRef.current += 1
            setNotes((cur) => cur.filter((n) => n.id !== id))
          }
        })
        .catch(() => undefined)
      focusAfterResolve(`cl-note-row-${day}-${id}`)
    },
    [day, patchNote, refreshPendingNotes, resolveNote, setRowStatus],
  )

  const ctx: SheetCtx = {
    day,
    residentById,
    staffById,
    disabled: !enabled,
    status,
    setStatus: setRowStatus,
    openResident: setResidentPick,
    openStaff: setStaffPick,
    vitalConflictIds,
    onCompareVital: setCompareVitalId,
    onResaveVital: resaveHeldVital,
    orphans: Object.entries(vitalConflicts)
      .filter(([, c]) => c.mode === 'orphan')
      .map(([id, held]) => ({ id: Number(id), held })),
    onSaveOrphan: saveOrphanAsNew,
    onDropOrphan: dropOrphan,
    presence,
    canSchedule: canUnlock,
  }

  /** バイタル欄（発熱者・他症状者）の受け渡し。サーバー側の更新待ちの間はバイタルのセルだけ読み取り専用にする */
  const vitalCtx: SheetCtx = cellsMissing ? { ...ctx, disabled: true } : ctx

  /** くらべて選ぶ画面に渡す内容（開いている行の控えから作る） */
  const compareHeld = compareVitalId === null ? null : (vitalConflicts[compareVitalId] ?? null)
  const compareConflict = compareHeld !== null && compareHeld.mode === 'conflict' ? compareHeld : null
  const compareTarget: ConflictTarget | null =
    compareConflict === null || compareVitalId === null
      ? null
      : {
          table: 'vitals',
          residentId: compareConflict.base.resident_id,
          day: compareConflict.base.measured_on,
          kind: compareConflict.base.kind,
          vitalId: compareVitalId,
        }

  return (
    <>
      {/* ヘッダ（施設名・日勤/夜勤日報・出勤者1行・日付）。
          読み込み中・失敗中も出す＝どの日の枠かが常に分かるようにする */}
      <DayHeader
        ctx={ctx}
        day={day}
        actorId={actorId}
        manager={manager}
        workers={workers}
        empty={phase === 'ready' && savedRows === 0}
        importDay={phase === 'ready' ? importDay : undefined}
        thresholdsLate={thresholdsLate}
        onReselect={() => setReload((n) => n + 1)}
        othersHere={othersHere}
        onPickDay={onPickDay}
        onAddAttendance={(role) => {
          if (!enabled) {
            setRowStatus('attendance', { tone: 'warn', text: `▲ ${blockedReason}` })
            return
          }
          setStaffPick({ for: 'attendance', role })
        }}
        onRemoveAttendance={(staffId) => {
          if (!enabled) {
            setRowStatus('attendance', { tone: 'warn', text: `▲ ${blockedReason}` })
            return
          }
          removeAttendance(staffId)
        }}
        redDays={attendRed}
        onPickUnread={onPickUnread}
      />

      {/* 送れていない申し送り（この日の分。1件も無い時は何も出さない＝見た目は変わらない・2026-09-29 H1） */}
      <UnsentNotes
        style={NARROW_STICKY}
        day={day}
        noteIds={noteIdSet}
        actorId={actorId}
        // 名前の引き当てだけに使う（くらべて選ぶ画面の記入者名）＝在籍を問わない一覧（F48）
        staff={nameStaff}
        residentName={noteTargetLabel}
        onChanged={refreshPendingNotes}
      />

      {/* 日の表の中身だけの入れ物（画面の外にある日は描画を省く＝sheet.css の .dsheet-body・E）。
          日付の行・この日の上の窓（選択画面・確認・〔くらべて選ぶ〕）はこの外に置く */}
      <div className="dsheet-body">
        {/* 3状態。失敗したのは**この日だけ**で、他の日は読めたまま残る（部分表示） */}
        {phase === 'loading' && <LoadingBlock label={`${fmtSheetDay(day)}の申送を読み込んでいます…`} />}
        {phase === 'error' && (
          <ErrorBlock message={ERR_LOAD} onRetry={() => setReload((n) => n + 1)} />
        )}
        {/* この日の日報が読み込み中・失敗の間も〔未読者〕は出す（確認欄は読み終えてから・2026-11-19） */}
        {phase !== 'ready' && showUnread && (
          <UnreadOnlyPanel summary={unreadSummary} unreadSource={unreadSource} onPickDay={onPickUnread} />
        )}

        {phase === 'ready' && (
          <>
            <OutingBlock
              ctx={ctx}
              kind="outing"
              folded={folded.outing}
              rows={outRows}
              drafts={outingDrafts.filter((d) => d.kind === 'outing')}
              onAdd={() => addOutingDraft('outing')}
              onPatchDraft={patchOutingDraft}
              onRemoveDraft={removeOutingDraft}
              onDeleteRow={deleteOutingRow}
              onSaveDraft={saveOutingDraft}
              onCommitEnd={commitOutingEnd}
            />

            <OutingBlock
              ctx={ctx}
              kind="overnight"
              folded={folded.overnight}
              rows={stayRows}
              drafts={outingDrafts.filter((d) => d.kind === 'overnight')}
              onAdd={() => addOutingDraft('overnight')}
              onPatchDraft={patchOutingDraft}
              onRemoveDraft={removeOutingDraft}
              onDeleteRow={deleteOutingRow}
              onSaveDraft={saveOutingDraft}
              onCommitEnd={commitOutingEnd}
            />

            {/* 発熱者・他症状者の器（2026-10-31 本人裁定(1)）。16px では発熱者の3回分が iPad 横の表の幅に入らないので、
                この2つの表だけを器の中で横にずらす（申し送りは横スクロールなし）。器と箱の働きは画面だけ（sheet.css
                の .dsheet-hscroll・.dsheet-hscroll-in）＝印刷では何もしない入れ物で、紙は従来どおり */}
            <div className="dsheet-hscroll">
              {/* 2つとも畳んでいる日は箱に幅を持たせない（中身が無いのに横のスクロールバーが出ていた・2026-10-31 反証レビュー） */}
              <div
                className="dsheet-hscroll-in"
                style={folded.fever && folded.symptom ? undefined : ({ '--dsheet-fever-min-w': FEVER_MIN_W } as CSSProperties)}
              >
                <FeverBlock
                  ctx={vitalCtx}
                  folded={folded.fever}
                  rows={feverRows}
                  drafts={vitalDrafts.filter((d) => d.kind === 'observation')}
                  onAdd={() => addVitalDraft('observation')}
                  onPatchDraft={patchVitalDraft}
                  onRemoveDraft={removeVitalDraft}
                  onInsert={insertVitalRow}
                  onUpdate={updateVitalCell}
                  onDeleteSaved={deleteSavedVital}
                />

                <SymptomBlock
                  ctx={vitalCtx}
                  folded={folded.symptom}
                  rows={symptomRows}
                  drafts={vitalDrafts.filter((d) => d.kind === 'symptom')}
                  onAdd={() => addVitalDraft('symptom')}
                  onPatchDraft={patchVitalDraft}
                  onRemoveDraft={removeVitalDraft}
                  onInsert={insertVitalRow}
                  onUpdate={updateVitalCell}
                  onDeleteSaved={deleteSavedVital}
                />
              </div>
            </div>

            {/* 0件の付帯ブロックをまとめた1行（画面だけ・2026-10-31 本人裁定）。入力封鎖中は〔＋行〕を出さない */}
            <SideFoldSummary
              items={SIDE_FOLD_ORDER.filter((x) => folded[x.kind]).map((x) => ({
                ...x,
                onOpen:
                  (x.kind === 'fever' || x.kind === 'symptom' ? vitalCtx : ctx).disabled ? undefined : () => unfold(x.kind),
              }))}
            />

            <NoteBlock
              ctx={ctx}
              title="日勤申し送り"
              tone="note"
              rows={dayNotes}
              lock={lockViews[0]}
              onToggleUnlock={unlockFor(0)}
              matched={searchMatched}
              drafts={noteDrafts.filter((d) => d.shift === 'day' && !d.after16)}
              showReporter
              actorId={actorId}
              expanded={expanded}
              onToggleExpand={(k) => setExpanded((cur) => (cur === k ? null : k))}
              onAdd={() => addNoteDraft('day', false)}
              onCommitBody={commitNoteBody}
              onAbandonBody={abandonNoteBody}
              onPatchDraft={patchDraftOrRegistration}
              onUpdateNote={updateNoteCell}
              onDelete={deleteNoteRow}
              pending={pendingNotes}
              onResolve={openNoteResolve}
              onHistory={openNoteHistory}
              onTouch={touchNoteRow}
            />

            {/* 現行スプシの黒帯。ここから下は after16=true の記録。画面では出さない（2026-10-09 指示・sheet.css の .dsheet-late-band）、印刷は黒のまま */}
            <div
              className="dsheet-late-band flex items-center px-1 font-bold"
              style={{ minHeight: 'var(--sheet-row-h-note)' }}
            >
              ↓16時以降の記録
            </div>

            {/* dsheet-late-block: 16時以降の欄は列の見出し行（対象・内容…）を画面では出さない（2026-10-09 指示。真上の日勤の欄と同じ列） */}
            <NoteBlock
              ctx={ctx}
              className="dsheet-late-block"
              title="日勤申し送り（16時以降）"
              tone="late"
              rows={lateNotes}
              lock={lockViews[1]}
              onToggleUnlock={unlockFor(1)}
              matched={searchMatched}
              drafts={noteDrafts.filter((d) => d.shift === 'day' && d.after16)}
              showReporter
              actorId={actorId}
              expanded={expanded}
              onToggleExpand={(k) => setExpanded((cur) => (cur === k ? null : k))}
              onAdd={() => addNoteDraft('day', true)}
              onCommitBody={commitNoteBody}
              onAbandonBody={abandonNoteBody}
              onPatchDraft={patchDraftOrRegistration}
              onUpdateNote={updateNoteCell}
              onDelete={deleteNoteRow}
              pending={pendingNotes}
              onResolve={openNoteResolve}
              onHistory={openNoteHistory}
              onTouch={touchNoteRow}
            />

            {/* デイサービスは日勤・夜勤の申し送りと運営主体が違うので、上下に余白を入れて
                前後の欄から離す（2026-08-28 指示）。余白は日が変わる切れ目より狭い12px */}
            <NoteBlock
              ctx={ctx}
              className="dsheet-gap-block dsheet-island"
              title="デイサービス"
              tone="care"
              rows={careNotes}
              lock={lockViews[2]}
              onToggleUnlock={unlockFor(2)}
              matched={searchMatched}
              drafts={noteDrafts.filter((d) => d.shift === 'daycare')}
              showReporter
              actorId={actorId}
              expanded={expanded}
              onToggleExpand={(k) => setExpanded((cur) => (cur === k ? null : k))}
              onAdd={() => addNoteDraft('daycare', false)}
              onCommitBody={commitNoteBody}
              onAbandonBody={abandonNoteBody}
              onPatchDraft={patchDraftOrRegistration}
              onUpdateNote={updateNoteCell}
              onDelete={deleteNoteRow}
              pending={pendingNotes}
              onResolve={openNoteResolve}
              onHistory={openNoteHistory}
              onTouch={touchNoteRow}
            />

            {/* 夜勤申し送りもデイサービスの下から少し離し、濃く太い罫線で区切る（2026-10-09 指示）。
                画面では夜勤の欄をデイより左右に細くし、翌日との境目を分かりやすくする（2026-11-07 本人指示・sheet.css の .dsheet-island-night） */}
            <NoteBlock
              ctx={ctx}
              className="dsheet-sep-block dsheet-island-night"
              title="夜勤申し送り"
              tone="night"
              rows={nightNotes}
              lock={lockViews[3]}
              onToggleUnlock={unlockFor(3)}
              matched={searchMatched}
              drafts={noteDrafts.filter((d) => d.shift === 'night')}
              showReporter={false}
              actorId={actorId}
              expanded={expanded}
              onToggleExpand={(k) => setExpanded((cur) => (cur === k ? null : k))}
              onAdd={() => addNoteDraft('night', false)}
              onCommitBody={commitNoteBody}
              onAbandonBody={abandonNoteBody}
              onPatchDraft={patchDraftOrRegistration}
              onUpdateNote={updateNoteCell}
              onDelete={deleteNoteRow}
              pending={pendingNotes}
              onResolve={openNoteResolve}
              onHistory={openNoteHistory}
              onTouch={touchNoteRow}
            />

            {/* 確認欄（画面だけ・1日の枠の末尾。2026-11-19） */}
            <ReadCheckPanel
              day={day}
              panel={checkPanel}
              state={readChecks}
              actorId={actorId}
              unreadIds={unreadIds}
              summary={unreadSummary}
              unreadSource={unreadSource}
              onPickDay={onPickUnread}
              showUnread={showUnread}
            />
          </>
        )}
      </div>

      <ResidentPickerModal
        open={residentPick !== null}
        residents={residents}
        onPick={onPickResident}
        onClose={() => setResidentPick(null)}
        allowAll={residentPick?.for === 'noteTarget'}
        // 申し送りの対象を選ぶ時だけ「申し送りでの表示名」を主に出す。
        // 発熱者・他症状者・外出外泊の対象選びはマスタの氏名のまま（2026-09-01 指示の範囲）
        useNoteAlias={residentPick?.for === 'noteTarget'}
      />
      <StaffPickerModal
        open={staffPick !== null}
        // 施設長の欄は1名だけを候補にする（2026-09-05 指示）。
        // 設定が無い・その職員が名簿に居ない時は従来どおり全員を出す（選べなくしない）
        staff={
          staffPick?.for === 'attendance' &&
          staffPick.role === 'manager' &&
          managerStaffId !== null &&
          staff.some((s) => s.id === managerStaffId)
            ? staff.filter((s) => s.id === managerStaffId)
            : staff
        }
        // 申し送りの記入者は、この日の出勤者を先に出す（窓の「ほかの職員から選ぶ」で全員も出せる・2026-11-07）
        primary={reporterPick}
        onPick={onPickStaff}
        onClose={() => setStaffPick(null)}
        // 〔記入者を消す〕は申し送りの記入者を選ぶ時だけ（出勤者・施設長には出さない）
        onClear={staffPick?.for === 'noteReporter' ? onClearReporter : undefined}
        clearLabel="記入者を消す"
        // 一覧に無い名前は申し送りの記入者を選ぶ時だけ（出勤者・施設長には出さない・2026-11-07 本人指示）
        onFreeName={staffPick?.for === 'noteReporter' ? onFreeReporter : undefined}
        title={
          staffPick?.for === 'attendance'
            ? staffPick.role === 'manager'
              ? '施設長を選ぶ'
              : '出勤者を選ぶ'
            : '記入者を選ぶ'
        }
      />
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ''}
        body={confirm?.body}
        confirmLabel={confirm?.confirmLabel}
        danger
        onConfirm={() => confirm?.onConfirm()}
        onCancel={() => setConfirm(null)}
      />
      <ConflictResolver
        target={compareTarget}
        residentName={
          compareConflict === null
            ? ''
            : residentName(residentById.get(compareConflict.base.resident_id), compareConflict.base.resident_id)
        }
        // 見ていた値＝欄ごとの基準（編集を始めた時の値）／あなたの入力＝実際に編集した欄の値
        base={
          compareConflict === null
            ? {}
            : editBases(compareConflict.edits, compareConflict.base as unknown as Record<string, unknown>)
        }
        mine={compareConflict === null ? {} : editValues(compareConflict.edits)}
        actorId={actorId}
        // 名前の引き当てだけに使う（記録した人・変えた人の名前）＝在籍を問わない一覧（F48）
        staff={nameStaff}
        // 〔自分の値で直す〕〔両方残す〕の送信も、この行の保存の順番待ちに通す（構造規約 R-F）
        serialize={compareVitalId === null ? undefined : (job) => runResolverJob(compareVitalId, job)}
        // 両方残す: 発熱者・他症状者はその欄に並ぶよう同じ種別の行として残す
        bothKind={
          compareConflict === null || compareConflict.base.kind === 'routine'
            ? 'recheck'
            : compareConflict.base.kind
        }
        onClose={() => setCompareVitalId(null)}
        onResolved={onVitalResolved}
      />
      <NoteConflictResolver
        target={resolveNote}
        actorId={actorId}
        staff={nameStaff}
        residentName={noteTargetLabel}
        onClose={() => setResolveNote(null)}
        onResolved={onNoteResolved}
      />
      <NoteHistoryDialog
        noteId={historyNote?.id ?? null}
        label={historyNote?.label ?? ''}
        staffName={(id) => staffById.get(id)?.name ?? null}
        onClose={() => setHistoryNote(null)}
      />
    </>
  )
}

/**
 * 1日ぶんの枠は、渡すものが変わった時だけ描き直す（F64・2026-10-10）。親が描き直す原因（他の端末が欄を移った Presence・
 * トーストが出る／消える・案内の帯）のたびに、10日表示の全部の行（申し送り約340行）を描き直していた。
 * 親は、各日へ渡す Presence と「書いている他の端末」をその日の中身が変わった時だけ作り直し（presenceForDay・othersForDay）、
 * 関数は useCallback で固定している。枠の中の状態・購読（送信待ちの通知など）は枠が自分で持つので、親の描き直しに頼らない
 */
const DaySheetMemo = memo(DaySheet)

// ══════════════════════════════════════════════════════════════
// ブロック共通の受け渡し
// ══════════════════════════════════════════════════════════════

interface SheetCtx {
  day: string
  residentById: Map<number, Resident>
  staffById: Map<number, Staff>
  /** 入力封鎖中・観測できていない間は true（セルを読み取り専用にする） */
  disabled: boolean
  /** ロックだけで読み取り専用にしている（0071）。指示・決定事項の印はロックの後も付け外しできる（サーバーも印だけの更新は止めない） */
  lockOnly?: boolean
  status: Record<string, RowStatus>
  setStatus: (key: string, s: RowStatus | null) => void
  openResident: (t: PickTarget) => void
  openStaff: (t: PickTarget) => void
  /** 止まっているバイタル（行のキー → 行の id と状態の並び）。くらべて選ぶ・保存し直すのボタンを出す */
  vitalConflictIds: Record<string, { id: number; mode: HeldVital['mode'] }[]>
  /** 競合中のバイタルを「くらべて選ぶ」画面で開く */
  onCompareVital: (vitalId: number) => void
  /** 未保存で控えているバイタルの入力を保存し直す */
  onResaveVital: (vitalId: number) => void
  /** 行が見当たらない控え（欄の下に値とボタンを出す） */
  orphans: { id: number; held: HeldVital }[]
  onSaveOrphan: (vitalId: number) => void
  onDropOrphan: (vitalId: number) => void
  /** 他の端末がバイタルの欄を入力中かの表示と、この端末が欄に入った／離れたの通知（Presence） */
  presence: CellPresence
  /** 「予定」の分類を付け外しできるログイン（事務・管理者・2026-10-20 本人回答） */
  canSchedule: boolean
}

/**
 * 行が見当たらない控え（他の端末で行が取り消された）。控えが見えないまま確認だけが出続けないよう、
 * 欄の下に値と〔新しい行として保存〕〔取り下げる〕を出す（再審 指摘10）
 */
function OrphanVitals({ ctx, kind }: { ctx: SheetCtx; kind: 'observation' | 'symptom' }) {
  const list = ctx.orphans.filter((o) => (o.held.base.kind === 'symptom') === (kind === 'symptom'))
  if (list.length === 0) return null
  return (
    <div className="px-1 py-1">
      {list.map(({ id, held }) => {
        const name = residentName(ctx.residentById.get(held.base.resident_id), held.base.resident_id)
        const mine = heldMine(held)
        const fields = heldFields(held).filter((f) => Object.prototype.hasOwnProperty.call(mine, f))
        const values = describeHeldValues(mine, fields)
        const canSave = Object.keys(valuesForBoth(heldFields(held), mine as Record<string, unknown>)).length > 0
        return (
          <div key={id} className="mt-1 rounded border border-warn bg-warn-bg p-2">
            <p id={orphanId(ctx.day, id)} tabIndex={-1} className="text-base text-ink">
              <span aria-hidden="true">▲ </span>
              {name} の記録は他の端末で取り消されました。あなたの入力（{values || '値なし'}）はまだ保存していません。
            </p>
            <div className="mt-1 flex flex-wrap gap-gap">
              <button
                type="button"
                disabled={ctx.disabled || !canSave}
                onClick={() => ctx.onSaveOrphan(id)}
                aria-label={`${name} のまだ保存していない入力を新しい行として保存する`}
                className="min-h-tap rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
              >
                新しい行として保存
              </button>
              <button
                type="button"
                onClick={() => ctx.onDropOrphan(id)}
                aria-label={`${name} のまだ保存していない入力を取り下げる`}
                className="min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink"
              >
                取り下げる
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * 止まっているバイタルの行に出すボタン（既存の一言・「最新に更新」はそのまま残す）。
 * 競合中は〔くらべて選ぶ〕、食い違いが無くなって未保存の時は〔保存し直す〕
 */
function CompareVitalButtons({ ctx, rowKey, name }: { ctx: SheetCtx; rowKey: string; name: string }) {
  const items = ctx.vitalConflictIds[rowKey] ?? []
  if (items.length === 0) return null
  const nth = (i: number): string => (items.length > 1 ? `（${i + 1}件目）` : '')
  return (
    <p className="flex flex-wrap gap-gap px-1">
      {items.map((it, i) =>
        it.mode === 'conflict' ? (
          <button
            key={it.id}
            type="button"
            disabled={ctx.disabled}
            onClick={() => ctx.onCompareVital(it.id)}
            aria-label={`${name} のバイタルの食い違いをくらべて選ぶ${nth(i)}`}
            className="min-h-tap rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
          >
            くらべて選ぶ{items.length > 1 ? `（${i + 1}）` : ''}
          </button>
        ) : (
          <button
            key={it.id}
            type="button"
            disabled={ctx.disabled}
            onClick={() => ctx.onResaveVital(it.id)}
            aria-label={`${name} のまだ保存していないバイタルの入力を保存し直す${nth(i)}`}
            className="min-h-tap rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
          >
            保存し直す{items.length > 1 ? `（${i + 1}）` : ''}
          </button>
        ),
      )}
    </p>
  )
}

// ══════════════════════════════════════════════════════════════
// 日付バー
// ══════════════════════════════════════════════════════════════

/**
 * 日報の上部の操作（2026-09-29 本人指示「上部の操作を畳む作りも進めて」・チーフ裁定）。畳む仕組みは共通の器
 * （components/CollapsibleBar.tsx）。畳んだ形は〔‹〕〔日付（押すとカレンダー）〕〔›〕〔表示 ▾〕の1行、開いた形は
 * 今の操作の並びのまま＋〔畳む ▴〕。開閉は LS.dailyBarOpen に持つ。1行に収まらない時は日付を「9/29」に縮める
 */
function DailyTopBar({
  day,
  unit,
  onGo,
  onUnit,
  search,
}: {
  day: string
  unit: SheetUnit
  onGo: (iso: string) => void
  onUnit: (unit: SheetUnit) => void
  /** 右端の検索欄と〔分類で抽出〕（表題行に置けない時だけ渡る。畳んでも隠さない＝persistent。畳めない時は操作の行の右端） */
  search: ReactNode
}) {
  return (
    <CollapsibleBar
      storageKey={LS.dailyBarOpen}
      full={(extra) => <DateBar day={day} unit={unit} onGo={onGo} onUnit={onUnit} extra={extra} />}
      persistent={search ?? undefined}
      collapsed={(compact) => <CollapsedDateBar day={day} onGo={onGo} compact={compact} />}
      openLabel="表示と倍率の操作を開く"
      closeLabel="表示と倍率の操作を畳む"
    />
  )
}

/** 表題行の日付バーを「狭い」と扱う置ける幅（px）。CollapsibleBar の狭い画面の境目（480px）と同じ */
const HEADER_BAR_NARROW_PX = 480

/**
 * 表題行（App のヘッダ）に置く日付バー（2026-10-31 本人裁定・案C「上部を1段に」）。アプリの見出し（日報＋施設名）の右に
 * 〔‹〕〔日付（押すとカレンダー）〕〔›〕〔今日へ〕〔10日〕〔1日〕〔文字 100% ▾〕…〔検索〕〔分類で抽出〕を1行に並べる。
 * 畳む仕組みは日付バー（DailyTopBar）と同じ器・同じ開閉の保存（LS.dailyBarOpen）：表題行の残りの幅に1行で収まらない時は、
 * 器が中で折り返し（2行目へ送る）、開閉のボタンを出す。狭い画面（480px 以下）は畳んで始める。
 * 倍率はここだけ選択欄1つ（ZoomSelect）。値・ピンチ・保存は ZoomBar と同じ（バイタル一覧・食事一覧は4ボタンのまま）。
 * 表題行は紙に出ない（print:hidden）ので、紙には従来の日付バー（DailyTopBar）を出す（DailySheetPage の本体）
 */
function DailyHeaderBar({
  day,
  unit,
  onGo,
  onUnit,
  search,
}: {
  day: string
  unit: SheetUnit
  onGo: (iso: string) => void
  onUnit: (unit: SheetUnit) => void
  /** 右端の検索欄と〔分類で抽出〕（畳んでも隠さない＝persistent） */
  search: ReactNode
}) {
  return (
    <CollapsibleBar
      storageKey={LS.dailyBarOpen}
      full={(extra) => <HeaderDateBar day={day} unit={unit} onGo={onGo} onUnit={onUnit} extra={extra} />}
      persistent={search}
      collapsed={(compact) => <CollapsedDateBar day={day} onGo={onGo} compact={compact} />}
      openLabel="表示と倍率の操作を開く"
      closeLabel="表示と倍率の操作を畳む"
      // 表題行に未送信の札などが並んで置ける幅が 480px より狭くなった時も、狭い画面と同じく畳んで始める（2026-10-31 反証レビュー）
      narrowWidth={HEADER_BAR_NARROW_PX}
    />
  )
}

/**
 * 表題行の日付バーの中身（1行）。並びは日付バー（DateBar）と同じ順で、場所を取る見出しの文字（「日付」「表示」「倍率」）を外し、
 * 日付は短い形（「10/31(金)」・押すとカレンダー＝DayPicker）、倍率は選択欄1つにした。読み上げ名は日付バーと同じ
 */
function HeaderDateBar({
  day,
  unit,
  onGo,
  onUnit,
  extra = null,
}: {
  day: string
  unit: SheetUnit
  onGo: (iso: string) => void
  onUnit: (unit: SheetUnit) => void
  /** 行の右端に置く表示（検索欄と〔分類で抽出〕） */
  extra?: ReactNode
}) {
  const today = todayIso()
  const arrow = 'min-h-tap min-w-tap shrink-0 rounded-md border border-border-strong px-3 text-base text-ink'
  return (
    // sheet-bar-fit: まとまりが1行より広い時だけ中で折り返す・狭い画面ではボタンを詰める（sheet.css）
    <div className="sheet-bar-fit flex flex-wrap items-center gap-gap">
      <button type="button" onClick={() => onGo(addDays(day, -1))} aria-label="前の日を見る" className={arrow}>
        <span aria-hidden="true">‹</span>
      </button>
      <DayPicker day={day} onPick={onGo} text={fmtSheetDayShort(day)} />
      <button type="button" onClick={() => onGo(addDays(day, 1))} aria-label="次の日を見る" className={arrow}>
        <span aria-hidden="true">›</span>
      </button>
      {/* 〔今日〕はいつも出す（今日を見ている時は今日の頭へ送る）。青い太枠・青い字（2026-12-08 本人指示・sheet.css の .dsheet-today-btn）。
          紙には今までどおり今日以外を見ている時だけ出す */}
      <button
        type="button"
        onClick={() => onGo(today)}
        aria-label="今日の申送を見る"
        className={`dsheet-today-btn min-h-tap shrink-0 rounded-md px-3 text-base font-bold${day === today ? ' print:hidden' : ''}`}
      >
        今日
      </button>

      {/* 表示単位（既定は10日）。選択中は 枠色＋太字＋「✓」で示す（色だけに頼らない・日付バーと同じ） */}
      <div role="group" aria-label="表示単位" className="flex items-center gap-gap">
        {(
          [
            { value: '10' as SheetUnit, label: '10日', hint: '10日ごとに表示' },
            { value: '20' as SheetUnit, label: '20日', hint: '20日ぶん続けて表示' },
          ] as const
        ).map((o) => {
          const selected = o.value === unit
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={selected}
              aria-label={o.hint}
              onClick={() => onUnit(o.value)}
              className={
                selected
                  ? 'min-h-tap min-w-tap rounded border border-primary bg-primary px-2 text-sm font-bold text-primary-ink'
                  : 'min-h-tap min-w-tap rounded border border-border bg-surface px-2 text-sm text-ink'
              }
            >
              <span aria-hidden="true" className={selected ? '' : 'invisible'}>
                ✓
              </span>
              {o.label}
            </button>
          )
        })}
      </div>

      <ZoomSelect />
      {extra === null ? null : <div className="ml-auto min-w-0">{extra}</div>}
    </div>
  )
}

/** 畳んだ形の上部の操作（1行）：〔‹〕〔日付（押すとカレンダー）〕〔›〕。compact＝1行に収まらない時の短い日付（「9/29」） */
function CollapsedDateBar({ day, onGo, compact }: { day: string; onGo: (iso: string) => void; compact: boolean }) {
  // 短い形では左右の余白を外す（幅は 44px の下限＝押す大きさは変えない）
  const arrow = `min-h-tap min-w-tap shrink-0 rounded-md border border-border-strong text-base text-ink ${compact ? 'px-0' : 'px-3'}`
  return (
    <>
      <button
        type="button"
        onClick={() => onGo(addDays(day, -1))}
        aria-label="前の日を見る"
        className={arrow}
      >
        <span aria-hidden="true">‹</span>
      </button>
      <DayPicker
        day={day}
        onPick={onGo}
        text={compact ? `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}` : fmtSheetDayShort(day)}
        small={compact}
      />
      <button
        type="button"
        onClick={() => onGo(addDays(day, 1))}
        aria-label="次の日を見る"
        className={arrow}
      >
        <span aria-hidden="true">›</span>
      </button>
    </>
  )
}

/**
 * 日付バー（シートの外・44px の操作領域）。
 * 1〜31 の横並びボタンは撤去した（指示1）。日にちはカレンダー（input[type=date]）で選ぶ。
 * ここに置く日付欄は「スクロールしなくても日を移せる」ための入口で、
 * シートの中の日付セル（DayPicker）と同じ働きをする。
 */
function DateBar({
  day,
  unit,
  onGo,
  onUnit,
  extra = null,
}: {
  day: string
  unit: SheetUnit
  onGo: (iso: string) => void
  onUnit: (unit: SheetUnit) => void
  /** 行の右端に置く表示（検索欄と〔分類で抽出〕・2026-10-15） */
  extra?: ReactNode
}) {
  const today = todayIso()
  return (
    // sheet-bar-fit: まとまり（日付・表示単位・倍率）が1行より広い時だけ中で折り返す（sheet.css）
    <div className="sheet-bar-fit flex flex-wrap items-center gap-gap">
      <button
        type="button"
        onClick={() => onGo(addDays(day, -1))}
        aria-label="前の日を見る"
        className="min-h-tap min-w-tap rounded-md border border-border-strong px-3 text-base text-ink"
      >
        <span aria-hidden="true">‹</span>
      </button>
      <label className="flex min-h-tap items-center gap-gap text-base text-ink">
        <span className="text-ink2">日付</span>
        <input
          type="date"
          value={day}
          onChange={(e) => onGo(e.target.value)}
          aria-label={`申送の日付 ${fmtSheetDay(day)}。カレンダーから選べます`}
          className="min-h-tap rounded-md border border-border-strong bg-surface px-2 text-base text-ink"
        />
      </label>
      <button
        type="button"
        onClick={() => onGo(addDays(day, 1))}
        aria-label="次の日を見る"
        className="min-h-tap min-w-tap rounded-md border border-border-strong px-3 text-base text-ink"
      >
        <span aria-hidden="true">›</span>
      </button>
      {/* 〔今日〕はいつも出す（今日を見ている時は今日の頭へ送る）。青い太枠・青い字（2026-12-08 本人指示・sheet.css の .dsheet-today-btn）。
          紙には今までどおり今日以外を見ている時だけ出す */}
      <button
        type="button"
        onClick={() => onGo(today)}
        aria-label="今日の申送を見る"
        className={`dsheet-today-btn min-h-tap shrink-0 rounded-md px-3 text-base font-bold${day === today ? ' print:hidden' : ''}`}
      >
        今日
      </button>

      {/* 表示単位（既定は10日）。選択中は 枠色＋太字＋「✓」で示す（色だけに頼らない） */}
      <div role="group" aria-label="表示単位" className="flex items-center gap-gap">
        <span aria-hidden="true" className="text-sm text-ink2">
          表示
        </span>
        {(
          [
            { value: '10' as SheetUnit, label: '10日', hint: '10日ごとに表示' },
            { value: '20' as SheetUnit, label: '20日', hint: '20日ぶん続けて表示' },
          ] as const
        ).map((o) => {
          const selected = o.value === unit
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={selected}
              aria-label={o.hint}
              onClick={() => onUnit(o.value)}
              className={
                selected
                  ? 'min-h-tap min-w-tap rounded border border-primary bg-primary px-2 text-sm font-bold text-primary-ink'
                  : 'min-h-tap min-w-tap rounded border border-border bg-surface px-2 text-sm text-ink'
              }
            >
              <span aria-hidden="true" className={selected ? '' : 'invisible'}>
                ✓
              </span>
              {o.label}
            </button>
          )
        })}
      </div>

      <div className="ml-auto">
        <ZoomBar />
      </div>
      {extra}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// 1日ぶんのヘッダ（施設名・日報タイトル・出勤者1行・日付）
// ══════════════════════════════════════════════════════════════

/**
 * 日付セル（指示1・4・12）。見えている文字は実物と同じ「26年8月28日(金)」で、
 * 実際に押されるのは重ねた input[type=date]。
 *
 * 指示4「各日付をクリックするとカレンダーが開く」:
 *   input を重ねただけでは、多くのブラウザで**カレンダーのアイコンを押した時しか**
 *   カレンダーが開かない（アイコンは opacity:0 で見えていない＝実質開けない）。
 *   そこで押した時・Enter / Space を押した時に showPicker() を呼んで確実に開く。
 *   showPicker() が無い環境（未対応・利用者操作から外れた呼び出しで例外）では
 *   既定動作を止めないので、**従来どおりのネイティブの日付入力**として使える。
 *
 * 指示12「土曜＝濃い水色・日曜＝赤」:
 *   sheet.css の .sheet-sat / .sheet-sun を日付セルに付ける。
 *   ※ 枠ごと色が付く。sheet.css に .dsheet-date.sheet-sat / .dsheet-date.sheet-sun（2クラス）が
 *     .dsheet-date の background より後に置いてあるので、枠の地色も土日の色になる。
 *     平日の橙（.dsheet-date-head）は1クラスなので土日の指定が勝つ＝橙が土日の色を潰さない。
 *     日付の文字（下の span）にも同じクラスを当てて、枠と文字の色をそろえている。
 */
function DayPicker({
  day,
  onPick,
  head = false,
  text,
  small = false,
}: {
  day: string
  onPick: (iso: string) => void
  /** 1日ぶんの枠の左上（旧・施設名セル）に置く形。セルいっぱいに広げ、平日は橙を敷く */
  head?: boolean
  /** 見せる文字（省略＝「26年8月28日(金)」。畳んだ上部の操作では「8/28(金)」） */
  text?: string
  /** 畳んだ上部の操作の短い形（文字を本文の大きさに・左右の余白を詰める） */
  small?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const tone = weekendClass(day)

  /** カレンダーを開く。開けない環境では何もしない＝既定の日付入力のまま使える */
  const openPicker = (): boolean => {
    const el = inputRef.current
    if (el === null) return false
    // showPicker() は比較的新しい API。型・実体の両方が無い環境を想定して都度確かめる
    const withPicker = el as HTMLInputElement & { showPicker?: () => void }
    if (typeof withPicker.showPicker !== 'function') return false
    try {
      withPicker.showPicker()
      return true
    } catch {
      // 利用者の操作から外れた呼び出し等で開けなかった。入力欄としては今までどおり使える
      return false
    }
  }

  return (
    <label className={`dsheet-date ${head ? 'dsheet-date-head' : ''} ${small ? '!px-[2px]' : ''} ${tone}`}>
      {/* 平日は今までどおり text-ink。土日は .sheet-sat / .sheet-sun が文字色も持つので重ねない */}
      <span aria-hidden="true" className={`${small ? 'text-base' : 'text-lg'} font-bold tabular ${tone === '' ? 'text-ink' : tone}`}>
        {text ?? fmtSheetDay(day)}
      </span>
      <input
        ref={inputRef}
        type="date"
        className="dsheet-date-input"
        value={day}
        onChange={(e) => onPick(e.target.value)}
        // 入力欄が枠いっぱいに重なっているので、日付の文字を押してもここへ届く
        onClick={() => openPicker()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          // 開ける時だけ既定動作を止める（開けない環境ではキーボード入力を妨げない）
          if (openPicker()) e.preventDefault()
        }}
        aria-label={`申送の日付 ${fmtSheetDay(day)}。押すとカレンダーから日にちを選べます`}
      />
    </label>
  )
}

const UNREAD_WEEK = ['日', '月', '火', '水', '木', '金', '土']
/** 'YYYY-MM-DD' → 'M/D(曜)'（未読の日のボタン・DailyReadCheck の〔未読者〕と同じ書き方） */
function fmtUnreadDay(iso: string): string {
  const [y, m, d] = iso.split('-').map((x) => parseInt(x, 10))
  return `${m}/${d}(${UNREAD_WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`
}

/** 出勤者の1枠（実物のスプシと同じ固定幅のセル） */
function AttendCell({
  label,
  name,
  disabled,
  onClick,
  unread = false,
}: {
  /** 読み上げ用の説明（「施設長 ○○ を取り消す」「出勤者を追加する」） */
  label: string
  /** 空欄なら「＋」を出す */
  name: string | null
  disabled: boolean
  onClick: () => void
  /**
   * 未読の人の赤い氏名枠（2026-11-19 代表者の指示）。画面だけ（色は sheet.css の @media screen・「未読」の印は print:hidden）＝紙は変えない。
   * 幅・高さは変えない（枠は内側の影で描く）
   */
  unread?: boolean
}) {
  return (
    <Cell width="var(--w-attend)" pad={false} className="flex items-center">
      <button
        type="button"
        onClick={onClick}
        // 赤い枠は押すと未読の日の窓を開く（封鎖中でも日付へ移れるように押せる。外すボタンは窓の中で封鎖を守る）
        disabled={disabled && !unread}
        aria-label={label}
        className={`${CELL_HIT} sheet-dense-btn w-full rounded-sm px-1 text-left ${disabled ? 'text-ink2' : 'text-link'}${
          unread ? ' dsheet-attend-unread' : ''
        }`}
      >
        {unread && name !== null ? (
          <>
            {/* 画面: 氏名は詰めて、「未読」の小さな印は残す（色だけに頼らない） */}
            <span className="flex min-w-0 items-center gap-px print:hidden">
              <span className="min-w-0 truncate">{name}</span>
              <span aria-hidden="true" className="shrink-0 text-[0.7em] leading-none">
                未読
              </span>
            </span>
            {/* 紙: 今までと同じ形（赤くしない・印を出さない） */}
            <span className="hidden truncate print:block">
              {name}
              {!disabled ? (
                <span aria-hidden="true" className="sheet-mark">
                  {' '}
                  ✕
                </span>
              ) : null}
            </span>
          </>
        ) : (
          <span className="block truncate">
            {name === null ? <span aria-hidden="true">＋</span> : name}
            {name !== null && !disabled ? (
              <span aria-hidden="true" className="sheet-mark">
                {' '}
                ✕
              </span>
            ) : null}
          </span>
        )}
      </button>
    </Cell>
  )
}

function DayHeader({
  ctx,
  day,
  actorId,
  manager,
  workers,
  empty,
  importDay,
  thresholdsLate = false,
  onReselect,
  othersHere,
  onPickDay,
  onAddAttendance,
  onRemoveAttendance,
  redDays,
  onPickUnread,
}: {
  ctx: SheetCtx
  day: string
  /** この端末の記録者（同じ職員の別の端末を「あなたの別の端末」と出す・F26） */
  actorId: number | null
  manager: Attendance | null
  workers: Attendance[]
  /** この日にまだ記録が1件も無い（空状態の一言を出す） */
  empty: boolean
  /**
   * この日の取込台帳。null＝**まだ取り込まれていない**、undefined＝読み込み中で分からない。
   * 並走の間、この画面の中身はスプレッドシートからの取込で埋まる。取込が止まっていても
   * 画面はただの空欄に見えるため、「記録が無い」と「まだ取り込まれていない」を書き分ける
   * （2026-09-05 追加。監査で「空欄が『記録なし』と読める」と指摘された）。
   */
  importDay?: ImportDay | null
  /** 基準値が遅れて届き、発熱者の欄を前の基準で選んだまま（〔選び直す〕で選び直す） */
  thresholdsLate?: boolean
  /** この日の枠だけ読み直して、いまの基準で発熱者を選び直す（取り置きから読む・下書きは消さない） */
  onReselect?: () => void
  /** いまこの日の申し送りを書いている他の職員（Presence） */
  othersHere: PresenceHere[]
  onPickDay: (iso: string) => void
  onAddAttendance: (role: 'manager' | 'staff') => void
  onRemoveAttendance: (staffId: number) => void
  /** 赤い氏名枠にする人（id → 前日までの未読の日・古い順）。今日の日報だけ（lib/attendanceAuto.ts の attendRedDays） */
  redDays: ReadonlyMap<number, readonly string[]>
  /** 未読の日を押した: その日の申送の頭へ移る（goUnreadDay） */
  onPickUnread: (day: string, who?: UnreadWho) => void
}) {
  const managerName =
    manager === null ? null : staffName(ctx.staffById.get(manager.staff_id), manager.staff_id)
  // 欄に出す名前は苗字（同じ苗字が2人以上の時はその人たちだけ氏名・2026-11-19 代表者の指示）。読み上げは氏名のまま
  // 名簿に無い職員（「職員ID n」と出る人）は縮めない（反証 low3）
  const shownIds = [...(manager === null ? [] : [manager.staff_id]), ...workers.map((a) => a.staff_id)]
  const shown = attendDisplayNames(
    shownIds.map((id) => staffName(ctx.staffById.get(id), id)),
    shownIds.map((id) => !ctx.staffById.has(id)),
  )
  const managerShown = managerName === null ? null : shown[0]
  const workerShown = managerName === null ? shown : shown.slice(1)
  /** 赤い枠を押して開いた未読の日の窓（画面だけ・覚えない） */
  const [unreadOpen, setUnreadOpen] = useState<{ id: number; name: string } | null>(null)
  const unreadOpenDays = unreadOpen === null ? undefined : redDays.get(unreadOpen.id)
  // 日付の行の高さを測って、その日の枠（section.dsheet-day）に --dsheet-daybar-h として書く。
  // 申し送りのタイトル帯はこの高さの位置に貼り付く（sheet.css の .dsheet-note-title・2026-10-09 指示）。
  // 文字の大きさ・倍率・出勤者の数で行の高さが変わるので ResizeObserver で追う
  const dayBarRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = dayBarRef.current
    const frame = bar?.parentElement
    if (!bar || !frame) return
    const apply = () => frame.style.setProperty('--dsheet-daybar-h', `${Math.round(bar.getBoundingClientRect().height)}px`)
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(apply)
    ro.observe(bar)
    return () => ro.disconnect()
  }, [])
  return (
    <>
      {/* 1段目: 左＝日付（2026-08-31 指示。旧・施設名セルの位置。平日は橙・土日は水色/赤）、
          右＝施設長のとなりに出勤者が横1行（指示6）。
          施設名と「日勤・夜勤日報」はここから外し、施設名は画面最上部の「日報」の右へ移した
          （各日ごとに繰り返す情報ではなく、日付を置くほうがこの位置の役に立つ） */}
      {/* 日付の行はスクロールしても枠の上に残り、次の日の枠が上がってくると押し出される（2026-09-24 本人指示）。
          2026-09-29（B1）から日報の表は枠の中でスクロールするので、CSS の sticky（top: 0）で貼り付く。包含ブロックは
          その日の枠（section.dsheet-day）＝この行の親をその日の枠にするため、ヘッダは入れ物を作らずに並べる（下の太線は
          2段目以降の入れ物が持つ）。背景を持たせて下の行を透かさない。重なりは表の中の印（z-10）より上。
          横に動かしても日付のセルは左に残る（下の sticky left-0。この行の中の重なりで行の他のセルより上） */}
      <div
        ref={dayBarRef}
        data-day-bar=""
        className="dsheet-frame-row sticky top-0 flex flex-wrap items-stretch bg-surface"
        style={{ zIndex: 15 }}
      >
        <div
          // 横スクロールしても日付は左に残す（横の sticky は枠の中で効く）。背景で下を透かさない
          // dsheet-date-cell: 画面では日付の枠だけを上と左へはみ出させ、日の境目を目立たせる（2026-11-07 本人指示・sheet.css）
          className="dsheet-date-cell sticky left-0 shrink-0 border-r border-border bg-surface"
          // 幅は左上セル専用の --w-facility のまま（出勤者の15枠は残りの幅で足りる。sheet.css の計算参照）
          style={{ width: 'var(--w-facility)', minHeight: 'var(--sheet-row-h-note)', zIndex: 1 }}
        >
          <DayPicker day={day} onPick={onPickDay} head />
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-stretch">
          <Cell width="var(--w-attend-label)" className="flex items-center bg-surface2 font-bold text-ink2">
            <span className="truncate">施設長</span>
          </Cell>
          <AttendCell
            label={
              managerName === null
                ? '施設長を選ぶ'
                : redDays.has(manager?.staff_id ?? -1)
                  ? `施設長 ${managerName}（前日までの日報に未読があります）。押すと未読の日が出ます`
                  : `施設長 ${managerName} を取り消す`
            }
            name={managerShown}
            disabled={ctx.disabled}
            unread={manager !== null && redDays.has(manager.staff_id)}
            onClick={() =>
              manager === null
                ? onAddAttendance('manager')
                : redDays.has(manager.staff_id) && managerName !== null
                  ? setUnreadOpen({ id: manager.staff_id, name: managerName })
                  : onRemoveAttendance(manager.staff_id)
            }
          />
          <Cell width="var(--w-attend-label)" className="flex items-center bg-surface2 font-bold text-ink2">
            <span className="truncate">出勤者</span>
          </Cell>
          {workers.map((a, i) => {
            const full = staffName(ctx.staffById.get(a.staff_id), a.staff_id)
            const red = redDays.has(a.staff_id)
            return (
              <AttendCell
                key={a.staff_id}
                label={red ? `出勤者 ${full}（前日までの日報に未読があります）。押すと未読の日が出ます` : `出勤者 ${full} を取り消す`}
                name={workerShown[i] ?? full}
                disabled={ctx.disabled}
                unread={red}
                onClick={() => (red ? setUnreadOpen({ id: a.staff_id, name: full }) : onRemoveAttendance(a.staff_id))}
              />
            )
          })}
          <AttendCell
            label="出勤者を追加する"
            name={null}
            disabled={ctx.disabled}
            onClick={() => onAddAttendance('staff')}
          />
        </div>
      </div>
      {/* 赤い枠を押した時の未読の日の窓（画面だけ）。日付を押すとその日の申送の頭へ移る。〔出勤者から外す〕は今までの取り消し */}
      {unreadOpen !== null && unreadOpenDays !== undefined && (
        <div className="print:hidden">
          <ModalShell open label={`${unreadOpen.name}さんの未読の日`} onClose={() => setUnreadOpen(null)} narrow>
            <div className="space-y-3 p-4">
              <p className="font-bold">{unreadOpen.name}さんの未読の日</p>
              <p className="text-sm text-ink2">前日までの日報で ✔ が付いていない日です。日付を押すと、その日の申送へ移ります。</p>
              <div className="flex flex-wrap gap-1">
                {unreadOpenDays.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className="min-h-tap rounded-sm border border-danger bg-surface px-2 text-sm font-bold text-danger underline"
                    aria-label={`${unreadOpen.name}さんの未読 ${fmtUnreadDay(d)} の申送へ`}
                    onClick={() => {
                      setUnreadOpen(null)
                      onPickUnread(d, { id: unreadOpen.id, name: unreadOpen.name })
                    }}
                  >
                    {fmtUnreadDay(d)}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                <button
                  type="button"
                  className="min-h-tap rounded-sm border border-border px-3 text-link disabled:text-ink2"
                  disabled={ctx.disabled}
                  onClick={() => {
                    const id = unreadOpen.id
                    setUnreadOpen(null)
                    onRemoveAttendance(id)
                  }}
                >
                  出勤者から外す
                </button>
                <button type="button" className="min-h-tap rounded-sm border border-border px-3" onClick={() => setUnreadOpen(null)}>
                  閉じる
                </button>
              </div>
            </div>
          </ModalShell>
        </div>
      )}
      <div className="dsheet-frame-row border-b border-border-strong">
        <StatusText status={ctx.status.attendance} />

        {/* 2段目: 記録が1件も無い日の一言だけ。日付は1段目へ移したので、
            記録のある日はこの行ごと出さない（行数を減らす・2026-08-31 指示） */}
        {othersHere.length > 0 && (
          <p aria-live="polite" className="px-1 py-1 text-warn">
            <span aria-hidden="true">▲ </span>
            {(() => {
              // 同じ職員は1つにまとめ、記録する職員を選んでいない端末は「別の端末（2台）」のように台数でまとめる（2026-09-23）
              // この端末の記録者と同じ職員の別の端末は「あなたの別の端末」と出す（F26）
              const names = presenceWhoNames(othersHere, (id) => staffName(ctx.staffById.get(id), id), undefined, actorId).join('・')
              const who = names === '' ? `他 ${othersHere.length} 名` : names
              const targets = othersHere
                .map((o) => (o.residentId === null ? null : ctx.residentById.get(o.residentId)))
                .filter((r): r is Resident => r != null)
                .map((r) => noteDisplayName(r))
                .filter((n, i, all) => all.indexOf(n) === i)
              return targets.length > 0
                ? `${who}が、いま${targets.join('・')}の申し送りを書いています`
                : `${who}が、いまこの日の申し送りを書いています`
            })()}
          </p>
        )}
        {(empty || importDay === null) && importDay !== undefined && (
          <p className={`px-1 py-1 ${importDay === null ? 'text-warn' : 'text-ink2'}`}>
            <span aria-hidden="true">{importDay === null ? '▲ ' : '— '}</span>
            {importDay === null
              ? 'この日はまだ取り込まれていません（スプレッドシートに記録があっても、ここにはまだ出ていません）'
              : `この日の記録はまだありません（空いている行にそのまま記入できます）／最終取込 ${fmtStamp(importDay.imported_at)}`}
          </p>
        )}
        {!empty && importDay != null && (
          <p className="px-1 py-1 text-ink2">最終取込 {fmtStamp(importDay.imported_at)}</p>
        )}
        {thresholdsLate && (
          <div className="flex flex-wrap items-center gap-gap px-1 py-1">
            <p className="flex-1 text-warn">
              <span aria-hidden="true">▲ </span>
              施設の基準値（個人の基準を含む）の読み込みが遅れたため、発熱者の欄（デイの測定）は前の基準で選んでいます。〔選び直す〕を押すと、いまの基準で選び直します。
            </p>
            {/* 文言が案内するボタンをこの一言の横に置く（他の端末の更新の帯が出ていない時でも押せる＝反証レビュー7巡目 中1） */}
            {onReselect !== undefined && (
              <button
                type="button"
                onClick={onReselect}
                className="min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary print:hidden"
              >
                選び直す
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// ══════════════════════════════════════════════════════════════
// 外出者・外泊者
// ══════════════════════════════════════════════════════════════

function OutingBlock({
  ctx,
  kind,
  folded = false,
  rows,
  drafts,
  onAdd,
  onPatchDraft,
  onRemoveDraft,
  onDeleteRow,
  onSaveDraft,
  onCommitEnd,
}: {
  ctx: SheetCtx
  kind: OutingKind
  /** 0件のため画面では隠す（まとめた1行に出る・2026-10-31） */
  folded?: boolean
  rows: Outing[]
  drafts: OutingDraft[]
  onAdd: () => void
  onPatchDraft: (key: string, patch: Partial<OutingDraft>) => void
  /** 追加した行の取り消し（未保存の行のみ） */
  onRemoveDraft: (key: string) => void
  /** 行の「✕」（氏名欄の右端）。書きかけは取り消し・保存済みは確認ダイアログを挟んで削除（deleteOutingRow） */
  onDeleteRow: (key: string) => void
  onSaveDraft: (draft: OutingDraft) => Promise<void>
  onCommitEnd: (o: Outing, raw: string) => void
}) {
  const isStay = kind === 'overnight'
  const title = isStay ? '外泊者' : '外出者'
  const placeLabel = isStay ? '宿泊先' : '外出先'
  const startLabel = isStay ? '出発日時' : '出発時刻'
  const endLabel = isStay ? '到着日時' : '到着時刻'
  const count = rows.length

  return (
    <SheetBlock
      title={title}
      onAdd={onAdd}
      sectionId={foldSectionId(ctx.day, kind)}
      folded={folded}
      head={
        <>
          <HeadCell width="var(--w-name)">氏名</HeadCell>
          <HeadCell grow>{placeLabel}</HeadCell>
          <HeadCell width="var(--w-datelink)">{startLabel}</HeadCell>
          {/* 実物の「〜」（出発と到着の間の細い列） */}
          <HeadCell width="var(--w-tilde)">
            <span aria-hidden="true">〜</span>
          </HeadCell>
          <HeadCell width="var(--w-datelink)">{endLabel}</HeadCell>
          <HeadCell width="var(--w-target)">付添</HeadCell>
          <HeadCell width={W_REG}>登録</HeadCell>
        </>
      }
    >
      {rows.map((o, i) => {
        const key = `o${o.id}`
        const name = residentName(ctx.residentById.get(o.resident_id), o.resident_id)
        return (
          <div key={key}>
            {/* 1行おきの縞（指示16）。保存済みの行 → 追加した行 の並び順で数える */}
            <Row className={altClass(i)}>
              <LeadCell text={i === 0 ? `${count}名` : ''} />
              {/* 余白は文字の側と「✕」（px-1）だけが持つ（PickerCell と同じ並び・左端を列見出しとそろえる） */}
              <Cell width="var(--w-name)" pad={false} className="flex items-center">
                <span className="min-w-0 flex-1 truncate px-1 font-bold">{name}</span>
                {ctx.disabled ? null : (
                  <RowDeleteButton label={rowDeleteLabel(name)} onClick={() => onDeleteRow(key)} />
                )}
              </Cell>
              <Cell grow className="flex items-center">
                <span className="truncate">{o.note ?? ''}</span>
              </Cell>
              <Cell width="var(--w-datelink)" className="flex items-center">
                <span className="tabular">
                  {o.start_on !== ctx.day
                    ? fmtDayTime(o.start_on, o.start_at, ctx.day)
                    : fmtTimeHM(o.start_at)}
                </span>
              </Cell>
              <Cell width="var(--w-tilde)" className="flex items-center">
                <span aria-hidden="true" className="text-ink3">
                  〜
                </span>
              </Cell>
              {/* 余白は SheetCell 側だけが持つ（入れ物にも取ると列見出しと左端がずれる） */}
              <Cell width="var(--w-datelink)" pad={false}>
                <SheetCell
                  value={fmtDayTime(o.end_on, o.end_at, ctx.day)}
                  onCommit={ctx.disabled ? undefined : (v) => onCommitEnd(o, v)}
                  width="100%"
                  align="left"
                  placeholder={isStay ? '例 8/30 10:30' : '例 10:30'}
                  ariaLabel={`${name} の${endLabel}`}
                  as="div"
                  // 行の地色（縞・書きかけの行）を透かす。既定の plain は不透明な白を敷くので
                  // このセルだけ縞が白く抜ける（指示16「縞は行の器」）
                  tone="row"
                />
              </Cell>
              <Cell width="var(--w-target)" className="flex items-center">
                <span className="truncate">{o.companion ?? ''}</span>
              </Cell>
              <Cell width={W_REG} className="flex items-center">
                <span className="text-ok">
                  <span aria-hidden="true">✓ </span>登録済
                </span>
              </Cell>
            </Row>
            {o.end_on == null && (
              <p className="px-1 text-warn">
                <span aria-hidden="true">▲ </span>帰着未定（{endLabel}を記入すると確定します）
              </p>
            )}
            <StatusText status={ctx.status[key]} />
          </div>
        )
      })}

      {drafts.map((d, di) => {
        const name = d.residentId == null ? '' : residentName(ctx.residentById.get(d.residentId), d.residentId)
        const disabled = ctx.disabled || d.locked
        // 記入は下書きに貯め、行末の「登録」で1件として保存する
        // （外出・外泊は保存後の項目更新APIが無いため、途中保存にすると直せなくなる）
        const trySave = (patch: Partial<OutingDraft>) => onPatchDraft(d.key, patch)
        const dirty =
          d.residentId != null ||
          d.place.trim() !== '' ||
          d.startAt !== '' ||
          d.endText !== '' ||
          d.companion.trim() !== ''
        const ready =
          d.residentId != null &&
          (d.place.trim() !== '' || d.startAt !== '' || d.endText !== '' || d.companion.trim() !== '')
        return (
          <div key={d.key}>
            {/* 空の行は実物のスプシと同じ「固定の空欄」。書き始めた行だけ背景を変える。
                書きかけでない行は1行おきの縞（指示16）。書きかけの背景は縞より優先する
                ＝どの行を書いているかの合図を縞で消さない */}
            <Row className={dirty ? 'bg-surface2' : altClass(rows.length + di)}>
              <LeadCell text={rows.length === 0 && di === 0 ? `${count}名` : ''} />
              <PickerCell
                width="var(--w-name)"
                text={name}
                label={name === '' ? '対象の利用者を選ぶ' : `対象 ${name}。押すと選び直します`}
                disabled={disabled}
                onClick={() => ctx.openResident({ for: 'outingTarget', key: d.key })}
                // 空のまま足した行も消せるようにする（2026-10-09 指示。送信待ちの行は disabled なので出ない）
                onDelete={() => onDeleteRow(d.key)}
                deleteLabel={rowDeleteLabel(name)}
                deleteScreenOnly
              />
              <Cell grow pad={false}>
                <SheetCell
                  value={d.place}
                  onCommit={disabled ? undefined : (v) => trySave({ place: v })}
                  width="100%"
                  align="left"
                  placeholder={placeLabel}
                  ariaLabel={placeLabel}
                  as="div"
                  tone="row"
                />
              </Cell>
              <Cell width="var(--w-datelink)" pad={false}>
                <SheetCell
                  value={d.startAt}
                  onCommit={disabled ? undefined : (v) => trySave({ startAt: v })}
                  width="100%"
                  align="left"
                  placeholder="例 10:30"
                  ariaLabel={startLabel}
                  as="div"
                  tone="row"
                />
              </Cell>
              <Cell width="var(--w-tilde)" className="flex items-center">
                <span aria-hidden="true" className="text-ink3">
                  〜
                </span>
              </Cell>
              <Cell width="var(--w-datelink)" pad={false}>
                <SheetCell
                  value={d.endText}
                  onCommit={disabled ? undefined : (v) => trySave({ endText: v })}
                  width="100%"
                  align="left"
                  placeholder={isStay ? '例 8/30 10:30' : '例 10:30'}
                  ariaLabel={endLabel}
                  as="div"
                  tone="row"
                />
              </Cell>
              <Cell width="var(--w-target)" pad={false}>
                <SheetCell
                  value={d.companion}
                  onCommit={disabled ? undefined : (v) => trySave({ companion: v })}
                  width="100%"
                  align="left"
                  placeholder="付添"
                  ariaLabel="付添"
                  as="div"
                  tone="row"
                />
              </Cell>
              {/* 余白はボタン（px-1）だけが持つ */}
              <Cell width={W_REG} pad={false} className="flex items-center">
                <button
                  type="button"
                  onClick={() => void onSaveDraft(d)}
                  disabled={disabled || !ready}
                  aria-label={`この${title}の行を登録する`}
                  style={ROW_BTN_STYLE}
                  className={`${CELL_HIT} w-full rounded-sm px-1 font-bold ${
                    disabled || !ready ? 'text-ink3' : 'text-link'
                  }`}
                >
                  登録
                </button>
              </Cell>
            </Row>
            {/* 空欄のままの行には案内も取り消しも出さない（実物と同じ「ただの空行」にする）。
                書き始めた行・送信待ちの行にだけ、次にどうすればよいかを1行で添える */}
            {dirty && (
              <p className="flex flex-wrap items-center gap-gap px-1 text-ink2 print:!static print:!max-w-none" style={NARROW_STICKY}>
                {d.locked ? (
                  <span className="flex-auto text-warn">
                    <span aria-hidden="true">▲ </span>
                    {MSG_LOCKED_DELETE}
                  </span>
                ) : !ready ? (
                  <span className="flex-auto">
                    <span aria-hidden="true">ⓘ </span>
                    氏名と、行き先・時刻・付添のいずれかを記入すると「登録」を押せます（押すまで保存しません）
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => onRemoveDraft(d.key)}
                  disabled={d.locked}
                  className="sheet-dense-btn rounded-sm border border-border-strong px-1 text-link disabled:border-border disabled:text-ink3"
                >
                  この行を取り消す
                </button>
              </p>
            )}
            <StatusText status={ctx.status[d.key]} />
          </div>
        )
      })}
    </SheetBlock>
  )
}

// ══════════════════════════════════════════════════════════════
// 発熱者（時 KT SpO2 BP P × 3セット）
// ══════════════════════════════════════════════════════════════

type InsertVitalFn = (
  rowKey: string,
  residentId: number,
  kind: 'observation' | 'symptom',
  fields: Partial<Omit<Vital, 'id' | 'rev' | 'resident_id' | 'measured_on' | 'kind'>>,
  draftKey: string | null,
) => Promise<void>

type UpdateVitalFn = (
  v: Vital,
  patch: Partial<Omit<Vital, 'id' | 'rev'>>,
  rowKey: string,
  clearing: boolean,
  label: string,
  /** 編集を始めた時にセルに出ていた値（構造規約 R-E の基準）。読めなければ省略 */
  basePatch?: Partial<Omit<Vital, 'id' | 'rev'>>,
) => void

/**
 * Presence の照合に使う、この枠の居場所（日・利用者・種別・行 id）。
 * 利用者を選んでいない書きかけの行は渡さない（どの欄か相手に伝えられない）
 */
interface VitalSetPlace {
  presence: CellPresence
  day: string
  residentId: number
  kind: 'observation' | 'symptom'
  /** 既にある行の id（まだ行が無い枠は null） */
  id: number | null
}

/** 日報の枠の列 → 保存の列（血圧は上下を1つの欄に描くので2列） */
const SET_FIELD_COLUMNS: Record<keyof VitalSetInput, VitalCellField[]> = {
  at: ['measured_at'],
  temp: ['temp'],
  spo2: ['spo2'],
  bp: ['sys_bp', 'dia_bp'],
  pulse: ['pulse'],
}

/** 枠の中の1欄の、Presence の照合に使う形（血圧は上下の2列） */
function setCellTargets(place: VitalSetPlace, columns: VitalCellField[]): CellTarget[] {
  return columns.map((field) => ({
    table: 'vitals',
    day: place.day,
    residentId: place.residentId,
    field,
    kind: place.kind,
    id: place.id,
  }))
}

/** SheetCell に渡す Presence の2つ（他の端末の印・この欄に入った／離れた）。place が無ければ何も渡さない */
function setCellPresence(place: VitalSetPlace | undefined, columns: VitalCellField[]) {
  if (!place) return {}
  const targets = setCellTargets(place, columns)
  const mine = focusOf(targets[0])
  return {
    busy: place.presence.cellBusy(targets),
    onEditStart: () => place.presence.enter(mine),
  }
}

/** 発熱者・他症状者の欄の印に使う平熱（A1）と個別の目標（A9）。DailySheetPage が読み、VitalSetCells が読む */
interface VitalMarks {
  /** 利用者ID → 平熱（5回未満は null。読めない時は空＝A1 を出さない） */
  usual: ReadonlyMap<number, number | null>
  /** 利用者ID → 個別の目標（無い方・読めない時は施設の基準） */
  targets: ReadonlyMap<number, ResidentTargets>
  /** 段階2d-2: その方・その日の基準（個人の閾値。無い方・読めない時は施設の基準＝いまの基準値） */
  limitsFor?: (residentId: number, day: string) => VitalThresholds
}
const NO_VITAL_MARKS: VitalMarks = { usual: new Map(), targets: new Map() }
const VitalMarksContext = createContext<VitalMarks>(NO_VITAL_MARKS)

/** 1枠（時 KT SpO2 BP P）の描画。保存済みなら update、空き枠なら insert を呼ぶ */
function VitalSetCells({
  name,
  vital,
  input,
  disabled,
  place,
  onInput,
  onCommit,
  onError,
}: {
  name: string
  vital: Vital | null
  input: VitalSetInput | null
  disabled: boolean
  /** 他の端末が入力中かの表示と通知に使う居場所（利用者を選んでいない書きかけの行は省略） */
  place?: VitalSetPlace
  onInput?: (patch: Partial<VitalSetInput>) => void
  onCommit: (
    patch: Partial<Omit<Vital, 'id' | 'rev'>>,
    clearing: boolean,
    label: string,
    basePatch?: Partial<Omit<Vital, 'id' | 'rev'>>,
  ) => void
  /** 入力の書式・範囲エラー（保存はしない） */
  onError: (message: string) => void
}) {
  const marks = useContext(VitalMarksContext)
  const val = (f: keyof VitalSetInput): string => {
    if (input) return input[f]
    if (!vital) return ''
    if (f === 'at') return fmtTimeHM(vital.measured_at)
    if (f === 'temp') return vital.temp == null ? '' : vital.temp.toFixed(1)
    if (f === 'spo2') return vital.spo2 == null ? '' : String(vital.spo2)
    if (f === 'pulse') return vital.pulse == null ? '' : String(vital.pulse)
    return fmtBp(vital.sys_bp, vital.dia_bp)
  }

  const commit = (f: keyof VitalSetInput, raw: string, baseText?: string) => {
    if (onInput) onInput({ [f]: raw } as Partial<VitalSetInput>)
    // 編集を始めた時にセルに出ていた文字を、同じ読み方で値にする（構造規約 R-E の基準。読めなければ省略）
    const baseOf = (): Partial<Omit<Vital, 'id' | 'rev'>> | undefined => {
      if (baseText === undefined) return undefined
      if (f === 'at') {
        const t = parseHM(baseText)
        return t.ok ? { measured_at: t.value } : undefined
      }
      if (f === 'bp') {
        const bp = parseBp(baseText)
        return bp.ok ? { sys_bp: bp.sys, dia_bp: bp.dia } : undefined
      }
      const fld = f === 'temp' ? 'temp' : f === 'spo2' ? 'spo2' : 'pulse'
      const r = parseNum(baseText, fld)
      return r.ok ? ({ [fld]: r.value } as Partial<Vital>) : undefined
    }
    if (f === 'at') {
      const t = parseHM(raw)
      if (!t.ok) return onError(t.message)
      return onCommit({ measured_at: t.value }, t.value === null, '時刻', baseOf())
    }
    if (f === 'bp') {
      const bp = parseBp(raw)
      if (!bp.ok) return onError(bp.message)
      // 「125」のように片側だけ入れると、もう片側は null＝消去になる。
      // 保存済みの値を消す側があれば確認を出す（空上書き保護。両方空の時だけでは足りない）
      const cleared: string[] = []
      if (bp.sys === null && vital?.sys_bp != null) cleared.push(VITAL_FIELD_LABEL.sys_bp)
      if (bp.dia === null && vital?.dia_bp != null) cleared.push(VITAL_FIELD_LABEL.dia_bp)
      return onCommit(
        { sys_bp: bp.sys, dia_bp: bp.dia },
        cleared.length > 0,
        cleared.length > 0 ? cleared.join('・') : VITAL_FIELD_LABEL.sys_bp,
        baseOf(),
      )
    }
    const field = f === 'temp' ? 'temp' : f === 'spo2' ? 'spo2' : 'pulse'
    const res = parseNum(raw, field)
    if (!res.ok) return onError(res.message)
    return onCommit(
      { [field]: res.value } as Partial<Vital>,
      res.value === null,
      VITAL_FIELD_LABEL[field],
      baseOf(),
    )
  }

  const cell = (
    f: keyof VitalSetInput,
    width: string,
    label: string,
    level: Level,
    /**
     * A1 の印（「平熱+1.2↑」・両方当たる時の注記「平熱+1.6」）。値の下に「平+1.2↑」と縮めて小さく出す（欄の幅 54px に
     * 収めるため・画面だけ）。読み上げは ariaLabel に全文を足す
     */
    usualMark: string | null = null,
  ) => (
    // 左右余白は SheetCell の中のボタンが持つ（ここで重ねると記号が入る幅が無くなる）
    <Cell width={width} pad={false}>
      <SheetCell
        value={val(f)}
        onCommit={disabled ? undefined : (v, meta) => commit(f, v, meta?.base)}
        width="100%"
        align="right"
        level={level}
        ariaLabel={`${name} ${label}${usualMark ? `（${usualMark.replace('↑', '')}・平熱より高い）` : ''}`}
        as="div"
        // 行の地色（縞・書きかけの行）を透かす。しきい値がある時は SheetCell 側で
        // level の色が優先されるので、意味のある色は縞に負けない（指示16）
        tone="row"
        {...setCellPresence(place, SET_FIELD_COLUMNS[f])}
      />
      {usualMark ? (
        <span className="vmark-usual px-1 text-right" aria-hidden="true">
          {usualMark.replace('平熱', '平')}
        </span>
      ) : null}
    </Cell>
  )

  // A1: 平熱との差（今の印はそのまま。印が無くて平熱+1.0℃以上なら「平+1.2↑」、両方なら注記「平+1.6」）。
  // A9: SpO2 は個別の下限がある方はその下限で判定する（無い方は今の 93%・90%）
  // 段階2d-2: その方のその日の基準（個人の閾値。無い方は施設の基準そのもの＝今と同じ印）
  const th = vital ? (marks.limitsFor?.(vital.resident_id, vital.measured_on) ?? vitalThresholds()) : vitalThresholds()
  const tj = vital ? judgeTemp(vital.temp, marks.usual.get(vital.resident_id), th) : null
  const tempUsual = tj ? (tj.level ? tj.note : tj.overUsual ? tj.mark : null) : null

  return (
    <>
      {cell('at', W_TIME, '時刻', null)}
      {cell('temp', 'var(--w-temp)', VITAL_FIELD_LABEL.temp, tj ? tj.level : null, tempUsual)}
      {cell('spo2', 'var(--w-spo2)', VITAL_FIELD_LABEL.spo2, vital ? spo2LevelFor(vital.spo2, marks.targets.get(vital.resident_id), th) : null)}
      {cell('bp', W_BP, '血圧', vital ? bpLevel(vital.sys_bp, vital.dia_bp, th) : null)}
      {cell('pulse', 'var(--w-pulse)', VITAL_FIELD_LABEL.pulse, vital ? pulseLevelBy(vital.pulse, th) : null)}
    </>
  )
}

/** 保存済みの測定1件の「✕」（rowKey＝その行の一言の出し先、what＝ダイアログと読み上げに出す「◯◯さんの◯回目（時刻）」） */
type DeleteSavedVitalFn = (v: Vital, rowKey: string, what: string) => void

/**
 * 測定1件の「✕」の列（発熱者は各回の後ろ・他症状者は値の後ろ）。見出し・書きかけの行は空きで列をそろえる。
 * 幅は 24px×倍率（2026-10-09 本人指示で 44px から狭め、空いた幅を他の列へ回した）。印刷には出さない（紙の列は従来どおり）
 */
function DelColCell({ children }: { children?: ReactNode }) {
  return (
    <Cell width={DEL_COL_W} pad={false} className="dsheet-delcol flex items-center justify-center print:hidden">
      {children ?? null}
    </Cell>
  )
}

/**
 * 発熱者の1回分（時刻〜「✕」）・他症状者の1組を太線で囲む入れ物（2026-10-09 本人裁定「1回目・2回目・3回目の区別が
 * つきやすいよう、それぞれを太い罫線で囲って」）。線は日の枠と同じ太さ・色（--sheet-rule-bold・--c-ink2）。
 * 線は上に重ねて描く（::after・押せない）＝列の幅を変えない（見出し・保存済み・書きかけで同じ位置にそろう）。
 * 左の線は各回に、右の線は最後の回だけ（回と回の間を 4px にしない）。上の線は見出しの行、下の線は欄の最後の行。
 * 画面だけ（印刷は従来どおり）
 */
function SetBox({
  last = false,
  top = false,
  bottom = false,
  children,
}: {
  last?: boolean
  top?: boolean
  bottom?: boolean
  children: ReactNode
}) {
  const edges = `after:border-l-2${last ? ' after:border-r-2' : ''}${top ? ' after:border-t-2' : ''}${bottom ? ' after:border-b-2' : ''}`
  return (
    <div
      className={`relative flex shrink-0 items-stretch after:pointer-events-none after:absolute after:inset-0 after:border-ink2 after:content-[''] print:after:hidden ${edges}`}
    >
      {children}
    </div>
  )
}

/** 発熱者の1回分の呼び名「◯◯さんの◯回目（10:00）」。◯回目はその方のその日の何件目か（3件ずつ1行に束ねる） */
function feverWhat(name: string, rowKey: string, slot: number, v: Vital): string {
  const group = Number(rowKey.slice(rowKey.lastIndexOf('-') + 1))
  const nth = (Number.isFinite(group) ? group : 0) * FEVER_SETS + slot + 1
  const at = fmtTimeHM(v.measured_at)
  return `${name}さんの${nth}回目（${at === '' ? '時刻未記入' : at}）`
}

/** 他症状者の1件の呼び名「◯◯さんの他症状者（10:00）」 */
function symptomWhat(name: string, v: Vital): string {
  const at = fmtTimeHM(v.measured_at)
  return `${name}さんの他症状者（${at === '' ? '時刻未記入' : at}）`
}

function FeverBlock({
  ctx,
  folded = false,
  rows,
  drafts,
  onAdd,
  onPatchDraft,
  onRemoveDraft,
  onInsert,
  onUpdate,
  onDeleteSaved,
}: {
  ctx: SheetCtx
  /** 0件のため画面では隠す（まとめた1行に出る・2026-10-31） */
  folded?: boolean
  rows: FeverRow[]
  drafts: VitalDraft[]
  onAdd: () => void
  onPatchDraft: (key: string, patch: Partial<VitalDraft>) => void
  /** 追加した行の取り消し（未保存の行のみ） */
  onRemoveDraft: (key: string) => void
  onInsert: InsertVitalFn
  onUpdate: UpdateVitalFn
  /** 保存済みの測定1件の「✕」（確認ダイアログ → RPC delete_vital。what＝ダイアログに出す「◯◯さんの◯回目（時刻）」） */
  onDeleteSaved: DeleteSavedVitalFn
}) {
  const count = rows.length
  return (
    <SheetBlock
      title="発熱者"
      onAdd={onAdd}
      sectionId={foldSectionId(ctx.day, 'fever')}
      folded={folded}
      head={
        <>
          <HeadCell width="var(--w-name)">氏名</HeadCell>
          {Array.from({ length: FEVER_SETS }, (_, i) => (
            <SetBox key={i} top last={i === FEVER_SETS - 1}>
              <HeadCell width={W_TIME}>{`${i + 1}回目 時`}</HeadCell>
              <HeadCell width="var(--w-temp)">体温</HeadCell>
              <HeadCell width="var(--w-spo2)">SpO2</HeadCell>
              <HeadCell width={W_BP}>血圧</HeadCell>
              <HeadCell width="var(--w-pulse)">脈</HeadCell>
              <DelColCell />
            </SetBox>
          ))}
        </>
      }
    >
      {rows.map((row, i) => {
        const name = residentName(ctx.residentById.get(row.residentId), row.residentId)
        /** 欄の最後の行（各回の囲みの下の線を引く） */
        const lastRow = drafts.length === 0 && i === rows.length - 1
        return (
          <div key={row.key}>
            {/* 1行おきの縞（指示16） */}
            <Row className={altClass(i)}>
              <LeadCell text={i === 0 ? `${count}名` : ''} />
              <Cell width="var(--w-name)" className="flex items-center">
                {/* 食い違いを解決した後のフォーカスの戻り先（タブ順には入れない） */}
                <span id={vitalNameId(ctx.day, row.key)} tabIndex={-1} className="truncate font-bold">
                  {name}
                  {/* 他の端末がこの方の発熱者の欄を入力中（「✎」・読み上げは「入力中: 職員B」）。
                      日報に出ない種別（定時など）の入力中は数えない */}
                  {(() => {
                    const busy = ctx.presence.rowBusy('vitals', ctx.day, row.residentId, ['observation'])
                    return busy === null ? null : <RowBusyMark text={busy} />
                  })()}
                </span>
              </Cell>
              {row.slots.map((v, i) => (
                <SetBox key={i} last={i === FEVER_SETS - 1} bottom={lastRow}>
                  <VitalSetCells
                    name={`${name} ${i + 1}回目`}
                    vital={v}
                    input={null}
                    disabled={ctx.disabled}
                    place={{ presence: ctx.presence, day: ctx.day, residentId: row.residentId, kind: 'observation', id: v?.id ?? null }}
                    onError={(m) => ctx.setStatus(row.key, { tone: 'danger', text: m })}
                    onCommit={(patch, clearing, label, basePatch) => {
                      if (v) onUpdate(v, patch, row.key, clearing, label, basePatch)
                      // 空き枠は「値が入った時」だけ行を作る（空欄の確定で空行を作らない）
                      else if (hasVitalValue(patch))
                        void onInsert(row.key, row.residentId, 'observation', patch, null)
                    }}
                  />
                  {/* その回の測定だけを消す「✕」（2026-10-09 本人裁定・画面だけ）。空き枠には出さない */}
                  <DelColCell>
                    {v && !ctx.disabled ? (
                      <RowDeleteButton
                        label={`${feverWhat(name, row.key, i, v)}の測定を削除`}
                        onClick={() => onDeleteSaved(v, row.key, feverWhat(name, row.key, i, v))}
                      />
                    ) : null}
                  </DelColCell>
                </SetBox>
              ))}
            </Row>
            <StatusText status={ctx.status[row.key]} />
            <CompareVitalButtons ctx={ctx} rowKey={row.key} name={name} />
          </div>
        )
      })}

      {drafts.map((d, di) => {
        const name = d.residentId == null ? '' : residentName(ctx.residentById.get(d.residentId), d.residentId)
        const disabled = ctx.disabled || d.locked
        const dirty =
          d.residentId != null || d.sets.some((s) => s.at || s.temp || s.spo2 || s.bp || s.pulse)
        return (
          <div key={d.key}>
            {/* 空の行は実物と同じ「固定の空欄」。書き始めた行だけ背景を変える。
                書きかけでない行は1行おきの縞（指示16。書きかけの背景を縞で消さない） */}
            <Row className={dirty ? 'bg-surface2' : altClass(rows.length + di)}>
              <LeadCell text={rows.length === 0 && di === 0 ? `${count}名` : ''} />
              <PickerCell
                width="var(--w-name)"
                text={name}
                label={name === '' ? '対象の利用者を選ぶ' : `対象 ${name}。押すと選び直します`}
                disabled={disabled}
                onClick={() => ctx.openResident({ for: 'vitalTarget', key: d.key })}
                // 空のまま足した行も消せるようにする（2026-10-09 指示。送信待ちの行は disabled なので出ない）。
                // 保存済みの行は、各回の「✕」で1回分ずつ消す（deleteSavedVital・0020 delete_vital）
                onDelete={() => onRemoveDraft(d.key)}
                deleteLabel={rowDeleteLabel(name)}
                deleteScreenOnly
              />
              {d.sets.map((s, i) => (
                <SetBox key={i} last={i === FEVER_SETS - 1} bottom={di === drafts.length - 1}>
                  <VitalSetCells
                    name={`${name === '' ? '未選択' : name} ${i + 1}回目`}
                    vital={null}
                    input={s}
                    // 2回目以降は1回目を保存してから記入する（保存前に消えてしまう入力を作らない）
                    disabled={disabled || i > 0}
                    place={
                      d.residentId == null
                        ? undefined
                        : { presence: ctx.presence, day: ctx.day, residentId: d.residentId, kind: 'observation', id: null }
                    }
                    onError={(m) => ctx.setStatus(d.key, { tone: 'danger', text: m })}
                    onInput={(patch) =>
                      onPatchDraft(d.key, {
                        sets: d.sets.map((x, j) => (j === i ? { ...x, ...patch } : x)),
                      })
                    }
                    onCommit={(patch) => {
                      if (d.residentId == null) return
                      // 同じ枠に先に入れてある値も一緒に送る（1セルずつ消えないように）
                      const merged = { ...setToPatch(s), ...patch }
                      // 値が1つも無ければ保存しない（空欄の確定で空行を作らない）
                      if (!hasVitalValue(merged)) return
                      void onInsert(d.key, d.residentId, 'observation', merged, d.key)
                    }}
                  />
                  {/* 保存済みの行の「✕」の列とそろえる空き（画面だけ） */}
                  <DelColCell />
                </SetBox>
              ))}
            </Row>
            {/* 空欄のままの行には案内も取り消しも出さない（実物と同じ「ただの空行」にする） */}
            {dirty && (
              <p className="flex flex-wrap items-center gap-gap px-1 text-ink2 print:!static print:!max-w-none" style={NARROW_STICKY}>
                {d.locked ? (
                  <span className="flex-auto text-warn">
                    <span aria-hidden="true">▲ </span>
                    {MSG_LOCKED_DELETE}
                  </span>
                ) : (
                  <span className="flex-auto">
                    <span aria-hidden="true">ⓘ </span>
                    {d.residentId == null
                      ? '氏名を選び、1回目の値を入れると保存します'
                      : '1回目の値を入れると保存します（2回目以降は保存後に記入できます）'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onRemoveDraft(d.key)}
                  disabled={d.locked}
                  className="sheet-dense-btn rounded-sm border border-border-strong px-1 text-link disabled:border-border disabled:text-ink3"
                >
                  この行を取り消す
                </button>
              </p>
            )}
            <StatusText status={ctx.status[d.key]} />
          </div>
        )
      })}
      <OrphanVitals ctx={ctx} kind="observation" />
    </SheetBlock>
  )
}

// ══════════════════════════════════════════════════════════════
// 他症状者（時 KT SpO2 BP P ＋ 症状）
// ══════════════════════════════════════════════════════════════

function SymptomBlock({
  ctx,
  folded = false,
  rows,
  drafts,
  onAdd,
  onPatchDraft,
  onRemoveDraft,
  onInsert,
  onUpdate,
  onDeleteSaved,
}: {
  ctx: SheetCtx
  /** 0件のため画面では隠す（まとめた1行に出る・2026-10-31） */
  folded?: boolean
  rows: Vital[]
  drafts: VitalDraft[]
  onAdd: () => void
  onPatchDraft: (key: string, patch: Partial<VitalDraft>) => void
  /** 追加した行の取り消し（未保存の行のみ） */
  onRemoveDraft: (key: string) => void
  onInsert: InsertVitalFn
  onUpdate: UpdateVitalFn
  /** 保存済みの測定1件の「✕」（確認ダイアログ → RPC delete_vital。what＝ダイアログに出す「◯◯さんの◯回目（時刻）」） */
  onDeleteSaved: DeleteSavedVitalFn
}) {
  const count = rows.length
  return (
    <SheetBlock
      title="他症状者"
      onAdd={onAdd}
      sectionId={foldSectionId(ctx.day, 'symptom')}
      folded={folded}
      head={
        <>
          <HeadCell width="var(--w-name)">氏名</HeadCell>
          {/* 発熱者の各回と同じ形の囲み（1組だけでも、上の発熱者の1回目と列と線がそろう） */}
          <SetBox top last>
            <HeadCell width={W_TIME}>時</HeadCell>
            <HeadCell width="var(--w-temp)">体温</HeadCell>
            <HeadCell width="var(--w-spo2)">SpO2</HeadCell>
            <HeadCell width={W_BP}>血圧</HeadCell>
            <HeadCell width="var(--w-pulse)">脈</HeadCell>
            <DelColCell />
          </SetBox>
          <HeadCell grow>症状</HeadCell>
        </>
      }
    >
      {rows.map((v, i) => {
        const key = `s${v.id}`
        /** 欄の最後の行（囲みの下の線を引く） */
        const lastRow = drafts.length === 0 && i === rows.length - 1
        const name = residentName(ctx.residentById.get(v.resident_id), v.resident_id)
        return (
          <div key={key}>
            {/* 1行おきの縞（指示16） */}
            <Row className={altClass(i)}>
              <LeadCell text={i === 0 ? `${count}名` : ''} />
              <Cell width="var(--w-name)" className="flex items-center">
                {/* 食い違いを解決した後のフォーカスの戻り先（タブ順には入れない） */}
                <span id={vitalNameId(ctx.day, key)} tabIndex={-1} className="truncate font-bold">
                  {name}
                  {/* 他の端末がこの方の他症状者の欄を入力中（「✎」・読み上げは「入力中: 職員B」）。
                      日報に出ない種別（定時など）の入力中は数えない */}
                  {(() => {
                    const busy = ctx.presence.rowBusy('vitals', ctx.day, v.resident_id, ['symptom'])
                    return busy === null ? null : <RowBusyMark text={busy} />
                  })()}
                </span>
              </Cell>
              <SetBox last bottom={lastRow}>
                <VitalSetCells
                  name={name}
                  vital={v}
                  input={null}
                  disabled={ctx.disabled}
                  place={{ presence: ctx.presence, day: ctx.day, residentId: v.resident_id, kind: 'symptom', id: v.id }}
                  onError={(m) => ctx.setStatus(key, { tone: 'danger', text: m })}
                  onCommit={(patch, clearing, label, basePatch) =>
                    onUpdate(v, patch, key, clearing, label, basePatch)
                  }
                />
                {/* この1件を消す「✕」（2026-10-09 本人裁定・画面だけ） */}
                <DelColCell>
                  {ctx.disabled ? null : (
                    <RowDeleteButton
                      label={`${symptomWhat(name, v)}の測定を削除`}
                      onClick={() => onDeleteSaved(v, key, symptomWhat(name, v))}
                    />
                  )}
                </DelColCell>
              </SetBox>
              <Cell grow pad={false}>
                <SheetCell
                  value={v.symptom ?? ''}
                  onCommit={
                    ctx.disabled
                      ? undefined
                      : (raw, meta) =>
                          onUpdate(
                            v,
                            { symptom: raw.trim() === '' ? null : raw.trim() },
                            key,
                            raw.trim() === '' && (v.symptom ?? '') !== '',
                            '症状',
                            // 編集を始めた時にセルに出ていた文字（構造規約 R-E の基準）
                            { symptom: meta.base.trim() === '' ? null : meta.base.trim() },
                          )
                  }
                  width="100%"
                  align="left"
                  multiline
                  placeholder="症状"
                  ariaLabel={`${name} の症状`}
                  as="div"
                  tone="row"
                  {...setCellPresence(
                    { presence: ctx.presence, day: ctx.day, residentId: v.resident_id, kind: 'symptom', id: v.id },
                    ['symptom'],
                  )}
                />
              </Cell>
            </Row>
            <StatusText status={ctx.status[key]} />
            <CompareVitalButtons ctx={ctx} rowKey={key} name={name} />
          </div>
        )
      })}

      {drafts.map((d, di) => {
        const name = d.residentId == null ? '' : residentName(ctx.residentById.get(d.residentId), d.residentId)
        const disabled = ctx.disabled || d.locked
        const set = d.sets[0] ?? emptySet()
        const dirty =
          d.residentId != null ||
          d.symptom.trim() !== '' ||
          Boolean(set.at || set.temp || set.spo2 || set.bp || set.pulse)
        return (
          <div key={d.key}>
            {/* 空の行は実物と同じ「固定の空欄」。書き始めた行だけ背景を変える。
                書きかけでない行は1行おきの縞（指示16。書きかけの背景を縞で消さない） */}
            <Row className={dirty ? 'bg-surface2' : altClass(rows.length + di)}>
              <LeadCell text={rows.length === 0 && di === 0 ? `${count}名` : ''} />
              <PickerCell
                width="var(--w-name)"
                text={name}
                label={name === '' ? '対象の利用者を選ぶ' : `対象 ${name}。押すと選び直します`}
                disabled={disabled}
                onClick={() => ctx.openResident({ for: 'vitalTarget', key: d.key })}
                // 空のまま足した行も消せるようにする（2026-10-09 指示。送信待ちの行は disabled なので出ない）。
                // 保存済みの行は、各回の「✕」で1回分ずつ消す（deleteSavedVital・0020 delete_vital）
                onDelete={() => onRemoveDraft(d.key)}
                deleteLabel={rowDeleteLabel(name)}
                deleteScreenOnly
              />
              <SetBox last bottom={di === drafts.length - 1}>
                <VitalSetCells
                  name={name === '' ? '未選択' : name}
                  vital={null}
                  input={set}
                  disabled={disabled}
                  place={
                    d.residentId == null
                      ? undefined
                      : { presence: ctx.presence, day: ctx.day, residentId: d.residentId, kind: 'symptom', id: null }
                  }
                  onError={(m) => ctx.setStatus(d.key, { tone: 'danger', text: m })}
                  onInput={(patch) => onPatchDraft(d.key, { sets: [{ ...set, ...patch }] })}
                  onCommit={(patch) => {
                    if (d.residentId == null) return
                    const merged = {
                      ...setToPatch(set),
                      ...patch,
                      symptom: d.symptom.trim() === '' ? null : d.symptom.trim(),
                    }
                    // 値も症状も無ければ保存しない（空欄の確定で空行を作らない）
                    if (!hasVitalValue(merged)) return
                    void onInsert(d.key, d.residentId, 'symptom', merged, d.key)
                  }}
                />
                {/* 保存済みの行の「✕」の列とそろえる空き（画面だけ） */}
                <DelColCell />
              </SetBox>
              <Cell grow pad={false}>
                <SheetCell
                  value={d.symptom}
                  onCommit={
                    disabled
                      ? undefined
                      : (raw) => {
                          onPatchDraft(d.key, { symptom: raw })
                          if (d.residentId == null || raw.trim() === '') return
                          // 同じ行に入れてある測定値も一緒に送る
                          const merged = { ...setToPatch(set), symptom: raw.trim() }
                          void onInsert(d.key, d.residentId, 'symptom', merged, d.key)
                        }
                  }
                  width="100%"
                  align="left"
                  multiline
                  placeholder="症状"
                  ariaLabel="症状"
                  as="div"
                  tone="row"
                  {...setCellPresence(
                    d.residentId == null
                      ? undefined
                      : { presence: ctx.presence, day: ctx.day, residentId: d.residentId, kind: 'symptom', id: null },
                    ['symptom'],
                  )}
                />
              </Cell>
            </Row>
            {/* 空欄のままの行には案内も取り消しも出さない（実物と同じ「ただの空行」にする） */}
            {dirty && (
              <p className="flex flex-wrap items-center gap-gap px-1 text-ink2 print:!static print:!max-w-none" style={NARROW_STICKY}>
                {d.locked ? (
                  <span className="flex-auto text-warn">
                    <span aria-hidden="true">▲ </span>
                    {MSG_LOCKED_DELETE}
                  </span>
                ) : d.residentId == null ? (
                  <span className="flex-auto">
                    <span aria-hidden="true">ⓘ </span>氏名を選び、症状か値を入れると保存します
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => onRemoveDraft(d.key)}
                  disabled={d.locked}
                  className="sheet-dense-btn rounded-sm border border-border-strong px-1 text-link disabled:border-border disabled:text-ink3"
                >
                  この行を取り消す
                </button>
              </p>
            )}
            <StatusText status={ctx.status[d.key]} />
          </div>
        )
      })}
      <OrphanVitals ctx={ctx} kind="symptom" />
    </SheetBlock>
  )
}

// ══════════════════════════════════════════════════════════════
// 申し送り（対象 | 本文 | 記入者）
// ══════════════════════════════════════════════════════════════

interface NoteBlockProps {
  ctx: SheetCtx
  title: string
  /** タイトル帯の配色（指示8・note=ピンク / care=水色 / night=ネイビー） */
  tone: NoteTone
  rows: Note[]
  drafts: NoteDraft[]
  showReporter: boolean
  actorId: number | null
  expanded: string | null
  onToggleExpand: (key: string) => void
  onAdd: () => void
  /** base＝編集を始めた時の本文（SheetCell が渡す） */
  onCommitBody: (key: string, value: string, base?: string) => void
  /** 確定しないまま編集が終わった本文（捨てない） */
  onAbandonBody: (key: string, value: string, base: string) => void
  onPatchDraft: (key: string, patch: Partial<NoteDraft>) => void
  onUpdateNote: (note: Note, patch: NotePatch, bases?: Partial<Record<keyof NotePatch, unknown>>) => Promise<void>
  onDelete: (key: string) => void
  /** 送信待ち・止まっている申し送り（行 id → 送信待ち）。行の下に印と〔くらべて選ぶ〕を出す */
  pending: Map<number, PendingNoteRow>
  /** 止まっている申し送りを〔くらべて選ぶ〕で開く */
  onResolve: (note: Note) => void
  /** 申し送り1件の変更の記録を開く */
  onHistory: (note: Note) => void
  /** 書きかけの行の本文を打った（「書いています」を配るのは手を入れた行だけ・F21） */
  onTouch?: (key: string) => void
  /** 枠の外側の余白・区切り線を足したい時だけ渡す（デイサービス欄の .dsheet-gap-block・.dsheet-island、夜勤の .dsheet-sep-block・.dsheet-island-night） */
  className?: string
  /** この欄のロックの状態（2026-10-15 本人回答・仕様 §2） */
  lock: NoteLockView
  /** 〔ロック解除〕〔ロックに戻す〕（事務所・管理者のログインの時だけ。現場のログインには渡さない＝ボタンを描かない） */
  onToggleUnlock?: () => void
  /** 検索で合った記録の id（null＝絞り込んでいない・仕様 §1） */
  matched: ReadonlySet<number> | null
}

/**
 * 申し送りの欄（2026-10-15 本人回答で列を「対象｜分類｜内容｜記入者｜色」に。詳細列・詳細の窓は外した）。
 * 同じ日・同じ区分・同じ方（resident_id）の記録は1つの行にまとめて出す（noteGroup.ts。データは1件ずつのまま）。
 * ロック中の欄は、保存済みの行を読み取り専用にし〔＋行〕を出さない。書きかけ（入力のある行）は消さずに出す
 * （保存しようとした時に止めて理由を出す）。空の書きかけ行はロック中は出さない（書いても保存できないため）
 */
function NoteBlock({
  ctx,
  title,
  tone,
  rows,
  drafts,
  showReporter,
  actorId,
  expanded,
  onToggleExpand,
  onAdd,
  onCommitBody,
  onAbandonBody,
  onPatchDraft,
  onUpdateNote,
  onDelete,
  pending,
  onResolve,
  onHistory,
  onTouch,
  className = '',
  lock,
  onToggleUnlock,
  matched,
}: NoteBlockProps) {
  const count = rows.length
  // 行の並びは読み込みの並び（時刻→id）のまま。保存した直後の行は末尾にある。同じ方の行があれば、日勤・16時以降・夜勤では
  // まとめた行ごと後に書いた記録の位置（末尾）へ移る（2026-11-17 本人指示）。デイは最初の記録の位置のまま（仕様 §4）
  const groups = useMemo(() => groupNotesByResident(rows, null), [rows])
  const shown = matched === null ? null : countMatched(rows, matched)
  const locked = lock.locked && !lock.unlocked
  // ロック中は保存済みの行を読み取り専用にする（封鎖中と同じ扱い。✕・色・対象・記入者・本文も変えられない）
  const savedCtx: SheetCtx = locked && !ctx.disabled ? { ...ctx, disabled: true, lockOnly: true } : ctx
  // 検索で絞り込んでいる間も空の書きかけ行は出さない（結果の間に空行を挟まない）。〔＋行〕も出さない（足した空行が見えないため）
  const searching = matched !== null
  const shownDrafts = visibleNoteDrafts(drafts, locked || searching)
  // 1行おきの縞は、画面に出している行で数える（検索で隠した行を数えると縞が乱れる）
  let alt = 0
  return (
    <section aria-label={title} className={className}>
      {/* 実物のタイトル帯（日付＋ブロック名。配色は指示8）。ロック中は〔＋行〕を出さない */}
      <NoteTitleBand
        day={ctx.day}
        title={title}
        tone={tone}
        count={count}
        shown={shown}
        onAdd={locked || searching ? undefined : onAdd}
        lock={lock}
        onToggleUnlock={onToggleUnlock}
      />
      {/* 2026-08-31 指示: 件数の列は出さない（件数はタイトル帯にある）。対象を最左端に置く。
          2026-10-15 本人回答: 詳細の列を外し、対象の右・内容の左に分類の列（紙も同じ） */}
      <HeadRow className="dsheet-head">
        <HeadCell width="var(--w-target)">対象</HeadCell>
        <HeadCell width="var(--w-category)">分類</HeadCell>
        <HeadCell grow>内容</HeadCell>
        {showReporter && <HeadCell width="var(--w-reporter)">記入者</HeadCell>}
        <HeadCell width="var(--w-reporter)">色</HeadCell>
      </HeadRow>

      {groups.map((g) => {
        const hidden = matched !== null && !g.notes.some((n) => matched.has(n.id))
        const i = hidden ? -1 : alt++
        const key = g.notes.length > 1 ? g.key : `n${g.notes[0].id}`
        return (
          <NoteRow
            key={g.key}
            ctx={savedCtx}
            rowKey={key}
            group={g}
            draft={null}
            // 夜勤ブロックの記載内容は赤字の太字（指示15）
            night={tone === 'night'}
            // 1行おきの縞（指示16）。保存済みの行 → 追加した行 の並び順で数える
            alt={i >= 0 && altClass(i) !== ''}
            hidden={hidden}
            matched={matched}
            showReporter={showReporter}
            actorId={actorId}
            expanded={expanded === key}
            onToggleExpand={onToggleExpand}
            onCommitBody={onCommitBody}
            onAbandonBody={onAbandonBody}
            onPatchDraft={onPatchDraft}
            onUpdateNote={onUpdateNote}
            onDelete={onDelete}
            pending={pending}
            onResolve={onResolve}
            onHistory={onHistory}
            lock={lock}
          />
        )
      })}

      {shownDrafts.map((d) => (
        <NoteRow
          key={d.key}
          // 送信待ちの登録の行（locked）はロック中は直せない（積んだ変更はサーバーに止められる）。それ以外の書きかけは
          // ロック中も打てる（入力を消さない。保存しようとした時に止めて理由を出す）
          ctx={d.locked ? savedCtx : ctx}
          rowKey={d.key}
          group={null}
          draft={d}
          night={tone === 'night'}
          alt={altClass(alt++) !== ''}
          hidden={false}
          matched={null}
          showReporter={showReporter}
          actorId={actorId}
          expanded={expanded === d.key}
          onToggleExpand={onToggleExpand}
          onCommitBody={onCommitBody}
          onAbandonBody={onAbandonBody}
          onPatchDraft={onPatchDraft}
          onUpdateNote={onUpdateNote}
          onDelete={onDelete}
          pending={pending}
          onResolve={onResolve}
          onHistory={onHistory}
          onTouch={onTouch}
          lock={lock}
        />
      ))}
    </section>
  )
}

/** 検索で合った記録の数（表題帯の「n件中m件」の m。記録の件数で数える） */
function countMatched(rows: readonly Note[], matched: ReadonlySet<number>): number {
  let m = 0
  for (const n of rows) if (matched.has(n.id)) m += 1
  return m
}

/**
 * 画面に出す書きかけの行。hideEmpty（ロック中〔解除していない〕・検索で絞り込み中）は、入力のある行と送信待ちの登録の行だけ
 * （空の行は出さない＝書いても保存できない行・結果の間の空行を置かない。入力のある行は消さない）。それ以外は全部
 */
function visibleNoteDrafts(drafts: readonly NoteDraft[], hideEmpty: boolean): NoteDraft[] {
  if (!hideEmpty) return drafts as NoteDraft[]
  return drafts.filter((d) => d.locked || noteHasInput(d))
}

interface NoteRowProps
  extends Omit<NoteBlockProps, 'title' | 'tone' | 'rows' | 'drafts' | 'onAdd' | 'expanded' | 'className' | 'onToggleUnlock'> {
  rowKey: string
  /** 保存済みの行（同じ方の記録をまとめた行。1件だけの行も同じ形）。書きかけの行では null */
  group: NoteGroupRow | null
  draft: NoteDraft | null
  /** 夜勤申し送りの行（記載内容を赤字の太字にする・指示15） */
  night: boolean
  /** 1行おきの縞を敷く行か（指示16。行の色が付いている行では色を優先する） */
  alt: boolean
  /** 検索で合わなかった行（画面では出さない。紙には出す＝sheet.css の .dsheet-search-hide） */
  hidden: boolean
  /** この行の分類の窓を開いているか（申し送りブロック内で1行だけ開く） */
  expanded: boolean
}

function NoteRow({
  ctx,
  rowKey,
  group,
  draft,
  night,
  alt,
  hidden,
  matched,
  showReporter,
  expanded,
  onToggleExpand,
  onCommitBody,
  onAbandonBody,
  onPatchDraft,
  onUpdateNote,
  onDelete,
  pending,
  onResolve,
  onHistory,
  onTouch,
  lock,
}: NoteRowProps) {
  // 送信待ちの登録の行（ck あり）は直せる（変更は notes#ck:<ck> に積む）。それ以外の送信待ちの行は直せない
  const disabled = ctx.disabled || (draft?.locked === true && draft.ck === undefined)
  const notes = group?.notes ?? []
  const first: Note | null = notes[0] ?? null
  /** 2件以上の記録をまとめた行（内容欄に記録ごとの本文を並べる） */
  const multi = notes.length > 1
  /**
   * まとめた行で、記録ごとに記入者の枠を区切って出す（2026-10-20 本人指示。記入者の列がある区分だけ）。
   * 内容欄の中に記録ごとの「本文｜記入者｜色」の小さな行を置き、外側の記入者・色の列は出さない
   * （罫線の位置は列見出しと同じ＝内容欄は右の罫線を引かず、本文・記入者・色の枠がそれぞれ右の罫線を持つ）
   */
  const perLineReporter = multi && showReporter
  const color = first ? first.color : (draft?.color ?? null)
  const residentId = first ? first.resident_id : (draft?.residentId ?? null)
  const targetPicked = first !== null || (draft?.targetPicked ?? false)
  const reporterId = first ? first.reporter_id : (draft?.reporterId ?? null)
  /** 一覧に無い記入者の名前（0058・職員が無い時だけ使う） */
  const reporterName = first ? (first.reporter_name ?? null) : (draft?.reporterName ?? null)
  const categories: NoteCategory[] = group ? group.categories : (draft?.categories ?? [])
  /** 重要度の印（分類欄の頭に出す。まとめた行は一番重いもの・詳細列を外したので行の上に残す） */
  const importance = notes.some((n) => n.importance === 'critical')
    ? 'critical'
    : notes.some((n) => n.importance === 'important')
      ? 'important'
      : 'normal'

  const target = residentId === null ? undefined : ctx.residentById.get(residentId)
  const targetText = !targetPicked
    ? ''
    : residentId === null
      ? 'スタッフへ（全体）'
      : noteTargetName(target, residentId)
  /** 表示名を使っている行だけ、分類の窓にマスタの氏名を添える（本名で確かめられるように） */
  const targetRealName = target && hasNoteAlias(target) ? target.name : null
  const reporterText = reporterLabel({ reporter_id: reporterId, reporter_name: reporterName }, (id) => staffName(ctx.staffById.get(id), id))
  const nameOf = (id: number): string | null => ctx.staffById.get(id)?.name ?? null
  const lines = group ? noteGroupLines(group, nameOf) : []

  const setColor = (n: Note | null, c: NoteColor | null) => {
    // 5色・色なしを選んだ時は、自由に選んだ色を外して一緒に送る（0071）
    // 自由な色は空でもいつも一緒に送る＝他の端末が自由な色を付けていたら、2つを組で競合にする（サーバーの色の組・0071）
    if (n) void onUpdateNote(n, { color: c, color_hex: null })
    else if (draft) onPatchDraft(draft.key, { color: c })
  }
  /** 自由な色を選んだ（0071）。5色の名前は空にして送る＝旧版の端末では色なしに見える（旧版は自由な色を知らない） */
  const setHex = (n: Note, hex: string) => void onUpdateNote(n, { color: null, color_hex: hex })
  const rowHexStyle = !multi && first ? colorHexStyle(noteRowHex(first)) : null
  /** 対象を選ぶ行き先。まとめた行は、まとめた記録の全部の対象を選び直す（行＝その方の記録のため） */
  const pickTarget = () =>
    ctx.openResident({ for: 'noteTarget', key: multi ? `gids:${notes.map((n) => n.id).join(',')}` : rowKey })
  const categoryLabel = `分類 ${categories.length === 0 ? 'なし' : categories.join('・')}${
    importance === 'normal' ? '' : `・${IMPORTANCE_LABEL[importance]}`
  }。押すと分類・重要度の窓を開きます`

  return (
    // 行の色（NoteColor）を選んである行は、その色をそのまま敷く（指示8の機能を維持）。
    // 色の無い行だけ1行おきの縞を敷く＝意味のある色が縞に負けない（指示16）。
    // まとめた行は記録ごとの色をその本文の地に敷く（行全体には敷かない＝他の記録まで同じ色に見せない）
    <div
      // 自由に選んだ色（0071）がある行は、その色を地に敷き、行の中の文字の色を地に合わせる（colorHexStyle）
      className={`${rowHexStyle !== null ? COLOR_HEX_CLASS : color && !multi ? NOTE_COLOR_CLASS[color] : alt ? 'sheet-alt' : ''}${hidden ? ' dsheet-search-hide' : ''}`}
      style={rowHexStyle ?? undefined}
      // くらべて選んだ後のフォーカスの戻り先（〔くらべて選ぶ〕は解決すると消えるため）。まとめた行は本文ごとに付ける
      id={first && !multi ? `cl-note-row-${ctx.day}-${first.id}` : undefined}
      tabIndex={first && !multi ? -1 : undefined}
      data-note-group={multi ? notes.length : undefined}
      // 書きかけの行の本文を打った＝この行に手を入れた（「書いています」を配るのは手を入れた行だけ・F21。見た目は変わらない）
      onInput={draft !== null && !draft.locked && onTouch !== undefined ? () => onTouch(rowKey) : undefined}
    >
      <Row>
        <PickerCell
          width="var(--w-target)"
          text={targetText}
          label={
            targetText === ''
              ? '対象を選ぶ'
              : multi
                ? `対象 ${targetText}（${notes.length}件）。押すと${notes.length}件の対象を選び直します`
                : `対象 ${targetText}。押すと選び直します`
          }
          disabled={disabled}
          onClick={pickTarget}
          // 対象欄からそのまま行を消せるようにする（2026-09-05 指示）。保存済みの行は onDelete 側で確認ダイアログを挟む。
          // まとめた行は記録ごとに内容欄の「✕」で消す（どの記録を消すかを取り違えない）
          onDelete={multi ? undefined : () => onDelete(rowKey)}
          deleteLabel={targetText === '' ? 'この行を削除' : `${targetText}のこの申し送りを削除`}
          wrap
        />
        {/* 分類（2026-10-15）。押すと手前に分類の窓（分類・重要度・変更の記録）。ロック中でも開ける（中で押せなくなる） */}
        <Cell width="var(--w-category)" pad={false} className="flex items-stretch">
          <button
            type="button"
            onClick={() => onToggleExpand(rowKey)}
            aria-haspopup="dialog"
            aria-label={categoryLabel}
            style={ROW_BTN_STYLE}
            className={`${CELL_HIT} flex w-full flex-wrap items-center gap-[2px] rounded-sm px-1 text-left text-link`}
          >
            {/* 記号と文字で状態が分かるようにする（色だけに頼らない） */}
            {importance !== 'normal' ? <span className="text-ink">{IMPORTANCE_LABEL[importance]}</span> : null}
            <CategoryChips categories={categories} />
            {categories.length === 0 && importance === 'normal' ? <span aria-hidden="true">…</span> : null}
          </button>
        </Cell>
        {/* 余白は SheetCell 側だけが持つ（対象・記入者と本文の左端をそろえる）。
            夜勤の記載内容は赤字の太字（指示15・sheet.css の .dsheet-night-body）。
            ※ sheet.css は `.dsheet-night-body, .dsheet-night-body *` と**子孫にも当てて**あるので、
              本文を描く SheetCell が自前で持つ文字色（tone='row' → .text-ink）にも届く。
              詳細度は同じ（クラス1つぶん）で、sheet.css は Tailwind の utilities より後に
              読み込まれる（main.tsx: index.css → App.tsx: sheet.css）＝後勝ちで赤太字になる */}
        <Cell grow pad={false} bare={perLineReporter} className={night ? 'dsheet-night-body' : ''}>
          {multi ? (
            // まとめた行: 最初の本文、改行して2件目以降の本文＋「（記入者の姓）」（仕様 §4）。本文は記録ごとに直せる・消せる
            lines.map((line, i) => {
              const n = line.note
              const k = `n${n.id}`
              const dim = matched !== null && !matched.has(n.id)
              const lineReporter = reporterLabel(n, (id) => staffName(ctx.staffById.get(id), id))
              return (
                <div
                  key={n.id}
                  id={`cl-note-row-${ctx.day}-${n.id}`}
                  tabIndex={-1}
                  className={`flex ${perLineReporter ? 'items-stretch' : 'items-start'}${i > 0 ? ' border-t border-border' : ''}${
                    colorHexStyle(noteRowHex(n)) !== null ? ` ${COLOR_HEX_CLASS}` : n.color ? ` ${NOTE_COLOR_CLASS[n.color]} dsheet-own-color` : ''
                  }${dim ? ' dsheet-search-dim' : ''}`}
                  style={colorHexStyle(noteRowHex(n)) ?? undefined}
                >
                  <div className={`flex min-w-0 flex-1 items-start${perLineReporter ? ' border-r border-border' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <SheetCell
                      value={line.body}
                      onCommit={disabled ? undefined : (v, m) => onCommitBody(k, v, m.base)}
                      onAbandon={(v, m) => onAbandonBody(k, v, m.base)}
                      width="100%"
                      align="left"
                      multiline
                      // 太字・斜体（**太字**・__斜体__）を描き、編集中は〔太字〕〔斜体〕を出す（2026-12-08 本人指示）
                      rich
                      placeholder="内容"
                      ariaLabel={`申し送りの内容（${i + 1}件目）`}
                      as="div"
                      tone="row"
                    />
                  </div>
                  {i > 0 && !perLineReporter ? (
                    // 記入者の列が無い区分（夜勤）だけ: 2件目以降の末尾に記入者の姓（押すとこの記録の記入者を選び直す）。
                    // 記入者が無い時・1つ前の記録と同じ記入者の時は紙には何も出さない（同じ人は画面だけ薄い字・2026-11-07 本人指示）
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => ctx.openStaff({ for: 'noteReporter', key: k })}
                      aria-label={
                        line.suffix === ''
                          ? `${i + 1}件目の記入者を選ぶ`
                          : `${i + 1}件目の記入者 ${reporterLabel(n, nameOf)}${line.sameAsPrev ? '（前の記録と同じ）' : ''}。押すと選び直します`
                      }
                      style={ROW_BTN_STYLE}
                      className={`${CELL_HIT} shrink-0 rounded-sm px-1 text-left ${disabled || line.sameAsPrev ? 'text-ink2' : 'text-link'}${
                        line.suffix === '' || line.sameAsPrev ? ' print:hidden' : ''
                      }`}
                    >
                      {line.suffix === '' ? <span aria-hidden="true">（—）</span> : line.suffix}
                    </button>
                  ) : null}
                  {!disabled ? (
                    <button
                      type="button"
                      onClick={() => onDelete(k)}
                      aria-label={`${targetText}の${i + 1}件目の申し送りを削除`}
                      style={ROW_BTN_STYLE}
                      className={`${CELL_HIT} shrink-0 rounded-sm px-1 text-ink2 print:hidden`}
                    >
                      <span aria-hidden="true">✕</span>
                    </button>
                  ) : null}
                  </div>
                  {perLineReporter ? (
                    <>
                      {/* この記録の記入者（押すとこの記録だけ選び直す） */}
                      <PickerCell
                        width="var(--w-reporter)"
                        text={lineReporter}
                        label={
                          lineReporter === ''
                            ? `${i + 1}件目の記入者を選ぶ`
                            : `${i + 1}件目の記入者 ${lineReporter}。押すと選び直します`
                        }
                        disabled={disabled}
                        onClick={() => ctx.openStaff({ for: 'noteReporter', key: k })}
                      />
                      {/* この記録の色（その記録の小さな行の地に敷く） */}
                      <Cell width="var(--w-reporter)" className="flex items-center">
                        <ColorPicker
                          value={n.color}
                          hex={n.color_hex}
                          onPickHex={(h) => setHex(n, h)}
                          onChange={(c) => setColor(n, c)}
                          ariaLabel={`${i + 1}件目の色`}
                          disabled={disabled}
                        />
                      </Cell>
                    </>
                  ) : null}
                </div>
              )
            })
          ) : (
            <SheetCell
              value={first ? first.body : (draft?.body ?? '')}
              onCommit={disabled ? undefined : (v, m) => onCommitBody(rowKey, v, m.base)}
              // 確定しないまま行が置き換わる・送信待ちで編集できなくなる時の打ちかけを捨てない（修正依頼7）
              onAbandon={(v, m) => onAbandonBody(rowKey, v, m.base)}
              width="100%"
              align="left"
              multiline
              // 太字・斜体（**太字**・__斜体__）を描き、編集中は〔太字〕〔斜体〕を出す（2026-12-08 本人指示）
              rich
              placeholder="内容"
              ariaLabel="申し送りの内容"
              as="div"
              // 行の色は外側の div が敷く。既定の tone（不透明な bg-surface）だと
              // いちばん幅の広い本文セルだけ白く抜けて、行の色が伝わらなくなる
              tone="row"
            />
          )}
        </Cell>
        {showReporter && !perLineReporter && (
          <PickerCell
            width="var(--w-reporter)"
            text={reporterText}
            label={
              reporterText === ''
                ? multi
                  ? '1件目の記入者を選ぶ'
                  : '記入者を選ぶ'
                : `${multi ? '1件目の' : ''}記入者 ${reporterText}。押すと選び直します`
            }
            disabled={disabled}
            onClick={() => ctx.openStaff({ for: 'noteReporter', key: first && multi ? `n${first.id}` : rowKey })}
          />
        )}
        {/* 色は記入者の右（2026-08-31 指示）。封鎖中・送信待ち・ロック中の行は色も変えられない。
            まとめた行は記録ごとの色を縦に並べる（色はその本文の地に敷く） */}
        {perLineReporter ? null : (
        <Cell width="var(--w-reporter)" className={multi ? 'flex flex-col justify-start' : 'flex items-center'}>
          {multi ? (
            notes.map((n, i) => (
              <ColorPicker
                key={n.id}
                value={n.color}
                hex={n.color_hex}
                onPickHex={(h) => setHex(n, h)}
                onChange={(c) => setColor(n, c)}
                ariaLabel={`${i + 1}件目の色`}
                disabled={disabled}
              />
            ))
          ) : (
            <ColorPicker
              value={color}
              hex={first?.color_hex ?? null}
              // 自由な色は保存した行だけ（書きかけの行は保存の時に5色だけを送る）
              onPickHex={first ? (h) => setHex(first, h) : undefined}
              onChange={(c) => setColor(first, c)}
              ariaLabel="この行の色"
              disabled={disabled}
            />
          )}
        </Cell>
        )}
      </Row>

      {/* 送信待ちの登録の行は、画面の一言が無くても送信待ち・止まった印を出す（再読み込みの後も同じ・F1）。
          まとめた行は記録ごとの一言（行キー n<id>）を出す */}
      {multi ? (
        notes.map((n) => <StatusText key={n.id} status={ctx.status[`n${n.id}`]} />)
      ) : (
        <StatusText status={ctx.status[rowKey] ?? (first ? undefined : registrationMark(draft))} />
      )}

      {/* 送信待ち・止まっている変更の印（2026-09-29。送信待ちの本文は行に重ねて出している）。
          止まっている時は〔くらべて選ぶ〕を出す。何も無い行には何も出さない（見た目を変えない）。
          ロック中の欄で拒否された変更は、ロックの理由を出す（2026-10-15） */}
      {notes.map((n, i) => {
        const pend = pending.get(n.id)
        if (!pend) return null
        const lockedReject = pend.state === 'rejected' && lock.locked && !lock.unlocked
        return (
          // 狭い画面でも印と〔くらべて選ぶ〕が画面の中に入るよう、横にずらしても左端に留め、幅を画面に収める
          <div key={n.id} className="flex flex-wrap items-center gap-gap px-1 py-1 print:hidden" style={NARROW_STICKY}>
            <span className={`text-sm ${pend.state === 'pending' ? 'text-ink' : 'font-bold text-danger'}`}>
              {multi ? `${i + 1}件目: ` : ''}
              {lockedReject
                ? `▲ ${NOTE_LOCKED_MESSAGE}`
                : pendingNoteText(pend.state, Object.prototype.hasOwnProperty.call(pend.values, 'deleted_at'), isNoteRpcMissing())}
            </span>
            {pend.state !== 'pending' ? (
              <button
                type="button"
                onClick={() => onResolve(n)}
                className="min-h-tap rounded border border-primary bg-surface px-3 text-base font-bold text-primary"
              >
                くらべて選ぶ
              </button>
            ) : null}
          </div>
        )
      })}

      {/* 分類の窓（2026-10-15 本人回答。詳細の窓を置き換え）。行の中に描く＝.dsheet-body の描画の省略が窓の間は外れる */}
      {expanded && (
        <NoteCategoryModal
          onClose={() => onToggleExpand(rowKey)}
          ctx={ctx}
          notes={notes}
          lines={lines}
          draft={draft}
          targetText={targetText}
          targetRealName={targetRealName}
          disabled={disabled}
          lockedNow={lock.locked && !lock.unlocked}
          onUpdateNote={onUpdateNote}
          onPatchDraft={onPatchDraft}
          onHistory={onHistory}
        />
      )}
    </div>
  )
}

/**
 * 申し送りの分類の窓（フロートウィンドウ・2026-10-15 本人回答。詳細の窓を置き換えた）。
 * 中身は 分類の6つ＋〔全て〕・重要度・〔変更の記録〕だけ（既読の人数・職種タグ・行の削除は入れない＝本人回答）。
 * まとめた行は記録ごとに分類・重要度・変更の記録を出し、記録ごとに〔対象を選び直す〕を添える（1件ずつ直せる）。
 * 共通の器（ui.tsx の ModalShell）を使うので、Esc で閉じる・Tab が窓の中で循環する・閉じたら分類欄へフォーカスが戻る。
 * ボタンの高さ（min-h-tap＝44px）は縮めない（現場はタブレットの指操作）
 */
// max-w-full: 狭い画面・文字200%では文字を折り返して窓の幅に収める（2026-10-15 実測で「n件目の対象を選び直す」がはみ出した）
const DETAIL_BTN = 'min-h-tap max-w-full shrink-0 rounded-md border px-2 text-sm'

function NoteCategoryModal({
  onClose,
  ctx,
  notes,
  lines,
  draft,
  targetText,
  targetRealName,
  disabled,
  lockedNow,
  onUpdateNote,
  onPatchDraft,
  onHistory,
}: {
  onClose: () => void
  ctx: SheetCtx
  /** 保存済みの記録（まとめた行は2件以上）。書きかけの行は空 */
  notes: Note[]
  lines: ReturnType<typeof noteGroupLines>
  draft: NoteDraft | null
  /** どの行の窓かを見出しに出す（窓が行を覆うので、取り違えを防ぐ） */
  targetText: string
  /** 「申し送りでの表示名」で出している行の、マスタの氏名（設定が無い行は null・2026-09-01 指示の取り違え防止） */
  targetRealName: string | null
  /** 直せない（封鎖中・ロック中・送信待ちの行） */
  disabled: boolean
  /** ロック中（解除していない）。押せない理由を出す */
  lockedNow: boolean
  onUpdateNote: NoteRowProps['onUpdateNote']
  onPatchDraft: (key: string, patch: Partial<NoteDraft>) => void
  onHistory: (n: Note) => void
}) {
  const who = targetText === '' ? '対象は未選択' : targetText
  const multi = notes.length > 1
  return (
    <ModalShell open onClose={onClose} label={`申し送りの分類（${who}）`} narrow>
      <div className="flex items-center justify-between gap-gap border-b border-border px-3 py-2">
        <h2 className="min-w-0 flex-1 text-base font-bold text-ink">
          <span className="block truncate">
            申し送りの分類
            <span className="ml-2 text-sm font-normal text-ink2">{who}</span>
          </span>
          {/* 表示名で出している行は、マスタの氏名も添える（本名で確かめられるように） */}
          {targetRealName !== null && (
            <span className="block truncate text-sm font-normal text-ink2">利用者名 {targetRealName}</span>
          )}
        </h2>
        <button
          type="button"
          aria-label="閉じる"
          onClick={onClose}
          className="min-h-tap min-w-tap shrink-0 rounded text-base text-ink2"
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {lockedNow ? (
          <p className="mb-2 text-sm text-warn">
            <span aria-hidden="true">🔒 </span>
            この欄はロック中のため変更できません（事務所で解除できます）。
          </p>
        ) : null}
        {notes.length > 0 ? (
          <div className="space-y-3">
            {notes.map((n, i) => {
              const head = multi ? `${i + 1}件目の` : ''
              const line = lines[i]
              return (
                <div key={n.id} className={`space-y-2${i > 0 ? ' border-t border-border pt-3' : ''}`}>
                  {multi ? (
                    <p className="text-sm text-ink">
                      <span className="font-bold">{i + 1}件目</span>
                      <span className="ml-2 break-words text-ink2">
                        {/* 太字・斜体の印は外してから切り詰める（印が途中で切れて見えないように） */}
                        {(() => {
                          const t = plainText(n.body)
                          return t.length > 40 ? `${t.slice(0, 40)}…` : t
                        })()}
                        {line?.suffix ?? ''}
                      </span>
                    </p>
                  ) : null}
                  {/* 分類（6つ＋〔全て〕。複数選べる） */}
                  <CategoryToggles
                    value={n.categories ?? []}
                    disabled={disabled}
                    label={head}
                    scheduleDisabled={!ctx.canSchedule}
                    // 「予定」を付けた・外した時は行の色も一緒に送る（ピンク・2026-10-20）
                    onChange={(next) => {
                      const cp = scheduleColorPatch(n.categories, next, n.color)
                      // 「予定」を付けてピンクにする時は、自由に選んだ色も外す（ピンクが見えるように・0071）
                      const hp = cp.color === 'pink' && n.color_hex ? { color_hex: null } : {}
                      void onUpdateNote(n, { categories: next, ...cp, ...hp })
                    }}
                  />
                  {/* 「指示・決定事項」の印（0071・2026-12-08 本人指示）。付けた行が見出しの左の〔指示・決定事項〕の窓に出る */}
                  <DecisionToggle
                    value={n.decision === true}
                    // ロックだけが理由の時は押せる（印と保護だけの更新はロックで止めない・0071）
                    disabled={disabled && ctx.lockOnly !== true}
                    label={head}
                    // 印を外す時は保護も外す（後で付け直した時に、黙って期限なしの保護に戻らないように）
                    onChange={(v) => void onUpdateNote(n, v ? { decision: true } : { decision: false, ...(n.decision_keep ? { decision_keep: false } : {}) })}
                  />
                  {/* 「事務連絡」の印（0072・2026-12-09 本人指示）。付けた行が〔事務連絡〕の窓に印を外すまで出る */}
                  <OfficeToggle
                    value={n.office_notice === true}
                    // ロックだけが理由の時は押せる（印だけの更新はロックで止めない・0072）
                    disabled={disabled && ctx.lockOnly !== true}
                    label={head}
                    onChange={(v) => void onUpdateNote(n, { office_notice: v })}
                  />
                  {/* 重要度（見出しは上に置く＝狭い画面・文字200%でもボタンが窓の幅に収まる） */}
                  <div className="space-y-1">
                    <span className="block text-sm text-ink2">重要度</span>
                    <ImportanceToggles
                      value={n.importance}
                      disabled={disabled}
                      label={head}
                      onChange={(imp) => void onUpdateNote(n, { importance: imp })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-gap">
                    {/* この申し送りの変更の記録（2026-09-29・H4。窓を閉じてから開く＝窓を2枚重ねない） */}
                    <button
                      type="button"
                      onClick={() => {
                        onClose()
                        onHistory(n)
                      }}
                      className={`${DETAIL_BTN} border-border-strong text-link`}
                    >
                      {head}変更の記録
                    </button>
                    {multi ? (
                      // まとめた行の記録ごとの対象（1件だけ別の方へ付け替える。行の対象欄はまとめた全部を選び直す）
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          onClose()
                          ctx.openResident({ for: 'noteTarget', key: `n${n.id}` })
                        }}
                        className={`${DETAIL_BTN} border-border-strong text-link disabled:text-ink3`}
                      >
                        {head}対象を選び直す
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        ) : draft ? (
          <div className="space-y-2">
            <CategoryToggles
              value={draft.categories ?? []}
              // 送信待ちの登録の行（ck あり）は登録後の変更として積む（呼び手の onPatchDraft が振り分ける）
              disabled={disabled}
              scheduleDisabled={!ctx.canSchedule}
              onChange={(next) =>
                onPatchDraft(draft.key, { categories: next, ...scheduleColorPatch(draft.categories, next, draft.color) })
              }
            />
            <p className="text-sm text-ink2">
              <span aria-hidden="true">ⓘ </span>
              この行はまだ保存されていません。分類は保存の時に一緒に送ります。重要度・指示・決定事項の印・変更の記録は保存後に使えます。
            </p>
          </div>
        ) : null}
      </div>
    </ModalShell>
  )
}
