// 食事一覧（現行スプシ「食事量」タブの再現）。横に複数日を並べ、右端に水分の日合計列を新設する。
// 契約: docs/design/sheet-contracts.md §7 ／ 既存契約 docs/design/contracts.md
//
// この画面が守る規律:
// - 取得は日付レンジ指定の fetchMealsSheet のみ（全件ロード経路を作らない）
// - 保存は saveMealEdits（送信待ち → RPC apply_cell_edits の1本・2026-09-23 フェーズ2'）。送るのは編集した欄と
//   その基準だけで、書くかどうかはサーバーが欄ごとに決める（部分更新・空上書きをしない）
// - 競合（conflict）でも入力を消さない。表示中の値は残したまま「最新を読み込む」を促す
// - 送信できなかった分は db.ts の送信待ちに残り、この画面は「⚠」と表示するだけ（消さない）。
//   送信待ち・止まっている食事は pendingRow から読み、再読み込み・再マウントの後も同じ見え方にする
// - 他端末の変更は Realtime（subscribeChanges）で受け取り、表示期間に関わる分だけ取り直す。
//   自分の保存直後の通知と、保存の応答待ちが残っている間は取り直さない（控えの消し込みと交差させない）
// - 入力解禁フラグ（native_input_enabled）はこの画面を開くたびに取り直す。取得できるまでは入力させない
// - 欠食（外出・入院・拒食）を選んでも主食・副食の記録値は消さない（表示だけ状態ラベルに切り替える）
// - 実名・記録本文をコード・コメント・localStorage・console に書かない（表示は実行時の取得値のみ）
// - Tailwind はトークン由来クラスのみ。シートの寸法は src/styles/sheet.css の CSS 変数を参照する
//   （arbitrary value・px 直書きを書かない）
// - localStorage に置くのは UI 状態のみ（表示日数・フロア）。日付は業務データに紐づくため保存しない

import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import type {
  CSSProperties,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  ReactNode,
  RefObject,
} from 'react'
import {
  FORBIDDEN_REASON,
  DbError,
  isSelfWrite,
  getNativeInputGate,
  hasUnpersistedQueue,
  insertFluid,
  isQueuePersisted,
  queueSubscribe,
  softDeleteFluid,
  subscribeChanges,
} from '../lib/db'
import type { ChangeInfo } from '../lib/db'
// 名簿・一覧・個別の目標は読み込みの控え（裏での先読み・2026-10-17）を通す（同じ署名・毎回取りに行き、結果を控える）。
// 開いた時、送信待ち・編集中の行が無ければ控えを先に描き（読み込み中のまま＝入力はできない）、取り直した結果で描き直す
import {
  fetchMealsSheet,
  fetchResidents,
  fetchResidentTargets,
  peekMealsSheet,
  peekResidents,
  peekResidentTargets,
} from '../lib/cachedReads'
import { getActorId, touchActivity } from '../lib/actor'
import { addDays, fmtDayLabel, todayIso, toHalfWidth } from '../lib/format'
import { AutoDayNotice } from '../components/AutoDayNotice'
import { useAutoDay } from '../lib/autoDay'
import { fluidIsNextMorning, fmtRecordTime, recordTimeFor, timeSortKey } from '../lib/nextMorning'
import { isLowIntake, LS, MEAL_SLOT_LABEL, MEAL_STATUS_LABEL, SHEET_DAYS } from '../lib/types'
import type { FluidIntake, Meal, MealSlot, MealStatus, Resident, SheetDays } from '../lib/types'
import { CollapsibleBar } from '../components/CollapsibleBar'
import {
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  SectionCard,
  SegmentPicker,
  useToast,
} from '../components/ui'
import { readSheetPref, SheetFrame, writeSheetPref, ZoomBar, ZoomSelect } from '../components/sheet'
import { discardPendingRow, fetchLatestMeal, pendingRow, saveMealEdits } from '../lib/db'
import type { PendingCellRow } from '../lib/db'
// 摂取低下（A2）・濃淡（A6）・水分の目標（A3）。基準値は app_settings の上書きを起動中に1回読む（A8）
import { loadVitalThresholds, queuePending } from '../lib/db'
import { daycareArrivalKey } from '../lib/daycare'
import { useDaycareArrivals } from '../hooks/useDaycareArrivals'
import { fluidProgress, mealLowLabel, mealLowStreaks, mealShade } from '../lib/vitalAlerts'
import type { ResidentTargets } from '../lib/vitalAlerts'
import { focusOf, useCellPresence } from '../hooks/useCellPresence'
import type { CellPresence } from '../hooks/useCellPresence'
import { cellKey } from '../lib/presence'
import type { CellTarget } from '../lib/presence'
import { BUSY_RING, BusyMark, PresenceSummary, RowBusyMark } from '../components/presence'
import { RecorderBar } from '../components/RecorderBar'
import { ConflictResolver } from '../components/ConflictResolver'
import type { ConflictResolution, ConflictTarget } from '../components/ConflictResolver'
import {
  CELLS_PENDING_REASON,
  fmtMealValue,
  holdsNormalSave,
  MEAL_FIELD_NAME,
  MEAL_FIELDS,
  mealHeldText,
  missingRowText,
  valuesForBoth,
} from '../lib/conflict'
import {
  editBases,
  editValues,
  adoptPendingEdits,
  hasEdits,
  isOlderRow,
  judgeFields,
  reconcileOnLoad,
  recordFieldEdit,
  seenVers,
  settleSent,
} from '../lib/rowSync'
import type { Edits } from '../lib/rowSync'
import { registerUnsaved } from '../lib/leaveGuard'
import type { MealField } from '../lib/conflict'

// ── 定数 ─────────────────────────────────────────────────────

/** 1日分に並べる食事枠（スプシと同じ 朝・昼・夕。間食はこの表に出さない） */
const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner']
/** 主食・副食の入力上限（現行スプシと同じ 0〜10） */
const AMOUNT_MAX = 10
/** 窓に並べる数字（0〜10 の11段階） */
const AMOUNTS = Array.from({ length: AMOUNT_MAX + 1 }, (_, n) => n)
/** 水分の加算チップ（ui-design §6・食事一括画面と同じ刻み） */
const FLUID_STEPS = [100, 150, 200] as const
/** 食事の状態4値（未選択＝喫食として扱う） */
const STATUSES: MealStatus[] = ['eaten', 'out', 'hospital', 'refused']
const STATUS_OPTIONS = STATUSES.map((s) => ({ value: s, label: MEAL_STATUS_LABEL[s] }))
const DAYS_OPTIONS = SHEET_DAYS.map((n) => ({ value: String(n), label: `${n}日` }))
/** 日数の既定（スプシ実測: 食事量タブは11日分が横に並ぶ） */
const DEFAULT_DAYS: SheetDays = 11
/** 居室が未設定の利用者を入れるフロア区分（誰も一覧から漏れないようにする） */
const FLOOR_OTHER = 'other'
/** フロア「全て」 */
const FLOOR_ALL = 'all'
/** 1日あたりの列数（朝主・朝副・昼主・昼副・夕主・夕副・水分） */
const COLS_PER_DAY = 7
/**
 * 摂取低下（A2）の「N日目」を数えるために、表示の初日より前に読む日数。表示の初日に続いている低下は、この日数＋1 日目
 * まで正しく数える（それより長く続いていても、この日数＋1 で頭打ち）。前の日の食事は表には出さない（数えるだけ）
 */
const LOW_LOOKBACK_DAYS = 7

/** from〜to の日数（両端を含む。'YYYY-MM-DD'） */
function dayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

/**
 * 摂取低下（A2）の全文。連続が読んだ範囲の初日まで届いている（それより前から続いているかもしれない）時は「N日目以上」
 * （表示の日数で前に読む日が変わっても、同じ日に違う日数を言い切らない）。0 以下は ''
 */
function lowStreakText(streak: number, day: string, readFrom: string): string {
  if (!(streak >= 1)) return ''
  return streak >= dayCount(readFrom, day) ? `▼摂取低下（${streak}日目以上）` : mealLowLabel(streak)
}

/** 変更通知の連続受信をまとめる待ち時間（ミリ秒。useTimeline.ts と同値） */
const REALTIME_DEBOUNCE_MS = 1500
/** 自分の保存で出た通知を無視する時間（ミリ秒。DailySheetPage と同値） */
/**
 * 画面を離れていた時間がこれを超えたら、戻った時に取り直す。
 * 短い切替（別アプリを一瞬見る）で毎回取りに行くと、軽さを損なうだけで得るものが無い。
 */
const AWAY_REFETCH_MS = 30_000
/**
 * 変更通知を合図にする表と、その日付列（表示期間の内か外かの判定に使う）。
 * この画面が描くのは食事と水分だけなので、他の表（申し送り・出勤者など）の通知では取り直さない。
 * db.ts の REALTIME_TABLES は7表を購読するため、表名で絞らないと関係ない更新でも取得が走る。
 */
const WATCHED_DAY_COL: Record<string, string | undefined> = {
  meals: 'meal_on',
  fluid_intake: 'taken_on',
}

/**
 * シートの寸法は sheet.css の CSS 変数を参照する（倍率 --sheet-zoom は変数側で解決済み）。
 * 水分列は現行スプシに無い新設列のため専用変数が無く、1食分（主＋副）と同じ幅で持つ。
 * 画面だけは食事の枠（.msheet-legible）が --msheet-w-fluid（50px×倍率）を持つ（2026-11-01 本人裁定・案C）。
 * 紙はこの変数が無い＝従来の 1食分の幅のまま
 */
const W_ROOM = 'var(--w-room-m)'
const W_NAME = 'var(--w-name-m)'
const W_MEAL = 'var(--w-meal)'
const W_MEAL2 = 'calc(var(--w-meal) * 2)'
const W_FLUID = 'var(--msheet-w-fluid, calc(var(--w-meal) * 2))'
const ROW_H = 'var(--sheet-row-h)'
const HEAD_H = 'var(--sheet-head-h)'
const SHEET_FONT = 'var(--sheet-font)'

/**
 * 自前で描くセルの基本クラス（SheetCell の td・VitalsSheetPage と同じ見た目に揃える）。
 * 表は border-collapse: separate（sheet.css の .sheet-table）なので、罫線は右・下だけに引く。
 * 全周に引くと隣のセルの罫線と並んで 2px になる。表の左端・上端は table 側の border で描く。
 */
const CELL_BASE = 'border-b border-r border-border p-0 align-middle'
/**
 * 日付ブロックの切れ目。**各日の「最後の列」（水分）の右罫線を濃くする**（sheet.css の .sheet-group-end）。
 * 最初の列に左罫線を足す方式は、左隣のセルの右罫線と並んで 2px になるため使わない
 * （色だけを当てる書き方は border-left-width が 0 のままで線にならない。VitalsSheetPage と同じ扱い）。
 */
const DAY_END = 'sheet-group-end'

/**
 * 食事枠ごとの文字色（朝＝赤・昼＝緑・夕＝黒。すべて太字）。
 * 色と太さの実体は sheet.css の .msheet-*（--msheet-c-* を参照＝ダークモード追従）。
 * 列見出し「朝・昼・夕」で区別が付くので色は補助（色だけで意味を伝えない）。
 */
const SLOT_TEXT: Record<MealSlot, string> = {
  breakfast: 'msheet-breakfast',
  lunch: 'msheet-lunch',
  dinner: 'msheet-dinner',
  snack: 'msheet-dinner',
}

/**
 * 日付見出しセルに当てる曜日の色（土＝濃い水色・日＝赤。sheet.css の .sheet-sat / .sheet-sun）。
 * 平日は空文字＝既定の見出し色のまま。曜日は日付文字「8/29（土）」にも出るので色は補助。
 * .sheet-sat / .sheet-sun は background と color を両方持つので、当てる側では
 * Tailwind の bg-surface2・text-ink を重ねない（同じ詳細度で打ち消し合わないようにする）。
 */
function weekdayToneClass(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  if (dow === 6) return 'sheet-sat'
  if (dow === 0) return 'sheet-sun'
  return ''
}

/**
 * 1行おきの縞（白 ↔ 薄いグレー。sheet.css の .sheet-alt）。偶数行（2・4・6…行目）に付ける。
 * 縞は tr（行の器）に置く＝背景を持つセル（低摂取の bg-warn-bg・土日の見出し）は
 * 行より上に描かれるので、意味のある色が縞に負けない。
 * 左固定列（居室・入居者）は sticky で下の行が透けてはいけないため、セル自身にも当てる
 * （平日行の bg-surface とは排他。重ねると同じ詳細度で打ち消し合う）。
 */
function altClass(rowIndex: number): string {
  return rowIndex % 2 === 1 ? 'sheet-alt' : ''
}

/** 入力封鎖中の理由文（ui-design §0.5 の定型文。文言を変えない） */
const BLOCKED_TEXT =
  '現在はスプレッドシートで記録する期間です（アプリ入力の開始日は施設で決定します）'
const ERR_LOAD =
  '食事・水分の記録を読み込めませんでした。通信状況を確認して、「再試行する」を押してください。'
const ERR_FLAG =
  'アプリで入力してよい期間かどうかを確認できませんでした。通信状況を確認して、「再試行する」を押してください。確認できるまで入力はできません。'
const ERR_SAVE =
  '保存できませんでした。入力は消えていません。通信状況を確認して、もう一度入力してください。'
const ERR_AMOUNT = `主食・副食は 0〜${AMOUNT_MAX} の数字で入力してください。入力はそのまま残しています。`
const MSG_QUEUED = '通信できないため送信待ちにしました。電波が戻ると自動で送信します。'
/**
 * 送信待ちにしたが、端末の保存領域が一杯で控えを残せなかった時（F01）。送信待ちはこのタブのメモリにだけあり、閉じる・
 * 再読み込み・iOS の自動終了で消える。「電波が戻ると自動で送信します」とは言わず、入力も控えに残す。
 * 表の上の警告（saveError）に出し、この文で終わる時は危険の色にする（isNotPersistedText）
 */
export const MSG_NOT_PERSISTED =
  '送信待ちにしましたが、この端末に控えを残せませんでした（保存領域の空きが不足している可能性があります）。入力は消えていません。画面を閉じたり再読み込みしたりすると消えるので、この画面のまま電波の回復をお待ちください。'

/** 表の上の警告が「端末に控えを残せなかった」もの（F01。水分の「水分 ＋200ml：」付きも含む）か */
export function isNotPersistedText(text: string | null): boolean {
  return text !== null && text.endsWith(MSG_NOT_PERSISTED)
}

/**
 * 表の上の警告を下ろしてよい時の次の値（F01）。端末に控えを残せなかった送信待ちがまだメモリにある間は、その警告を
 * 下ろさない（食事のセルが片付いても、水分の追加などが残っている）
 */
export function settledSaveError(cur: string | null): string | null {
  return isNotPersistedText(cur) && hasUnpersistedQueue() ? cur : null
}

/**
 * 取り直しの合図（db.ts の RESYNC・F14）のうち、画面に戻った（resume）・電波が戻った（online）のものか。
 * この2つはこの画面の自前の復帰処理（AWAY_REFETCH_MS のしきい値つき）が受け持つので、購読側では捨てる。
 * 購読がつながり直した（reconnect＝Wi-Fi の切替・瞬断で WebSocket だけ張り直された）は自前では気づけないので受ける
 */
export function isResumeOrOnline(info: Pick<ChangeInfo, 'event' | 'resync'> | undefined): boolean {
  return info?.event === 'RESYNC' && (info.resync === 'resume' || info.resync === 'online')
}
const ERR_FLUID_UNDO =
  '水分の追加を取り消せませんでした。通信状況を確認して、もう一度お試しください。'
const ERR_FLUID_UNDO_CONFLICT =
  '水分の追加を取り消せませんでした（ほかの端末で更新されています）。「最新を読み込む」で最新の値を確認してください。'
/** 競合中のセルに入力が確定された時（くらべて選ぶまで保存しない＝5画面共通の規約） */
const ERR_CONFLICT_HOLD =
  'ほかの端末の値と食い違っているため、この食事の入力はまだ保存していません。入力は消えていません。「くらべて選ぶ」でどちらを残すか選んでください。'
/** 保存が、ほかの端末の値と食い違って止まっている食事にまとめられた時（送らない。くらべて選ぶへ誘導する） */
const ERR_BLOCKED_WRITE =
  'ほかの端末の値と食い違って止まっている保存がある食事です。いまの入力もそこにまとめました（まだ送っていません・入力は消えていません）。「くらべて選ぶ」でどちらを残すか選んでください。'
/** 最新を読み込んでも食い違いが残っている時（競合のまま） */
const ERR_CONFLICT_STILL =
  '最新を読み込みましたが、ほかの端末で先に入った値と食い違っている食事があります。入力は消えていません。「くらべて選ぶ」でどちらを残すか選んでください。'
/** サーバーに受け付けられなかった保存（型・範囲の拒否）が送信待ちに残っている時 */
const ERR_REJECTED =
  'サーバーに受け付けられなかった保存がある食事があります（入力は消えていません）。値を確かめて「保存し直す」を押してください。'
/** 読み直したら食い違いは無くなったが、まだ保存していない入力が残っている時 */
const MSG_UNSAVED_AFTER_RELOAD =
  'ほかの端末の更新を読み込みました（食い違いはありません）。まだ保存していない入力が残っています（▲未保存のセル）。セルに入力し直すと保存します。'
/**
 * 入力できない状態で Undo が押された時の案内。
 * 「何が起きたか」（前半）＋「次にどうすればよいか」（理由ごとの後半）で1文にする。
 * 理由の判定順は画面上部のバナーと同じ（読み込み中 → 期間の確認中 → 封鎖中 → 記録者未選択）。
 */
const ERR_UNDO_BLOCKED = '元に戻せませんでした。いまは入力できない状態です。'
const HINT_LOADING = '読み込みが終わるのを待ってから、もう一度お試しください。'
const HINT_FLAG_CHECKING =
  'アプリで入力してよい期間かの確認が終わるのを待ってから、もう一度お試しください。'
const HINT_BLOCKED = 'いまはスプレッドシートで記録する期間です（画面上部の案内をご確認ください）。'
const HINT_OTHER = '画面上部の案内を確認してから、もう一度お試しください。'

// ── 型 ───────────────────────────────────────────────────────

/** 変更通知が運ぶ行（db.ts の subscribeChanges が渡す形。渡されない場合もある） */
type RowInfo = Record<string, unknown> | null

type MealPatch = Partial<Pick<Meal, 'main_amount' | 'side_amount' | 'status'>>
/** 1食の値（競合の判定に使う3列。空は null） */
type MealCells = Record<MealField, unknown>

/** 1食の3列を取り出す（行が無ければ全部 空） */
function mealCells(m: Meal | null | undefined): MealCells {
  return {
    main_amount: m?.main_amount ?? null,
    side_amount: m?.side_amount ?? null,
    status: m?.status ?? null,
  }
}
type AmountField = 'main_amount' | 'side_amount'
type RowPhase = 'idle' | 'saving' | 'saved' | 'queued' | 'conflict' | 'error'

/** 保存先（利用者×日×食事枠）。Undo からも同じ経路で保存できるよう1つにまとめる */
/** 要約の行で欄を言う言葉（他の端末が入力中の欄。Presence） */
const MEAL_FIELD_WORD: Record<string, string> = {
  main_amount: '主食',
  side_amount: '副食',
  status: '状態',
  note: 'メモ',
}

interface SaveTarget {
  residentId: number
  day: string
  slot: MealSlot
}

/** 吹き出しを出す位置（画面座標。親セルの実測から毎回作り直す） */
interface AnchorPos {
  left: number
  top?: number
  bottom?: number
}

/** 保存できていない状態だけを記号で示す（色だけに頼らない。文言はトーストと通知バーが担う） */
const PHASE_MARK: Partial<Record<RowPhase, { mark: string; label: string; cls: string }>> = {
  queued: { mark: '⚠', label: '未送信', cls: 'text-warn' },
  conflict: { mark: '▲', label: '要再読込', cls: 'text-warn' },
  error: { mark: '▲', label: '未保存', cls: 'text-danger' },
}

// ── 純ロジック（副作用なし） ──────────────────────────────────

/** 受信データを信じない: 配列でなければ空配列に倒す */
function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

/** 居室文字列から階を取る（'102'→'1'）。数字が無い・未設定は FLOOR_OTHER */
function floorOf(room: string | null | undefined): string {
  if (!room) return FLOOR_OTHER
  const hit = /\d/.exec(room)
  return hit ? hit[0] : FLOOR_OTHER
}

/** 居室の数値部分（昇順並べ替え用）。数字が無ければ null（＝末尾へ） */
function roomNum(room: string | null | undefined): number | null {
  if (!room) return null
  const hit = /\d+/.exec(room)
  return hit ? Number(hit[0]) : null
}

/** 画面に出せるエラー文（db.ts の DbError は「何が起きた＋次にどうする」を持っている） */
function msgOf(e: unknown, fallback: string): string {
  return e instanceof DbError && e.message ? e.message : fallback
}

/**
 * 主食・副食の入力値の正規化。全角数字も受け、0〜AMOUNT_MAX の整数だけ通す。
 * 空文字は null（＝未入力に戻す）。解釈できない値・範囲外は 'invalid'。
 */
function parseAmount(raw: string): number | null | 'invalid' {
  const s = toHalfWidth(raw)
  if (s === '') return null
  if (!/^\d{1,2}$/.test(s)) return 'invalid'
  const n = Number(s)
  return n >= 0 && n <= AMOUNT_MAX ? n : 'invalid'
}

/**
 * 変更通知の行が、いま表示している期間に関わるか。
 * 行情報が無い（削除イベント・行情報を渡さない旧 db.ts など）ときは判定できないので
 * 「関わる」に倒す＝取り直す（無言で取りこぼすより、余分に取り直す側へ寄せる）。
 * 日付は 'YYYY-MM-DD' の辞書順で比較できる（先頭10文字だけを見る）。
 */
function inShownRange(
  table: string,
  row: RowInfo | undefined,
  from: string,
  to: string,
): boolean {
  if (!row) return true
  const col = WATCHED_DAY_COL[table]
  if (col === undefined) return true
  const raw = row[col]
  if (typeof raw !== 'string' || raw === '') return true
  const day = raw.slice(0, 10)
  return day >= from && day <= to
}

function mealKey(residentId: number, day: string, slot: MealSlot): string {
  return `${residentId}|${day}|${slot}`
}

function fluidKey(residentId: number, day: string): string {
  return `${residentId}|${day}`
}

/** 編集の値を「主食 8割・副食 6割」の形に（取り消された食事の控えの一言） */
function describeMealEdits(edits: Edits<MealField> | undefined): string {
  const mine = editValues(edits ?? {}) as Partial<Record<MealField, unknown>>
  return MEAL_FIELDS.filter((f) => f in mine)
    .map((f) => `${MEAL_FIELD_NAME[f]} ${fmtMealValue(f, mine[f])}`)
    .join('・')
}

/**
 * 送信待ちで止まっている食事（競合・拒否）の値を、その食事の「あなたの入力」として編集に取り込む。
 * 画面に既に編集のある欄は画面の値（止まった後に入れた、より新しい入力）を残す。基準は送信待ちの基準
 */
function adoptPending(edits: Edits<MealField>, p: PendingCellRow): Edits<MealField> {
  // 送信待ちにある全ての欄（〔両方残す〕のメモを含む）を取り込む（第3段 #4。画面の3欄に固定しない）
  return adoptPendingEdits(judgeFields(MEAL_FIELDS, p), edits as Edits<string>, p) as Edits<MealField>
}

/** 読み直しで突き合わせるいまの値（画面の3欄＋メモ。メモも送信待ちにあれば突き合わせる＝第3段 #4） */
function mealJudgeCells(m: Meal | null | undefined): Record<string, unknown> {
  return { ...mealCells(m), note: m?.note ?? null }
}

/** 表示用に「サーバー値＋未保存の控え」を重ねた1食分（判定は types.ts の isLowIntake に委ねる） */
function effectiveMeal(
  base: Meal | null,
  patch: MealPatch,
  residentId: number,
  day: string,
  slot: MealSlot,
): Meal {
  if (base) return { ...base, ...patch }
  return {
    id: 0,
    resident_id: residentId,
    meal_on: day,
    meal_slot: slot,
    main_amount: patch.main_amount ?? null,
    side_amount: patch.side_amount ?? null,
    status: patch.status ?? null,
    note: null,
    recorded_by: null,
    rev: 0,
  }
}

/**
 * 上書きされる列の「元の値」だけを取り出す（既にサーバーで観測できている値が対象）。
 * 新規入力（未入力→値）は取り消す対象にしない。
 */
function overwrittenFrom(existing: Meal | null, patch: MealPatch): MealPatch {
  const out: MealPatch = {}
  if (!existing) return out
  if (
    patch.main_amount !== undefined &&
    existing.main_amount != null &&
    existing.main_amount !== patch.main_amount
  ) {
    out.main_amount = existing.main_amount
  }
  if (
    patch.side_amount !== undefined &&
    existing.side_amount != null &&
    existing.side_amount !== patch.side_amount
  ) {
    out.side_amount = existing.side_amount
  }
  if (patch.status !== undefined && existing.status != null && existing.status !== patch.status) {
    out.status = existing.status
  }
  return out
}

/** 「主食を 3 から 8 に変更しました。」（値は数値か状態ラベル。氏名は入れない） */
function overwriteText(before: MealPatch, after: MealPatch): string {
  const parts: string[] = []
  if (before.main_amount != null) {
    parts.push(`主食を ${before.main_amount} から ${after.main_amount ?? '未入力'} に`)
  }
  if (before.side_amount != null) {
    parts.push(`副食を ${before.side_amount} から ${after.side_amount ?? '未入力'} に`)
  }
  if (before.status != null && after.status != null) {
    parts.push(
      `食事の状態を「${MEAL_STATUS_LABEL[before.status]}」から「${MEAL_STATUS_LABEL[after.status]}」に`,
    )
  }
  return `${parts.join('・')}変更しました。`
}

/** 1名1日分の水分合計（ml・サーバーで観測できた分だけ）。控えの消し込み判定に使う */
function serverFluidMl(rows: FluidIntake[], residentId: number, day: string): number {
  let sum = 0
  for (const f of rows) {
    if (f.resident_id !== residentId || f.taken_on !== day) continue
    if (Number.isFinite(f.amount_ml)) sum += f.amount_ml
  }
  return sum
}

// ── localStorage（UI状態のみ） ────────────────────────────────

/**
 * 既知値のホワイトリスト照合。壊れた値・未知値は既定へ倒す。
 * 保存はバイタル一覧と同じキーだが値は画面別に持つ（readSheetPref/writeSheetPref）。
 * 既定が違う（食事=11日/全・バイタル=4日/1階）ので、片方の変更をもう片方へ持ち込まない。
 */
function readDays(): SheetDays {
  const n = Number(readSheetPref(LS.sheetDays, 'meals'))
  if ((SHEET_DAYS as readonly number[]).includes(n)) return n as SheetDays
  return DEFAULT_DAYS
}

/**
 * 既定は「全」（食事量は全員分を一度に見る運用のため。バイタル一覧の既定＝1階とは意図的に違う）。
 * 選択肢の並び・ラベルは両画面で同じ（floorOptions を参照）。
 */
function readFloor(): string {
  const raw = readSheetPref(LS.sheetFloor, 'meals')
  // 実在するフロアかどうかは一覧を取得してから照合する（ここでは形だけ確かめる）
  if (raw && /^(\d|all|other)$/.test(raw)) return raw
  return FLOOR_ALL
}

function writeLs(key: string, value: string): void {
  writeSheetPref(key, 'meals', value)
}

/**
 * 表の下の記号の説明を画面で開いているか（2026-11-01 本人裁定「畳む」）。'1'＝開く・それ以外（未設定・壊れた値）＝畳む。
 * UI 状態だけを持つ（業務データは持たない）。読めない環境では畳んだ形で始める
 */
function readLegendOpen(): boolean {
  try {
    return window.localStorage.getItem(LS.mealsLegendOpen) === '1'
  } catch {
    return false
  }
}

function writeLegendOpen(open: boolean): void {
  try {
    window.localStorage.setItem(LS.mealsLegendOpen, open ? '1' : '0')
  } catch {
    // 保存できなくても今の表示は切り替える（安全側フォールバック）
  }
}

// ── 吹き出し（セルに紐づく小さなパネル） ──────────────────────

/** パネルの幅。見た目は Tailwind の w-64（16rem）で与え、この数値は画面端の丸め計算にだけ使う */
const POPOVER_W = 256
/** セルとパネルの間隔（8px グリッド＝--sp-2 と同値） */
const POPOVER_GAP = 8

interface CellPopoverProps {
  label: string
  onClose: () => void
  /** 渡すと、この見出しの右に〔閉じる〕を置く（下の段を作らない＝背の高い窓を短くする）。無ければ〔閉じる〕は下 */
  head?: ReactNode
  children: ReactNode
}

/**
 * セルの直下に出す非モーダルの吹き出し。
 * - DOM 上はセル（td）の中に置くので、セル内の入力欄から Tab でそのまま中身へ入れる
 * - position: fixed で表の横スクロール枠に切り取られないようにし、位置は親セルの実測から出す
 *   （スクロール・リサイズでは閉じずに追従する。入力中に画面が動いても編集が中断しない）
 * - Esc と枠外タップで閉じる
 * - mousedown の既定動作を止めて、入力中のセルからフォーカスが外れないようにする
 */
function CellPopover({ label, onClose, head, children }: CellPopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<AnchorPos | null>(null)

  // 親セルの現在位置から吹き出しの位置を出す（開いた時点の座標を持ち回らない＝ずれない）
  const place = useCallback(() => {
    const el = ref.current
    const cell = el?.parentElement
    if (!el || !cell) return
    const r = cell.getBoundingClientRect()
    const maxLeft = Math.max(POPOVER_GAP, window.innerWidth - POPOVER_W - POPOVER_GAP)
    const left = Math.min(Math.max(POPOVER_GAP, r.left), maxLeft)
    // 高さは実測（食事の窓は水分の窓より高い）。下 → 上の順に入る方へ出す
    const h = el.offsetHeight
    const below = r.bottom + POPOVER_GAP
    if (below + h + POPOVER_GAP <= window.innerHeight) {
      setPos({ left, top: below })
      return
    }
    if (r.top - POPOVER_GAP - h >= POPOVER_GAP) {
      setPos({ left, bottom: window.innerHeight - r.top + POPOVER_GAP })
      return
    }
    // 上にも下にも入らない時（iPhone など）は、画面の中に収まる高さまで寄せ、押したセルを隠さないよう横へ逃がす。
    // 横にも空きが無ければ重なる（どの方のどの食事かは窓の見出しに出している）
    const top = Math.max(POPOVER_GAP, window.innerHeight - POPOVER_GAP - h)
    const right = r.right + POPOVER_GAP
    const leftSide = r.left - POPOVER_GAP - POPOVER_W
    setPos({ left: right <= maxLeft ? right : leftSide >= POPOVER_GAP ? leftSide : left, top })
  }, [])

  useLayoutEffect(() => {
    place()
  }, [place])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onPointer = (e: PointerEvent) => {
      const el = ref.current
      if (!el) return
      const t = e.target
      // 吹き出しの中と、吹き出しを抱えているセルの中は「外側」とみなさない
      if (t instanceof Node && (el.contains(t) || el.parentElement?.contains(t))) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [onClose, place])

  // 位置が決まるまでは描画しない（一瞬だけ左上に出るのを防ぐ）
  const style: CSSProperties = pos
    ? { position: 'fixed', left: pos.left, top: pos.top, bottom: pos.bottom }
    : { position: 'fixed', left: 0, top: 0, visibility: 'hidden' }

  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      className="min-h-tap shrink-0 rounded border border-border-strong px-4 text-base text-ink"
    >
      閉じる
    </button>
  )

  return (
    <div
      ref={ref}
      data-cell-popover=""
      role="group"
      aria-label={label}
      style={style}
      onMouseDown={(e) => e.preventDefault()}
      className="z-40 max-h-screen w-64 overflow-y-auto rounded-lg border border-border-strong bg-surface p-3 text-base text-ink"
    >
      {head ? (
        <div className="flex items-start justify-between gap-gap">
          <div className="min-w-0">{head}</div>
          {closeButton}
        </div>
      ) : null}
      {children}
      {head ? null : <div className="mt-3 flex justify-end">{closeButton}</div>}
    </div>
  )
}

// ── 食事の窓の中の数字（0〜10）と〔完食〕 ──────────────────────

interface MealPadProps {
  field: AmountField
  /** 画面に出ている値（サーバー値＋控え） */
  meal: Pick<Meal, 'main_amount' | 'side_amount' | 'status'>
  /** 主食／副食を切り替える */
  onField: (field: AmountField) => void
  /** 値を保存する。next があれば続けてその欄へ移り、無ければ窓を閉じる */
  onSave: (patch: MealPatch, next: AmountField | null) => void
}

/**
 * セルを押すと出る窓の数字（2026-12-30 本人の指示「タップしたら0〜10の数字が出て来て、選択すると数字が入る」「完食ボタンは窓の中に置き、
 * 押したら主食・副食の両方に 10」）。押した時点で保存する。主食を選んだ時、副食がまだ空なら続けて副食へ移る（2回押せば1食が終わる）。
 * 外出・入院・拒食の食事で数字・〔完食〕を選んだ時は「食べた」に戻す（デイの昼食と同じ。戻さないと入れた数字が画面に出ない）
 */
function MealPad({ field, meal, onField, onSave }: MealPadProps) {
  const eaten: MealPatch = meal.status == null || meal.status === 'eaten' ? {} : { status: 'eaten' }
  const full = meal.main_amount === AMOUNT_MAX && meal.side_amount === AMOUNT_MAX && eaten.status === undefined
  const pick = (n: number | null) =>
    onSave(
      { [field]: n, ...(n === null ? {} : eaten) } as MealPatch,
      n !== null && field === 'main_amount' && meal.side_amount == null ? 'side_amount' : null,
    )
  const on = 'border-primary bg-primary font-bold text-primary-ink'
  const off = 'border-border bg-surface text-ink'
  return (
    <>
      <button
        type="button"
        aria-pressed={full}
        aria-label="完食（主食・副食とも10）"
        onClick={() => onSave({ main_amount: 10, side_amount: 10, ...eaten }, null)}
        className={`mt-2 min-h-tap w-full rounded border text-base font-bold ${full ? on : 'border-primary bg-surface text-primary'}`}
      >
        完食（主・副とも 10）
      </button>
      <div role="group" aria-label="数字を入れる欄" className="mt-2 flex gap-gap">
        {(['main_amount', 'side_amount'] as const).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={field === f}
            onClick={() => onField(f)}
            className={`tabular min-h-tap flex-1 rounded border text-base ${field === f ? 'border-2 border-primary font-bold text-ink' : 'border-border text-ink2'}`}
          >
            {`${MEAL_FIELD_NAME[f]} ${meal[f] ?? '未'}`}
          </button>
        ))}
      </div>
      <div role="group" aria-label={`${MEAL_FIELD_NAME[field]}の量を選ぶ`} className="mt-2 grid grid-cols-4 gap-gap">
        {AMOUNTS.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={meal[field] === n}
            onClick={() => pick(n)}
            className={`tabular min-h-tap min-w-tap rounded border text-lg ${meal[field] === n ? on : off}`}
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          aria-label={`${MEAL_FIELD_NAME[field]}を未入力に戻す`}
          disabled={meal[field] == null}
          onClick={() => pick(null)}
          className="min-h-tap min-w-tap rounded border border-border bg-surface text-base text-ink2 disabled:opacity-60"
        >
          消す
        </button>
      </div>
    </>
  )
}

// ── 主食・副食の半セル ───────────────────────────────────────

interface AmountHalfProps {
  width: string
  /** 主食側にだけ縦の区切り線を引く（1食＝2セルの見た目を保つ） */
  divider?: boolean
  value: number | null
  disabled: boolean
  toneClass: string
  editing: boolean
  editText: string
  editInvalid: boolean
  inputRef: RefObject<HTMLInputElement>
  /**
   * 非編集時のボタンを親へ預ける。
   * 編集を閉じると input は unmount されるので、確定・取消のあとに
   * このボタンへフォーカスを戻す（戻さないと毎回ドキュメント先頭からタブし直しになる）。
   */
  buttonRef: (el: HTMLButtonElement | null) => void
  /** 低摂取の記号を出す（背景色だけに頼らない） */
  lowMark?: boolean
  /** その日にデイへ到着した方の昼食（主食の数字の前に「デ」・画面だけ） */
  dcMark?: boolean
  /** 保存できていない状態の記号 */
  phaseMark?: { mark: string; label: string; cls: string }
  ariaLabel: string
  /** 他の端末がこの食事を入力中の時の読み上げ文の id（Presence） */
  describedBy?: string
  onOpen: () => void
  onText: (v: string) => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void
  onBlur: (e: ReactFocusEvent<HTMLInputElement>) => void
}

/**
 * 1セル分の主食／副食。タップでその場が入力欄に変わり、すぐ下の窓に 0〜10 の数字が出る（MealPad・2026-12-30 本人の指示）。
 * 行の高さはスプシ実測 22px 固定のため 44px のタップ領域は確保できない。
 * 代わりにセル全面を当たり判定にし、拡大は操作バーの倍率切替（ZoomBar）で行う
 * （sheet-contracts §4 の但し書き。読み上げは aria-label で担保する）。
 */
function AmountHalf({
  width,
  divider = false,
  value,
  disabled,
  toneClass,
  editing,
  editText,
  editInvalid,
  inputRef,
  buttonRef,
  lowMark = false,
  phaseMark,
  dcMark = false,
  ariaLabel,
  describedBy,
  onOpen,
  onText,
  onKeyDown,
  onBlur,
}: AmountHalfProps) {
  const box = `${divider ? 'border-r border-border' : ''} h-full text-center`
  if (editing) {
    return (
      <AmountInput
        initialText={editText}
        editInvalid={editInvalid}
        inputRef={inputRef}
        width={width}
        className={`${box} tabular bg-surface text-ink`}
        ariaLabel={ariaLabel}
        describedBy={describedBy}
        onText={onText}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
    )
  }
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      onClick={onOpen}
      // minHeight は tokens.css の既定（44px）を打ち消すために必ず当てる。
      // 当てないと 22px 行が 44px に広がり、スプシの密度（--sheet-row-h）が再現できない
      // （当たり判定は ::before で下方向へ広げる。詰まった行で 44px に届かない分は表示倍率 200% で解決する）
      style={{ width, minWidth: width, minHeight: ROW_H }}
      className={`${box} tabular bg-transparent ${toneClass} disabled:opacity-60${dcMark ? ' cl-dc-amount' : ''}`}
    >
      {/* 記号は sheet-mark（数字用フォント＝半角幅・0.85em）で描く。
          和文フォントのままだと全角幅になり、30px の主食・副食列（--w-meal）から
          はみ出して折り返す＝22px 行の密度が崩れるため（SheetCell と同じ扱い） */}
      {/* その日にデイへ到着した方の昼食の「デ」（主食の数字の前・画面だけ＝印刷では CSS で消す・2026-10-24） */}
      {dcMark ? (
        <span className="sheet-mark cl-dc-mark" aria-hidden="true">
          デ
        </span>
      ) : null}
      {phaseMark ? (
        <span className={`sheet-mark msheet-mark-phase ${phaseMark.cls}`} aria-hidden="true">
          {phaseMark.mark}
        </span>
      ) : null}
      {value == null ? '' : value}
      {lowMark ? (
        <span className="sheet-mark msheet-mark-low text-warn" aria-hidden="true">
          ▲
        </span>
      ) : null}
    </button>
  )
}

/**
 * 主食・副食の入力欄（開いている1マスだけ）。打った文字はこの部品の中に持ち、画面へは onText で控え（ref）として渡すだけにする
 * （2026-11-01。以前は画面全体の state に持っていたため、1文字打つたびに表全体＝約2700ボタンを描き直し、iPhone で入力がカクついた）。
 * 初めの文字（initialText）は開いた時の値。開いている間に外から書き換えることはない
 */
function AmountInput({
  initialText,
  editInvalid,
  inputRef,
  width,
  className,
  ariaLabel,
  describedBy,
  onText,
  onKeyDown,
  onBlur,
}: {
  initialText: string
  editInvalid: boolean
  inputRef: RefObject<HTMLInputElement>
  width: string
  className: string
  ariaLabel: string
  describedBy?: string
  onText: (v: string) => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void
  onBlur: (e: ReactFocusEvent<HTMLInputElement>) => void
}) {
  const [text, setText] = useState(initialText)
  return (
    <input
      ref={inputRef}
      type="text"
      // 数字は窓で選ぶので、端末の画面キーボードは出さない（窓が隠れるため・2026-12-30）。PC などの物理キーボードでは今までどおり打てる
      inputMode="none"
      autoComplete="off"
      value={text}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={editInvalid}
      onChange={(e) => {
        setText(e.target.value)
        onText(e.target.value)
      }}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      style={{ width, minWidth: width }}
      className={className}
    />
  )
}

// ── 表題行の操作の部品 ───────────────────────────────────────

/** 表題行の操作を「狭い」と扱う置ける幅（px）。CollapsibleBar の狭い画面の境目（480px）・日報の表題行と同じ */
const HEADER_BAR_NARROW_PX = 480

/**
 * 表題行の置き場へ中身を描く小さな器（2026-11-01）。置き場はこの器が自分で探すので、見つけた時に描き直すのはこの器だけ
 * （以前は画面全体の state に持っていたため、開いた直後に表全体をもう一度描いていた）。
 * 置き場が見つからない時は onMissing で画面に知らせ、画面の中の操作バーへ戻す（操作が消えないように）
 */
function HeaderSlotPortal({ id, onMissing, children }: { id: string; onMissing: () => void; children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const found = document.getElementById(id)
    if (found) setEl(found)
    else onMissing()
  }, [id, onMissing])
  return el ? createPortal(children, el) : null
}

/**
 * 表題行に置くフロア・日数の選択欄（2026-11-01 本人裁定・案C）。値と保存は操作バーのボタン（SegmentPicker）と同じで、
 * 幅を取らない選択欄にしただけ。高さ・幅は 44px 以上（OS の選択の一覧で選ぶ＝指で押し分けやすい・ZoomSelect と同じ見た目）
 */
function PrefSelect({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: readonly { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  ariaLabel: string
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={ariaLabel}
      className="min-h-tap min-w-tap shrink-0 rounded-md border border-border-strong bg-surface px-2 text-base text-ink"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

// ── 表の1行（1名分） ─────────────────────────────────────────

interface MealsRowProps {
  r: Resident
  rowIndex: number
  floorStartIds: Set<number>
  dayList: string[]
  today: string
  fromIso: string
  toIso: string
  lowReadFrom: string
  canInput: boolean
  meals: Record<string, Meal>
  pending: Record<string, MealPatch>
  phases: Record<string, RowPhase>
  fluidMap: Map<string, { ml: number; rows: FluidIntake[] }>
  queuedFluids: Record<string, { base: number; ml: number }>
  undoFluids: Record<string, { id: number; rev: number; ml: number }>
  lowStreaks: ReturnType<typeof mealLowStreaks>
  targets: Map<number, ResidentTargets>
  dcArrivals: ReadonlySet<string>
  presence: CellPresence
  /** この行で開いている入力欄（他の行は常に null＝開閉で他の行の props が変わらない） */
  edit: EditTarget | null
  /** 開いた時の入力欄の値（この行で開いている時だけ。他の行は ''） */
  editText: string
  /** 入力欄の値が解釈できない（この行で開いている時だけ。他の行は false） */
  editInvalid: boolean
  /** この行で開いている水分の吹き出し（他の行は常に null） */
  fluidTarget: FluidTarget | null
  editInputRef: RefObject<HTMLInputElement>
  editStartRef: MutableRefObject<{ key: string; cells: MealCells } | null>
  // 以下のコールバックは画面が参照を変えずに渡す（変わると全行の memo が外れる）
  btnRefFor: (key: string) => (el: HTMLButtonElement | null) => void
  onEditText: (v: string) => void
  onEditKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void
  onEditBlur: (e: ReactFocusEvent<HTMLInputElement>) => void
  openAmount: (t: SaveTarget, field: AmountField, value: number | null) => void
  commitAmount: () => boolean
  commitAndClose: (refocus?: boolean) => void
  saveMeal: (t: SaveTarget, rawPatch: MealPatch, isUndo?: boolean, baseCells?: MealCells) => void
  closeEdit: (refocus?: boolean) => void
  openFluid: (residentId: number, day: string) => void
  closeFluid: (refocus?: boolean) => void
  addFluid: (residentId: number, day: string, ml: number) => void
  undoFluid: (residentId: number, day: string) => void
}

/**
 * 表の1行（1名分の食事・水分）。memo して、props が変わった行だけ描き直す（2026-11-01 iPhone で、マスを押して入力欄を
 * 開く・閉じるたびに表全体＝約2700ボタンを描き直していた）。比較は既定の浅い比較のまま（比べ漏れで古い表示を残さない）。
 * 食事・控え・状態・水分などの値は画面の state をそのまま受ける（変われば全行が描き直る＝今までと同じ）。
 * この部品は state・フックを持たない（描く中身は表の本体にインラインで書いていたものと同じ）
 */
const MealsRow = memo(function MealsRow({
  r,
  rowIndex,
  floorStartIds,
  dayList,
  today,
  fromIso,
  toIso,
  lowReadFrom,
  canInput,
  meals,
  pending,
  phases,
  fluidMap,
  queuedFluids,
  undoFluids,
  lowStreaks,
  targets,
  dcArrivals,
  presence,
  edit,
  editText,
  editInvalid,
  fluidTarget,
  editInputRef,
  editStartRef,
  btnRefFor,
  onEditText,
  onEditKeyDown,
  onEditBlur,
  openAmount,
  commitAmount,
  commitAndClose,
  saveMeal,
  closeEdit,
  openFluid,
  closeFluid,
  addFluid,
  undoFluid,
}: MealsRowProps) {
  return (
      <tr
        key={r.id}
        style={{ height: ROW_H }}
        // 階が変わる行の上に太線（sheet.css の .msheet-floor-start）
        className={`${altClass(rowIndex)} ${floorStartIds.has(r.id) ? 'msheet-floor-start' : ''}`}
      >
        <th
          scope="row"
          style={{ width: W_ROOM, minWidth: W_ROOM, left: 0 }}
          className={`${CELL_BASE} sticky z-10 ${altClass(rowIndex) || 'bg-surface'} text-center font-normal text-ink2`}
        >
          {/* 階の切れ目は太線で示すが、線は読み上げに乗らないので
              変わり目の行だけ「○階のはじまり」を文字で添える（色・線だけに頼らない） */}
          {floorStartIds.has(r.id) ? (
            <span className="sr-only">
              ここから{floorOf(r.room) === FLOOR_OTHER ? '居室未設定' : `${floorOf(r.room)}階`}
            </span>
          ) : null}
          {r.room ?? '—'}
        </th>
        <td
          style={{ width: W_NAME, minWidth: W_NAME, maxWidth: W_NAME, left: W_ROOM }}
          // msheet-name: 画面では長い氏名を「…」で切らずに折り返す（取り違え防止・sheet.css。紙は従来の1行のまま）
          className={`${CELL_BASE} sheet-fix-end sticky z-10 msheet-name truncate ${altClass(rowIndex) || 'bg-surface'} px-1 text-ink`}
        >
          {(() => {
            // A2: いちばん新しい日（表の左端の日）の摂取低下の続いている日数を氏名の右に「▼14」（紙にも出す）。
            // 日ごとの印は各日の水分の欄の「▼」。全文は読み上げ（sr-only）と水分の欄の吹き出し
            const nameLow = lowStreaks.get(r.id)?.get(toIso)?.streak ?? 0
            const capped = nameLow > 0 && nameLow >= dayCount(lowReadFrom || fromIso, toIso)
            return (
              <span className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 truncate">
                  {r.name}
                  {/* 他の端末がこの方の食事を入力中（「✎」・読み上げは「入力中: 職員B」）。欄が画面外でも気づけるように */}
                  {(() => {
                    const text = presence.rowBusy('meals', dayList, r.id)
                    return text === null ? null : <RowBusyMark text={text} />
                  })()}
                </span>
                {nameLow > 0 ? (
                  <span className="sheet-mark msheet-lowday shrink-0">
                    <span aria-hidden="true">
                      ▼{nameLow > 1 ? nameLow : ''}
                      {capped ? '+' : ''}
                    </span>
                    <span className="sr-only">
                      {`（${fmtDayLabel(toIso)} ${lowStreakText(nameLow, toIso, lowReadFrom || fromIso)}）`}
                    </span>
                  </span>
                ) : null}
              </span>
            )
          })()}
        </td>

        {dayList.map((d) => {
          const dayLabel = fmtDayLabel(d)
          const fkey = fluidKey(r.id, d)
          const fl = fluidMap.get(fkey)
          const queuedMl = queuedFluids[fkey]?.ml ?? 0
          const totalMl = (fl?.ml ?? 0) + queuedMl
          const fluidOpen = fluidTarget != null && fluidTarget.key === fkey
          // A2: 1日に2食以上が半分以下の日（続いている日数。0＝低下でない）
          const lowStreak = lowStreaks.get(r.id)?.get(d)?.streak ?? 0
          // A3: 水分の目標に対する割合（先の日は出さない。画面だけ＝紙は今のまま）
          const fluidProg = d <= today ? fluidProgress(totalMl, targets.get(r.id)) : null

          return (
            <Fragment key={d}>
              {SLOTS.map((slot) => {
                const key = mealKey(r.id, d, slot)
                const base = meals[key] ?? null
                const patch = pending[key] ?? {}
                const eff = effectiveMeal(base, patch, r.id, d, slot)
                const mark = PHASE_MARK[phases[key] ?? 'idle']
                const low = isLowIntake(eff)
                // 低摂取は記号「▲」と文字色（SheetCell の tone='low' と同じ見た目）
                const toneClass = low ? 'text-warn font-bold' : SLOT_TEXT[slot]
                // A6: 主食＋副食の量に応じた地の濃淡（少ないほど濃い）＋半分以下は斜線。外出・入院・未記入は塗らない。
                // 低摂取（▲）のマスも地はこの濃淡に置き換える（▲ と文字色はそのまま。低摂取は必ず半分以下＝斜線が付く）
                const shade = mealShade(eff)
                const shadeClass = shade
                  ? `cl-shade-bg-${shade.stage}${shade.hatched ? ' cl-shade-hatch' : ''}`
                  : low
                    ? 'bg-warn-bg'
                    : ''
                const halfWord = shade?.hatched ? '。主食と副食の合計が半分以下' : ''
                // その日にデイへ到着した方の昼食（枠と「デ」・画面だけ）
                const dc = slot === 'lunch' && dcArrivals.has(daycareArrivalKey(r.id, d))
                const dcWord = dc ? '。デイに来所' : ''
                const absentStatus =
                  eff.status != null && eff.status !== 'eaten' ? eff.status : null
                const slotLabel = MEAL_SLOT_LABEL[slot]
                const target: SaveTarget = { residentId: r.id, day: d, slot }
                const editing = edit != null && edit.key === key ? edit : null
                // 他の端末がこの食事（主食・副食・状態のどれか）を入力中（Presence）
                const busy = presence.cellBusy(
                  (['main_amount', 'side_amount', 'status', 'note'] as const).map((field) => ({
                    table: 'meals' as const,
                    day: d,
                    residentId: r.id,
                    field,
                    slot,
                  })),
                )
                const busyId = busy ? `ms-busy-${key}` : undefined

                return (
                  <td
                    key={slot}
                    colSpan={2}
                    style={{ width: W_MEAL2, minWidth: W_MEAL2, height: ROW_H }}
                    // 位置の基準（relative）は「✎」を置く時だけ付ける（2026-10-18 iPhone のカクつき対策）。全部のマスに付けると
                    // 11日×38人で約1,250個の重ねて描く単位ができ、指で動かすたびの描き直しが重くなる。吹き出しは fixed なので要らない
                    // デイの枠は、他の端末が入力中の間は出さない（入力中の点線と同じ線になって取り違えるため・#46 の反証 中2）
                    className={`${CELL_BASE} ${shadeClass} ${busy ? `relative ${BUSY_RING}` : ''}${dc && !busy ? ' cl-dc-frame' : ''}`}
                  >
                    {busy && busyId ? <BusyMark busy={busy} id={busyId} /> : null}
                    {absentStatus ? (
                      // 欠食は主食・副食の2セルにまたがって状態を表示する（スプシと同じ見せ方）
                      <button
                        ref={btnRefFor(`${key}|main_amount`)}
                        type="button"
                        disabled={!canInput}
                        aria-label={`${r.name} ${dayLabel} ${slotLabel} ${MEAL_STATUS_LABEL[absentStatus]}${halfWord}${dcWord}。食事の状態を変える`}
                        aria-describedby={busyId}
                        onClick={() => openAmount(target, 'main_amount', eff.main_amount)}
                        // tokens.css の 44px 下限を打ち消す（22px 行の密度を保つ）
                        style={{ minHeight: ROW_H }}
                        className="block h-full w-full bg-transparent text-center text-ink2 disabled:opacity-60"
                      >
                        {dc ? (
                          <span className="sheet-mark cl-dc-mark" aria-hidden="true">
                            デ
                          </span>
                        ) : null}
                        {mark ? (
                          <span className={mark.cls} aria-hidden="true">
                            {mark.mark}
                          </span>
                        ) : null}
                        {MEAL_STATUS_LABEL[absentStatus]}
                      </button>
                    ) : (
                      <div className="flex h-full w-full">
                        <AmountHalf
                          width={W_MEAL}
                          divider
                          value={eff.main_amount}
                          disabled={!canInput}
                          toneClass={toneClass}
                          editing={editing?.field === 'main_amount'}
                          editText={editText}
                          editInvalid={editInvalid}
                          inputRef={editInputRef}
                          buttonRef={btnRefFor(`${key}|main_amount`)}
                          dcMark={dc}
                          ariaLabel={`${r.name} ${dayLabel} ${slotLabel} 主食 ${eff.main_amount ?? '未入力'}${low ? '。低摂取' : ''}${halfWord}${dcWord}`}
                          describedBy={busyId}
                          onOpen={() => openAmount(target, 'main_amount', eff.main_amount)}
                          onText={onEditText}
                          onKeyDown={onEditKeyDown}
                          onBlur={onEditBlur}
                        />
                        <AmountHalf
                          width={W_MEAL}
                          value={eff.side_amount}
                          disabled={!canInput}
                          toneClass={toneClass}
                          editing={editing?.field === 'side_amount'}
                          editText={editText}
                          editInvalid={editInvalid}
                          inputRef={editInputRef}
                          buttonRef={btnRefFor(`${key}|side_amount`)}
                          lowMark={low}
                          phaseMark={mark}
                          ariaLabel={`${r.name} ${dayLabel} ${slotLabel} 副食 ${eff.side_amount ?? '未入力'}${low ? '。低摂取' : ''}${mark ? `。${mark.label}` : ''}${dcWord}`}
                          describedBy={busyId}
                          onOpen={() => openAmount(target, 'side_amount', eff.side_amount)}
                          onText={onEditText}
                          onKeyDown={onEditKeyDown}
                          onBlur={onEditBlur}
                        />
                      </div>
                    )}

                    {editing ? (
                      <CellPopover
                        label={`${r.name} ${dayLabel} ${slotLabel} の入力`}
                        onClose={() => commitAndClose(true)}
                        head={
                          <>
                            {/* 窓がセルに重なる端末でも取り違えないよう、氏名も出す */}
                            <p className="truncate text-base font-bold text-ink">{r.name}</p>
                            <p className="text-sm text-ink2">{`${dayLabel} ${slotLabel}`}</p>
                          </>
                        }
                      >
                        <MealPad
                          field={editing.field}
                          meal={eff}
                          onField={(f) => {
                            // キーボードで打ちかけの数字を先に確定する（状態を選ぶ時と同じ）
                            if (f === editing.field || !commitAmount()) return
                            openAmount(target, f, eff[f])
                          }}
                          onSave={(patch, next) => {
                            saveMeal(
                              target,
                              patch,
                              false,
                              editStartRef.current?.key === key ? editStartRef.current.cells : undefined,
                            )
                            if (next) openAmount(target, next, eff[next])
                            else closeEdit(true)
                          }}
                        />
                        <p className="mt-3 text-sm text-ink2">食事の状態</p>
                        <div className="mt-1">
                          {/* 4つを1段に並べる（共通の SegmentPicker は ✓ の幅を取り、この窓の幅では字が縦に折れた） */}
                          <div role="group" aria-label="食事の状態を選ぶ" className="grid grid-cols-4 gap-gap">
                            {STATUS_OPTIONS.map((o) => (
                              <button
                                key={o.value}
                                type="button"
                                aria-pressed={eff.status === o.value}
                                onClick={() => {
                                  // 入力途中の数値を先に確定してから状態を書く。
                                  // 順を逆にすると、打った数値が保存も警告もされずに消える
                                  // （吹き出しは onMouseDown を止めていて onBlur が走らないため）。
                                  // 解釈できない値のときは閉じずに ERR_AMOUNT を出す
                                  if (!commitAmount()) return
                                  saveMeal(
                                    target,
                                    { status: o.value },
                                    false,
                                    editStartRef.current?.key === key ? editStartRef.current.cells : undefined,
                                  )
                                  closeEdit(true)
                                }}
                                className={`min-h-tap min-w-tap rounded border text-base ${eff.status === o.value ? 'border-primary bg-primary font-bold text-primary-ink' : 'border-border bg-surface text-ink'}`}
                              >
                                {o.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </CellPopover>
                    ) : null}
                  </td>
                )
              })}

              <td
                // 水分は各日の最後の列。ここの右罫線で日の切れ目を示す
                style={{ width: W_FLUID, minWidth: W_FLUID, height: ROW_H }}
                className={`${CELL_BASE} ${DAY_END} relative`}
              >
                <button
                  ref={btnRefFor(`f|${fkey}`)}
                  type="button"
                  aria-label={`${r.name} ${dayLabel} 水分 合計${totalMl}ml${queuedMl > 0 ? '。未送信を含む' : ''}${
                    fluidProg ? `。目標に対して ${fluidProg.label}` : ''
                  }${lowStreak > 0 ? `。${lowStreakText(lowStreak, d, lowReadFrom || fromIso)}` : ''}。内訳と追加を開く`}
                  aria-expanded={fluidOpen}
                  onClick={() => openFluid(r.id, d)}
                  // tokens.css の 44px 下限を打ち消す（22px 行の密度を保つ）
                  style={{ minHeight: ROW_H }}
                  className="block h-full w-full bg-transparent text-center text-ink"
                >
                  {queuedMl > 0 ? (
                    <span className="msheet-mark-phase text-warn" aria-hidden="true">
                      ⚠
                    </span>
                  ) : null}
                  {/* A2 の日ごとの印「▼」（紙にも出す）。続いている日数は氏名の右（いちばん新しい日の分）と、
                      読み上げ・吹き出しの全文「▼摂取低下（2日目）」が持つ（数字を並べると水分の合計と続いて読めた＝実測） */}
                  {lowStreak > 0 ? (
                    <span className="sheet-mark msheet-lowday" aria-hidden="true">
                      ▼
                    </span>
                  ) : null}
                  {totalMl > 0 ? totalMl : ''}
                  {/* A3 の横棒（欄の下端に細く・画面だけ） */}
                  {fluidProg ? (
                    <span className="cl-fluid-bar cl-fluid-bar-cell" aria-hidden="true">
                      <span style={{ width: `${Math.round(fluidProg.bar * 100)}%` }} />
                    </span>
                  ) : null}
                </button>

                {fluidOpen && fluidTarget ? (
                  <CellPopover
                    label={`${r.name} ${dayLabel} の水分`}
                    onClose={() => closeFluid(true)}
                  >
                    <p className="text-base font-bold text-ink">{`${dayLabel} 水分 合計 ${totalMl}ml`}</p>
                    {fluidProg ? (
                      // A3: 目標に対する割合（「800／1,200ml（67%）」と横棒）
                      <div className="mt-1">
                        <p className="tabular text-sm text-ink2">
                          {`目標 ${fluidProg.label}`}
                          {fluidProg.individual ? '（個別の目標）' : ''}
                        </p>
                        <span className="cl-fluid-bar mt-1" aria-hidden="true">
                          <span style={{ width: `${Math.round(fluidProg.bar * 100)}%` }} />
                        </span>
                      </div>
                    ) : null}
                    {lowStreak > 0 ? (
                      <p className="mt-1 text-sm font-bold text-warn">{lowStreakText(lowStreak, d, lowReadFrom || fromIso)}</p>
                    ) : null}
                    {queuedMl > 0 ? (
                      <p className="mt-1 text-sm text-warn">
                        <span aria-hidden="true">⚠ </span>
                        {`未送信 ${queuedMl}ml を含みます`}
                      </p>
                    ) : null}

                    <p className="mt-3 text-sm text-ink2">内訳</p>
                    {fl && fl.rows.length > 0 ? (
                      <ul className="mt-1 flex flex-col">
                        {fl.rows.map((f) => (
                          <li key={f.id} className="tabular text-base text-ink">
                            {f.taken_at ? fmtRecordTime(f.taken_at, fluidIsNextMorning(f)) : '時刻なし'}
                            {'　'}
                            {f.amount_ml}ml
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 text-base text-ink2">
                        この日の水分はまだ記録されていません。
                      </p>
                    )}

                    <p className="mt-3 text-sm text-ink2">追加する</p>
                    <div className="mt-1 flex flex-wrap gap-gap">
                      {FLUID_STEPS.map((ml) => (
                        <button
                          key={ml}
                          type="button"
                          disabled={!canInput}
                          aria-label={`水分 ${ml}ml を追加`}
                          onClick={() => addFluid(r.id, d, ml)}
                          className="tabular min-h-tap rounded border border-border bg-surface px-3 text-base text-ink disabled:opacity-60"
                        >
                          ＋{ml}ml
                        </button>
                      ))}
                    </div>
                    {undoFluids[fkey] ? (
                      <div className="mt-2">
                        <button
                          type="button"
                          disabled={!canInput}
                          onClick={() => undoFluid(r.id, d)}
                          className="min-h-tap rounded border border-danger px-3 text-base font-bold text-danger disabled:opacity-60"
                        >
                          直前の追加を取り消す
                        </button>
                      </div>
                    ) : null}
                  </CellPopover>
                ) : null}
              </td>
            </Fragment>
          )
        })}
      </tr>
  )
})

// ── 画面本体 ─────────────────────────────────────────────────

export interface MealsSheetPageProps {
  /** App.tsx が保持していれば渡す（未指定ならこの画面が fetchResidents で取得する） */
  residents?: Resident[]
  /** 操作者（記入者）の staff_id。未指定なら actor.ts の保持値を使う */
  actorId?: number | null
  /** 入力解禁フラグの初期値。渡されてもこの画面を開くたびに取り直す（ui-design §0.5） */
  inputEnabled?: boolean
  /**
   * App の表題行にある操作の置き場の id（App.tsx が食事一覧の時に 'cl-sheet-header-slot' を渡す）。
   * 渡されれば最初の描画から表題行の形で描く（置き場を見つけてから表全体を描き直さない＝開く時の描画を1回に・2026-11-01 iPhone で重い）。
   * 渡されない時（この画面だけを開いた時）は従来どおり画面の中の操作バーを使う
   */
  headerSlotId?: string
}

interface EditTarget extends SaveTarget {
  key: string
  field: AmountField
}

interface FluidTarget {
  key: string
  residentId: number
  day: string
}

export function MealsSheetPage({
  residents: residentsProp,
  actorId: actorIdProp,
  inputEnabled: inputEnabledProp,
  headerSlotId,
}: MealsSheetPageProps = {}) {
  // ── 表示条件（UI状態） ──
  const [days, setDays] = useState<SheetDays>(() => readDays())
  const [floor, setFloor] = useState<string>(() => readFloor())
  /** 表示期間の右端＝いちばん新しい日。日付は業務データに紐づくため保存しない（既定は当日） */
  const [endIso, setEndIso] = useState<string>(() => todayIso())
  /**
   * 上部の操作を App の表題行に置くか（2026-11-01 本人裁定・案C「上部を1段に」）。App が置き場の id を渡した時は最初から表題行の形で描き、
   * 置き場が見つからなかった時だけ（slotMissing）画面の中の操作バーへ戻す。置き場を探すのは HeaderSlotPortal（表全体を描き直さない）
   */
  const [slotMissing, setSlotMissing] = useState(false)
  const onSlotMissing = useCallback(() => setSlotMissing(true), [])
  const headerSlot = headerSlotId !== undefined && !slotMissing
  /** 表の下の記号の説明を画面で開いているか（紙は常に全文） */
  const [legendOpen, setLegendOpen] = useState<boolean>(() => readLegendOpen())

  const [residents, setResidents] = useState<Resident[]>(() => asArray<Resident>(residentsProp))
  const [meals, setMeals] = useState<Record<string, Meal>>({})
  const [fluids, setFluids] = useState<FluidIntake[]>([])
  /** 保存前・保存中・未送信の値（サーバー観測値に優先して表示する。入力を消さないための控え） */
  const [pending, setPending] = useState<Record<string, MealPatch>>({})
  const [phases, setPhases] = useState<Record<string, RowPhase>>({})
  /** 直近の保存失敗の理由（表の上に1本だけ出す。どのセルかは各セルの記号で示す） */
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 取り消せる直前の水分（このセッションで追加し、サーバー行を観測できたものだけ） */
  const [undoFluids, setUndoFluids] = useState<
    Record<string, { id: number; rev: number; ml: number }>
  >({})
  /**
   * 未送信のまま退避した水分（表示合計に反映するための概算）。
   * base = 退避した時点でサーバーに観測できていた合計。取り直した合計との差で「載った分」を
   * 1名1日ずつ消し込む（キュー全体の件数では判定しない＝観測ベース・multi-device-sync 原則6）。
   */
  const [queuedFluids, setQueuedFluids] = useState<Record<string, { base: number; ml: number }>>({})
  /**
   * 表示の初日より前 LOW_LOOKBACK_DAYS 日の食事（A2 の連続日数を数えるためだけ。表には出さない）。
   * 表とは別に読む（読めなくても表は出す＝連続日数が表示の中だけで数えた値になるだけ）
   */
  const [priorMeals, setPriorMeals] = useState<Meal[]>([])
  /** 摂取低下を数えた範囲の初日（前の日を読めた時は表示の初日の7日前・読めない間は表示の初日） */
  const [lowReadFrom, setLowReadFrom] = useState('')
  /** 方ごとの個別の目標（A3 の水分。無い方・読めない時は施設の既定 1,200ml） */
  const [targets, setTargets] = useState<Map<number, ResidentTargets>>(() => peekResidentTargets() ?? new Map())
  /** 基準値（app_settings の上書き）を読み終えた印。判定の控え（useMemo）をこの時だけ作り直す */
  const [thresholdsVer, setThresholdsVer] = useState(0)

  const [edit, setEdit] = useState<EditTarget | null>(null)
  /** 開いた時の入力欄の値（表を描き直すのは開く・閉じる時だけ） */
  const [editText, setEditText] = useState('')
  /** 入力中の文字の控え（打つたびは state にしない＝表全体を描き直さない。確定はここを読む） */
  const editTextRef = useRef('')
  const onEditText = useCallback((v: string) => {
    editTextRef.current = v
  }, [])
  const [editInvalid, setEditInvalid] = useState(false)
  const [fluidTarget, setFluidTarget] = useState<FluidTarget | null>(null)
  /** くらべて選ぶ画面に渡す内容（開いた時点で固定する） */
  const [compare, setCompare] = useState<{
    key: string
    target: ConflictTarget
    name: string
    base: Record<string, unknown>
    mine: Record<string, unknown>
  } | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 入力解禁フラグは「確認できるまで false（封鎖側）」。安全側に倒す
  const [inputEnabled, setInputEnabled] = useState<boolean>(inputEnabledProp === true)
  const [flagChecked, setFlagChecked] = useState(false)
  const [flagError, setFlagError] = useState<string | null>(null)
  /**
   * このアカウントは記録アプリを使えない（許可リストに無い・無効。F61 手直し）。flagError に FORBIDDEN_REASON を入れ、
   * 再試行のボタンは出さない（何度押しても直らない。ログインし直す・管理者へ連絡する）
   */
  const [forbidden, setForbidden] = useState(false)
  /** サーバーに欄ごとの保存の仕組み（0011）がまだ無い＝サーバー側の更新待ち（入力を止める） */
  const [cellsMissing, setCellsMissing] = useState(false)

  const { toast, show } = useToast()

  const actorId = actorIdProp !== undefined ? actorIdProp : getActorId()
  // 読み込み中は入力させない。期間を送ると表の中身は総入れ替えになり、取得が終わるまで
  // 全セルが空欄で描かれる＝「この期間は記録なし」と読み違えたうえでの再入力を招くため
  /**
   * ★記録者（操作者）の選択は入力の条件にしない（2026-09-05 指示）。
   *   1台の端末を複数人が使うため、端末に1人を紐づける前提が実務に合わない。
   *   バイタル一覧・日報は元から記録者なしで入力できたが、この画面だけが
   *   actorId != null を条件にしており、記録者を選ばないと食事量を入れられなかった。
   *   recorded_by は NULL 可の列で、未設定なら「誰が入れたか記録しない」だけになる。
   */
  const canInput = inputEnabled && flagChecked && !cellsMissing && !loading

  // 他の端末が今まさに入力している欄（Presence・表示だけ。保存は妨げない）。
  // この画面は、入力欄（吹き出し）を開いている食事を配り、閉じたら少し待って取り消す
  const presence = useCellPresence({ actorId: actorId ?? null })
  const editTarget: CellTarget | null =
    edit && canInput
      ? { table: 'meals', day: edit.day, residentId: edit.residentId, field: edit.field, slot: edit.slot }
      : null
  const editTargetRef = useRef(editTarget)
  editTargetRef.current = editTarget
  const editTargetKey = editTarget ? cellKey(editTarget) : null
  const { enter: presenceEnter } = presence
  useEffect(() => {
    const t = editTargetRef.current
    if (!t) return
    // 吹き出しを閉じる・別の食事へ移る時に、入った時に配った欄そのものを取り消す
    return presenceEnter(focusOf(t))
  }, [editTargetKey, presenceEnter])

  const today = todayIso()
  /** 表示する日（新しい日が左。バイタル一覧と並びを揃える） */
  const dayList = useMemo(() => {
    const out: string[] = []
    for (let i = 0; i < days; i += 1) out.push(addDays(endIso, -i))
    return out
  }, [days, endIso])
  const fromIso = dayList.length > 0 ? dayList[dayList.length - 1] : endIso
  const toIso = endIso

  // 保存処理から読む最新値（setState の反映を待たずに直列処理で使う）
  const aliveRef = useRef(true)
  const genRef = useRef(0)
  const chainRef = useRef(new Map<string, Promise<void>>())
  const mealsRef = useRef<Record<string, Meal>>({})
  const pendingRef = useRef<Record<string, MealPatch>>({})
  const fluidsRef = useRef<FluidIntake[]>([])
  const undoRef = useRef<Record<string, { id: number; rev: number; ml: number }>>({})
  const phasesRef = useRef<Record<string, RowPhase>>({})
  /**
   * 利用者の編集（キー → 欄ごとの値と、編集を始めた時に画面に出ていた値＝基準）。構造規約 R-E〜R-G の
   * 共通の仕組み（src/lib/rowSync.ts）で扱う。画面の控え（pending）はこの値を映したもの。
   * 背景の読み込みは基準を書き換えない。保存に成功した欄だけ欄単位で消える
   */
  const editsRef = useRef<Record<string, Edits<MealField>>>({})
  /** 入力の吹き出しを開いた時に画面に出ていた値（構造規約 R-E の基準） */
  const editStartRef = useRef<{ key: string; cells: MealCells } | null>(null)
  /**
   * 送信待ちにした値（キー → 欄）。送信が済んだと読み込みで観測できるまで表示に重ね、その欄をさらに直す時の
   * 基準にする（指摘 M1。消すと、送信待ちの値が表示から消え、後の入力が自分の値と食い違う扱いになる）
   */
  const queuedRef = useRef<Record<string, MealPatch>>({})
  /** 相手の行が他の端末で取り消されていた食事（〔新しい行として保存〕〔取り下げる〕を出す） */
  const missingRef = useRef<Record<string, true>>({})
  /**
   * サーバーの値が古いかもしれない食事（保存が競合したのに最新を取り直せなかった）。
   * この間は「先の値」を出さない（古い値を先の値として見せない＝指摘 U1）。次の読み込みで外す
   */
  const staleRef = useRef<Record<string, true>>({})
  /** くらべて選ぶの送信が動いている数（その間は背景の取り直しを先送りする＝指摘 L2） */
  const resolverBusyRef = useRef(0)
  /**
   * 送信待ちにしたが端末に控えを残せなかった食事（F01。このタブのメモリにだけある）。入力（edits）は残したまま
   * 「未保存」として出し、送信待ちが送れた・止まった後の読み込みで外す
   */
  const unpersistedRef = useRef<Record<string, true>>({})
  const canInputRef = useRef(canInput)
  const actorRef = useRef<number | null>(actorId)
  const showRef = useRef(show)
  // 親が毎レンダー新しい配列を渡しても取得が繰り返されないよう、取得処理からは ref 経由で読む
  const residentsPropRef = useRef<Resident[] | undefined>(residentsProp)
  const saveMealRef = useRef<(t: SaveTarget, patch: MealPatch, isUndo?: boolean, baseCells?: MealCells) => void>(
    () => undefined,
  )
  const editInputRef = useRef<HTMLInputElement>(null)
  /** セルのボタン（フォーカスを戻す先）。編集中は unmount されるので閉じてから戻す */
  const cellBtnRef = useRef(new Map<string, HTMLButtonElement>())
  /** セルごとの ref コールバック（毎レンダー作り直すと ref が付け外しされるため使い回す） */
  const btnRefCbRef = useRef(new Map<string, (el: HTMLButtonElement | null) => void>())
  /** 閉じたあとにフォーカスを戻す先。確定・取消のときだけ入れる（Tab で抜けた時は戻さない） */
  const refocusRef = useRef<string | null>(null)
  const editRef = useRef<EditTarget | null>(null)
  const fluidTargetRef = useRef<FluidTarget | null>(null)
  /** 入力できない理由に応じた「次にどうすればよいか」（保存処理から同期で読む） */
  const blockedHintRef = useRef<string>(HINT_OTHER)
  /** 自分の書き込みで出た変更通知に反応しないための抑制窓（日報シートと同じ作法） */
  const selfWriteRef = useRef(0)
  /**
   * 変更通知の判定・取り直しは ref 経由で行う（期間や取得関数が変わるたびに購読し直さないため）。
   * 購読は画面を開いている間ずっと1本。
   */
  const rangeRef = useRef({ from: fromIso, to: toIso })
  const loadRef = useRef<(opts?: { background?: boolean }) => Promise<void>>(async () => undefined)
  /** 背景の取り直しをやり直す（購読 effect の schedule を入れる。購読が無い時は null） */
  const retryRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    canInputRef.current = canInput
    actorRef.current = actorId
    showRef.current = show
    residentsPropRef.current = residentsProp
    editRef.current = edit
    fluidTargetRef.current = fluidTarget
    rangeRef.current = { from: fromIso, to: toIso }
    loadRef.current = load
    blockedHintRef.current = loading
      ? HINT_LOADING
      : forbidden
        ? FORBIDDEN_REASON
      : !flagChecked
        ? HINT_FLAG_CHECKING
        : !inputEnabled
          ? HINT_BLOCKED
          : cellsMissing
            ? CELLS_PENDING_REASON
            : HINT_OTHER
  })

  /** キーごとに同じ関数を返す ref コールバック（SheetCell の btnRef と同じ役割） */
  const btnRefFor = useCallback((key: string) => {
    let fn = btnRefCbRef.current.get(key)
    if (!fn) {
      fn = (el: HTMLButtonElement | null) => {
        if (el) cellBtnRef.current.set(key, el)
        else cellBtnRef.current.delete(key)
      }
      btnRefCbRef.current.set(key, fn)
    }
    return fn
  }, [])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const commitMeals = useCallback((next: Record<string, Meal>) => {
    mealsRef.current = next
    setMeals(next)
  }, [])
  const commitPending = useCallback((next: Record<string, MealPatch>) => {
    pendingRef.current = next
    setPending(next)
  }, [])
  /**
   * 画面に重ねる控え（pending）を作り直す（edits が正本。pending はその映し）。
   * 送信待ちにした値（queuedRef）も、送信が済むまで下に重ねる（指摘 M1）
   */
  const syncPendingAll = useCallback(() => {
    const next: Record<string, MealPatch> = {}
    for (const [k, q] of Object.entries(queuedRef.current)) next[k] = { ...q }
    for (const [k, e] of Object.entries(editsRef.current)) {
      if (hasEdits(e)) next[k] = { ...(next[k] ?? {}), ...(editValues(e) as MealPatch) }
    }
    commitPending(next)
  }, [commitPending])
  /** 1食の edits を書き換え、控えを映し直す（空になった食事は控えから外す） */
  const writeEdits = useCallback(
    (key: string, edits: Edits<MealField>) => {
      if (hasEdits(edits)) editsRef.current[key] = edits
      else delete editsRef.current[key]
      syncPendingAll()
    },
    [syncPendingAll],
  )
  const commitFluids = useCallback((next: FluidIntake[]) => {
    fluidsRef.current = next
    setFluids(next)
  }, [])
  const commitUndo = useCallback((next: Record<string, { id: number; rev: number; ml: number }>) => {
    undoRef.current = next
    setUndoFluids(next)
  }, [])

  const setPhase = useCallback((key: string, phase: RowPhase) => {
    const next = { ...phasesRef.current, [key]: phase }
    phasesRef.current = next
    setPhases(next)
  }, [])

  /**
   * 保存できていないセルが1つも残っていなければ、表の上の警告バーを下ろす。
   * 入力し直して保存できたのに「保存できませんでした」が出たままだと、
   * 直ったのかどうかが画面から判断できないため（記号▲/⚠ はセル単位で残る）。
   */
  const clearSaveErrorIfSettled = useCallback(() => {
    const stuck = Object.values(phasesRef.current).some(
      (p) => p === 'conflict' || p === 'error' || p === 'queued',
    )
    // 端末に控えを残せなかった送信待ち（水分など・F01）がまだメモリにある間は、その警告を下ろさない
    if (!stuck) setSaveError(settledSaveError)
  }, [])

  /** 同じセルへの保存が交差しないよう、キーごとに直列化する（rev の追い越しを防ぐ） */
  const enqueue = useCallback((key: string, job: () => Promise<void>) => {
    const prev = chainRef.current.get(key) ?? Promise.resolve()
    const next = prev
      .catch(() => undefined)
      .then(job)
      .catch(() => undefined)
    chainRef.current.set(key, next)
  }, [])

  // ── 入力解禁フラグ（この画面を開くたびに取り直す） ──
  // 「false を観測した（＝スプシ期間）」と「観測できなかった（＝通信エラー）」は別物として扱う。
  const loadFlag = useCallback(async () => {
    setFlagError(null)
    try {
      const gate = await getNativeInputGate()
      if (!aliveRef.current) return
      setInputEnabled(gate.value === true)
      setFlagChecked(gate.observed)
      setCellsMissing(gate.cells === 'missing')
      setForbidden(gate.forbidden === true)
      if (gate.forbidden === true) {
        setFlagError(FORBIDDEN_REASON)
        return
      }
      if (!gate.observed) setFlagError(ERR_FLAG)
    } catch {
      if (!aliveRef.current) return
      setInputEnabled(false)
      setFlagChecked(false)
      setForbidden(false)
      setFlagError(ERR_FLAG)
    }
  }, [])

  useEffect(() => {
    void loadFlag()
  }, [loadFlag])

  /**
   * 送信待ち（db.ts の pending store）を表示中の食事へ重ねる（再マウント・再読み込みの後も同じ見え方にする）。
   * ・送る状態（pending）の値は「送信待ち」の重ね表示（キー → 欄）として返す
   * ・止まっている食事（conflict）は「あなたの入力」として取り込み、最新の値と突き合わせて競合・未保存を出し直す
   *   （もう同じ値が載っていれば送信待ちから外す）。相手の行が取り消されていたら「行が無い控え」にする
   * ・拒否された食事（rejected）は値を取り込み、〔保存し直す〕を出す
   * 表示中の利用者・期間の分だけ。phases は書き換える
   */
  const adoptStoreMeals = useCallback(
    (
      nextMeals: Record<string, Meal>,
      phases: Record<string, RowPhase>,
      residentIds: number[],
    ): { queued: Record<string, MealPatch>; conflict: boolean; unsaved: boolean; rejected: boolean } => {
      const out = { queued: {} as Record<string, MealPatch>, conflict: false, unsaved: false, rejected: false }
      for (const rid of residentIds) {
        for (let day = fromIso; day <= toIso; day = addDays(day, 1)) {
          for (const slot of SLOTS) {
            const k = mealKey(rid, day, slot)
            if (phasesRef.current[k] === 'saving') continue
            const target = { residentId: rid, day, slot }
            const p = pendingRow('meals', target)
            if (p === null) continue
            if (p.state === 'pending') {
              const vals: MealPatch = {}
              for (const f of MEAL_FIELDS) if (f in p.values) (vals as Record<string, unknown>)[f] = p.values[f]
              if (Object.keys(vals).length > 0) out.queued[k] = vals
              continue
            }
            const edits = adoptPending(editsRef.current[k] ?? {}, p)
            if (p.state === 'rejected') {
              editsRef.current[k] = edits
              phases[k] = 'error'
              out.rejected = true
              continue
            }
            const fresh = nextMeals[k]
            if (!fresh && p.conflicts.length > 0 && p.conflicts.every((c) => c.reason === 'missing')) {
              editsRef.current[k] = edits
              missingRef.current[k] = true
              phases[k] = 'conflict'
              out.conflict = true
              continue
            }
            const judged = judgeFields(MEAL_FIELDS, p)
            const r = reconcileOnLoad(judged, edits as Edits<string>, fresh ? mealJudgeCells(fresh) : null)
            if (r.status === 'clean') {
              // もう同じ値がサーバーに載っている（止まっていた分は届いたのと同じ）。突き合わせた欄の見た版だけ外す
              void discardPendingRow('meals', target, judged, p.vers)
              delete editsRef.current[k]
              continue
            }
            editsRef.current[k] = r.edits as Edits<MealField>
            phases[k] = r.status === 'conflict' ? 'conflict' : 'error'
            if (r.status === 'conflict') out.conflict = true
            else out.unsaved = true
          }
        }
      }
      return out
    },
    [fromIso, toIso],
  )

  // ── 期間分の取得（利用者・食事・水分） ──
  const load = useCallback(async (opts?: { background?: boolean }) => {
    const gen = ++genRef.current
    // 保存が割り込んだかどうかを見分けるための開始時刻（selfWriteRef は保存のたびに進む）
    const startedAt = Date.now()
    // 背景の取り直し（他端末の変更を受けた自動更新）では「読み込み中」にしない。
    // loading を立てると canInput が落ち、その間に確定した入力が保存されずに閉じる＝値が消える
    // （利用者が押した「最新」・期間送りは従来どおり読み込み中にして誤入力を防ぐ）
    const background = opts?.background === true
    if (!background) setLoading(true)
    setError(null)
    // 開いた時・期間を送った時（背景の取り直しでない時）、送信待ち・編集中・競合の行が1つも無ければ、控え（裏での先読み）を
    // 先に描く（読み込み中のまま＝入力できない）。送信待ちの重ね・編集の突き合わせは、下の取り直しの結果でだけ行う
    if (
      !background &&
      queuePending() === 0 &&
      Object.keys(phasesRef.current).length === 0 &&
      Object.keys(editsRef.current).length === 0 &&
      Object.keys(queuedRef.current).length === 0
    ) {
      const cRs = residentsPropRef.current ?? peekResidents()
      const cSheet = peekMealsSheet(fromIso, toIso)
      if (cRs !== undefined && cSheet !== undefined) {
        setResidents(asArray<Resident>(cRs).filter((r) => r != null && r.active !== false))
        const cMeals: Record<string, Meal> = {}
        for (const m of asArray<Meal>(cSheet.meals)) {
          if (!m || typeof m.meal_on !== 'string') continue
          if (!SLOTS.includes(m.meal_slot)) continue
          const k = mealKey(m.resident_id, m.meal_on, m.meal_slot)
          const shown = mealsRef.current[k]
          cMeals[k] = shown && isOlderRow(shown, m) ? shown : m
        }
        commitMeals(cMeals)
        commitFluids(
          asArray<FluidIntake>(cSheet.fluids).filter(
            (f) => f != null && typeof f.taken_on === 'string' && typeof f.amount_ml === 'number',
          ),
        )
      }
    }
    try {
      const fromProps = residentsPropRef.current
      const [rs, sheet] = await Promise.all([
        fromProps ? Promise.resolve(fromProps) : fetchResidents(),
        fetchMealsSheet(fromIso, toIso),
      ])
      if (gen !== genRef.current || !aliveRef.current) return
      // 取得の途中で自分の保存が入った＝この応答は保存前のサーバー値。
      // そのまま描くと保存できた値が旧値に戻り、rev も古くなる（次の編集が競合になる）。
      // 背景の取り直しは捨ててやり直す（利用者が押した「最新」はそのまま反映する）
      if (background && selfWriteRef.current >= startedAt) {
        const retry = retryRef.current
        if (retry) retry()
        return
      }

      setResidents(asArray<Resident>(rs).filter((r) => r != null && r.active !== false))

      const nextMeals: Record<string, Meal> = {}
      for (const m of asArray<Meal>(sheet?.meals)) {
        if (!m || typeof m.meal_on !== 'string') continue
        if (!SLOTS.includes(m.meal_slot)) continue
        const k = mealKey(m.resident_id, m.meal_on, m.meal_slot)
        // 画面が持っている同じ行より古い応答（くらべて選ぶ・保存の直後に、それより前に出た読み込みが返った）では
        // 置き換えない（指摘 L2・全画面共通の防御）
        const shown = mealsRef.current[k]
        nextMeals[k] = shown && isOlderRow(shown, m) ? shown : m
      }
      commitMeals(nextMeals)

      const nextFluids = asArray<FluidIntake>(sheet?.fluids).filter(
        (f) => f != null && typeof f.taken_on === 'string' && typeof f.amount_ml === 'number',
      )
      commitFluids(nextFluids)

      // 編集が残る食事・送信待ち・応答待ちは控えを残す（原則4: 入力を消さない）。
      // 残っている編集は、最新の値と突き合わせて状態を決め直す（構造規約 R-E・共通の裁き reconcileOnLoad）。
      // 基準（編集を始めた時の値）は書き換えない＝背景の読み込みで基準が動かない
      const keepPhases: Record<string, RowPhase> = {}
      /** 送信待ちから取り込んだ状態（止まっている・拒否された食事）。下の突き合わせの後に重ねる */
      const keepPhasesFromStore: Record<string, RowPhase> = {}
      let stillConflict = false
      let unsavedLeft = false
      // 表示中の期間の食事は、取り消された行の控えの印を読み直す（送信待ちから取り込み直す）
      for (const k of Object.keys(missingRef.current)) {
        const d = k.split('|')[1] ?? ''
        if (d >= fromIso && d <= toIso) delete missingRef.current[k]
      }
      // 送信待ちの値は db.ts から読み直す（画面が持っていた分ではなく、送信待ちにある分が正）。
      // 止まっている食事は「あなたの入力」として取り込む（下の突き合わせより先に編集へ載せる）
      const store = adoptStoreMeals(
        nextMeals,
        keepPhasesFromStore,
        asArray<Resident>(rs)
          .filter((r) => r != null && r.active !== false)
          .map((r) => r.id),
      )
      const pendingNow = store.queued
      const keys = new Set([...Object.keys(phasesRef.current), ...Object.keys(editsRef.current)])
      let notPersistedLeft = false
      for (const k of keys) {
        const p = phasesRef.current[k]
        const edits = editsRef.current[k] ?? {}
        // 今回取り直した期間の外の食事は、最新の値が分からないのでそのまま持ち越す
        const keyDay = k.split('|')[1] ?? ''
        const inRange = keyDay >= fromIso && keyDay <= toIso
        if (!inRange || p === 'saving') {
          if (p !== undefined && p !== 'idle' && p !== 'saved') keepPhases[k] = p
          continue
        }
        const fresh = nextMeals[k]
        delete staleRef.current[k] // 最新を読み込んだ（先の値を出してよい）
        // 端末に控えを残せなかった送信待ち（F01）が送れた・止まった＝印を外して、下の突き合わせで片付ける
        if (unpersistedRef.current[k] === true && pendingNow[k] === undefined) delete unpersistedRef.current[k]
        if (unpersistedRef.current[k] === true) {
          // まだ送れていない。入力と「未保存」をそのまま持ち続ける（「食い違いはありません」に塗り替えない）
          keepPhases[k] = 'error'
          notPersistedLeft = true
          continue
        }
        if (keepPhasesFromStore[k] !== undefined) continue // 止まっている・拒否された食事（送信待ちから取り込んだ）
        if (p === 'queued' && pendingNow[k] !== undefined) {
          keepPhases[k] = 'queued'
          continue
        }
        // 送信待ちでない（送信が済んだ＝送信待ちが解除されない不具合の修正）。送信待ちの後に入れた値が残っていれば下で裁く
        if (!hasEdits(edits)) continue
        // 控えにある全ての欄（メモを含む）で突き合わせる（第3段 #4）
        const r = reconcileOnLoad(judgeFields(MEAL_FIELDS, { values: edits }), edits as Edits<string>, fresh ? mealJudgeCells(fresh) : null)
        editsRef.current[k] = r.edits as Edits<MealField>
        if (r.status === 'conflict') {
          keepPhases[k] = 'conflict'
          stillConflict = true
        } else if (r.status === 'unsaved') {
          // 食い違いは無いが、まだ保存していない編集がある＝「未保存」（〔保存し直す〕で送る）
          keepPhases[k] = 'error'
          unsavedLeft = true
        } else {
          delete editsRef.current[k]
        }
      }
      // 送信待ちの重ね表示を db.ts の値で作り直す。表示中の期間の外は持ち越す。
      // 送信待ちの食事は「送信待ち」の印を付ける（競合・未保存・応答待ちの食事はそちらを優先）
      const keptQueued: Record<string, MealPatch> = {}
      for (const [k, v] of Object.entries(queuedRef.current)) {
        const d = k.split('|')[1] ?? ''
        if (d < fromIso || d > toIso) keptQueued[k] = v
      }
      queuedRef.current = { ...keptQueued, ...pendingNow }
      for (const k of Object.keys(pendingNow)) if (keepPhases[k] === undefined) keepPhases[k] = 'queued'
      // 送信待ちで止まっている・拒否された食事を重ねる（送信待ちが正）
      Object.assign(keepPhases, keepPhasesFromStore)
      if (store.conflict) stillConflict = true
      if (store.unsaved) unsavedLeft = true
      phasesRef.current = keepPhases
      setPhases(keepPhases)
      syncPendingAll()
      if (stillConflict) setSaveError(ERR_CONFLICT_STILL)
      else if (store.rejected) setSaveError(ERR_REJECTED)
      else if (notPersistedLeft) setSaveError(MSG_NOT_PERSISTED)
      else if (unsavedLeft) setSaveError(MSG_UNSAVED_AFTER_RELOAD)
      // Undo（直前の水分追加の取り消し）は利用者が押した読み込み直し・期間変更でだけ捨てる。
      // 背景の取り直しで消すと、押し間違えた ＋ml を戻す唯一の手段が黙って消える。
      // 取り直した結果に行が残っているものだけ持ち越す（他端末で消された分は落とす）
      if (background) {
        const aliveRev = new Map(nextFluids.map((f) => [f.id, f.rev]))
        const keptUndo: Record<string, { id: number; rev: number; ml: number }> = {}
        for (const [k, u] of Object.entries(undoRef.current)) {
          const rev = aliveRev.get(u.id)
          // 取り直した rev で持ち越す（古い rev のままだと取り消しが競合で弾かれる）
          if (rev !== undefined) keptUndo[k] = { ...u, rev }
        }
        commitUndo(keptUndo)
      } else {
        commitUndo({})
      }
      // 端末に控えを残せなかった水分など（F01）がまだメモリにある間は、その警告を下ろさない
      if (Object.keys(keepPhases).length === 0) setSaveError(settledSaveError)

      // 退避した水分がサーバーへ載ったかは、取り直した合計で1名1日ずつ確かめる（観測ベース）
      setQueuedFluids((prev) => {
        const next: Record<string, { base: number; ml: number }> = {}
        for (const [key, held] of Object.entries(prev)) {
          const [ridRaw, day] = key.split('|')
          const rid = Number(ridRaw)
          if (!Number.isFinite(rid) || !day) continue
          const now = serverFluidMl(nextFluids, rid, day)
          // 載ったと観測できた分だけ減らす（まだ載っていない分は消さない）
          const remain = held.ml - (now - held.base)
          if (remain > 0) next[key] = { base: now, ml: remain }
        }
        return next
      })
      setError(null)
    } catch (e) {
      if (gen !== genRef.current || !aliveRef.current) return
      // 取得に失敗しても表示中のデータは消さない（安全側フォールバック）。
      // db.ts の DbError は「何が起きたか＋次にどうすればよいか」を持っている
      // （例: 日数が多すぎて読み切れなかった＝再試行を繰り返しても成功しない）ので、
      // 通信エラーの定型文で塗り潰さない
      setError(msgOf(e, ERR_LOAD))
    } finally {
      if (gen === genRef.current && aliveRef.current) setLoading(false)
    }
  }, [adoptStoreMeals, commitFluids, commitMeals, commitPending, commitUndo, fromIso, syncPendingAll, toIso])

  useEffect(() => {
    void load()
  }, [load])

  // 今日の画面の改善 3回目（2026-10-24）: その日にデイへ到着した方（昼食の欄の「デ」と枠・画面だけ＝印刷は変えない・決定7）。
  // 表示中の日の範囲を1回の読み取りでまとめて読む（日数ぶん問い合わせない）。到着・休みが変わったら読み直す（useDaycareArrivals）。
  // 読めない時（通信・権限・表が無い）は印を出さないだけ（表は止めない）
  const { arrivals: dcArrivals, refresh: refreshDcArrivals } = useDaycareArrivals(fromIso, toIso)

  // 基準値（A8）と個別の目標（A3）は画面を開いた時に1回だけ読む（表の読み込みを待たせない・失敗しても表は出す）
  useEffect(() => {
    let alive = true
    void loadVitalThresholds().then(() => {
      if (alive) setThresholdsVer((n) => n + 1)
    })
    fetchResidentTargets()
      .then((m) => {
        if (alive) setTargets(m)
      })
      .catch(() => {
        // 読めない時は施設の既定（1,200ml）で出す。目標の表示は補助なので一覧の案内は出さない
      })
    return () => {
      alive = false
    }
  }, [])

  // 表示の初日より前の食事（A2 の連続日数用）。期間を送った時だけ読み直す
  useEffect(() => {
    let alive = true
    const priorTo = addDays(fromIso, -1)
    const priorFrom = addDays(fromIso, -LOW_LOOKBACK_DAYS)
    // 前の期間の分は捨てる（期間を送った直後に、つながっていない前の日で数えない）。控え（裏での先読み）があれば先に使う
    const cPrior = peekMealsSheet(priorFrom, priorTo)
    if (cPrior !== undefined) {
      setPriorMeals(asArray<Meal>(cPrior.meals).filter((m) => m != null && typeof m.meal_on === 'string' && m.meal_on < fromIso))
      setLowReadFrom(priorFrom)
    } else {
      setPriorMeals([])
      setLowReadFrom(fromIso)
    }
    fetchMealsSheet(priorFrom, priorTo)
      .then((r) => {
        if (!alive) return
        setPriorMeals(asArray<Meal>(r?.meals).filter((m) => m != null && typeof m.meal_on === 'string' && m.meal_on < fromIso))
        setLowReadFrom(priorFrom)
      })
      .catch(() => {
        if (alive) setPriorMeals([])
      })
    return () => {
      alive = false
    }
  }, [fromIso])

  // App 側が利用者一覧を差し替えた場合は表示を合わせる
  useEffect(() => {
    if (!residentsProp) return
    setResidents(asArray<Resident>(residentsProp).filter((r) => r != null && r.active !== false))
  }, [residentsProp])

  // ── 他端末の変更を自動で取り込む（Realtime） ──
  // 表示中の期間に関わる食事・水分の変更だけを合図にし、連続通知は最後の1回にまとめてから
  // 既存の load() を呼ぶ（温存ロジックはそのまま＝入力中・未送信・競合・応答待ちの控えは消えない）。
  // 購読できない環境（接続未設定・通信不可）では何もしない＝「最新」ボタンの手動更新で成立する。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    const schedule = () => {
      if (stopped) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (stopped || !aliveRef.current) return
        // 保存の応答待ちが残っている間は取り直さない（応答と取得が交差すると
        // 控えの消し込みが噛み合わず、保存できた値が一瞬もとの値に見える）。あとでやり直す
        // くらべて選ぶの送信中も同じ（選び直した後の行を古い値で描き直さない＝指摘 L2）
        if (Object.values(phasesRef.current).some((p) => p === 'saving') || resolverBusyRef.current > 0) {
          schedule()
          return
        }
        void loadRef.current({ background: true })
      }, REALTIME_DEBOUNCE_MS)
    }
    retryRef.current = schedule

    /**
     * 画面復帰・通信復帰で取り直す（2026-09-05 追加）。
     * Realtime は配信保証が無く、iPad を伏せている間などに通知が落ちる。
     * 落ちたことは検知できないので、戻ってきた時に1回取り直して埋める。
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
      if (away >= AWAY_REFETCH_MS) schedule()
    }
    const onOnline = () => schedule() // 切れていた間の通知は必ず落ちている
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline)

    let unsub: (() => void) | null = null
    try {
      // info（変更のあった行）は渡されないこともある＝引数は省略可として受ける
      // （行情報を渡さない db.ts でも、この画面は「取り直す」側へ倒れて成立する）
      unsub = subscribeChanges((table: string, info?: { event: string; row: RowInfo; resync?: ChangeInfo['resync'] }) => {
        if (stopped || !aliveRef.current) return
        if (typeof table !== 'string' || WATCHED_DAY_COL[table] === undefined) return
        // 取り直しの合図（RESYNC・F14）のうち、画面に戻った（resume）・電波が戻った（online）は、上の自前の処理
        // （30秒のしきい値つき）が受け持つ。二重に読み直さないよう捨て、購読がつながり直した（reconnect）だけを受ける
        if (isResumeOrOnline(info)) return
        // 自分の保存で出た通知には反応しない（保存直後の取り直しは無駄な往復になる）。
        // ★行で見分ける（2026-09-05 修正）。以前は「自分の保存から3秒間の通知を捨てる」
        //   時刻だけの判定で、同じ3秒に届いた**他端末の変更まで捨てて**いた。
        //   捨てた通知は再生されないので、次の通知か手動更新まで無期限に古いままだった
        if (isSelfWrite(table, info?.row)) return
        const { from, to } = rangeRef.current
        if (!inShownRange(table, info?.row, from, to)) return
        schedule()
      })
    } catch {
      // 購読できない環境（接続未設定など）でも画面は成立させる
      unsub = null
    }
    return () => {
      stopped = true
      retryRef.current = null
      if (timer) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline)
      if (unsub) {
        try {
          unsub()
        } catch {
          /* 解除失敗は表示に影響しないため無視する */
        }
      }
    }
  }, [])

  // 送信待ちが減った（裏で送れた・止まった）時に背景で取り直す（F01・F17）。自分の送信の変更通知は isSelfWrite で
  // 捨てられるので、ここで取り直さないと「⚠ 未送信」や、端末に控えを残せなかった入力の「未保存」が、手で読み込み
  // 直すまで残る。取り直しは送信待ち・止まった行を db.ts から読み直し、届いた値と同じ入力を片付ける
  useEffect(() => {
    let last = -1
    let unsub: (() => void) | null = null
    try {
      unsub = queueSubscribe((n) => {
        if (!aliveRef.current) return
        const count = typeof n === 'number' && n >= 0 ? n : 0
        if (last >= 0 && count < last) retryRef.current?.()
        last = count
      })
    } catch {
      unsub = null
    }
    return () => {
      if (unsub) {
        try {
          unsub()
        } catch {
          /* 解除失敗は表示に影響しないため無視する */
        }
      }
    }
  }, [])

  /**
   * 保存が、ほかの端末の値と食い違って止まっている食事にまとめられた（held＝送っていない）。その食事を競合として見せる。
   * 止まっている値を「あなたの入力」として載せる（先の値は、続けて1食だけ取り直して並べる）
   */
  const holdAsHeld = useCallback(
    (t: SaveTarget) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      const p = pendingRow('meals', t)
      writeEdits(key, p ? adoptPending(editsRef.current[key] ?? {}, p) : (editsRef.current[key] ?? {}))
      staleRef.current[key] = true
      setPhase(key, 'conflict')
      setSaveError(ERR_BLOCKED_WRITE)
    },
    [setPhase, writeEdits],
  )

  /**
   * 保存が競合になった食事だけを取り直し、最新の値で状態と一言（先の値／あなたの入力）を出し直す（指摘 U1）。
   * 取り直せない時は staleRef を残し、値を出さない固定の文言のまま（古い値を先の値として見せない）
   */
  const refreshAfterConflict = useCallback(
    async (t: SaveTarget) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      let latest: Meal | null
      try {
        const got = await fetchLatestMeal(t.residentId, t.day, t.slot)
        latest = got?.row ?? null
      } catch {
        return
      }
      if (!aliveRef.current || phasesRef.current[key] !== 'conflict') return
      const nextMeals = { ...mealsRef.current }
      if (latest) nextMeals[key] = latest
      else delete nextMeals[key]
      commitMeals(nextMeals)
      delete staleRef.current[key]
      const r = reconcileOnLoad(
        judgeFields(MEAL_FIELDS, { values: editsRef.current[key] ?? {} }),
        (editsRef.current[key] ?? {}) as Edits<string>,
        latest ? mealJudgeCells(latest) : null,
      )
      writeEdits(key, r.edits as Edits<MealField>)
      if (r.status === 'conflict') {
        setPhase(key, 'conflict')
        setSaveError(ERR_CONFLICT_STILL)
      } else if (r.status === 'unsaved') {
        setPhase(key, 'error')
        setSaveError(MSG_UNSAVED_AFTER_RELOAD)
      } else {
        setPhase(key, 'idle')
        clearSaveErrorIfSettled()
      }
    },
    [clearSaveErrorIfSettled, commitMeals, setPhase, writeEdits],
  )

  /**
   * 1食分を保存する仕事（構造規約 R-E〜R-F・共通の仕組み src/lib/rowSync.ts）。
   * 行ごとの順番待ち（enqueue）で動き、動き出した時点の最新の状態（edits・サーバーの値・rev）から計算し直す。
   * ・送るのは edits の欄だけ。送る前に編集を始めた時の基準と最新のサーバー値を突き合わせ、動いていれば競合
   * ・成功したら送って成功した欄だけを消す（送った後に入れた欄は残る＝保存中に押した別の欄を落とさない・再審 A）
   * isUndo は Undo トーストから呼ばれた保存（結果の知らせ方だけが違う）
   */
  const runSave = useCallback(
    async (t: SaveTarget, isUndo: boolean) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      const phase = phasesRef.current[key]
      // 競合中は、くらべて選ぶで選ぶまで送らない（5画面共通の規約）
      if (holdsNormalSave(phase)) {
        setSaveError(ERR_CONFLICT_HOLD)
        return
      }
      const existing = mealsRef.current[key] ?? null
      const edits = editsRef.current[key] ?? {}
      if (!hasEdits(edits)) {
        // 送るものが無い（R-C）。送信待ちの食事は送信待ちのまま。控えが残っていなければ通常へ戻す
        if (phase !== 'queued') setPhase(key, 'idle')
        clearSaveErrorIfSettled()
        return
      }
      // 表示中の値（サーバーの値に送信待ちの値を重ねたもの＝指摘 M1）。送信待ちへ渡した後の表示に使う
      const shown = { ...mealCells(existing), ...(phase === 'queued' ? (queuedRef.current[key] ?? {}) : {}) } as MealCells
      const send = editValues(edits) as MealPatch
      // 記録済みの値を消してしまう操作かどうか（＝Undo を出す対象か）を保存前に控える
      const before = overwrittenFrom(existing, send)
      // 送信待ちで止まっている食事を、読み直しで食い違いが無くなったのを確かめてから送り直す時は画面の基準で送る（rebase）
      const heldRow = pendingRow('meals', t)
      const rebase = heldRow !== null && heldRow.state === 'conflict'
      // 送る前に印を付ける（変更通知が応答より先に届いても、自分の書き込みで取り直さない）
      selfWriteRef.current = Date.now()
      try {
        const res = await saveMealEdits(t, edits, {
          // 記入者は新しい行の時だけ「空いていれば埋める」（更新では編集列以外を送らない＝部分更新）
          ...(existing ? {} : { fill: { recorded_by: actorRef.current } }),
          rebase,
        })
        if (!aliveRef.current) return
        if (res === 'queued' && !isQueuePersisted()) {
          // 送信待ちにしたが、端末に控えを残せなかった（F01）。送ったものとして扱わない: 入力（edits）は残し、
          // 送信待ちの重ね表示（queuedRef）にも積まず、「未保存」として表の上の警告（危険の色）に出す。
          // 送信待ちはこのタブのメモリにはあるので、電波が戻れば送られ、その後の読み込みで片付く
          unpersistedRef.current[key] = true
          setPhase(key, 'error')
          setSaveError(MSG_NOT_PERSISTED)
          return
        }
        if (res === 'queued') {
          // 送信待ちにした値は、送信が済むまで表示に重ねて残す（指摘 M1）。送信待ちへ渡し終えた欄だけ
          // 編集から消す（R-D・欄単位）。送信待ちの後に入れる値は送った内容が基準
          delete unpersistedRef.current[key]
          queuedRef.current[key] = { ...(queuedRef.current[key] ?? {}), ...send }
          writeEdits(key, settleSent(editsRef.current[key] ?? {}, edits, { ...shown, ...send }))
          setPhase(key, 'queued')
          setSaveError(MSG_QUEUED)
          return
        }
        // サーバーへ届いた＝この直後に届く変更通知は自分のもの（取り直しの合図にしない）
        selfWriteRef.current = Date.now()
        // 端末に控えを残せなかった送信待ち（F01）の分も、この保存でサーバーへ届いた（同じ送り先の送信待ちへまとまる）
        delete unpersistedRef.current[key]
        if (res.held === true) {
          // ほかの端末の値と食い違って止まっている食事へまとめた（送っていない）。競合として見せる
          holdAsHeld(t)
          await refreshAfterConflict(t)
          return
        }
        const missing = res.conflicts.length > 0 && res.conflicts.every((c) => c.reason === 'missing')
        const nextMeals = { ...mealsRef.current }
        if (res.row) nextMeals[key] = res.row
        else if (missing) delete nextMeals[key]
        commitMeals(nextMeals)
        // 送信待ちにまだ残っている分だけ重ね表示を持ち続ける（送れた分は外す）
        const still = pendingRow('meals', t)
        if (still !== null && still.state === 'pending') {
          const vals: MealPatch = {}
          for (const f of MEAL_FIELDS) if (f in still.values) (vals as Record<string, unknown>)[f] = still.values[f]
          queuedRef.current[key] = vals
        } else delete queuedRef.current[key]
        // 書けた欄・もう載っていた欄だけ消す（R-F）。保存中に入れた欄は残り、その時に積まれた仕事が続けて送る
        const done = new Set<string>([...res.applied, ...res.settled])
        const doneEdits: Edits<MealField> = {}
        for (const f of Object.keys(edits) as MealField[]) {
          const e = edits[f]
          if (done.has(f) && e) doneEdits[f] = e
        }
        const afterSave = res.row ? mealCells(res.row) : mealCells(null)
        // 控えにある全ての欄（〔両方残す〕のメモを含む＝第3段 #4）を、応答に載ったいまの値で消し込む
        const remain = settleSent(editsRef.current[key] ?? {}, doneEdits, mealJudgeCells(res.row) as MealCells)
        writeEdits(key, remain)
        delete staleRef.current[key] // 応答にいまの行が載っている（先の値を出してよい）
        if (res.conflicts.length > 0) {
          // 書かなかった欄がある: 編集は残す（R-D）。先の値（いまのサーバーの値）とあなたの入力を並べる
          if (missing) missingRef.current[key] = true
          else delete missingRef.current[key]
          setPhase(key, 'conflict')
          setSaveError(missing ? missingRowText(describeMealEdits(remain)) : ERR_CONFLICT_STILL)
          return
        }
        delete missingRef.current[key]
        setPhase(key, hasEdits(remain) ? 'saving' : 'saved')
        clearSaveErrorIfSettled()
        if (isUndo) {
          showRef.current('元に戻しました。')
        } else if (Object.keys(before).length > 0 && res.applied.length > 0) {
          // 元の値へ戻す保存を Undo に載せる（8秒）。取り消し自体は同じ保存経路を通す
          // 元に戻す時の基準は「自分が保存した後の値」。その間に他の端末が書き換えていれば競合にする
          // （他の端末の値を黙って上書きしない＝指摘 M2）
          showRef.current(overwriteText(before, send), () => {
            saveMealRef.current(t, before, true, afterSave)
          })
        }
      } catch (e) {
        if (!aliveRef.current) return
        // 保存失敗: 編集は残す（R-D）。〔保存し直す〕で送り直せる
        setPhase(key, 'error')
        setSaveError(msgOf(e, ERR_SAVE))
      }
    },
    [clearSaveErrorIfSettled, commitMeals, holdAsHeld, refreshAfterConflict, setPhase, writeEdits],
  )

  /** 1食の保存を行ごとの順番待ちに積む（構造規約 R-F。積んだ時点の値は持ち越さない） */
  const enqueueSave = useCallback(
    (t: SaveTarget, isUndo = false) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      const p = phasesRef.current[key]
      if (p !== 'conflict' && p !== 'queued') setPhase(key, 'saving')
      enqueue(key, () => runSave(t, isUndo))
    },
    [enqueue, runSave, setPhase],
  )

  /**
   * 1食分の入力を確定する。既存行があれば部分更新、無ければ新規作成（upsert は使わない）。
   * baseCells は入力を始めた時に画面に出ていた値（構造規約 R-E の基準。吹き出しを開いた時に控える）。
   * 記録済みの値を上書きした時は Undo 付きトーストを出す（1タップ不可逆を作らない）。
   */
  const saveMeal = useCallback(
    (t: SaveTarget, rawPatch: MealPatch, isUndo = false, baseCells?: MealCells) => {
      if (!canInputRef.current) {
        if (isUndo) showRef.current(`${ERR_UNDO_BLOCKED}${blockedHintRef.current}`)
        return
      }
      touchActivity()
      const key = mealKey(t.residentId, t.day, t.slot)
      const phaseNow = phasesRef.current[key]
      // いま画面に出ている値（サーバー値＋控え）。基準が渡されていない欄はこれを基準にする
      const shown = mealCells(
        effectiveMeal(mealsRef.current[key] ?? null, pendingRef.current[key] ?? {}, t.residentId, t.day, t.slot),
      )
      const prev = editsRef.current[key] ?? {}
      let edits = prev
      for (const f of MEAL_FIELDS) {
        if (rawPatch[f] === undefined) continue
        // 構造規約 R-E・R-B: 基準から実際に変わった時だけ記録。既に編集のある欄は基準を変えない
        edits = recordFieldEdit(edits, f, rawPatch[f], baseCells ? baseCells[f] : shown[f])
      }
      if (edits === prev) {
        // 変わっていない（開いて閉じただけ・同じ値の入れ直し）。未保存・保存失敗なら控えを送り直す
        if (holdsNormalSave(phaseNow)) setSaveError(ERR_CONFLICT_HOLD)
        else if (phaseNow === 'error' && hasEdits(prev)) enqueueSave(t, isUndo)
        return
      }
      writeEdits(key, edits)
      // 競合中のセルは、くらべて選ぶで選ぶまで保存しない。入力は控えに重ねて残し、理由と次の行動を出す
      if (holdsNormalSave(phaseNow)) {
        setSaveError(ERR_CONFLICT_HOLD)
        return
      }
      enqueueSave(t, isUndo)
    },
    [enqueueSave, writeEdits],
  )

  // Undo から自分自身を呼ぶための参照（保存経路を1本に保つ）
  useEffect(() => {
    saveMealRef.current = saveMeal
  }, [saveMeal])

  /** 水分の加算（1タップ＝1件の記録）。取り消しはサーバー行を観測できた分だけ受け付ける */
  const addFluid = useCallback(
    (residentId: number, day: string, ml: number) => {
      if (!canInputRef.current) return
      touchActivity()
      const key = fluidKey(residentId, day)
      enqueue(`fluid:${key}`, async () => {
        // 送る前に印を付ける（応答より先に届く変更通知で取り直さない）
        selfWriteRef.current = Date.now()
        try {
          const res = await insertFluid({
            resident_id: residentId,
            taken_on: day,
            // 過去日にさかのぼって記録する場合、端末の現在時刻は実際の時刻ではないので入れない。ただし前日の列に
            // 夜勤明けより前に書いた時は今の時刻（「翌」・F34。規則は nextMorning.ts）
            taken_at: recordTimeFor(day),
            amount_ml: ml,
            kind: null,
            recorded_by: actorRef.current,
          })
          if (!aliveRef.current) return
          if (res === 'queued' && !isQueuePersisted()) {
            // 送信待ちにしたが、端末に控えを残せなかった（F01）。送信待ちの概算（queuedFluids）には積まず、
            // 表の上の警告（危険の色・閉じるまで残す）とトーストで知らせる。電波が戻れば送られ、合計に載る
            const text = `水分 ＋${ml}ml：${MSG_NOT_PERSISTED}`
            setSaveError(text)
            showRef.current(text)
            return
          }
          if (res === 'queued') {
            setQueuedFluids((prev) => {
              const held = prev[key]
              // base は最初に退避した時点のサーバー合計を保つ（重ねて退避しても基準をずらさない）
              const base = held ? held.base : serverFluidMl(fluidsRef.current, residentId, day)
              return { ...prev, [key]: { base, ml: (held?.ml ?? 0) + ml } }
            })
            showRef.current(`水分 ＋${ml}ml：${MSG_QUEUED}`)
            return
          }
          selfWriteRef.current = Date.now()
          commitFluids([...fluidsRef.current, res])
          commitUndo({ ...undoRef.current, [key]: { id: res.id, rev: res.rev, ml } })
          showRef.current(`水分 ＋${ml}ml を記録しました。`)
        } catch (e) {
          if (!aliveRef.current) return
          showRef.current(msgOf(e, ERR_SAVE))
        }
      })
    },
    [commitFluids, commitUndo, enqueue],
  )

  /** 直前に追加した水分の取り消し（論理削除。物理削除はしない） */
  const undoFluid = useCallback(
    (residentId: number, day: string) => {
      const key = fluidKey(residentId, day)
      const target = undoRef.current[key]
      if (!target) return
      touchActivity()
      enqueue(`fluid:${key}`, async () => {
        // 送る前に印を付ける（応答より先に届く変更通知で取り直さない）
        selfWriteRef.current = Date.now()
        try {
          const res = await softDeleteFluid(target.id, target.rev)
          if (!aliveRef.current) return
          if (res === 'conflict') {
            showRef.current(ERR_FLUID_UNDO_CONFLICT)
            return
          }
          if (res === 'queued') {
            // 取り消しはキューへ退避済み（通信が戻れば自動で送られる）。
            // 画面は取り消した後の姿を先に見せる（同じ行の取り消しを二重に積まないよう控えも外す）。
            // まだサーバーには載っていないので、取り直すと合計にはこの分が戻る（消失より復活）
            commitFluids(fluidsRef.current.filter((f) => f.id !== target.id))
            const queuedUndo = { ...undoRef.current }
            delete queuedUndo[key]
            commitUndo(queuedUndo)
            if (!isQueuePersisted()) {
              // 取り消しを送信待ちにしたが、端末に控えを残せなかった（F01）。表の上の警告にも残す
              const text = `水分 ＋${target.ml}ml の取り消し：${MSG_NOT_PERSISTED}`
              setSaveError(text)
              showRef.current(text)
              return
            }
            showRef.current(`水分 ＋${target.ml}ml の取り消し：${MSG_QUEUED}`)
            return
          }
          selfWriteRef.current = Date.now()
          commitFluids(fluidsRef.current.filter((f) => f.id !== target.id))
          const nextUndo = { ...undoRef.current }
          delete nextUndo[key]
          commitUndo(nextUndo)
          showRef.current(`水分 ＋${target.ml}ml の記録を取り消しました。`)
        } catch (e) {
          if (!aliveRef.current) return
          showRef.current(msgOf(e, ERR_FLUID_UNDO))
        }
      })
    },
    [commitFluids, commitUndo, enqueue],
  )

  /**
   * セルの入力を閉じる。
   * refocus=true（確定・取消）のときは、閉じたあとに元のセルのボタンへフォーカスを戻す。
   * 戻さないとフォーカスが body へ落ち、キーボード・スクリーンリーダーでは
   * 1セル入力するたびに先頭からタブし直すことになる（SheetCell の refocusRef と同じ作法）。
   */
  const closeEdit = useCallback((refocus = false) => {
    const cur = editRef.current
    if (refocus && cur) refocusRef.current = `${cur.key}|${cur.field}`
    setEdit(null)
    setEditInvalid(false)
    setEditText('')
    editTextRef.current = ''
  }, [])

  /** 水分の吹き出しを閉じる（同じくフォーカスをセルへ戻す） */
  const closeFluid = useCallback((refocus = false) => {
    const cur = fluidTargetRef.current
    if (refocus && cur) refocusRef.current = `f|${cur.key}`
    setFluidTarget(null)
  }, [])

  const onReload = useCallback(() => {
    closeEdit()
    setFluidTarget(null)
    void load()
    refreshDcArrivals()
  }, [closeEdit, load, refreshDcArrivals])

  /**
   * 相手の行が取り消されていた食事の控えを、新しい行として保存する（〔新しい行として保存〕。行ごとの順番待ちを通す）。
   * 同じ利用者・日・食事枠の新しい行を作る（先の値が無いもの＝基準は空で送る）
   */
  const saveMissingAsNew = useCallback(
    (t: SaveTarget) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      if (!missingRef.current[key]) return
      enqueue(key, async () => {
        const cur = editsRef.current[key] ?? {}
        // 控えにある全ての欄（メモを含む）の値を新しい行へ（基準 null）。送信待ちにしか無い欄も db.ts が基準 null にそろえる（F4）
        const vals = valuesForBoth(judgeFields(MEAL_FIELDS, { values: cur }), editValues(cur))
        const edits: Edits<MealField> = {}
        for (const f of Object.keys(vals) as MealField[]) {
          const e = cur[f]
          if (e) edits[f] = { ...e, base: null }
        }
        if (!hasEdits(edits)) return
        selfWriteRef.current = Date.now()
        try {
          const res = await saveMealEdits(t, edits, { rebase: true, asNew: true, fill: { recorded_by: actorRef.current } })
          if (!aliveRef.current) return
          delete missingRef.current[key]
          if (res === 'queued' && !isQueuePersisted()) {
            // 端末に控えを残せなかった（F01）。新しい行として送る入力（基準 null）を残し、「未保存」として出す
            unpersistedRef.current[key] = true
            writeEdits(key, edits)
            setPhase(key, 'error')
            setSaveError(MSG_NOT_PERSISTED)
            return
          }
          if (res === 'queued') {
            queuedRef.current[key] = { ...(queuedRef.current[key] ?? {}), ...(editValues(edits) as MealPatch) }
            writeEdits(key, {})
            setPhase(key, 'queued')
            setSaveError(MSG_QUEUED)
            return
          }
          selfWriteRef.current = Date.now()
          if (res.row) commitMeals({ ...mealsRef.current, [key]: res.row })
          if (res.conflicts.length > 0) {
            setPhase(key, 'conflict')
            setSaveError(ERR_CONFLICT_STILL)
            return
          }
          writeEdits(key, {})
          setPhase(key, 'saved')
          clearSaveErrorIfSettled()
        } catch (e) {
          if (!aliveRef.current) return
          setSaveError(msgOf(e, ERR_SAVE))
        }
      })
    },
    [clearSaveErrorIfSettled, commitMeals, enqueue, setPhase, writeEdits],
  )

  /** 相手の行が取り消されていた食事の控えを取り下げる（〔取り下げる〕。送信待ちからも外す） */
  const dropMissing = useCallback(
    (t: SaveTarget) => {
      const key = mealKey(t.residentId, t.day, t.slot)
      enqueue(key, async () => {
        // 画面が見せていた版だけ外す（第3段 #9。見た後に他のタブが入れた値は外さない）
        await discardPendingRow('meals', t, undefined, seenVers(pendingRow('meals', t), editValues(editsRef.current[key] ?? {})))
        if (!aliveRef.current) return
        delete missingRef.current[key]
        writeEdits(key, {})
        setPhase(key, 'idle')
        clearSaveErrorIfSettled()
      })
    },
    [clearSaveErrorIfSettled, enqueue, setPhase, writeEdits],
  )

  // ── 食い違いをくらべて選ぶ ──

  /** 競合中の1食を「くらべて選ぶ」画面で開く（開いた時点の入力で固定する） */
  const openCompare = useCallback(
    (key: string, residentId: number, day: string, slot: MealSlot, name: string) => {
      if (phasesRef.current[key] !== 'conflict') return
      closeEdit()
      setFluidTarget(null)
      const edits = editsRef.current[key] ?? {}
      setCompare({
        key,
        target: { table: 'meals', residentId, day, slot },
        name,
        // 見ていた値＝欄ごとの基準（入力を始めた時の値）／あなたの入力＝実際に入れた欄の値
        base: { ...editBases(edits, mealCells(mealsRef.current[key])) },
        mine: { ...editValues(edits) },
      })
    },
    [closeEdit],
  )

  /**
   * くらべて選ぶの送信（〔先の値を残す〕〔自分の値で直す〕〔両方残す〕）。通常の保存と同じ順番待ちに通し、送る前と後に
   * 自分の書込の印を付け、送信中は背景の取り直しを先送りする（選び直した後の行を古い値で描き直さない＝指摘 L2）
   */
  const runResolverJob = useCallback(
    (key: string, job: () => Promise<void>) =>
      new Promise<void>((resolve) => {
        resolverBusyRef.current += 1
        enqueue(key, async () => {
          selfWriteRef.current = Date.now()
          try {
            // 送信待ちで止まっている値の取り下げ・送り直しは ConflictResolver が db.ts へ頼む
            await job()
          } finally {
            selfWriteRef.current = Date.now()
            resolverBusyRef.current -= 1
            resolve()
          }
        })
      }),
    [enqueue],
  )

  /** 選んだ結果でそのセルを最新に描き直し、競合の表示を消す */
  const onResolved = useCallback(
    (r: ConflictResolution) => {
      const cur = compare
      setCompare(null)
      if (!cur) return
      const key = cur.key
      // 〔くらべて選ぶ〕が消えるので、フォーカスをその食事のセルへ移す（body へ落とさない）。
      // 〔最新を読み込む〕の経路も同じ（再審 指摘8）。ダイアログが閉じた後に動かすため、2フレーム待つ
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() =>
          window.requestAnimationFrame(() => cellBtnRef.current.get(`${key}|main_amount`)?.focus()),
        )
      }
      if (r.choice === 'reload') {
        // 食い違いが無かった／先の記録が見つからない: 最新を読み込む（競合のセルは load が裁く）
        onReload()
        return
      }
      const latest = r.latest as Meal | null
      const nextMeals = { ...mealsRef.current }
      if (latest) nextMeals[key] = latest
      commitMeals(nextMeals)
      // 送信待ちで止まっていた値の取り下げ・送り直しは ConflictResolver が済ませている
      delete missingRef.current[key]
      delete staleRef.current[key]
      if (r.choice === 'mine' && r.queued && latest) {
        // 自分の値で直す更新を送信待ちにした。送信が済むまで、その値を表示に重ねて残す（指摘 M1）
        queuedRef.current[key] = { main_amount: latest.main_amount, side_amount: latest.side_amount, status: latest.status }
      } else {
        delete queuedRef.current[key]
      }
      // 3択のどれかを選んだ＝この食事の編集は解決した（くらべて選ぶで送った・取り下げた）
      writeEdits(key, {})
      if (r.queued && (r.choice === 'mine' || r.choice === 'both') && !isQueuePersisted()) {
        // 選んだ内容を送信待ちにしたが、端末に控えを残せなかった（F01）。送信待ちとして案内せず、離れる時の確認に数える
        unpersistedRef.current[key] = true
        setPhase(key, 'error')
        setSaveError(MSG_NOT_PERSISTED)
        return
      }
      if (r.choice === 'mine' && r.queued) {
        // 自分の値で直す更新を送信待ちにした
        setPhase(key, 'queued')
        setSaveError(MSG_QUEUED)
        return
      }
      const nextPending = { ...pendingRef.current }
      delete nextPending[key]
      commitPending(nextPending)
      if (r.queued) {
        // 両方残す（メモへの書き足し）を送信待ちにした
        setPhase(key, 'queued')
        setSaveError(MSG_QUEUED)
        return
      }
      setPhase(key, r.choice === 'theirs' ? 'idle' : 'saved')
      clearSaveErrorIfSettled()
    },
    [clearSaveErrorIfSettled, commitMeals, commitPending, compare, onReload, setPhase],
  )

  // アプリ内の画面移動・再読み込み・タブを閉じる時に確認を出すための登録（App・beforeunload が参照する）
  useEffect(
    () =>
      // 構造規約 R-G: 編集が1欄でも残る食事（送信待ちの後・保存中に入れた値を含む）と競合中の食事を数える
      registerUnsaved(
        () =>
          Object.values(editsRef.current).some((e) => hasEdits(e)) ||
          Object.values(phasesRef.current).some((p) => p === 'conflict') ||
          // 端末に控えを残せなかった送信待ち（F01）は、画面を離れると消える
          Object.keys(unpersistedRef.current).length > 0,
      ),
    [],
  )

  /** 競合中の食事（くらべて選ぶボタンを並べる）。表示中の利用者の分だけ */
  const conflictList = useMemo(() => {
    const out: {
      key: string
      residentId: number
      day: string
      slot: MealSlot
      name: string
      phase: 'conflict' | 'error'
      /** 止まっている間もサーバーの最新値を「先の値」として見せる（再審 指摘2） */
      text: string
      /** 相手の行が取り消されていた（〔新しい行として保存〕〔取り下げる〕を出す） */
      missing: boolean
    }[] = []
    for (const [key, p] of Object.entries(phases)) {
      if (p !== 'conflict' && p !== 'error') continue
      if (p === 'error' && !hasEdits(editsRef.current[key])) continue
      const [ridRaw, day, slotRaw] = key.split('|')
      const rid = Number(ridRaw)
      const slot = slotRaw as MealSlot
      if (!Number.isFinite(rid) || !day || !SLOTS.includes(slot)) continue
      const r = residents.find((x) => x.id === rid)
      if (!r) continue
      // 先の値が古いかもしれない間（保存が競合したのに最新を取り直せなかった）は値を出さない（指摘 U1）
      const missing = missingRef.current[key] === true
      const text = missing
        ? describeMealEdits(editsRef.current[key])
        : staleRef.current[key] === true
          ? ''
          : mealHeldText(editValues(editsRef.current[key] ?? {}), mealCells(meals[key]))
      out.push({ key, residentId: rid, day, slot, name: r.name, phase: p, text, missing })
    }
    return out
  }, [meals, pending, phases, residents])

  // ── 表示条件の操作 ──

  const onChangeDays = useCallback(
    (v: string) => {
      const n = Number(v)
      if (!(SHEET_DAYS as readonly number[]).includes(n)) return
      closeEdit()
      setFluidTarget(null)
      setDays(n as SheetDays)
      writeLs(LS.sheetDays, String(n))
    },
    [closeEdit],
  )

  const onChangeFloor = useCallback(
    (v: string) => {
      closeEdit()
      setFluidTarget(null)
      setFloor(v)
      writeLs(LS.sheetFloor, v)
    },
    [closeEdit],
  )

  // 開いたまま日付をまたいだら、入力・保存が残っていない時だけ今日へ進める（2026-12-23）
  const autoDay = useAutoDay(
    endIso,
    setEndIso,
    () =>
      editTargetRef.current === null &&
      compare === null &&
      fluidTarget === null &&
      Object.keys(pending).length === 0 &&
      Object.keys(unpersistedRef.current).length === 0 &&
      !Object.values(editsRef.current).some((e) => hasEdits(e)) &&
      !Object.values(phasesRef.current).some((p) => p !== 'idle' && p !== 'saved'),
  )

  const shiftPeriod = useCallback(
    (dir: -1 | 1) => {
      closeEdit()
      setFluidTarget(null)
      setEndIso((cur) => {
        const next = addDays(cur, dir * days)
        // 未来へは行かせない（当日より先の記録は作らない）
        return next > today ? today : next
      })
    },
    [closeEdit, days, today],
  )

  // ── 表示用の組み立て ──

  /**
   * 一覧に実在する階だけを選択肢にする（居室未設定の利用者も必ずどこかに出る）。
   * 並びとラベルは契約 §6 とバイタル一覧に合わせる（階の昇順 → 居室未設定 → 全）。
   * タブを行き来しても同じボタンが同じ位置にあるようにするため、ここだけ独自の並びにしない。
   */
  const floorOptions = useMemo(() => {
    const set = new Set<string>()
    for (const r of residents) set.add(floorOf(r.room))
    const opts = Array.from(set)
      .filter((v) => v !== FLOOR_OTHER)
      .sort()
      .map((f) => ({ value: f, label: `${f}階` }))
    if (set.has(FLOOR_OTHER)) opts.push({ value: FLOOR_OTHER, label: '居室未設定' })
    opts.push({ value: FLOOR_ALL, label: '全' })
    return opts
  }, [residents])

  // 保存されていた選択が一覧に無ければ「全て」へ倒す（壊れた値で空表示にしない）
  useEffect(() => {
    if (residents.length === 0) return
    if (floorOptions.some((o) => o.value === floor)) return
    setFloor(FLOOR_ALL)
  }, [floorOptions, floor, residents.length])

  /** 表示対象（選択中の階・居室昇順） */
  const visible = useMemo(() => {
    return residents
      .filter((r) => floor === FLOOR_ALL || floorOf(r.room) === floor)
      .slice()
      .sort((a, b) => {
        const na = roomNum(a.room)
        const nb = roomNum(b.room)
        if (na != null && nb != null && na !== nb) return na - nb
        if (na == null && nb != null) return 1
        if (na != null && nb == null) return -1
        return a.id - b.id
      })
  }, [residents, floor])

  /**
   * 階が変わる最初の行の id（2026-08-29 指示「1階・2階を太枠で区別」）。
   * 「全」表示でも階の塊が目で分かるようにする。先頭行は表の上端の罫線があるので含めない。
   * 居室が未設定の方も1つの塊として扱う（floorOf が FLOOR_OTHER を返す）。
   */
  const floorStartIds = useMemo(() => {
    const ids = new Set<number>()
    let prev: string | null = null
    for (const r of visible) {
      const f = floorOf(r.room)
      if (prev !== null && f !== prev) ids.add(r.id)
      prev = f
    }
    return ids
  }, [visible])

  /** 1名1日ごとの水分（合計・内訳）。内訳は時刻昇順で並べる */
  const fluidMap = useMemo(() => {
    const map = new Map<string, { ml: number; rows: FluidIntake[] }>()
    for (const f of fluids) {
      const key = fluidKey(f.resident_id, f.taken_on)
      const cur = map.get(key) ?? { ml: 0, rows: [] }
      cur.ml += Number.isFinite(f.amount_ml) ? f.amount_ml : 0
      cur.rows.push(f)
      map.set(key, cur)
    }
    for (const v of map.values()) {
      // 夜勤明けに前日の列へ書いた水分（「翌」）は、その日の夜の記録の後ろ（F34）
      v.rows.sort(
        (a, b) =>
          (timeSortKey(a.taken_at, fluidIsNextMorning(a)) ?? '').localeCompare(
            timeSortKey(b.taken_at, fluidIsNextMorning(b)) ?? '',
          ) || a.id - b.id,
      )
    }
    return map
  }, [fluids])

  /**
   * 摂取低下（A2）の連続日数（利用者ID → 日 → 結果）。表に出している値（サーバー値＋未保存の控え）と、表示より前の食事で数える。
   * 食事・控え・期間が変わった時だけ作り直す（セルごとには計算しない）
   */
  const lowStreaks = useMemo(() => {
    const shown: Meal[] = []
    const keys = new Set([...Object.keys(meals), ...Object.keys(pending)])
    for (const k of keys) {
      const [ridRaw, day, slot] = k.split('|')
      const rid = Number(ridRaw)
      if (!Number.isFinite(rid) || !day || !SLOTS.includes(slot as MealSlot)) continue
      if (day < fromIso || day > toIso) continue
      shown.push(effectiveMeal(meals[k] ?? null, pending[k] ?? {}, rid, day, slot as MealSlot))
    }
    return mealLowStreaks([...priorMeals, ...shown])
    // thresholdsVer: 基準値の上書き（app_settings）を読み終えたら数え直す（mealLowStreaks は「いまの基準値」を読む）
  }, [meals, pending, priorMeals, fromIso, toIso, thresholdsVer])

  // ── セル操作 ──

  const openAmount = useCallback(
    (t: SaveTarget, field: AmountField, value: number | null) => {
      if (!canInput) return
      setFluidTarget(null)
      setEditInvalid(false)
      setEditText(value == null ? '' : String(value))
      editTextRef.current = value == null ? '' : String(value)
      // 吹き出しを開いた時に画面に出ている値を、この食事の基準として控える（構造規約 R-E）
      const key = mealKey(t.residentId, t.day, t.slot)
      editStartRef.current = {
        key,
        cells: mealCells(
          effectiveMeal(mealsRef.current[key] ?? null, pendingRef.current[key] ?? {}, t.residentId, t.day, t.slot),
        ),
      }
      setEdit({
        key: mealKey(t.residentId, t.day, t.slot),
        residentId: t.residentId,
        day: t.day,
        slot: t.slot,
        field,
      })
    },
    [canInput],
  )

  /** 入力中の数値を確定する。解釈できない値はセルを開いたまま案内する（入力を捨てない） */
  const commitAmountNow = useCallback((): boolean => {
    if (!edit) return true
    const parsed = parseAmount(editTextRef.current)
    if (parsed === 'invalid') {
      setEditInvalid(true)
      showRef.current(ERR_AMOUNT)
      return false
    }
    // 変わったかどうか・基準は saveMeal が決める（構造規約 R-E・R-B。基準は吹き出しを開いた時の値）。
    // 変わっていない時も、未保存・保存失敗の食事なら控えを送り直す（saveMeal の中で判定）
    saveMeal(
      { residentId: edit.residentId, day: edit.day, slot: edit.slot },
      { [edit.field]: parsed } as MealPatch,
      false,
      editStartRef.current?.key === edit.key ? editStartRef.current.cells : undefined,
    )
    return true
  }, [edit, saveMeal])
  /**
   * 行の部品（MealsRow）へ渡す確定は参照を変えない（2026-11-01）。commitAmountNow は開く・閉じるたびに作り直され、
   * そのまま渡すと commitAndClose・onEditKeyDown・onEditBlur も作り直されて全行の memo が外れる＝表全体を描き直す。
   * 中身は直前に描いた時の commitAmountNow（描いた直後・操作より前の useLayoutEffect で入れ替える＝古い edit を読まない）
   */
  const commitAmountRef = useRef(commitAmountNow)
  useLayoutEffect(() => {
    commitAmountRef.current = commitAmountNow
  }, [commitAmountNow])
  const commitAmount = useCallback((): boolean => commitAmountRef.current(), [])

  /** 確定してから閉じる（枠外タップ・フォーカス移動の共通処理） */
  const commitAndClose = useCallback(
    (refocus = false) => {
      if (commitAmount()) closeEdit(refocus)
    },
    [closeEdit, commitAmount],
  )

  const onEditKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        // 確定はセルへフォーカスを戻す（続けて隣のセルへタブで移れるようにする）
        commitAndClose(true)
        return
      }
      if (e.key === 'Escape') {
        // Esc は取り消し。吹き出し側の Esc 処理（＝確定して閉じる）へ流さない
        e.preventDefault()
        e.stopPropagation()
        closeEdit(true)
      }
    },
    [closeEdit, commitAndClose],
  )

  /** フォーカスが吹き出しの中へ移った時は、値だけ確定して吹き出しは開いたままにする */
  const onEditBlur = useCallback(
    (e: ReactFocusEvent<HTMLInputElement>) => {
      const to = e.relatedTarget
      if (to instanceof HTMLElement && to.closest('[data-cell-popover]')) {
        commitAmount()
        return
      }
      commitAndClose()
    },
    [commitAmount, commitAndClose],
  )

  const openFluid = useCallback(
    (residentId: number, day: string) => {
      closeEdit()
      setFluidTarget({ key: fluidKey(residentId, day), residentId, day })
    },
    [closeEdit],
  )

  // 入力欄が開いたらフォーカスを移す（タップした位置でそのまま打てるようにする）。
  // 閉じた時は、確定・取消のときだけ元のセルのボタンへ戻す（Tab で抜けた時は戻さない）
  useEffect(() => {
    if (edit) {
      editInputRef.current?.focus()
      return
    }
    const back = refocusRef.current
    if (back === null) return
    refocusRef.current = null
    cellBtnRef.current.get(back)?.focus()
  }, [edit, fluidTarget])

  const showLoading = loading && residents.length === 0
  const showEmpty = !loading && residents.length === 0

  // ── 描画 ──

  /** 期間の表示（畳んだ形が1行に収まらない時は短くする） */
  const periodLabel = `${fmtDayLabel(fromIso)} 〜 ${fmtDayLabel(toIso)}`
  const md = (iso: string): string => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`
  // 1行に収まらない時は、期間の終わりの日だけ（「〜9/29」）にする（期間の始まりは表の見出しに出ている）
  const periodLabelShort = fromIso === toIso ? md(toIso) : `〜${md(toIso)}`
  // 表題行に置く時の期間（曜日を外した「10/22〜11/1」。表題行の幅に1行で並べるため）
  const periodLabelMid = fromIso === toIso ? md(toIso) : `${md(fromIso)}〜${md(toIso)}`
  /** 期間送り（‹ 期間 ›）。開いた形と畳んだ形で同じもの */
  const periodNav = (label: string, compact = false) => (
    <>
      {/* 読み込み中の連打は、空欄のまま期間だけ進む＝取り違えのもとになるので止める */}
      <button
        type="button"
        aria-label={`前の${days}日分を表示`}
        disabled={loading}
        onClick={() => shiftPeriod(-1)}
        className={`min-h-tap min-w-tap rounded border border-border-strong text-base text-ink disabled:opacity-60 ${compact ? 'px-0' : ''}`}
      >
        <span aria-hidden="true">‹</span>
      </button>
      <span className="tabular text-base text-ink">{label}</span>
      <button
        type="button"
        aria-label={`次の${days}日分を表示`}
        disabled={toIso >= today || loading}
        onClick={() => shiftPeriod(1)}
        className={`min-h-tap min-w-tap rounded border border-border-strong text-base text-ink disabled:opacity-60 ${compact ? 'px-0' : ''}`}
      >
        <span aria-hidden="true">›</span>
      </button>
    </>
  )

  return (
    // 外側の余白は詰める（2026-08-29 指示）。表に回る高さを増やすため p-4 → px-3 py-2
    <div className="flex flex-col gap-2 px-3 py-2">
      {/* 表題行の操作（2026-11-01 本人裁定・案C「上部を1段に」）。「食事一覧」の見出しの右に
          〔フロア ▾〕〔日数 ▾〕〔‹ 期間 ›〕〔文字 100% ▾〕〔最新〕と記録者を1行に並べる（日報の表題行と同じ作り）。
          フロアと日数は選択欄（幅を取らないため。値・保存は下の操作バーと同じ）。畳む器と開閉の保存（LS.mealsBarOpen）は従来と同じで、
          表題行の残りの幅に1行で収まらない時は器が中で折り返し、開閉のボタンを出す。表題行は紙に出ない（print:hidden）ので、
          紙には従来の操作バー（下の SectionCard）を今のまま出す */}
      {headerSlot && headerSlotId !== undefined ? (
        <HeaderSlotPortal id={headerSlotId} onMissing={onSlotMissing}>
          <CollapsibleBar
            storageKey={LS.mealsBarOpen}
            openLabel="フロア・日数・倍率の操作を開く"
            closeLabel="フロア・日数・倍率の操作を畳む"
            collapsed={(compact) => periodNav(compact ? periodLabelShort : periodLabelMid, compact)}
            persistent={<RecorderBar actorId={actorId ?? null} />}
            // 表題行に並べて置ける幅が 480px より狭い時は畳んで始める（日報の表題行と同じ境目）
            narrowWidth={HEADER_BAR_NARROW_PX}
            full={(extra) => (
              <div className="sheet-bar-fit flex flex-wrap items-center gap-gap">
                <PrefSelect options={floorOptions} value={floor} onChange={onChangeFloor} ariaLabel="フロアを選ぶ" />
                <PrefSelect
                  options={DAYS_OPTIONS}
                  value={String(days)}
                  onChange={onChangeDays}
                  ariaLabel="横に並べる日数を選ぶ"
                />
                {periodNav(periodLabelMid)}
                <ZoomSelect />
                <button
                  type="button"
                  onClick={onReload}
                  className="min-h-tap shrink-0 rounded border border-border-strong px-3 text-base text-ink"
                >
                  最新
                </button>
                {extra === null ? null : <div className="ml-auto min-w-0">{extra}</div>}
              </div>
            )}
          />
        </HeaderSlotPortal>
      ) : null}
      {/* 表題行に操作がある時の読み込み中の一言（画面だけ。紙用の操作バーの中の同じ一言と読み上げは画面では隠れるので、
          読み上げの知らせもここに置く＝常に置いて中身だけ変える） */}
      {headerSlot ? (
        <p role="status" aria-live="polite" className="sr-only print:hidden">
          {loading ? '読み込み中です' : ''}
        </p>
      ) : null}
      {headerSlot && loading ? (
        <p className="text-base text-ink2 print:hidden">
          ↻ 読み込み中です。表示がそろうまでお待ちください（この間は入力できません）
        </p>
      ) : null}
      {/* 表題行に操作がある時は、画面では隠して紙にだけ出す（紙は今のまま） */}
      <SectionCard className={headerSlot ? 'hidden print:block' : ''}>
        {/* 操作は全部1行に畳む（2026-08-29 指示）。上に積む高さが減ったぶん、
            表の高さ上限（.sheet-frame-fit）が自動で広がり、縦スクロールが減る。
            ボタンの高さ 44px は変えない＝手袋・片手でも押せる大きさは保つ。
            見出し（フロア／日数）は画面が狭い時だけ隠す（sm 未満）＝ボタンの文字で用は足りる */}
        {/* 狭い画面・1行に収まらない時は畳める（2026-09-29 本人指示「バイタル・食事一覧も畳む作りに」）。畳んだ形に残すのは
            いちばん使う期間送り（‹ 期間 ›）だけ。読み込み中・保存できない・食い違いの表示はこの操作の外にある（畳んでも隠れない） */}
        <CollapsibleBar
          storageKey={LS.mealsBarOpen}
          openLabel="フロア・日数・倍率の操作を開く"
          closeLabel="フロア・日数・倍率の操作を畳む"
          collapsed={(compact) => periodNav(compact ? periodLabelShort : periodLabel, compact)}
          // いまの記録者（新しい行の記入者・変更の記録に付く）を常に出し、その場で切り替えられるようにする（F38。
          // 畳んでも隠さない）。記録者の表示は印刷に出さない（部品が print:hidden＝紙は今のまま）
          persistent={<RecorderBar actorId={actorId ?? null} />}
          full={(extra) => (
            <div className="sheet-pickbar">
              <div className="sheet-pickbar-group">
                <SegmentPicker
                  options={floorOptions}
                  value={floor}
                  onChange={onChangeFloor}
                  ariaLabel="フロアを選ぶ"
                />
              </div>

              <div className="sheet-pickbar-group">
                <SegmentPicker
                  options={DAYS_OPTIONS}
                  value={String(days)}
                  onChange={onChangeDays}
                  ariaLabel="横に並べる日数を選ぶ"
                />
              </div>

              <div className="sheet-pickbar-group">{periodNav(periodLabel)}</div>

              <ZoomBar compact />

              <button
                type="button"
                onClick={onReload}
                className="min-h-tap shrink-0 rounded border border-border-strong px-3 text-base text-ink"
              >
                最新
              </button>
              {extra}
            </div>
          )}
        />

        {/* 読み込み中だけ出す（表は残したまま知らせる）。
            期間を送ると取得が終わるまで全セルが空欄になるので、
            「記録なし」と読み違えないよう理由と状態を出す（この間は入力できない）。
            ★読み込んでいない時は要素ごと出さない＝空の行で表の高さを削らない */}
        <p role="status" aria-live="polite" className="sr-only">
          {loading ? '読み込み中です' : ''}
        </p>
        {loading ? (
          <p className="mt-2 text-base text-ink2">
            ↻ 読み込み中です。表示がそろうまでお待ちください（この間は入力できません）
          </p>
        ) : null}
      </SectionCard>

      <AutoDayNotice
        state={autoDay}
        shown={endIso}
        onOpenToday={() => {
          closeEdit()
          setFluidTarget(null)
          setEndIso(todayIso())
        }}
      />

      {flagError ? <ErrorBlock message={flagError} onRetry={forbidden ? undefined : () => void loadFlag()} /> : null}

      {!flagError && !flagChecked ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-border bg-surface p-4"
        >
          <p className="text-base text-ink2">
            アプリで入力してよい期間かを確認しています…（確認できるまで入力はできません）
          </p>
        </div>
      ) : null}

      {!flagError && flagChecked && !inputEnabled ? (
        <div role="status" className="rounded-lg border border-info bg-info-bg p-4">
          <p className="text-base text-ink">
            <span aria-hidden="true">ⓘ </span>
            {BLOCKED_TEXT}
          </p>
        </div>
      ) : !flagError && flagChecked && cellsMissing ? (
        <div role="status" className="rounded-lg border border-info bg-info-bg p-4">
          <p className="text-base text-ink">
            <span aria-hidden="true">ⓘ </span>
            {CELLS_PENDING_REASON}
          </p>
        </div>
      ) : null}


      {saveError ? (
        // 端末に控えを残せなかった送信待ち（F01）は、閉じると消えるので危険の色で出す（枠そのものは今までと同じ）
        <div
          role="alert"
          className={
            isNotPersistedText(saveError)
              ? 'rounded-lg border border-danger bg-danger-bg p-4'
              : 'rounded-lg border border-warn bg-warn-bg p-4'
          }
        >
          <p className="text-base text-ink">
            <span aria-hidden="true">▲ </span>
            {saveError}
          </p>
          <button
            type="button"
            onClick={onReload}
            className="mt-2 min-h-tap rounded border border-primary px-4 text-base font-bold text-primary"
          >
            最新を読み込む
          </button>
          {/* 食い違っている食事ごとに、並べて選ぶ入口を出す（既存の「最新を読み込む」はそのまま残す） */}
          {conflictList.length > 0 ? (
            <ul className="mt-2 flex flex-col gap-gap">
              {conflictList.map((c) => (
                <li key={c.key}>
                  <p className="text-base text-ink">
                    {c.name} {fmtDayLabel(c.day)} {MEAL_SLOT_LABEL[c.slot]}：
                    {c.missing
                      ? missingRowText(c.text)
                      : `${c.phase === 'conflict' ? '食い違っています' : 'まだ保存していません'}${c.text !== '' ? `（${c.text}）` : ''}`}
                  </p>
                  {c.missing ? (
                    // 相手の行が取り消されていた: 新しい行として保存するか、取り下げる（日報の「行が無い控え」と同じ）
                    <div className="mt-1 flex flex-wrap gap-gap">
                      <button
                        type="button"
                        disabled={!canInput}
                        onClick={() => saveMissingAsNew({ residentId: c.residentId, day: c.day, slot: c.slot })}
                        aria-label={`${c.name} ${fmtDayLabel(c.day)} ${MEAL_SLOT_LABEL[c.slot]}のまだ保存していない入力を新しい行として保存する`}
                        className="min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
                      >
                        新しい行として保存
                      </button>
                      <button
                        type="button"
                        onClick={() => dropMissing({ residentId: c.residentId, day: c.day, slot: c.slot })}
                        aria-label={`${c.name} ${fmtDayLabel(c.day)} ${MEAL_SLOT_LABEL[c.slot]}のまだ保存していない入力を取り下げる`}
                        className="min-h-tap rounded border border-border-strong bg-surface px-4 text-base text-ink"
                      >
                        取り下げる
                      </button>
                    </div>
                  ) : c.phase === 'conflict' ? (
                    <button
                      type="button"
                      onClick={() => openCompare(c.key, c.residentId, c.day, c.slot, c.name)}
                      aria-label={`${c.name} ${fmtDayLabel(c.day)} ${MEAL_SLOT_LABEL[c.slot]}の食い違いをくらべて選ぶ`}
                      className="mt-1 min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary"
                    >
                      くらべて選ぶ（{c.name} {fmtDayLabel(c.day)} {MEAL_SLOT_LABEL[c.slot]}）
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!canInput}
                      onClick={() => enqueueSave({ residentId: c.residentId, day: c.day, slot: c.slot })}
                      aria-label={`${c.name} ${fmtDayLabel(c.day)} ${MEAL_SLOT_LABEL[c.slot]}のまだ保存していない入力を保存し直す`}
                      className="mt-1 min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
                    >
                      保存し直す（{c.name} {fmtDayLabel(c.day)} {MEAL_SLOT_LABEL[c.slot]}）
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {error && residents.length > 0 ? <ErrorBlock message={error} onRetry={onReload} /> : null}

      {/* 他の端末が入力中の欄の要約（誰が・どこを）。無い時も1行の高さを取る＝出ても表を押し下げない */}
      <PresenceSummary
        text={presence.summary((p) => {
          if (p.cell.table !== 'meals' || !dayList.includes(p.day) || !p.cell.slot) return null
          const r = visible.find((x) => x.id === p.residentId)
          if (!r) return null
          const when = p.day === today ? '' : ` ${fmtDayLabel(p.day)}`
          return `${r.name}${when} ${MEAL_SLOT_LABEL[p.cell.slot]} ${MEAL_FIELD_WORD[p.cell.field] ?? ''}`.trim()
        })}
      />

      {showLoading ? (
        <LoadingBlock label="食事・水分の記録を読み込んでいます…" />
      ) : error && residents.length === 0 ? (
        <ErrorBlock message={error} onRetry={onReload} />
      ) : showEmpty ? (
        <EmptyBlock message="利用者の一覧がまだありません。設定タブでマスタ同期を実行してください。" />
      ) : visible.length === 0 ? (
        <EmptyBlock message="このフロアに対象の利用者がいません。上のボタンでフロアを切り替えてください。" />
      ) : (
        <SheetFrame
          // 枠の高さ上限は sheet.css の .sheet-frame-fit（画面の高さ − 上に積まれた UI）。
          // 100vh のままだと枠が画面より下へはみ出し、ページを送ると上固定の見出しごと
          // 画面外へ出てしまう（見出しは「枠の上端」に貼り付くため）
          // msheet-legible: 画面だけ文字 16px・行 26px・列幅を差し替える（sheet.css の末尾・2026-11-01 本人裁定・案C。紙は不変）
          className="sheet-frame-fit msheet-legible"
        >
          {/* sheet-table: 列幅を値で動かさない（table-layout: fixed）＋
              sticky セルの罫線が消えない（border-collapse: separate）＋
              当たり判定は ::before で下方向へ広げる（--sheet-hit-pad）。行が詰まって 44px に届かない場合は倍率 200% で行高 44px にできる。
              左端・上端の罫線は各セルが持たない（右・下だけ）ため table 側で引く。
              左固定列（居室・入居者）の位置は各セルの inline style（left）で与える */}
          <table
            className="tabular sheet-table border-l border-t border-border text-ink"
            style={{ fontSize: SHEET_FONT, borderSpacing: 0 }}
          >
            <caption className="sr-only">
              {`${fmtDayLabel(fromIso)} から ${fmtDayLabel(toIso)} までの食事量と水分の一覧。新しい日が左です。主食・副食は 0〜${AMOUNT_MAX} の11段階、水分は1日の合計（ml）です。`}
            </caption>
            {/* 列幅の正本。table-layout: fixed ではここ（と1行目）だけが幅を決めるので、
                値が長くなっても列が動かない＝スプシと同じ見え方になる。
                1日 = 主・副 × 朝昼夕（6列）＋ 水分（1列） */}
            <colgroup>
              <col style={{ width: W_ROOM }} />
              <col style={{ width: W_NAME }} />
              {dayList.map((d) => (
                <Fragment key={d}>
                  {SLOTS.map((s) => (
                    <Fragment key={s}>
                      <col style={{ width: W_MEAL }} />
                      <col style={{ width: W_MEAL }} />
                    </Fragment>
                  ))}
                  <col style={{ width: W_FLUID }} />
                </Fragment>
              ))}
            </colgroup>
            {/* 見出しの3段は thead ごと上に固定する（2026-10-18 iPhone のカクつき対策）。セル1つずつを sticky にすると
                11日で約120個の固定の層ができ、iPhone の Safari が指で動かすたびに重ねて描き直していた（層の数は約半分になる）。
                左上の2つ（居室・入居者）だけは横にも固定するので、セル自身も sticky（left）のまま */}
            <thead className="sticky top-0 z-20">
              <tr style={{ height: HEAD_H }}>
                <th
                  scope="col"
                  rowSpan={3}
                  style={{ width: W_ROOM, minWidth: W_ROOM, left: 0 }}
                  className={`${CELL_BASE} sticky z-30 bg-surface2 font-bold text-ink2`}
                >
                  居室
                </th>
                <th
                  scope="col"
                  rowSpan={3}
                  style={{ width: W_NAME, minWidth: W_NAME, left: W_ROOM }}
                  className={`${CELL_BASE} sheet-fix-end sticky z-30 bg-surface2 text-left font-bold text-ink2`}
                >
                  入居者
                </th>
                {dayList.map((d) => {
                  // 土日は日付見出しセルだけ色を変える（.sheet-sat / .sheet-sun は
                  // 背景と文字色を両方持つので、平日用の bg-surface2 / text-ink とは排他で当てる）。
                  // sticky セルなので背景は透けない色であること（.sheet-* 側は不透明）
                  const tone = weekdayToneClass(d)
                  return (
                    <th
                      key={d}
                      scope="colgroup"
                      colSpan={COLS_PER_DAY}
                      className={`${CELL_BASE} ${DAY_END} font-bold ${tone === '' ? 'bg-surface2 text-ink' : tone}`}
                    >
                      {fmtDayLabel(d)}
                      {d === today ? <span className="sr-only">（本日）</span> : null}
                    </th>
                  )
                })}
              </tr>
              <tr style={{ height: HEAD_H }}>
                {dayList.map((d) => (
                  <Fragment key={d}>
                    {SLOTS.map((s) => (
                      <th
                        key={s}
                        scope="col"
                        colSpan={2}
                        style={{ width: W_MEAL2, minWidth: W_MEAL2 }}
                        className={`${CELL_BASE} bg-surface2 font-bold ${SLOT_TEXT[s]}`}
                      >
                        <span aria-hidden="true">{MEAL_SLOT_LABEL[s]}</span>
                        <span className="sr-only">
                          {fmtDayLabel(d)} {MEAL_SLOT_LABEL[s]}
                        </span>
                      </th>
                    ))}
                    <th
                      scope="col"
                      rowSpan={2}
                      style={{ width: W_FLUID, minWidth: W_FLUID }}
                      className={`${CELL_BASE} ${DAY_END} bg-surface2 font-bold text-ink`}
                    >
                      <span aria-hidden="true">水分</span>
                      <span className="sr-only">{fmtDayLabel(d)} 水分の1日合計（ml）</span>
                    </th>
                  </Fragment>
                ))}
              </tr>
              <tr style={{ height: HEAD_H }}>
                {dayList.map((d) => (
                  <Fragment key={d}>
                    {SLOTS.map((s) => (
                      <Fragment key={s}>
                        <th
                          scope="col"
                          style={{ width: W_MEAL, minWidth: W_MEAL }}
                          className={`${CELL_BASE} bg-surface2 font-normal text-ink2`}
                        >
                          <span aria-hidden="true">主</span>
                          <span className="sr-only">
                            {fmtDayLabel(d)} {MEAL_SLOT_LABEL[s]} 主食
                          </span>
                        </th>
                        <th
                          scope="col"
                          style={{ width: W_MEAL, minWidth: W_MEAL }}
                          // 日の切れ目の太線は、2・3段目をまたぐ「水分」の見出しが持つ（2026-10-09：ここ〔夕の副食〕に付けると夕と水分の間に線が出ていた）
                          className={`${CELL_BASE} bg-surface2 font-normal text-ink2`}
                        >
                          <span aria-hidden="true">副</span>
                          <span className="sr-only">
                            {fmtDayLabel(d)} {MEAL_SLOT_LABEL[s]} 副食
                          </span>
                        </th>
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r, rowIndex) => (
                // 1名分の行は memo した部品（入力欄・水分の吹き出しの開閉で描き直すのは、開いた行と閉じた行だけ）。
                // 開閉の state（edit・editText・editInvalid・fluidTarget）はその行の分だけ渡し、他の行には null／空で渡す
                <MealsRow
                  key={r.id}
                  r={r}
                  rowIndex={rowIndex}
                  floorStartIds={floorStartIds}
                  dayList={dayList}
                  today={today}
                  fromIso={fromIso}
                  toIso={toIso}
                  lowReadFrom={lowReadFrom}
                  canInput={canInput}
                  meals={meals}
                  pending={pending}
                  phases={phases}
                  fluidMap={fluidMap}
                  queuedFluids={queuedFluids}
                  undoFluids={undoFluids}
                  lowStreaks={lowStreaks}
                  targets={targets}
                  dcArrivals={dcArrivals}
                  presence={presence}
                  edit={edit != null && edit.residentId === r.id ? edit : null}
                  editText={edit != null && edit.residentId === r.id ? editText : ''}
                  editInvalid={edit != null && edit.residentId === r.id ? editInvalid : false}
                  fluidTarget={fluidTarget != null && fluidTarget.residentId === r.id ? fluidTarget : null}
                  editInputRef={editInputRef}
                  editStartRef={editStartRef}
                  btnRefFor={btnRefFor}
                  onEditText={onEditText}
                  onEditKeyDown={onEditKeyDown}
                  onEditBlur={onEditBlur}
                  openAmount={openAmount}
                  commitAmount={commitAmount}
                  commitAndClose={commitAndClose}
                  saveMeal={saveMeal}
                  closeEdit={closeEdit}
                  openFluid={openFluid}
                  closeFluid={closeFluid}
                  addFluid={addFluid}
                  undoFluid={undoFluid}
                />
              ))}
            </tbody>
          </table>
        </SheetFrame>
      )}

      {/* 凡例（色だけで意味を伝えないための文字説明）。画面では〔記号の説明 ▸〕の1行に畳み、押すと全文を開く
          （2026-11-01 本人裁定「畳む」。表に回る高さを増やすため。開閉は LS.mealsLegendOpen に持つ）。紙は常に全文 */}
      <button
        type="button"
        aria-expanded={legendOpen}
        aria-controls="msheet-legend"
        onClick={() => {
          const next = !legendOpen
          setLegendOpen(next)
          writeLegendOpen(next)
        }}
        className="min-h-tap self-start rounded px-2 text-sm text-link print:hidden"
      >
        記号の説明 <span aria-hidden="true">{legendOpen ? '▾' : '▸'}</span>
      </button>
      <p id="msheet-legend" className={`text-sm text-ink2 ${legendOpen ? '' : 'hidden print:block'}`}>
        朝は赤系・昼は緑系・夕は通常色の文字です。<span aria-hidden="true">▲</span>
        は低摂取、<span aria-hidden="true">⚠</span>は未送信を表します。文字を大きくするときは上の倍率で切り替えてください。
        {/* A6・A2 の凡例（紙にも出す） */}
        食事のマスは地の色が濃いほど食べた量が少なく、斜線は主食と副食の合計が半分以下です。水分の欄の
        <span aria-hidden="true">▼</span>
        は1日に2食以上が半分以下の日で、氏名の右の
        <span aria-hidden="true">▼</span>
        と数字は、いちばん新しい日まで続いている日数です（＋はそれより前から続いている）。
        {/* A3 の凡例（棒は画面だけなので、説明も紙に出さない） */}
        <span className="print:hidden">水分の欄の下の細い棒は、1日の目標に対する割合です（押すと目標の量と割合が出ます）。</span>
        {/* デイの印の凡例（2026-10-24 今日の画面の改善 3回目。印は画面だけなので、説明も紙に出さない） */}
        {/* 表に出ている行（階の絞り込みの後）に印が1つ以上ある時だけ（#46 の反証 軽6） */}
        {visible.some((r) => dayList.some((d) => dcArrivals.has(daycareArrivalKey(r.id, d)))) ? (
          <span className="print:hidden">デ・枠＝その日にデイへ来た方（昼食）。</span>
        ) : null}
      </p>

      <ConflictResolver
        target={compare?.target ?? null}
        residentName={compare?.name ?? ''}
        base={compare?.base ?? {}}
        mine={compare?.mine ?? {}}
        actorId={actorId ?? null}
        // 〔自分の値で直す〕〔両方残す〕の送信も、この食事の保存の順番待ちに通す（構造規約 R-F）
        serialize={compare ? (job) => runResolverJob(compare.key, job) : undefined}
        onClose={() => setCompare(null)}
        onResolved={onResolved}
      />

      {toast}
    </div>
  )
}
