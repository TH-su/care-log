// デイ（せせらぎ）段階3a: 個別機能訓練の画面（/record/daycare/training・?day= で業務日）。
// 2026-10-23 代表者承認・段階3の計画 v1 の 1章（画面とタップ数）・3章・5章・6章・8章。
//
// ・その日の配置: 機能訓練指導員・看護職員を職員が選ぶ（手入力が正本・資格の判定はしない）。時間帯は任意。
//   機能訓練指導員が1人もいない日・時間帯を分けずに両方の役割に入っている方は、止めずに知らせる
// ・今日の対象者: 一括の画面と同じ方（予定の方のうち休み・入院中を除く全員と予定外で来た方＝trainingTargets・2026-10-24 §9.4 の4）。
//   並びは一覧の五十音のまま（計画書の有無で上下に分けない）。計画書の無い方には「計画書なし」の札（§9.4 の5）。〔完了〕は1タップ（内容＝前回・時間＝20分・指導員＝その日の配置の機能訓練指導員・
//   開始時刻＝押した時刻−時間。取り消しはトーストの〔元に戻す〕）。前回の内容が無い方・配置に指導員がいない時は、小窓で入れる
// ・〔一部〕〔中止〕〔記録を開く〕は小窓。中止は時間を持たず理由が必須（その他は一言も）。記録がある方には〔完了〕を出さない（1人1日1件）
// ・過去の日は事務所のログインだけが入力・修正できる（0046 のトリガと同じ決まり。現場は見るだけ）
// ・入力解禁は機能訓練だけの旗 input_enabled_daycare_training。表が無い DB は「設定待ち」
// ・端末に業務データを残さない（localStorage を使わない）。送り先（方・日）は押した時に固定する
// ・2026-11-10 計画D: 対象者の表の右に「⚐ 申し送り」（ワンタップ・DaycareNoteMarkDay.tsx）。その日の記録（サーバーの行＝sessionText）の文で
//   区分「デイ」の申し送りを1件作る（鍵の記録は tr<記録の id>・分類なし）。印の読み込みはその日の全員分を1本（購読は足さない）

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  DbError,
  FORBIDDEN_REASON,
  OUTDATED_REASON,
  fetchAllResidents,
  fetchDaycareAttendance,
  fetchDaycareDay,
  fetchDaycarePlan,
  fetchDaycarePlanWeek,
  fetchMyRole,
  fetchRecentTrainingSessions,
  fetchStaffing,
  fetchStaffingBefore,
  fetchTrainingDueCopy,
  fetchTrainingSessions,
  getKindInputGate,
  insertStaffing,
  insertTrainingSession,
  isQueuePersisted,
  isSelfWrite,
  isTrainingMissingError,
  kindBlockedMessage,
  pendingTrainingOps,
  queuePending,
  queueSubscribe,
  softDeleteStaffing,
  softDeleteTrainingSession,
  subscribeDaycareChanges,
  subscribeDaycareTrainingChanges,
  updateTrainingSession,
} from '../lib/db'
import type { MyRole } from '../lib/db'
import { RecorderBar } from '../components/RecorderBar'
import { useDaycareDayState } from '../hooks/useDaycareDayState'
import { DaycareChangesUnreadNote } from '../components/DaycareTodoPanel'
import { DaycareBlankTag, DaycareRowBlankMark, DaycareRowBlankSr, DaycareUnfilledCount } from '../components/DaycareUnfilledCount'
import { DaycareHomeVisitSection } from '../components/DaycareHomeVisitSection'
import { DaycareReviewDueSection } from '../components/DaycareReviewDueSection'
import { TARGET_NO_PLAN_LABEL, targetPlanTags, weekScope } from '../lib/trainingDue'
import type { DueCopyLoad, WeekScope } from '../lib/trainingDue'
import { ConfirmDialog, ErrorBlock, LoadingBlock, ModalShell, useToast } from '../components/ui'
import { DaycareContactSectionDialog } from '../components/DaycareContactSectionDialog'
import { DaycareContactSectionList } from '../components/DaycareContactSectionList'
import { useDaycareContactNotes } from '../hooks/useDaycareContactNotes'
import type { ContactSectionField } from '../lib/daycareContact'
import { useDaycareNoteMarksDay } from '../components/DaycareNoteMarkDay'
import { trainingMarkText } from '../lib/daycareNoteMark'
import type { MarkRecord } from '../lib/daycareNoteMark'
import { writeDaycareHandoffFor } from '../lib/daycareHandoff'
import { buildDaycareBoard, canEditPastDaycareTimes } from '../lib/daycare'
import {
  STAFFING_ROLES,
  STAFFING_ROLE_LABEL,
  TRAINING_BULK_GROUP_SIZE,
  TRAINING_CANCEL_NOTE_MAX,
  TRAINING_CANCEL_REASONS,
  TRAINING_CANCEL_REASON_LABEL,
  TRAINING_DEFAULT_MIN,
  TRAINING_NOTE_MAX,
  TRAINING_PROGRAM_CHIPS,
  TRAINING_PROGRAM_MAX,
  TRAINING_RESULTS,
  TRAINING_RESULT_LABEL,
  arrivedAtOf,
  bulkAlignAfterFirst,
  bulkBaseStart,
  bulkConfirmNeeded,
  bulkDoneChosen,
  bulkDonePicks,
  bulkDoneSummary,
  bulkDoneToggle,
  bulkEditedKey,
  bulkGroupCount,
  bulkGroupPlan,
  bulkGroupStart,
  bulkPruneEdited,
  bulkResultGroupsText,
  bulkTimesOutOfOrder,
  defaultStartTime,
  startFloored,
  dualRoleWithoutTime,
  instructorFor,
  previousProgram,
  programItems,
  sessionOf,
  sessionText,
  sessionsOutsideTargets,
  staffingCopyPlan,
  staffingCopySource,
  staffingTimeText,
  trainersOf,
  trainingInputErrors,
  trainingPayload,
  trainingTargets,
} from '../lib/daycareTraining'
import type { BulkGroup, DaycareStaffing, DaycareTrainingSession, StaffingCopyItem, StaffingRole, TrainingInput, TrainingResult } from '../lib/daycareTraining'
import { personPath, readPersonDay } from '../lib/daycarePerson'
import { DAYCARE_BLANK_CELL_CLS, DAYCARE_CATEGORY_CLS, bulkBlankSummary, daycareRowTone, recordBlankFields, trainingFilled } from '../lib/daycareProgress'
import { addDays, fmtDayLabel, todayIso } from '../lib/format'
import type { DaycareAttendance, DaycareDay, DaycarePlanRow, DaycarePlanSource, Resident, Staff } from '../lib/types'
import { useTableFit } from '../lib/useTableFit'
import { DaycareNav } from './DaycarePage'
import { registerUnsaved } from '../lib/leaveGuard'
import { showSince } from '../lib/undoKey'

const ERR_LOAD = 'デイの記録を読み込めませんでした。通信状態を確認して、再試行してください。'
const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから入れてください。'
const MSG_GATE_UNKNOWN =
  'デイの機能訓練の記録を使える期間かどうかを確認できませんでした（通信エラー）。電波状態を確認して、再試行してください。記録の閲覧はこのままできます。'
const MSG_MISSING = 'デイの機能訓練の記録はまだ使えません（サーバー側の設定待ち）。管理者に連絡してください。'
const MSG_PAST = '過去の日の機能訓練の記録と配置は、事務所のログインでだけ入力・修正できます（現場の端末は見るだけです）。'
const MSG_QUEUED = '電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'
const MSG_NOT_PERSISTED =
  '送信できませんでした。この端末にも保存できていません（保存領域の空きが不足している可能性があります）。この画面を閉じずに、電波が戻ってからもう一度押してください。'
const MSG_TAKEN = '先に別の端末で記録されていました。その記録を開きました。確かめてください。'
const MSG_CONFLICT = '他の端末で先に直されていました。読み直しました。確かめてから、もう一度直してください。'
const MSG_STOPPED =
  '送れずに止まっている記録があります。設定の「送れていない記録」で、いまの記録とくらべて選ぶか、取り下げてください。'
/** 配置を読み込めなかった時（配置の区画と、今日の対象者の区画の先頭の2か所に同じ文で出す＝2026-11-09 反証 中5） */
const MSG_STAFFING_UNREAD = '配置を読み込めませんでした。通信状態を確認して、〔最新に更新〕を押してください。'
const MSG_PAST_START = '過去の日の記録です。開始時刻を実際の時刻で入れてください（押した時刻は使いません）。'
const MSG_START_FLOORED = '来所の時刻から間もないため、開始時刻と時間が合っているか確かめてから保存してください。'

/** 機能訓練の画面のルート（業務日は ?day= で持つ。今日は付けない） */
export function trainingPath(day: string, today: string): string {
  return `/record/daycare/training${day === today ? '' : `?day=${day}`}`
}

interface TrainingData {
  day: string
  planRows: DaycarePlanRow[]
  planSource: DaycarePlanSource
  attendance: DaycareAttendance[]
  /** null＝読めない（表が無い・通信エラー） */
  sessions: DaycareTrainingSession[] | null
  staffing: DaycareStaffing[] | null
  /** 前回の内容を選ぶ元（読めない時は空＝前回なし扱い） */
  recent: DaycareTrainingSession[]
  missing: boolean
  /** 計画書の期限の写し（段階3c。'missing'＝表が無い・'error'＝読めない） */
  copy: DueCopyLoad | 'missing'
}

type Gate = { value: boolean; observed: boolean; forbidden?: true; outdated?: true }
type Msg = { tone: 'info' | 'warn' | 'danger'; text: string }
/** 小窓（新しい記録は row=null・その方・その日を押した時に固定する） */
// orig＝開いた時の入力（書きかけかどうかの基準）。askClose＝閉じてよいかを小窓の中で確かめている時（2026-11-28 点検）
type Editor = { rid: number; day: string; row: DaycareTrainingSession | null; input: TrainingInput; note?: string; showErr?: true; orig?: string; askClose?: true; kept?: true; gone?: true }
const MSG_DISCARD_TITLE = '保存していない入力があります'
const MSG_DISCARD_BODY = 'このまま閉じると、入れた内容は記録に残りません。閉じてよろしいですか。'
// ぶつかった相手が取り消しだった・読み直せなかった時（偽って「読み直しました」と出さない＝2026-11-28 反証）
const MSG_GONE = 'この記録は、他の端末で取り消されたか、今は読み直せませんでした。閉じて一覧を確かめてください。'

// ── 始めやすくする（2026-12-31 代表者の決定 案A）──
/** 前回の配置を写す確かめの窓（写す先の日・写す元の日・中身は押した時に固定する） */
type CopyAsk = { day: string; from: string; items: StaffingCopyItem[] }
/**
 * まとめて〔完了〕の窓。on＝✔︎を付けた方（初めは誰も付けない・人数の上限なし）。program＝前回の無い方に入れる定型の内容（選ばなければ null）。
 * base＝組の時刻の基準＝窓を開いた時の時刻（1度だけ控える。初めの時刻は、最後の組がこの時刻に終わる形で逆算する）。edited＝人が直した組の開始時刻（組の番号ごと・組み直しても保つ）。result＝終わった後の結果
 */
type BulkAsk = {
  day: string
  on: number[]
  program: string | null
  base: string
  edited: Record<number, string>
  /** 〔後ろの組を20分ずつにそろえる〕を押した後（直していない組を前の組＋時間で続ける） */
  chain?: true
  /** 直した組の顔ぶれを、人が最後に確かめた時の指紋（時刻を直した時・〔確かめました〕を押した時） */
  confirmedKey: string
  result?: { text: string; ok: boolean; saved: DaycareTrainingSession[]; undone: number[]; groups: string }
}
const MSG_BULK_TAKEN = '先に別の端末で記録されていました'
const MSG_BULK_DAY = '日付が変わったため、入れていません'
const MSG_BULK_LEFT = '画面を離れたため、入れていません'
const MSG_BULK_LEAD = `実際に行った方だけを選んでください。${TRAINING_BULK_GROUP_SIZE}名ずつの組に分け、組ごとの開始時刻で記録します。時刻は実際に行った時刻に直してください。`
const MSG_BULK_MEMBERS = '組の顔ぶれが変わりました。直した時刻がその組の方に合っているか確かめてください'
const MSG_BULK_GROUP_NG = '開始時刻か配置が、押した時には入れられない形でした'
const MSG_STAFF_LOADING = '職員の一覧を読み込み中です'
const MSG_COPY_HAS = 'この日の配置がもう入っているため、写しませんでした。下の一覧を確かめてください。'
/** '2026-12-30' → '12/30' */
const monthDay = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`

/**
 * 1人分だけを小さな窓に出す形（2026-12-26 本人の指示「機能訓練もこの表の中で入力できるようにして」＝4項目の表から使う）。
 * 見出し・日付の切り替え・対象者の表・職員の配置・期限の区画は出さず、その方の〔完了〕〔一部〕〔中止〕〔記録を開く〕と
 * 今の小窓（編集・取り消しの確かめ）だけを1つの窓に出す。保存の処理・守りはこの画面のものをそのまま使う（写しを持たない）。
 * 保存できたら窓を閉じる（知らせは show へ）。閉じた後に取り消した時は onSaved で呼び出し元に読み直してもらう
 */
export interface DaycareTrainingEmbed {
  residentId: number
  day: string
  onClose: () => void
  onSaved?: () => void
  show?: (text: string, undo?: () => void) => void
}

export interface DaycareTrainingPageProps {
  staff?: Staff[] | null
  actorId?: number | null
  embed?: DaycareTrainingEmbed
}

const nowMinutes = () => {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}

/** この画面から書く連絡帳の欄（2026-11-18 本人指示。回ごとの備考 daycare_training_sessions.note とは別の欄） */
const CONTACT_FIELDS_HERE: readonly ContactSectionField[] = ['training_note']

export function DaycareTrainingPage({ staff = undefined, actorId = null, embed = undefined }: DaycareTrainingPageProps = {}) {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const [today, setToday] = useState(todayIso())
  // 小さな窓の形（embed）の時は、開いた時の日を使う（画面の住所の日は読まない）
  const day = embed !== undefined ? embed.day : readPersonDay(search.get('day'), today)
  const [data, setData] = useState<TrainingData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  // 連絡帳の項目ごとの記載（2026-11-18 本人指示・仮置き）: その日の連絡帳の行（表の下の一覧）と、書く小窓を開いている方
  const contacts = useDaycareContactNotes(day, reloadKey)
  const [contactFor, setContactFor] = useState<number | null>(null)
  // 日を変えたら小窓を閉じる（ほかの日の方へ書かない）
  useEffect(() => setContactFor(null), [day])
  const [residents, setResidents] = useState<Resident[]>([])
  const [gate, setGate] = useState<Gate | null>(null)
  const [role, setRole] = useState<MyRole | null>(null)
  const [busy, setBusy] = useState(false)
  const [rowMsg, setRowMsg] = useState<{ rid: number; day: string; msg: Msg } | null>(null)
  const [staffMsg, setStaffMsg] = useState<{ day: string; msg: Msg } | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [delSession, setDelSession] = useState<{ row: DaycareTrainingSession; name: string } | null>(null)
  const [delStaff, setDelStaff] = useState<DaycareStaffing | null>(null)
  const [addRole, setAddRole] = useState<StaffingRole>('trainer')
  const [addStaffId, setAddStaffId] = useState<string>('')
  const [addFrom, setAddFrom] = useState('')
  const [addTo, setAddTo] = useState('')
  // 前回の配置を写す（2026-12-31 案A）: 写す元（その日の配置が0件の時だけ・1回だけ読む）と、確かめの窓
  const [copySrc, setCopySrc] = useState<{ key: string; src: { day: string; items: StaffingCopyItem[] } | null } | null>(null)
  const [copyAsk, setCopyAsk] = useState<CopyAsk | null>(null)
  // まとめて〔完了〕（2026-12-31 案A）: 確かめの窓と、表の上に残す結果の文
  const [bulk, setBulk] = useState<BulkAsk | null>(null)
  // keep＝入らなかった方がいる知らせ（日を変えても・読み直しても、〔閉じる〕まで消さない）
  const [bulkMsg, setBulkMsg] = useState<{ day: string; msg: Msg; keep?: true } | null>(null)
  /** 画面を離れた（アンマウント）か。送っている途中で離れたら、残りを送らない */
  const goneRef = useRef(false)
  useEffect(() => {
    goneRef.current = false
    return () => {
      goneRef.current = true
    }
  }, [])
  /** 二重押しの止め（保存の途中にもう一度押しても、2本目を走らせない） */
  const runningRef = useRef(false)
  const [, setQueueTick] = useState(0)
  /** 読み直しの回数（居宅訪問の区画も合わせて読み直す・段階3b） */
  const [dataTick, setDataTick] = useState(0)
  /**
   * 週間計画で、週のどこかの曜日にデイの予定がある方（見直しの期限の一覧を絞る・積み残し 51）。
   * undefined＝読み込み中。ids が null なら絞らない（読めない・照合できない予定がある＝多めに出す）
   */
  const [week, setWeek] = useState<WeekScope | undefined>(undefined)
  const { toast, show: showHere } = useToast()
  // 小さな窓の形の時は、窓を閉じた後も知らせが残るように呼び出し元の知らせへ出す
  const show = embed?.show ?? showHere
  const genRef = useRef(0)
  const dayRef = useRef(day)
  dayRef.current = day

  // 1分ごとに描き直す（対象者の表の「指導員」の予定は描いた時刻の時間帯で決まるため、昼をまたいでも〔完了〕で入る方と同じに＝2026-10-26 反証 軽9）
  const [, setMinuteTick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => {
      setToday(todayIso())
      setMinuteTick((n) => n + 1)
    }, 60_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    let alive = true
    setGate(null)
    getKindInputGate('daycare_training')
      .then((g) => alive && setGate(g))
      .catch(() => alive && setGate({ value: false, observed: false }))
    fetchAllResidents()
      .then((all) => alive && setResidents(all))
      .catch(() => {})
    fetchMyRole()
      .then((r) => alive && setRole(r))
      .catch(() => {})
    fetchDaycarePlanWeek(todayIso())
      .then((plans) => alive && setWeek(weekScope(plans)))
      .catch(() => alive && setWeek({ ids: null, reason: 'unread', unmatched: 0, known: new Set() }))
    return () => {
      alive = false
    }
  }, [reloadKey])

  const load = useCallback(async (target: string, quiet: boolean) => {
    const gen = ++genRef.current
    if (!quiet) {
      setLoading(true)
      setError(null)
    }
    try {
      let snapshot: DaycareDay | null = null
      let dayMissing = false
      try {
        snapshot = await fetchDaycareDay(target)
      } catch (e) {
        if (e instanceof DbError && e.kind === 'server') dayMissing = true
        else throw e
      }
      const usable = snapshot !== null && snapshot.plan_source !== 'unknown'
      let missing = false
      const onTrainingError = (e: unknown) => {
        if (isTrainingMissingError(e)) missing = true
        return null
      }
      const [plan, attendance, sessions, staffing, recent, copy] = await Promise.all([
        usable ? Promise.resolve(null) : fetchDaycarePlan(target),
        dayMissing ? Promise.resolve([] as DaycareAttendance[]) : fetchDaycareAttendance(target),
        fetchTrainingSessions(target).catch(onTrainingError),
        fetchStaffing(target).catch(onTrainingError),
        fetchRecentTrainingSessions(target).catch(() => [] as DaycareTrainingSession[]),
        // 計画書の期限の写し（読むだけ・見直しの期限と対象者の並びに使う。読めない時は「確かめられません」）
        fetchTrainingDueCopy().catch((e: unknown): 'missing' | 'error' => (isTrainingMissingError(e) ? 'missing' : 'error')),
      ])
      if (gen !== genRef.current || target !== dayRef.current) return
      setData({
        day: target,
        planRows: usable && snapshot !== null ? snapshot.plan_rows : (plan?.rows ?? []),
        planSource: usable && snapshot !== null ? snapshot.plan_source : (plan?.source ?? 'unknown'),
        attendance,
        sessions,
        staffing,
        recent: recent ?? [],
        missing,
        copy,
      })
      setDataTick((n) => n + 1)
      setError(null)
    } catch {
      if (gen !== genRef.current) return
      if (!quiet) setError(ERR_LOAD)
    } finally {
      if (gen === genRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    setRowMsg(null)
    setStaffMsg(null)
    setEditor(null)
    setCopyAsk(null)
    setBulkMsg((cur) => (cur !== null && cur.keep === true ? cur : null))
    void load(day, false)
  }, [day, reloadKey, load])
  // 日を変えた・日付が変わった時は、まとめての窓を閉じる（前の日の方へ入れない）
  useEffect(() => setBulk(null), [day, today])

  // 写す元の配置（その日の配置が0件と分かった時だけ・日と読み直しごとに1回。対象者の表の読み込みは待たせない）
  const staffingEmpty = data !== null && data.day === day && data.staffing !== null && data.staffing.length === 0
  const copyKey = `${day}:${reloadKey}`
  useEffect(() => {
    if (!staffingEmpty) return
    let alive = true
    fetchStaffingBefore(day)
      .then((rows) => alive && setCopySrc({ key: copyKey, src: staffingCopySource(rows, day) }))
      .catch(() => alive && setCopySrc({ key: copyKey, src: null }))
    return () => {
      alive = false
    }
  }, [staffingEmpty, day, copyKey])

  const reloadTimer = useRef<number | null>(null)
  const scheduleReload = useCallback(() => {
    if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = null
      void load(dayRef.current, true)
    }, 400)
  }, [load])
  useEffect(() => {
    const onChange = (table: string, info?: { event: string; row: Record<string, unknown> | null }) => {
      if (info?.row && isSelfWrite(table, info.row)) return
      scheduleReload()
    }
    const offA = subscribeDaycareChanges(onChange)
    const offB = subscribeDaycareTrainingChanges(onChange)
    let last = queuePending()
    const offQ = queueSubscribe((n) => {
      setQueueTick((x) => x + 1)
      if (n < last) scheduleReload()
      last = n
    })
    return () => {
      offA()
      offB()
      offQ()
      if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
    }
  }, [scheduleReload])

  // ── 対象者の表の横スクロールの枠（2026-10-26 表にした・バイタル一括と同じ）。表が枠より広い（横にスクロールできる）時だけ手がかりを出す ──
  const [tableBox, setTableBox] = useState<HTMLDivElement | null>(null)
  const [tableScrolls, setTableScrolls] = useState(false)
  /** 表の枠の中で縦に送れるか（2026-10-28: 枠に高さの上限を付けた。送れる時は枠をキーボードで選べるようにする） */
  const [tableScrollsY, setTableScrollsY] = useState(false)
  /** 表の枠の幅（行の下の知らせを、この幅で折り返して左に残すため） */
  const [tableBoxWidth, setTableBoxWidth] = useState(0)
  useEffect(() => {
    const el = tableBox
    if (!el) return
    const check = () => {
      setTableScrolls(el.scrollWidth > el.clientWidth + 1)
      setTableScrollsY(el.scrollHeight > el.clientHeight + 1)
      setTableBoxWidth(el.clientWidth)
    }
    check()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', check)
      return () => window.removeEventListener('resize', check)
    }
    // 枠（画面幅・文字の大きさ）と表（行の増減）の両方の大きさの変化で測り直す
    const ro = new ResizeObserver(check)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [tableBox])
  // 枠の高さの上限（画面の高さ − 上と下の部品）を実測して書き戻す（見出しの行を枠の上に残す・2026-10-28）
  useTableFit(tableBox)

  // デイ利用表の当日の変更（休み・追加・時間の変更）を重ねる（段1b・今日の画面と同じ部品）
  const dayState = useDaycareDayState(day, reloadKey)
  const dayChanges = dayState.state?.changes ?? null
  const board = useMemo(
    () => (data === null ? null : buildDaycareBoard({ planRows: data.planRows, source: data.planSource, residents, attendance: data.attendance, changes: dayChanges })),
    [data, residents, dayChanges],
  )
  const targets = board === null ? [] : trainingTargets(board.rows)
  // 計画書の写しで、計画の無い方に札を添える（2026-10-24 §9.4 の5: 並びは一覧の五十音のまま・上下に分けない）。写しが無い・読めない時は札を出さない
  const planTags =
    data === null || data.copy === 'missing'
      ? null
      : targetPlanTags({ targets, copy: data.copy, people: residents.map((r) => ({ id: r.id, active: r.active })), today })
  const staffList = (staff ?? []).filter((s) => s.active !== false)
  const nameOf = (id: number) => residents.find((r) => r.id === id)?.name ?? `利用者ID ${id}`
  const staffName = (id: number | null) => (id === null ? '' : ((staff ?? []).find((s) => s.id === id)?.name ?? `職員ID ${id}`))
  const missing = data?.missing ?? false
  const pastLocked = day < today && !canEditPastDaycareTimes(role)
  const gateOk = gate !== null && gate.observed && gate.value === true
  const canWrite = gateOk && !missing && data !== null && data.sessions !== null && data.staffing !== null && day <= today && !pastLocked
  const sessions = data?.sessions ?? []
  const pending = pendingTrainingOps()
  // 送信待ちの配置の追加（止まっていない分）も、時間帯ごと配置として数える（圏外で入れた指導員で〔完了〕できるように・反証 軽4。
  // 時間帯を落とすと終日の指導員に見えて取り違える＝直しの確認の反証 中1）。id は負の数
  const pendingStaffing: DaycareStaffing[] = pending.flatMap((p, i) =>
    p.kind === 'add' && p.table === 'daycare_staffing' && p.day === day && !p.stopped
      ? [{ id: -(i + 1), day, staff_id: p.staffId, role: p.role, from_time: p.fromTime, to_time: p.toTime, note: null, rev: 0 }]
      : [],
  )
  // 一覧には送信待ちの印つきで出す（staffingShown）。指導員として数えるのは、圏外で〔外す〕を押した配置（送信待ちの取り消し）を
  // 除いた分（staffing。追加と扱いをそろえる＝直しの確認の反証 軽5）
  const staffingShown = [...(data?.staffing ?? []), ...pendingStaffing]
  const removedStaffing = new Set(
    pending.flatMap((p) => (p.kind === 'update' && p.table === 'daycare_staffing' && p.deleted && !p.stopped ? [p.rowId] : [])),
  )
  const staffing = staffingShown.filter((s) => !removedStaffing.has(s.id))
  const trainers = trainersOf(staffing, day)
  const dual = dualRoleWithoutTime(staffing, day)
  // 対象者でない方の記録（到着を取り消した・欠席にした方。直す入口を残す＝反証 中4）
  const outside = sessionsOutsideTargets(sessions, targets, day)
  // 未入力の数（2026-11-09 計画B2: 到着を問わず1人1欄で数える）。入力済み＝その日の記録がある（この端末の送信待ちの追加を含む・計画B）
  const unfilled = bulkBlankSummary(targets.map((rid) => recordBlankFields(trainingFilled(sessions, pending, rid, day))))
  /** その方の今日の送信待ちの追加（stopped＝止まっている） */
  const pendingAdd = (rid: number) =>
    pending.find((p) => p.kind === 'add' && p.table === 'daycare_training_sessions' && p.residentId === rid && p.day === day)
  /** 表と行の番号で探す（実施記録と配置は番号の採番が別＝反証 軽1） */
  const pendingRow = (table: 'daycare_training_sessions' | 'daycare_staffing', rowId: number) =>
    pending.find((p) => p.kind === 'update' && p.table === table && p.rowId === rowId)

  const precheck = (): string | null => {
    if (missing) return MSG_MISSING
    if (pastLocked) return MSG_PAST
    if (!canWrite) {
      return gate?.forbidden
        ? FORBIDDEN_REASON
        : gate?.outdated
          ? OUTDATED_REASON
          : gate?.observed
            ? kindBlockedMessage('daycare_training')
            : MSG_GATE_UNKNOWN
    }
    if (actorId === null) return MSG_NO_RECORDER
    return null
  }
  /** 居宅訪問が書けない理由（過去の日の守りは受けない＝計画 3.6。旗・記録者だけを見る・段階3b） */
  const homeVisitBlocked = (): string | null => {
    if (missing) return MSG_MISSING
    if (!(gateOk && !missing)) {
      return gate?.forbidden
        ? FORBIDDEN_REASON
        : gate?.outdated
          ? OUTDATED_REASON
          : gate?.observed
            ? kindBlockedMessage('daycare_training')
            : MSG_GATE_UNKNOWN
    }
    if (actorId === null) return MSG_NO_RECORDER
    return null
  }
  // 申し送りの印（2026-11-10 計画D）。使えるかはこの画面の旗（機能訓練だけの旗）と設定待ちだけで見る（居宅訪問と同じ＝配置を読めない時・
  // 過去の日でも止めない。現場のログインの過去の日は部品の 19時のロックで止まる）。記録者・19時のロックは部品が見る
  const markWritable = gateOk && !missing
  const marks = useDaycareNoteMarksDay({
    day,
    actorId,
    canWrite: markWritable,
    blockedReason: markWritable ? null : homeVisitBlocked(),
    refreshKey: reloadKey,
    show,
  })
  const errText = (e: unknown, d: string) => {
    if (e instanceof DbError && e.kind === 'forbidden' && d < todayIso()) return MSG_PAST
    if (e instanceof DbError) return e.message
    return '保存できませんでした。通信状態を確認して、もう一度お試しください。'
  }
  const queuedMsg = (): Msg => (isQueuePersisted() ? { tone: 'info', text: MSG_QUEUED } : { tone: 'danger', text: MSG_NOT_PERSISTED })

  /** 新しい記録の小窓の初めの値 */
  /** その日のその方の来所時刻（その日の到着を読めた時だけ・第6弾3） */
  const arrivedFor = (rid: number, d: string) => (data !== null && data.day === d ? arrivedAtOf(data.attendance, rid, d) : null)
  const freshInput = (rid: number, d: string, result: TrainingResult, nowMin: number = nowMinutes()): TrainingInput => {
    const minutes = TRAINING_DEFAULT_MIN
    // 過去の日は押した時刻を使わない（開始時刻は空にして入れてもらう＝反証 中2）
    // 来所時刻より前にはしない（第6弾3）
    const start = d === todayIso() ? defaultStartTime(nowMin, result === 'cancelled' ? 0 : minutes, arrivedFor(rid, d)) : ''
    return {
      result,
      started_at: start,
      minutes: String(minutes),
      program: previousProgram(data?.recent ?? [], rid, d) ?? '',
      // 開始時刻の時間帯の機能訓練指導員が1人に決まる時だけ入れる（午前・午後で違う日に取り違えない＝反証 中1）
      instructor_id: instructorFor(staffing, d, start),
      assisted_by: null,
      cancel_reason: null,
      cancel_note: '',
      note: '',
    }
  }
  const inputOf = (row: DaycareTrainingSession): TrainingInput => ({
    result: row.result,
    started_at: row.started_at,
    minutes: row.duration_min === null ? String(TRAINING_DEFAULT_MIN) : String(row.duration_min),
    program: row.program,
    instructor_id: row.instructor_id,
    assisted_by: row.assisted_by,
    cancel_reason: row.cancel_reason,
    cancel_note: row.cancel_note ?? '',
    note: row.note ?? '',
  })

  const openNew = (rid: number, result: TrainingResult) => {
    const why = precheck()
    if (why !== null) {
      setRowMsg({ rid, day, msg: { tone: 'warn', text: why } })
      return
    }
    const now = nowMinutes()
    openNewWith(rid, day, freshInput(rid, day, result, now), flooredAt(rid, day, result, now))
  }
  const openRow = (row: DaycareTrainingSession, note?: string) => {
    const input = inputOf(row)
    setEditor({ rid: row.resident_id, day: row.day, row, input, note, orig: JSON.stringify(input) })
  }
  /** この端末で書いた文（知らせの中に残して、打ち直さずに写せるようにする。端末には保存しない） */
  const typedNote = (input: TrainingInput): string => {
    const typed = [
      input.program.trim() !== '' ? `内容「${input.program.trim()}」` : '',
      input.note.trim() !== '' ? `備考「${input.note.trim()}」` : '',
      input.cancel_note.trim() !== '' ? `中止の理由「${input.cancel_note.trim()}」` : '',
    ]
      .filter((x) => x !== '')
      .join('・')
    return typed === '' ? '' : `この端末で書いた内容（保存されていません）: ${typed}`
  }
  // kept＝この端末で書いた文を知らせの中にだけ残している（写すか閉じるまで書きかけとして数える）
  const isDirty = (e: Editor | null) => e !== null && (e.kept === true || (e.orig !== undefined && JSON.stringify(e.input) !== e.orig))
  const dirtyRef = useRef(false)
  dirtyRef.current = isDirty(editor)
  // 小窓に書きかけがある間は、画面を離れる前の確かめに数える（2026-11-28 点検）
  useEffect(() => registerUnsaved(() => dirtyRef.current), [])
  // 確かめに切り替えた時は〔戻って書く〕へ、戻った時は〔閉じる〕へフォーカスを移す（窓の外へ Tab で出ない＝2026-11-28 反証）
  const backRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const asking = editor?.askClose === true
  const editorOpen = editor !== null
  const askedOnce = useRef(false)
  useEffect(() => {
    if (!editorOpen) {
      askedOnce.current = false
      return
    }
    if (asking) {
      askedOnce.current = true
      backRef.current?.focus()
    } else if (askedOnce.current) closeRef.current?.focus()
  }, [asking, editorOpen])
  /** 開き直して、この端末で書いた文を知らせに残した時は、書きかけとして数える */
  const openRowKept = (row: DaycareTrainingSession, note: string, kept: boolean) => {
    openRow(row, note)
    if (kept) setEditor((cur) => (cur === null ? cur : { ...cur, kept: true }))
  }
  /** 小窓を閉じる。保存の途中は閉じない（失敗の知らせを出せなくなる）。書きかけがある時は確かめる（2026-11-28 点検） */
  const tryClose = () => {
    if (busy) return
    // 確かめを出している間は、覆いの2度押し・Esc で閉じない（閉じるのは〔保存せずに閉じる〕だけ＝2026-11-28 反証）
    if (editor !== null && editor.askClose === true) return
    if (editor !== null && isDirty(editor)) {
      setEditor({ ...editor, askClose: true })
      return
    }
    setEditor(null)
  }
  /** 開始時刻の既定を来所の時刻へ寄せたか（今日の・中止でない記録だけ・freshInput と同じ押した時刻で見る） */
  const flooredAt = (rid: number, d: string, result: TrainingResult, now: number) =>
    d === todayIso() && result !== 'cancelled' && startFloored(now, TRAINING_DEFAULT_MIN, arrivedFor(rid, d))
  const openNewWith = (rid: number, d: string, input: TrainingInput, floored = false) =>
    setEditor({ rid, day: d, row: null, input, orig: JSON.stringify(input), note: d < todayIso() ? MSG_PAST_START : floored ? MSG_START_FLOORED : undefined })

  /** 〔完了〕1タップ。前回の内容と配置の指導員がそろっている時だけ小窓を出さずに保存する */
  const quickDone = async (rid: number) => {
    const d = day
    const why = precheck()
    if (why !== null) {
      setRowMsg({ rid, day: d, msg: { tone: 'warn', text: why } })
      return
    }
    const now = nowMinutes()
    const input = freshInput(rid, d, 'done', now)
    const floored = flooredAt(rid, d, 'done', now)
    // 1タップで保存するのは、今日で・前回の内容があり・指導員が1人に決まり・開始時刻を来所の時刻へ寄せていない時だけ。
    // ほかは小窓で確かめてもらう（寄せた時は時間が押した時刻より先まで延びるため＝第6弾3 の反証 中1）
    if (d < todayIso() || input.program === '' || input.instructor_id === null || floored) {
      openNewWith(rid, d, input, floored)
      return
    }
    await saveNew(rid, d, input, true)
  }

  /** 〔元に戻す〕（取り消し）。結果を必ず知らせる（取り消せなかった・送信待ち・止まった時も黙らない＝反証 軽2） */
  const undoSession = async (row: DaycareTrainingSession): Promise<boolean> => {
    // 小さな窓の形では窓がもう閉じているので、結果は呼び出し元の知らせにも出す
    const tell = (msg: Msg) => {
      setRowMsg({ rid: row.resident_id, day: row.day, msg })
      embed?.show?.(msg.text)
    }
    try {
      const r = await softDeleteTrainingSession(row, { editedBy: actorId })
      if (r === 'queued') tell(queuedMsg())
      else if (r === 'conflict') tell({ tone: 'warn', text: `取り消せませんでした。${MSG_CONFLICT}` })
      else tell({ tone: 'info', text: '記録を取り消しました。' })
      return r !== 'conflict' && (r !== 'queued' || isQueuePersisted())
    } catch (e) {
      tell({ tone: 'danger', text: `取り消せませんでした。${errText(e, row.day)}` })
      return false
    } finally {
      scheduleReload()
      embed?.onSaved?.()
    }
  }

  /** 新しい記録の送り口（1回押しの〔完了〕・小窓の〔記録する〕・まとめて〔完了〕が、同じこの1か所から送る） */
  const sendNew = (rid: number, d: string, input: TrainingInput) =>
    insertTrainingSession({ resident_id: rid, day: d, recorded_by: actorId, ...trainingPayload(input) })

  /** 新しい記録を送る。小窓を閉じてよい（保存した・送信待ち）時は true。先の記録があった時は、その記録の小窓に替えるので false */
  const saveNew = async (rid: number, d: string, input: TrainingInput, quick: boolean): Promise<boolean> => {
    // 応答を待つ間に別の操作をしたら、知らせを Command＋Z の対象にしない（lib/undoKey.ts）。小さな窓の形は、保存が済むまで窓を閉じず
    // ほかを押せないので、呼び出し元の知らせへそのまま出す
    const show = embed?.show ?? showSince(showHere)
    if (Object.keys(trainingInputErrors(input)).length > 0) return false
    setBusy(true)
    try {
      const r = await sendNew(rid, d, input)
      if (r.kind === 'queued') {
        setRowMsg({ rid, day: d, msg: queuedMsg() })
        embed?.show?.(queuedMsg().text)
        embed?.onClose()
      } else if (r.kind === 'taken') {
        setRowMsg({ rid, day: d, msg: { tone: 'warn', text: MSG_TAKEN } })
        if (r.row !== null) openRow(r.row, MSG_TAKEN)
        else setEditor(null)
        return false
      } else {
        const row = r.row
        setRowMsg(null)
        const detail = quick ? `（${row.program}・${row.started_at.replace(/^0(\d)/, '$1')}から${row.duration_min ?? '—'}分・指導員 ${staffName(row.instructor_id)}）` : ''
        show(`${nameOf(rid)}さんの機能訓練を「${TRAINING_RESULT_LABEL[row.result]}」で記録しました${detail}`, () => {
          void undoSession(row)
        })
        // 1人分だけの窓の形: 保存できたら窓を閉じる（〔完了〕の1回押しも、小窓の〔記録する〕も）
        embed?.onClose()
      }
      return true
    } catch (e) {
      const text = errText(e, d)
      if (quick) setRowMsg({ rid, day: d, msg: { tone: 'danger', text } })
      else setEditor((cur) => (cur === null ? cur : { ...cur, note: text }))
      return false
    } finally {
      setBusy(false)
      scheduleReload()
    }
  }

  const saveEditor = async () => {
    const ed = editor
    if (ed === null) return
    // 足りない項目は、押した時に欄の近くへ出す（開いた直後からは出さない）
    if (Object.keys(trainingInputErrors(ed.input)).length > 0) {
      setEditor({ ...ed, showErr: true })
      return
    }
    const why = precheck()
    if (why !== null) {
      setEditor({ ...ed, note: why })
      return
    }
    // 小窓は保存できるまで閉じない（拒否された時に入れた内容を失わない＝反証 軽7）
    if (ed.row === null) {
      if (await saveNew(ed.rid, ed.day, ed.input, false)) setEditor(null)
      return
    }
    setBusy(true)
    try {
      const r = await updateTrainingSession(ed.row, trainingPayload(ed.input), { editedBy: actorId })
      if (r === 'conflict') {
        // 小窓は閉じない。最新の記録を開き直し、この端末で書いた文は知らせの中に残す
        // （閉じてから知らせていたため、書き直した文が消えていた＝2026-11-28 点検）。
        // 最新の行に今の入力を重ねて送り直すと、他の端末の直しを黙って戻すので、入力は最新の値で開き直す
        const keep = typedNote(ed.input)
        const note = keep === '' ? MSG_CONFLICT : `${MSG_CONFLICT} ${keep}`
        let latest: DaycareTrainingSession | null = null
        try {
          latest = (await fetchTrainingSessions(ed.day)).find((x) => x.id === ed.row?.id) ?? null
        } catch {
          latest = null
        }
        if (latest !== null) openRowKept(latest, note, keep !== '')
        else setEditor((cur) => (cur === null ? cur : { ...cur, note: keep === '' ? MSG_GONE : `${MSG_GONE} ${keep}`, gone: true, kept: keep !== '' ? true : cur.kept }))
        return
      }
      setEditor(null)
      if (r === 'queued') setRowMsg({ rid: ed.rid, day: ed.day, msg: queuedMsg() })
      else setRowMsg({ rid: ed.rid, day: ed.day, msg: { tone: 'info', text: '直しました。' } })
      if (embed !== undefined) {
        embed.show?.(r === 'queued' ? queuedMsg().text : '直しました。')
        embed.onClose()
      }
    } catch (e) {
      const text = errText(e, ed.day)
      setEditor((cur) => (cur === null ? cur : { ...cur, note: text }))
    } finally {
      setBusy(false)
      scheduleReload()
    }
  }

  const cancelSession = async () => {
    const t = delSession
    setDelSession(null)
    if (t === null) return
    const why = precheck()
    if (why !== null) {
      setRowMsg({ rid: t.row.resident_id, day: t.row.day, msg: { tone: 'warn', text: why } })
      return
    }
    setBusy(true)
    try {
      const r = await softDeleteTrainingSession(t.row, { editedBy: actorId })
      if (r === 'queued') setRowMsg({ rid: t.row.resident_id, day: t.row.day, msg: queuedMsg() })
      else if (r === 'conflict') setRowMsg({ rid: t.row.resident_id, day: t.row.day, msg: { tone: 'warn', text: MSG_CONFLICT } })
      else setRowMsg({ rid: t.row.resident_id, day: t.row.day, msg: { tone: 'info', text: '記録を取り消しました。' } })
    } catch (e) {
      setRowMsg({ rid: t.row.resident_id, day: t.row.day, msg: { tone: 'danger', text: errText(e, t.row.day) } })
    } finally {
      setBusy(false)
      scheduleReload()
    }
  }

  /** 配置の追加の送り口（〔配置に入れる〕と〔前回の配置を写す〕が、同じこの1か所から送る） */
  const sendStaffing = (d: string, x: StaffingCopyItem) =>
    insertStaffing({ day: d, staff_id: x.staff_id, role: x.role, from_time: x.from_time, to_time: x.to_time, recorded_by: actorId })

  const addStaffing = async () => {
    const d = day
    const why = precheck()
    if (why !== null) {
      setStaffMsg({ day: d, msg: { tone: 'warn', text: why } })
      return
    }
    const sid = Number(addStaffId)
    if (!Number.isInteger(sid) || sid <= 0) return
    setBusy(true)
    try {
      const r = await sendStaffing(d, { staff_id: sid, role: addRole, from_time: addFrom === '' ? null : addFrom, to_time: addTo === '' ? null : addTo })
      if (r.kind === 'queued') setStaffMsg({ day: d, msg: queuedMsg() })
      else if (r.kind === 'taken') setStaffMsg({ day: d, msg: { tone: 'warn', text: 'その方は同じ役割・同じ時間帯で、もう配置に入っています。' } })
      else {
        setStaffMsg(null)
        setAddStaffId('')
        setAddFrom('')
        setAddTo('')
      }
    } catch (e) {
      setStaffMsg({ day: d, msg: { tone: 'danger', text: errText(e, d) } })
    } finally {
      setBusy(false)
      scheduleReload()
    }
  }

  const removeStaffing = async () => {
    const t = delStaff
    setDelStaff(null)
    if (t === null) return
    const why = precheck()
    if (why !== null) {
      setStaffMsg({ day: t.day, msg: { tone: 'warn', text: why } })
      return
    }
    setBusy(true)
    try {
      const r = await softDeleteStaffing(t, { editedBy: actorId })
      if (r === 'queued') setStaffMsg({ day: t.day, msg: queuedMsg() })
      else if (r === 'conflict') setStaffMsg({ day: t.day, msg: { tone: 'warn', text: MSG_CONFLICT } })
      else setStaffMsg(null)
    } catch (e) {
      setStaffMsg({ day: t.day, msg: { tone: 'danger', text: errText(e, t.day) } })
    } finally {
      setBusy(false)
      scheduleReload()
    }
  }

  // ── 前回の配置を写す（2026-12-31 案A）──
  const activeStaffIds = new Set(staffList.map((x) => x.id))
  /** 写す元（その日の配置が送信待ちも含めて0件で、写す元を読めた時だけ。ほかは null＝ボタンを出さない） */
  const copyFrom = staffingEmpty && staffingShown.length === 0 && copySrc !== null && copySrc.key === copyKey ? copySrc.src : null
  const copyItemText = (x: StaffingCopyItem) => `${STAFFING_ROLE_LABEL[x.role]} ${staffName(x.staff_id)}${staffingTimeText(x) !== '' ? `（${staffingTimeText(x)}）` : ''}`
  const openCopy = () => {
    if (copyFrom === null) return
    const why = precheck()
    if (why !== null) {
      setStaffMsg({ day, msg: { tone: 'warn', text: why } })
      return
    }
    setCopyAsk({ day, from: copyFrom.day, items: copyFrom.items })
  }
  /** 職員の一覧を読めているか（読めるまでは「今は居ない方」と決めつけない・〔写す〕も押せない） */
  const staffLoaded = Array.isArray(staff)
  const copyPlan = copyAsk === null || !staffLoaded ? null : staffingCopyPlan(copyAsk.items, activeStaffIds)
  /** 〔写す〕。1件ずつ今の配置の追加と同じ送り口で送り、入った分・入らなかった分をそのまま知らせる */
  const runCopy = async () => {
    const ask = copyAsk
    if (ask === null || copyPlan === null || runningRef.current) return
    const d = ask.day
    const why = precheck()
    if (d !== dayRef.current || why !== null) {
      setCopyAsk(null)
      if (why !== null) setStaffMsg({ day: d, msg: { tone: 'warn', text: why } })
      return
    }
    // 窓を開いている間にほかの端末・この端末で配置が入った時は写さない（二重に入れない）
    if (staffingShown.length > 0) {
      setCopyAsk(null)
      setStaffMsg({ day: d, msg: { tone: 'warn', text: MSG_COPY_HAS } })
      return
    }
    runningRef.current = true
    setBusy(true)
    let saved = 0
    let queued = 0
    let taken = 0
    const failed: string[] = []
    try {
      for (const x of copyPlan.copy) {
        try {
          const r = await sendStaffing(d, x)
          // taken＝同じ方・同じ役割・同じ時間帯が先に入っていた（ほかの端末と同時に写した時など。「写しました」には数えない）
          if (r.kind === 'queued') queued += 1
          else if (r.kind === 'taken') taken += 1
          else saved += 1
        } catch (e) {
          failed.push(`${copyItemText(x)}: ${errText(e, d)}`)
        }
      }
    } finally {
      runningRef.current = false
      setBusy(false)
      setCopyAsk(null)
      scheduleReload()
    }
    const lost = queued > 0 && !isQueuePersisted()
    const parts = [
      saved > 0 ? `${monthDay(ask.from)}の配置を${saved}件写しました。` : '',
      taken > 0 ? `${taken}件は既に入っていました。` : '',
      queued > 0 ? (lost ? `${queued}件は送信できず、この端末にも保存できていません。電波が戻ってから、もう一度入れてください。` : `${queued}件は電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。`) : '',
      failed.length > 0 ? `${failed.length}件は入りませんでした（${failed.join('／')}）。` : '',
    ].filter((t) => t !== '')
    setStaffMsg({ day: d, msg: { tone: failed.length > 0 || lost ? 'danger' : 'info', text: parts.length > 0 ? parts.join('') : '写す配置がありませんでした。' } })
  }

  // ── まとめて〔完了〕（2026-12-31 案A）──
  // 在席の方だけ（帰宅済みの方は出さない＝代表者の決定 2026-12-31 の後の直し）
  const arrivedSet = new Set((board?.rows ?? []).filter((r) => r.state === 'present').map((r) => r.residentId))
  /** まとめての窓に並べる方（在席・まだ記録が無い・内容がある方。開始時刻と指導員は組ごとに決める） */
  const bulkPick = (program: string | null) =>
    bulkDonePicks({
      targets,
      day,
      today,
      recorded: new Set(targets.filter((rid) => trainingFilled(sessions, pending, rid, day))),
      arrived: arrivedSet,
      recent: data?.recent ?? [],
      attendance: data?.attendance ?? [],
      program,
    })
  const bulkReady = canWrite && data !== null && data.sessions !== null
  const bulkBase = bulkReady && day === today && targets.length > 0 ? bulkPick(null) : null
  /** 内容を選べば窓に並ぶ、前回の記録の無い方（定型の内容を1つ入れて数える） */
  const bulkFirst = (program: string | null) => bulkPick(program ?? TRAINING_PROGRAM_CHIPS[0])
  const bulkBaseFirstN = bulkBase === null ? 0 : bulkFirst(null).picks.filter((x) => !x.fromPrevious).length
  const openBulk = () => {
    const why = precheck()
    if (why !== null) {
      setBulkMsg({ day, msg: { tone: 'warn', text: why } })
      return
    }
    setBulkMsg(null)
    // 時刻の基準（開いた時の時刻）は1度だけ控える（その後は時計で動かさない＝画面に出ている時刻が入る時刻）
    setBulk({ day, on: [], program: null, base: bulkBaseStart(nowMinutes()), edited: {}, confirmedKey: '' })
  }
  const bulkShown = bulk !== null && bulk.result === undefined && bulkReady ? bulkPick(bulk.program) : null
  const bulkFirstN = bulk === null || bulk.result !== undefined || !bulkReady ? 0 : bulkFirst(bulk.program).picks.filter((x) => !x.fromPrevious).length
  const bulkOn = bulkShown === null || bulk === null ? [] : bulkDoneChosen(bulkShown.picks, bulk.on)
  /** 組（選んだ方を窓の並びのまま 1組 TRAINING_BULK_GROUP_SIZE 名ずつ）。✔︎を付け外しするたびに組み直す。今より先かの判定だけ今の時刻を使う */
  const bulkPlan = (now: number): BulkGroup[] => (bulk === null ? [] : bulkGroupPlan({ chosen: bulkOn, base: bulk.base, edited: bulk.edited, nowMin: now, staffing, day: bulk.day, chain: bulk.chain === true }))
  const bulkGroups = bulkPlan(nowMinutes())
  const bulkBlocked = bulkGroups.some((g) => g.error !== null)
  // まだ誰も選んでいない時も1組目の枠を出しておく（初めの✔︎で名前の並びが下へずれないように。先に時刻を直しておくこともできる）
  const bulkGroupsShown: BulkGroup[] =
    bulkGroups.length > 0 || bulk === null ? bulkGroups : [{ index: 0, members: [], start: bulkGroupStart(bulk.base, bulk.edited, 0, 1, bulk.chain === true), edited: bulk.edited[0] !== undefined, instructor_id: null, error: null, overlaps: [] }]
  const groupOf = (rid: number) => bulkGroups.find((g) => g.members.some((m) => m.residentId === rid))
  const timeShort = (t: string) => t.replace(/^0(\d)/, '$1')
  const groupErrorText = (g: BulkGroup): string | null =>
    g.error === null
      ? null
      : g.error.kind === 'time'
        ? g.error.text
        : g.error.kind === 'beforeArrival'
          ? `${g.error.who.map((id) => `${nameOf(id)}さん`).join('・')}の来所より前の時刻です。来所の後の時刻に直してください。`
          : g.error.kind === 'future'
            ? '今より先の時刻です。実際に行った時刻に直してください。'
            : 'この時刻に、配置の機能訓練指導員が1人に決まりません。時刻を直すか、窓を閉じて配置を入れてください（閉じると、選んだ内容は消えます）。'
  // 直した組の顔ぶれの確かめ（反証レビュー 重大）: 直した時刻は組の番号に付くので、顔ぶれが変わったら人に確かめてもらうまで送らない
  const bulkIds = bulkOn.map((x) => x.residentId)
  const bulkKey = bulk === null ? '' : bulkEditedKey(bulkIds, bulk.edited)
  const bulkAsk = bulk !== null && bulk.result === undefined && bulkConfirmNeeded(bulkKey, bulk.confirmedKey)
  /** 人が時刻を触った後の指紋: 確かめ待ちでなければ、今の顔ぶれで確かめた扱いにする（確かめ待ちの間は〔確かめました〕まで残す） */
  const keyAfter = (cur: BulkAsk, edited: Record<number, string>) => (bulkConfirmNeeded(bulkEditedKey(bulkIds, cur.edited), cur.confirmedKey) ? cur.confirmedKey : bulkEditedKey(bulkIds, edited))
  const setEdited = (make: (cur: BulkAsk) => Record<number, string>, chain?: true) =>
    setBulk((cur) => {
      if (cur === null) return cur
      const edited = make(cur)
      return { ...cur, edited, confirmedKey: keyAfter(cur, edited), ...(chain ? { chain } : {}) }
    })
  const setGroupTime = (index: number, value: string) => setEdited((cur) => ({ ...cur.edited, [index]: value }))
  const resetGroupTime = (index: number) =>
    setEdited((cur) => {
      const next = { ...cur.edited }
      delete next[index]
      return next
    })
  const bulkOverlapN = bulkGroups.filter((g) => g.overlaps.length > 0).length
  const bulkDisorder = bulkTimesOutOfOrder(bulkGroups)
  // 組の数を超えた番号の直しは捨てる（組が減った時点で。後でまた増えた組に、前の直しを付けない）
  const bulkCount = bulkGroupCount(bulkOn.length)
  const bulkStale = bulk !== null && bulk.result === undefined && bulkShown !== null && Object.keys(bulk.edited).some((k) => Number(k) >= Math.max(bulkCount, 1))
  useEffect(() => {
    if (bulkStale) setBulk((cur) => (cur === null ? cur : { ...cur, edited: bulkPruneEdited(cur.edited, bulkCount) }))
  }, [bulkStale, bulkCount])
  /** 〔選んだ n名を完了にする〕。組の順・組の中の順に1人ずつ、1回押しの〔完了〕と同じ入力（freshInput）を同じ送り口（sendNew）で送る（開始時刻と指導員はその組のもの）。失敗・競合した方は飛ばして続ける */
  const runBulk = async () => {
    const ask = bulk
    if (ask === null || ask.result !== undefined || runningRef.current) return
    const d = ask.day
    const why = precheck()
    if (why !== null || d !== dayRef.current || d !== todayIso()) {
      setBulk(null)
      setBulkMsg({ day: d, msg: { tone: 'warn', text: why ?? MSG_BULK_DAY } })
      return
    }
    // 押した時刻は1回だけ取る（今より先かの判定に使う。開始時刻は窓に出ている組の時刻をそのまま使う）
    const now = nowMinutes()
    const groups = bulkPlan(now)
    if (groups.length === 0 || groups.some((g) => g.error !== null) || bulkAsk) return
    runningRef.current = true
    setBusy(true)
    // 前の知らせ（取り消しました など）を、これから入れる方の行に残さない
    setRowMsg(null)
    const saved: DaycareTrainingSession[] = []
    let queued = 0
    const failed: { name: string; why: string }[] = []
    const savedIn = new Map<number, number>()
    try {
      for (const g of groups) {
        for (const pick of g.members) {
          const rid = pick.residentId
          const name = nameOf(rid)
          // 画面を離れた時は、残りを送らずに打ち切る
          if (goneRef.current) {
            failed.push({ name, why: MSG_BULK_LEFT })
            continue
          }
          if (d !== dayRef.current || d !== todayIso()) {
            failed.push({ name, why: MSG_BULK_DAY })
            continue
          }
          const input: TrainingInput = { ...freshInput(rid, d, 'done', now), program: pick.program, started_at: g.start, instructor_id: g.instructor_id }
          if (input.instructor_id === null || Object.keys(trainingInputErrors(input)).length > 0) {
            failed.push({ name, why: MSG_BULK_GROUP_NG })
            continue
          }
          try {
            const r = await sendNew(rid, d, input)
            if (r.kind === 'saved') {
              saved.push(r.row)
              savedIn.set(g.index, (savedIn.get(g.index) ?? 0) + 1)
            } else if (r.kind === 'taken') failed.push({ name, why: MSG_BULK_TAKEN })
            else if (isQueuePersisted()) queued += 1
            else failed.push({ name, why: '送信できず、この端末にも保存できていません' })
          } catch (e) {
            failed.push({ name, why: errText(e, d).replace(/。$/, '') })
          }
        }
      }
    } finally {
      runningRef.current = false
      setBusy(false)
      scheduleReload()
    }
    const text = bulkDoneSummary({ saved: saved.length, queued, failed })
    const ok = failed.length === 0
    // 組ごとの行は、実際に入った人数で数える（入らなかった方を数えない・0名の組は出さない）
    const groupsText = bulkResultGroupsText(groups.map((g) => ({ index: g.index, start: g.start, saved: savedIn.get(g.index) ?? 0 })))
    setBulkMsg({ day: d, msg: { tone: ok ? 'info' : 'warn', text }, ...(ok ? {} : { keep: true as const }) })
    // 共通の知らせにも出す（窓を閉じた後・表の上を見ていない時にも分かるように）
    show(text)
    // 窓が開いたままなら結果に替える（入った方の〔元に戻す〕を1人ずつ出す）。日が変わって閉じていたら、表の上の文だけ残す
    setBulk((cur) => (cur === null || cur.day !== d ? cur : { ...cur, result: { text, ok, saved, undone: [], groups: groupsText } }))
  }
  const undoBulkRow = async (row: DaycareTrainingSession) => {
    if (runningRef.current) return
    runningRef.current = true
    setBusy(true)
    try {
      if (await undoSession(row)) setBulk((cur) => (cur === null || cur.result === undefined ? cur : { ...cur, result: { ...cur.result, undone: [...cur.result.undone, row.id] } }))
    } finally {
      runningRef.current = false
      setBusy(false)
    }
  }
  const closeBulk = () => {
    if (!busy) setBulk(null)
  }

  const goDay = (d: string) => navigate(trainingPath(d, today), { replace: true })
  const btn = 'min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink disabled:text-ink3'
  const primaryBtn =
    'min-h-tap rounded border-2 border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border-strong disabled:bg-surface disabled:text-ink3'
  const chipCls = (on: boolean) =>
    on
      ? 'min-h-tap min-w-tap max-w-full rounded border-2 border-primary bg-primary px-3 text-base font-bold text-primary-ink'
      : 'min-h-tap min-w-tap max-w-full rounded border border-border-strong bg-surface px-3 text-base text-ink disabled:text-ink3'
  const msgBox = (m: Msg) => (
    <p role="status" className={`rounded border p-2 text-base text-ink ${m.tone === 'info' ? 'border-primary bg-surface' : m.tone === 'warn' ? 'border-warn bg-warn-bg' : 'border-danger bg-danger-bg'}`}>
      <span aria-hidden="true">{m.tone === 'info' ? 'ⓘ ' : '▲ '}</span>
      {m.text}
    </p>
  )

  /** 内容を1項目1行で出す（1項目なら今までどおりの1行） */
  const programLines = (program: string) => programItems(program).map((x, i) => (
    <Fragment key={i}>
      {i > 0 ? (
        <>
          <span className="sr-only">、</span>
          <br />
        </>
      ) : null}
      {x}
    </Fragment>
  ))

  // 上の段は詰める（2026-11-09 代表者の指示「一括入力の画面で、もっと多くの行が出るように」）
  const header = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-gap">
        <DaycareNav current="training" handoff={() => writeDaycareHandoffFor({ rows: board?.rows ?? null, residents, boardDay: data?.day ?? null, today })} />
        <RecorderBar actorId={actorId} staff={staff ?? null} />
      </div>
      <div className="flex flex-wrap items-center gap-gap" role="group" aria-label="日付">
        <button type="button" onClick={() => goDay(addDays(day, -1))} className={`${btn} min-w-tap text-lg`} aria-label="前の日へ">
          <span aria-hidden="true">‹</span>
        </button>
        <span className="min-w-28 text-center text-lg font-bold text-ink" aria-live="polite">
          {fmtDayLabel(day)}
          {day === today ? <span className="ml-2 text-base text-ok">今日</span> : null}
        </span>
        <button
          type="button"
          onClick={() => goDay(addDays(day, 1) > today ? day : addDays(day, 1))}
          disabled={day >= today}
          className={`${btn} min-w-tap text-lg`}
          aria-label="次の日へ"
        >
          <span aria-hidden="true">›</span>
        </button>
        <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="min-h-tap rounded border border-border-strong bg-surface px-3 text-sm text-ink disabled:text-ink3">
          最新に更新
        </button>
      </div>
      {missing ? (
        <p role="alert" className="rounded-lg border border-warn bg-warn-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {MSG_MISSING}
        </p>
      ) : gate !== null && !gateOk ? (
        <p role="status" className="rounded-lg border border-warn bg-warn-bg px-3 py-1.5 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {gate.forbidden
            ? FORBIDDEN_REASON
            : gate.outdated
              ? OUTDATED_REASON
              : gate.observed
                ? `${kindBlockedMessage('daycare_training')}。記録の閲覧はできます。`
                : MSG_GATE_UNKNOWN}
        </p>
      ) : pastLocked ? (
        <p role="status" className="rounded-lg border border-warn bg-warn-bg px-3 py-1.5 text-base text-ink">
          <span aria-hidden="true">ⓘ </span>
          {MSG_PAST}
        </p>
      ) : null}
      {dayState.unread ? <DaycareChangesUnreadNote onRetry={() => void dayState.refresh()} /> : null}
    </div>
  )

  if (embed !== undefined && ((loading && data === null) || data === null || data.day !== day)) {
    // 1人分だけの窓の形: 読んでいる間・読めない時も窓の中に出す（閉じられる）
    const failed = error !== null
    return (
      <ModalShell open label="機能訓練" onClose={embed.onClose}>
        <div className="space-y-3 p-4">
          {failed ? <ErrorBlock message={error} onRetry={() => setReloadKey((n) => n + 1)} /> : <LoadingBlock label="その日の機能訓練を読み込んでいます…" />}
        </div>
        <div className="flex justify-end border-t border-border p-4">
          <button type="button" onClick={embed.onClose} className={btn}>
            閉じる
          </button>
        </div>
      </ModalShell>
    )
  }
  if ((loading && data === null) || (data !== null && data.day !== day && error === null)) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-2">
        {header}
        <LoadingBlock label="その日の機能訓練を読み込んでいます…" />
      </div>
    )
  }
  if (error !== null && (data === null || data.day !== day)) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-2">
        {header}
        <ErrorBlock message={error} onRetry={() => setReloadKey((n) => n + 1)} />
      </div>
    )
  }
  if (data === null) return null

  const ed = editor
  const edErr = ed === null ? {} : trainingInputErrors(ed.input)
  // 直前の値から足す（続けて押した時に、前の変更を古い値で上書きしない）
  const setInput = (patch: Partial<TrainingInput>) => setEditor((cur) => (cur === null ? cur : { ...cur, input: { ...cur.input, ...patch } }))
  const errLine = (id: string, text: string | undefined) =>
    text === undefined || ed?.showErr !== true ? null : (
      <span id={id} className="mt-1 block text-sm text-danger">
        {text}
      </span>
    )

  // 小窓の中身（この画面の小窓と、1人分だけの窓の形（embed）の両方で同じものを出す）
  const editorPane = ed !== null && ed.askClose === true ? (
          <>
            <div className="space-y-2 p-4">
              <h2 className="text-lg font-bold text-ink">{MSG_DISCARD_TITLE}</h2>
              <p className="text-base text-ink">{MSG_DISCARD_BODY}</p>
            </div>
            <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
              <button type="button" ref={backRef} onClick={() => setEditor((cur) => (cur === null ? cur : { ...cur, askClose: undefined }))} className={btn}>
                戻って書く
              </button>
              <button type="button" onClick={() => setEditor(null)} className={btn}>
                保存せずに閉じる
              </button>
            </div>
          </>
        ) : ed !== null ? (
          <>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            <h2 className="text-lg font-bold text-ink">
              {nameOf(ed.rid)}さんの機能訓練（{fmtDayLabel(ed.day)}）
            </h2>
            {ed.note !== undefined ? msgBox({ tone: 'warn', text: ed.note }) : null}
            <fieldset disabled={!canWrite || busy} className="min-w-0 space-y-3">
              <div role="group" aria-label="結果" className="flex flex-wrap gap-gap">
                {TRAINING_RESULTS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={ed.input.result === r}
                    onClick={() => setInput({ result: r, ...(r === 'cancelled' ? {} : { cancel_reason: null, cancel_note: '' }) })}
                    className={chipCls(ed.input.result === r)}
                  >
                    {ed.input.result === r ? <span aria-hidden="true">✓ </span> : null}
                    {TRAINING_RESULT_LABEL[r]}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-gap">
                <label className="text-sm text-ink2">
                  {ed.input.result === 'cancelled' ? '実施しようとした時刻' : '開始時刻'}
                  <input
                    type="time"
                    value={ed.input.started_at}
                    onChange={(e) => setInput({ started_at: e.target.value })}
                    aria-invalid={ed.showErr === true && edErr.started_at !== undefined}
                    aria-describedby={ed.showErr === true && edErr.started_at !== undefined ? 'tr-start-err' : undefined}
                    className="mt-1 block min-h-tap rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                  />
                  {errLine('tr-start-err', edErr.started_at)}
                </label>
                {ed.input.result !== 'cancelled' ? (
                  <label className="text-sm text-ink2">
                    時間（分）
                    <input
                      type="text"
                      inputMode="numeric"
                      value={ed.input.minutes}
                      onChange={(e) => setInput({ minutes: e.target.value })}
                      aria-invalid={ed.showErr === true && edErr.minutes !== undefined}
                      aria-describedby={ed.showErr === true && edErr.minutes !== undefined ? 'tr-min-err' : undefined}
                      className="mt-1 block min-h-tap w-24 rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                    />
                    {errLine('tr-min-err', edErr.minutes)}
                  </label>
                ) : null}
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap gap-gap" role="group" aria-label="内容の定型">
                  {TRAINING_PROGRAM_CHIPS.map((c) => (
                    <button key={c} type="button" onClick={() => setInput({ program: c })} className={chipCls(ed.input.program === c)}>
                      {c}
                    </button>
                  ))}
                </div>
                <label className="block text-sm text-ink2">
                  内容（{TRAINING_PROGRAM_MAX}字まで）
                  <input
                    type="text"
                    value={ed.input.program}
                    maxLength={TRAINING_PROGRAM_MAX * 2}
                    onChange={(e) => setInput({ program: e.target.value })}
                    aria-invalid={ed.showErr === true && edErr.program !== undefined}
                    aria-describedby={ed.showErr === true && edErr.program !== undefined ? 'tr-prog-err' : undefined}
                    className="mt-1 block min-h-tap w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                  />
                  {errLine('tr-prog-err', edErr.program)}
                </label>
              </div>
              <div className="flex flex-wrap items-end gap-gap">
                <label className="min-w-0 max-w-full text-sm text-ink2">
                  指導員（直接行った職員）
                  <select
                    value={ed.input.instructor_id === null ? '' : String(ed.input.instructor_id)}
                    onChange={(e) => setInput({ instructor_id: e.target.value === '' ? null : Number(e.target.value) })}
                    aria-invalid={ed.showErr === true && edErr.instructor_id !== undefined}
                    aria-describedby={ed.showErr === true && edErr.instructor_id !== undefined ? 'tr-ins-err' : undefined}
                    className="mt-1 block min-h-tap max-w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                  >
                    <option value="">選んでください</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}
                        {trainers.includes(s.id) ? '（配置の機能訓練指導員）' : ''}
                      </option>
                    ))}
                  </select>
                  {errLine('tr-ins-err', edErr.instructor_id)}
                </label>
                <label className="min-w-0 max-w-full text-sm text-ink2">
                  補助（任意）
                  <select
                    value={ed.input.assisted_by === null ? '' : String(ed.input.assisted_by)}
                    onChange={(e) => setInput({ assisted_by: e.target.value === '' ? null : Number(e.target.value) })}
                    className="mt-1 block min-h-tap max-w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                  >
                    <option value="">なし</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {ed.input.instructor_id !== null && !trainers.includes(ed.input.instructor_id) ? (
                <p role="status" className="text-sm text-warn">
                  <span aria-hidden="true">▲ </span>この方は、この日の配置の機能訓練指導員に入っていません（保存はできます）。
                </p>
              ) : null}
              {ed.input.result === 'cancelled' ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap gap-gap" role="group" aria-label="中止の理由" aria-describedby={ed.showErr === true && edErr.cancel_reason !== undefined ? 'tr-why-err' : undefined}>
                    {TRAINING_CANCEL_REASONS.map((r) => (
                      <button key={r} type="button" aria-pressed={ed.input.cancel_reason === r} onClick={() => setInput({ cancel_reason: r })} className={chipCls(ed.input.cancel_reason === r)}>
                        {ed.input.cancel_reason === r ? <span aria-hidden="true">✓ </span> : null}
                        {TRAINING_CANCEL_REASON_LABEL[r]}
                      </button>
                    ))}
                  </div>
                  {errLine('tr-why-err', edErr.cancel_reason)}
                  {ed.input.cancel_reason === 'other' ? (
                    <label className="block text-sm text-ink2">
                      その他の理由（{TRAINING_CANCEL_NOTE_MAX}字まで）
                      <input
                        type="text"
                        value={ed.input.cancel_note}
                        maxLength={TRAINING_CANCEL_NOTE_MAX * 2}
                        onChange={(e) => setInput({ cancel_note: e.target.value })}
                        aria-invalid={ed.showErr === true && edErr.cancel_note !== undefined}
                        aria-describedby={ed.showErr === true && edErr.cancel_note !== undefined ? 'tr-cnote-err' : undefined}
                        className="mt-1 block min-h-tap w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                      />
                      {errLine('tr-cnote-err', edErr.cancel_note)}
                    </label>
                  ) : null}
                </div>
              ) : null}
              <label className="block text-sm text-ink2">
                備考（任意・{TRAINING_NOTE_MAX}字まで）
                <input
                  type="text"
                  value={ed.input.note}
                  maxLength={TRAINING_NOTE_MAX * 2}
                  onChange={(e) => setInput({ note: e.target.value })}
                  aria-invalid={ed.showErr === true && edErr.note !== undefined}
                  aria-describedby={ed.showErr === true && edErr.note !== undefined ? 'tr-note-err' : undefined}
                  className="mt-1 block min-h-tap w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                />
                {errLine('tr-note-err', edErr.note)}
              </label>
            </fieldset>
          </div>
            <div className="flex flex-wrap justify-between gap-gap border-t border-border p-4">
              {ed.row !== null ? (
                <button
                  type="button"
                  disabled={!canWrite || busy}
                  onClick={() => {
                    const row = ed.row
                    setEditor(null)
                    if (row !== null) setDelSession({ row, name: nameOf(ed.rid) })
                  }}
                  className="min-h-tap rounded border border-danger px-4 text-base font-bold text-danger disabled:border-border disabled:text-ink3"
                >
                  <span aria-hidden="true">▲ </span>記録を取り消す
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-gap">
                <button type="button" ref={closeRef} disabled={busy} onClick={tryClose} className={btn}>
                  閉じる
                </button>
                <button type="button" disabled={!canWrite || busy || ed.gone === true} onClick={() => void saveEditor()} className={primaryBtn}>
                  {ed.row === null ? '記録する' : '直す'}
                </button>
              </div>
            </div>
          </>
        ) : null
  // 前回の配置を写す確かめの窓（この画面と、1人分だけの窓の形の両方で同じものを出す）
  const copyDialog = (
    <ModalShell open={copyAsk !== null} label="前回の配置を写す" onClose={() => (busy ? undefined : setCopyAsk(null))}>
      {copyAsk !== null && copyPlan === null ? (
        <>
          <div className="space-y-3 p-4">
            <h2 className="text-lg font-bold text-ink">
              {fmtDayLabel(copyAsk.from)}の配置を、{fmtDayLabel(copyAsk.day)}に写しますか
            </h2>
            <p role="status" className="text-base text-ink">
              {MSG_STAFF_LOADING}（読めたら〔写す〕を押せます）。
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
            <button type="button" onClick={() => setCopyAsk(null)} className={btn}>
              キャンセル
            </button>
            <button type="button" disabled className={primaryBtn}>
              写す
            </button>
          </div>
        </>
      ) : copyAsk !== null && copyPlan !== null ? (
        <>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            <h2 className="text-lg font-bold text-ink">
              {fmtDayLabel(copyAsk.from)}の配置を、{fmtDayLabel(copyAsk.day)}に写しますか
            </h2>
            {copyPlan.copy.length > 0 ? (
              <div className="space-y-1">
                <h3 className="text-base font-bold text-ink">写す配置（{copyPlan.copy.length}件）</h3>
                <ul className="divide-y divide-border">
                  {copyPlan.copy.map((x, i) => (
                    <li key={i} className="py-2 text-base text-ink">
                      <span className="font-bold">{STAFFING_ROLE_LABEL[x.role]}</span> {staffName(x.staff_id)}
                      {staffingTimeText(x) !== '' ? <span className="ml-2 text-ink2">{staffingTimeText(x)}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-base text-ink">写せる配置がありません。</p>
            )}
            {copyPlan.skip.length > 0 ? (
              <div className="space-y-1 rounded border border-warn bg-warn-bg p-2">
                <h3 className="text-base font-bold text-ink">
                  <span aria-hidden="true">▲ </span>写さない配置（{copyPlan.skip.length}件・今は職員の一覧に居ない方）
                </h3>
                <ul>
                  {copyPlan.skip.map((x, i) => (
                    <li key={i} className="text-base text-ink">
                      {copyItemText(x)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="text-sm text-ink2">写した後も、下の「その日の配置」で足したり外したりできます。</p>
          </div>
          <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
            <button type="button" disabled={busy} onClick={() => setCopyAsk(null)} className={btn}>
              キャンセル
            </button>
            <button type="button" disabled={!canWrite || busy || copyPlan.copy.length === 0} onClick={() => void runCopy()} className={primaryBtn}>
              写す（{copyPlan.copy.length}件）
            </button>
          </div>
        </>
      ) : null}
    </ModalShell>
  )
  /** 〔前回の配置を写す（12/30）〕（その日の配置が0件で、写す元がある時だけ） */
  const copyButton =
    copyFrom !== null ? (
      <button type="button" disabled={!canWrite || busy} onClick={openCopy} className={primaryBtn}>
        前回の配置を写す（{monthDay(copyFrom.day)}）
      </button>
    ) : null

  const delSessionDialog = (
    <ConfirmDialog
      open={delSession !== null}
      title="機能訓練の記録を取り消しますか"
      body={delSession === null ? '' : `${delSession.name}さんの ${fmtDayLabel(delSession.row.day)} の記録（${sessionText(delSession.row)}）を取り消します。変更の記録には残ります。`}
      confirmLabel="取り消す"
      danger
      onConfirm={() => void cancelSession()}
      onCancel={() => setDelSession(null)}
    />
  )

  if (embed !== undefined) {
    // 1人分だけの窓（2026-12-26 4項目の表から開く）。対象者の表の1行と同じ材料・同じ押す所（quickDone・openNew・openRow）を使う
    const rid = embed.residentId
    const s = sessionOf(sessions, rid, day)
    const prev = previousProgram(data.recent, rid, day)
    const add = pendingAdd(rid)
    const waiting = add !== undefined
    const p = s === null ? undefined : pendingRow('daycare_training_sessions', s.id)
    const name = nameOf(rid)
    const fresh = s === null && !waiting && data.sessions !== null ? freshInput(rid, day, 'done') : null
    const stoppedNote = add?.stopped === true || p?.stopped === true
    const m = rowMsg !== null && rowMsg.rid === rid && rowMsg.day === day ? rowMsg.msg : null
    const closeEmbed = () => {
      if (!busy) embed.onClose()
    }
    return (
      <>
        {/* 取り消しの確かめを出している間は、この窓を畳む（窓を2つ重ねない） */}
        <ModalShell open={delSession === null && copyAsk === null} label={`${name}さんの機能訓練`} onClose={ed !== null ? tryClose : closeEmbed}>
          {ed !== null ? (
            editorPane
          ) : (
            <>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                <h2 className="text-lg font-bold text-ink">
                  {name}さんの機能訓練（{fmtDayLabel(day)}）
                </h2>
                {/* 押す所を先頭に置く（〔完了〕の1回押しで済む方は、欄→完了の2回で済む） */}
                <div className="flex flex-wrap gap-gap">
                  {s !== null ? (
                    <button type="button" disabled={busy} onClick={() => openRow(s)} className={primaryBtn} aria-label={`${name}さんの機能訓練の記録を開く`}>
                      記録を開く
                    </button>
                  ) : (
                    <>
                      <button type="button" disabled={!canWrite || busy || waiting} onClick={() => void quickDone(rid)} className={primaryBtn} aria-label={`${name}さんの機能訓練を完了で記録する`}>
                        完了
                      </button>
                      <button type="button" disabled={!canWrite || busy || waiting} onClick={() => openNew(rid, 'partial')} className={btn} aria-label={`${name}さんの機能訓練を一部で記録する`}>
                        一部
                      </button>
                      <button type="button" disabled={!canWrite || busy || waiting} onClick={() => openNew(rid, 'cancelled')} className={btn} aria-label={`${name}さんの機能訓練を中止で記録する`}>
                        中止
                      </button>
                    </>
                  )}
                </div>
                {s !== null ? (
                  <p className="text-base text-ink">
                    <span className="font-bold">記録済み</span>
                    {p !== undefined ? <span className="text-ink2">（{p.stopped ? '止まっています' : '送信待ち'}）</span> : null}：{sessionText(s)}
                  </p>
                ) : waiting ? (
                  <p className="text-base text-ink2">{add.stopped ? '記録（送れずに止まっています）' : '記録（送信待ち）'}</p>
                ) : data.sessions === null ? (
                  <p className="text-base text-ink2">{missing ? '（設定待ち）' : '（読み込めませんでした）'}</p>
                ) : fresh !== null ? (
                  <dl className="space-y-1 text-base text-ink2">
                    <div>
                      <dt className="inline">内容：</dt>
                      <dd className="inline">{prev !== null ? `前回: ${prev}` : "—（前回の記録なし）"}</dd>
                    </div>
                    <div>
                      <dt className="inline">時間：</dt>
                      <dd className="inline">{TRAINING_DEFAULT_MIN}分</dd>
                    </div>
                    <div>
                      <dt className="inline">指導員：</dt>
                      <dd className="inline">{fresh.instructor_id !== null ? `予定: ${staffName(fresh.instructor_id)}` : '—（〔完了〕で選ぶ）'}</dd>
                    </div>
                  </dl>
                ) : null}
                {/* 配置が無くて指導員が決まらない時は、この窓からも前回の配置を写せる（2026-12-31 案A） */}
                {fresh !== null && fresh.instructor_id === null && copyButton !== null ? (
                  <div className="space-y-1">
                    <p className="text-sm text-ink2">この日の配置がまだ入っていません。写すと、〔完了〕の指導員が決まります。</p>
                    {copyButton}
                  </div>
                ) : null}
                {staffMsg !== null && staffMsg.day === day ? msgBox(staffMsg.msg) : null}
                {stoppedNote ? msgBox({ tone: 'warn', text: MSG_STOPPED }) : null}
                {m !== null ? msgBox(m) : null}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-gap border-t border-border p-4">
                <Link to={trainingPath(day, today)} className="flex min-h-tap items-center rounded text-base text-link underline-offset-2 hover:underline">
                  機能訓練の画面を開く<span aria-hidden="true"> ›</span>
                </Link>
                <button type="button" disabled={busy} onClick={closeEmbed} className={btn}>
                  閉じる
                </button>
              </div>
            </>
          )}
        </ModalShell>
        {delSessionDialog}
        {copyDialog}
        {embed.show === undefined ? toast : null}
      </>
    )
  }

  return (
    // 幅を広げ（max-w-3xl → 6xl）、区画の余白と見出しを詰める（2026-11-09 代表者の指示「一括入力の画面で、もっと多くの行が出るように」）。
    // 2026-11-09 計画B: 並びは 上の段 → 今日の対象者の表（対象者でない方の記録を含む）→ その日の配置 → 計画の見直しの期限 → 居宅訪問の期限
    // （表を画面の上に。中身・処理は変えない。〔完了〕は指導員が決まらない時に小窓を出すので、配置の注意は上に足さない）
    <div className="mx-auto w-full max-w-6xl space-y-2">
      {header}

      <section aria-labelledby="h-targets" className="space-y-2 rounded-lg border border-border bg-surface p-2">
        {/* 見出しと未入力の数を1段に並べる（2026-11-09 計画B。幅が足りない時は折り返す）。記録を読めない時は数を出さない
            （下の「読み込めませんでした」の知らせのまま） */}
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id="h-targets" className="text-lg font-bold leading-tight text-ink">
            {day === today ? '今日' : 'この日'}の対象者
          </h2>
          {data.sessions !== null && targets.length > 0 ? <DaycareUnfilledCount counts={unfilled} /> : null}
        </div>
        {/* 配置を読み込めない時は、表を上に移したので対象者の区画の先頭にも同じ文を出す（〔完了〕の指導員が決まらない・反証 中5）。
            読み上げの知らせ（role="alert"）は配置の区画の1か所だけ（同じ文を2回読まない） */}
        {data.staffing === null && !missing ? (
          <p className="rounded border border-danger bg-danger-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>
            {MSG_STAFFING_UNREAD}
          </p>
        ) : null}
        <p className="text-sm leading-snug text-ink2">
          予定の方（休み・入院中を除く）と予定外で来た方です（五十音順）。〔完了〕は前回と同じ内容・{TRAINING_DEFAULT_MIN}分・配置の機能訓練指導員で記録します（違う時は〔一部〕か、記録の後に〔記録を開く〕で直してください）。
        </p>
        {/* まとめて〔完了〕（2026-12-31 案A）: 今日・在席・まだ記録の無い方から、行った方を選んでまとめて入れる（5名ずつの組・組ごとの開始時刻） */}
        {bulkBase !== null && (bulkBase.picks.length > 0 || bulkBaseFirstN > 0) ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" disabled={busy} onClick={openBulk} className={primaryBtn}>
              {bulkBase.picks.length > 0 ? 'まとめて完了' : 'まとめて完了（内容を選ぶ）'}
            </button>
            <span className="text-sm text-ink2">在席していて、まだ記録の無い方から、実際に行った方を選んで〔完了〕にします。</span>
          </div>
        ) : null}
        {bulkMsg !== null && (bulkMsg.day === day || bulkMsg.keep === true) ? (
          bulkMsg.keep === true ? (
            <div className="flex flex-wrap items-start gap-gap">
              <div className="min-w-0 flex-1">{msgBox({ tone: bulkMsg.msg.tone, text: `${bulkMsg.day === day ? '' : `${fmtDayLabel(bulkMsg.day)}のまとめて完了: `}${bulkMsg.msg.text}` })}</div>
              <button type="button" onClick={() => setBulkMsg(null)} className={btn} aria-label="まとめて完了の知らせを閉じる">
                閉じる
              </button>
            </div>
          ) : (
            msgBox(bulkMsg.msg)
          )
        ) : null}
        {data.sessions === null && !missing ? (
          <p role="alert" className="rounded border border-danger bg-danger-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>機能訓練の記録を読み込めませんでした。通信状態を確認して、〔最新に更新〕を押してください。
          </p>
        ) : null}
        {planTags?.notice === 'error' && targets.length > 0 ? (
          <p role="status" className="rounded border border-warn bg-warn-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>計画書の期限を確かめられません（写しを読み込めませんでした）。「計画書なし」の札は出していません。
          </p>
        ) : planTags?.notice === 'empty' && targets.length > 0 ? (
          // 写しが0件（まだ写していない・1人も載っていない）の時も、札を出していないことを知らせる（段階3c の反証 中1）
          <p role="status" className="rounded border border-border p-2 text-base text-ink">
            <span aria-hidden="true">ⓘ </span>計画書の写しに載っている方がいないため、「計画書なし」の札は出していません。
          </p>
        ) : null}
        {targets.length === 0 ? (
          <p className="text-base text-ink2">この日の予定の方がいません（休み・入院中の方は出しません）。予定外で来た方は、今日の画面の〔予定にない方を追加〕で足したカードを押し、〔予定外で到着〕を押すと、ここに出ます。</p>
        ) : (
          <>
            {/* 表が画面より広い時だけ出す手がかり（バイタル一括と同じ） */}
            {tableScrolls ? (
              <p className="text-sm text-ink2">
                <span aria-hidden="true">⇆ </span>
                表は横にスクロールできます（氏名の列は左に残ります）
              </p>
            ) : null}
            {/* 2026-10-26: 1行1人の表にした（バイタル一括と同じ形）。処理（quickDone・openNew・openRow）と押せる条件は今までのまま。
                横スクロールはこの枠の中だけ（ページ全体を広げない）。relative は表の中の読み上げ用の文字の基準をこの枠にするため */}
            <div
              ref={setTableBox}
              role="region"
              aria-label={`${fmtDayLabel(day)}の機能訓練の対象者の表${tableScrolls ? '（横にスクロールできます）' : ''}`}
              tabIndex={tableScrolls || tableScrollsY ? 0 : undefined}
              className="dc-table-fit relative isolate overflow-auto"
            >
              <table className="w-full min-w-max border-collapse text-base">
                <caption className="sr-only">{fmtDayLabel(day)}の機能訓練の対象者の表</caption>
                <thead>
                  <tr className="border-b border-border-strong bg-surface2 text-left">
                    {/* 氏名の列は横スクロールしても左に残す（sticky）。背景は見出し行と同じ色 */}
                    <th scope="col" className="sticky left-0 top-0 z-30 bg-surface2 px-2 py-2 text-sm font-bold text-ink2">
                      <span className="dc-vital-name block">氏名</span>
                    </th>
                    {/* 2026-11-09 計画B3: 見出しの帯は分類の色（機能訓練＝ローズ＝tokens.css の --c-cat-training*）。帯の上の文字は text-ink。
                        氏名の列は今の灰のまま */}
                    <th scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.training.band} px-2 py-2 text-sm font-bold text-ink`}>
                      内容（前回）
                    </th>
                    <th scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.training.band} px-2 py-2 text-sm font-bold text-ink`}>
                      時間
                    </th>
                    <th scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.training.band} px-2 py-2 text-sm font-bold text-ink`}>
                      指導員
                    </th>
                    <th scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.training.band} px-2 py-2 text-sm font-bold text-ink`}>
                      結果
                    </th>
                    {/* 2026-11-10 計画D: 申し送りの列（見出しの帯は今の灰＝分類の色の外。iPad 横 1180px で横に送らずに入る＝2026-12-26 に長い内容・長い職員名を入れて実測 953px／枠 1034px） */}
                    <th scope="col" className="sticky top-0 z-20 bg-surface2 px-1 py-2 text-sm font-bold text-ink2">
                      申し送り
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {targets.map((rid, pi) => {
                    // 行の地は1人ずつ交互（2026-11-09 計画B3）。知らせの行と左に残る氏名の列（sticky）も同じ地
                    const rowBg = daycareRowTone(pi)
                    const s = sessionOf(sessions, rid, day)
                    const prev = previousProgram(data.recent, rid, day)
                    const add = pendingAdd(rid)
                    const waiting = add !== undefined
                    const p = s === null ? undefined : pendingRow('daycare_training_sessions', s.id)
                    const name = nameOf(rid)
                    // 記録の無い方（送信待ちでも読めない日でもない）には、〔完了〕で入る予定の値を薄く出す
                    const fresh = s === null && !waiting && data.sessions !== null ? freshInput(rid, day, 'done') : null
                    // 記録が無い時の文（送信待ち・止まった時・読めない時は今までの文のまま）
                    const status =
                      s !== null
                        ? null
                        : waiting
                          ? add.stopped
                            ? '記録（送れずに止まっています）'
                            : '記録（送信待ち）'
                          : data.sessions === null
                            ? missing
                              ? '（設定待ち）'
                              : '（読み込めませんでした）'
                            : null
                    const stoppedNote = add?.stopped === true || p?.stopped === true
                    const m = rowMsg !== null && rowMsg.rid === rid && rowMsg.day === day ? rowMsg.msg : null
                    // 申し送りの印（2026-11-10 計画D）: その日の記録（サーバーの行）の文。機能訓練の印は1人1日1件として扱う（反証 中3）: その方のその日に
                    // 生きている（か送信待ちの）tr の印があれば、記録の id が違っても（取り消して入れ直した時も）その印を出す（文が違えば ⓘ と〔申し送りを直す〕）。
                    // 新しく作るのは、その印が無い時だけ（部品の markFamilyPrefix でも2件目を作らない）
                    const markRec: MarkRecord | null = marks.liveRecord(rid, 'training') ?? (s !== null ? { kind: 'training', id: s.id } : null)
                    const markText = s !== null ? trainingMarkText(sessionText(s)) : null
                    const markNote = marks.note(rid, markRec, name, markText, data.sessions !== null)
                    const detail = stoppedNote || m !== null || markNote !== null
                    // その日の記録が無い方（読めている時だけ・送信待ちの追加は入力済み）。結果の欄を空の枠の見た目にする（2026-11-09 計画B2）
                    const blank = data.sessions !== null && !trainingFilled(sessions, pending, rid, day)
                    return (
                      <Fragment key={rid}>
                        <tr className={`align-middle ${rowBg} ${detail ? '' : 'border-b border-border'}`}>
                          {/* 氏名の列は横スクロールしても左に残す（sticky）。背景は行と同じ地（下を流れる欄を透かさない） */}
                          <th scope="row" className={`sticky left-0 z-10 ${rowBg} px-2 py-1 text-left font-normal`}>
                            {/* 氏名の列の幅は dc-vital-name で決める（札が長くても列を広げず、中で折り返す）。
                                氏名を押すと1人の記録へ（2026-11-09: 〔1日の記録 ›〕のボタンを氏名のリンクにまとめ、行の高さを押せる下限の近くまで
                                下げた＝代表者の指示「もっと多くの行が出るように」。押せる高さは 44px・活動一括と同じ形） */}
                            <div className="dc-vital-name">
                              <Link
                                to={personPath(rid, day, today)}
                                aria-label={`${name}さんの1日の記録を開く`}
                                className="flex min-h-tap items-center rounded underline-offset-2 hover:underline"
                              >
                                <span className="text-base font-bold leading-tight text-link">
                                  {name}
                                  <span aria-hidden="true"> ›</span>
                                  {/* 空の欄がある行の印（2026-11-09 計画B2）。リンクは aria-label で読むので、読み上げの文はリンクの外に置く */}
                                  {blank ? <DaycareRowBlankMark sr={false} /> : null}
                                </span>
                              </Link>
                              {blank ? <DaycareRowBlankSr /> : null}
                              {planTags?.noPlan.has(rid) ? <span className="block text-sm leading-tight text-ink2">{TARGET_NO_PLAN_LABEL[planTags.noPlan.get(rid) ?? 'nocopy']}</span> : null}
                            </div>
                          </th>
                          <td className="px-2 py-1">
                            {/* 2026-12-26 本人の指示: 決まった文（前回の記録なし・〔完了〕で選ぶ）は1行に収める。内容が複数項目の時は1項目1行。
                                長い自由文だけ上限の幅で折り返す */}
                            <div className="max-w-44 leading-tight">
                              {s !== null ? (
                                <span className="text-base leading-tight text-ink">{programLines(s.program)}</span>
                              ) : fresh === null ? (
                                <span className="text-base leading-tight text-ink2">—</span>
                              ) : prev !== null ? (
                                <span className="text-base leading-tight text-ink2">前回: {programLines(prev)}</span>
                              ) : (
                                <span className="whitespace-nowrap text-sm leading-tight text-ink2">—（前回の記録なし）</span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-1">
                            {s !== null ? (
                              <span className="text-base leading-tight text-ink">
                                {s.started_at.replace(/^0(\d)/, '$1')}
                                {s.result === 'cancelled' ? '' : `〜 ${s.duration_min ?? '—'}分`}
                              </span>
                            ) : fresh === null ? (
                              <span className="text-base leading-tight text-ink2">—</span>
                            ) : (
                              // 〔完了〕で入る既定の時間（薄く）。記録した時間は「開始の時刻〜 分」なので文字の形で分かる（色だけに頼らない）
                              <span className="text-base leading-tight text-ink2">{TRAINING_DEFAULT_MIN}分</span>
                            )}
                          </td>
                          <td className="px-2 py-1">
                            <div className="max-w-44 leading-tight">
                              {s !== null ? (
                                <span className="text-base leading-tight text-ink">{staffName(s.instructor_id)}</span>
                              ) : fresh === null ? (
                                <span className="text-base leading-tight text-ink2">—</span>
                              ) : fresh.instructor_id !== null ? (
                                <span className="text-base leading-tight text-ink2">予定: {staffName(fresh.instructor_id)}</span>
                              ) : (
                                <span className="whitespace-nowrap text-sm leading-tight text-ink2">—（〔完了〕で選ぶ）</span>
                              )}
                            </div>
                          </td>
                          {/* 結果の文字とボタンは横に並べる（幅が足りない時は折り返す・2026-11-09 行の高さを詰めた）。
                              記録が無い方は結果の欄を空の枠の見た目＋「未」の字（2026-11-09 計画B2） */}
                          <td className={blank ? `${DAYCARE_BLANK_CELL_CLS} px-2 py-1` : 'px-2 py-1'}>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              {blank ? <DaycareBlankTag /> : null}
                              {s !== null ? (
                                <p className="text-base font-bold text-ink">
                                  {TRAINING_RESULT_LABEL[s.result]}
                                  {s.result === 'cancelled' && s.cancel_reason !== null
                                    ? `（${TRAINING_CANCEL_REASON_LABEL[s.cancel_reason]}${s.cancel_reason === 'other' && s.cancel_note ? `・${s.cancel_note}` : ''}）`
                                    : ''}
                                  {p !== undefined ? <span className="font-normal text-ink2">（{p.stopped ? '止まっています' : '送信待ち'}）</span> : null}
                                </p>
                              ) : status !== null ? (
                                <p className="text-base text-ink2">{status}</p>
                              ) : null}
                              <div className="flex flex-wrap gap-gap">
                                {s !== null ? (
                                  <button type="button" disabled={busy} onClick={() => openRow(s)} className={btn} aria-label={`${name}さんの機能訓練の記録を開く`}>
                                    記録を開く
                                  </button>
                                ) : (
                                  <>
                                    <button type="button" disabled={!canWrite || busy || waiting} onClick={() => void quickDone(rid)} className={primaryBtn} aria-label={`${name}さんの機能訓練を完了で記録する`}>
                                      完了
                                    </button>
                                    <button type="button" disabled={!canWrite || busy || waiting} onClick={() => openNew(rid, 'partial')} className={btn} aria-label={`${name}さんの機能訓練を一部で記録する`}>
                                      一部
                                    </button>
                                    <button type="button" disabled={!canWrite || busy || waiting} onClick={() => openNew(rid, 'cancelled')} className={btn} aria-label={`${name}さんの機能訓練を中止で記録する`}>
                                      中止
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-1 py-1">
                            {marks.button({
                              residentId: rid,
                              name,
                              rec: markRec,
                              text: markText,
                              known: data.sessions !== null,
                              // 記録に保存中・送信待ち・止まった変更がある間は押せない（文が記録と食い違わないように＝反証 軽4。バイタルと同じ決まり）
                              why:
                                data.sessions === null
                                  ? '機能訓練の記録を読み込めていないため、申し送りにできません。'
                                  : waiting
                                    ? '機能訓練の記録がまだ送信待ちのため、申し送りにできません（届いてから押してください）。'
                                    : s === null
                                      ? '機能訓練の記録が無いため、申し送りにできません（記録してから押してください）。'
                                      : p !== undefined
                                        ? '機能訓練の記録の変更が送信待ち・止まっているため、申し送りにできません（届いてから押してください）。'
                                        : busy
                                          ? '保存している間は、申し送りにできません。'
                                          : null,
                            })}
                          </td>
                        </tr>
                        {detail ? (
                          <tr className={`${rowBg} border-b border-border`}>
                            {/* 知らせの行は表の幅を広げない（バイタル一括と同じ形）。幅0＋最小100% の箱で表の幅の計算から外し、
                                文は表の枠の幅で折り返して、横スクロールしても左に残す（sticky） */}
                            {/* 2026-11-10 計画D: 申し送りの列を足したので 6 */}
                            <td colSpan={6} className="p-0">
                              <div className="w-0 min-w-full">
                                <div className="sticky left-0 space-y-1 px-2 pb-2" style={{ maxWidth: tableBoxWidth > 0 ? tableBoxWidth : undefined }}>
                                  {stoppedNote ? msgBox({ tone: 'warn', text: MSG_STOPPED }) : null}
                                  {m !== null ? msgBox(m) : null}
                                  {markNote}
                                </div>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {/* 連絡帳の記載（2026-11-18 親の決定・仮置き）: 表のすぐ下に、表と同じ方ごとの今の文と〔書く〕／〔直す〕（表の幅・列は変えない）。
                押せない時の理由の帯もこの中に出す */}
            <DaycareContactSectionList fields={CONTACT_FIELDS_HERE} residentIds={targets} nameOf={nameOf} contacts={contacts} onOpen={setContactFor} />
          </>
        )}
        {outside.length > 0 ? (
          <div className="space-y-1 border-t border-border pt-2">
            <h3 className="text-lg font-bold text-ink">対象者でない方の記録（{outside.length}件）</h3>
            <p className="text-sm text-ink2">休みにした方・入院中の方などの記録です。来ていない方の記録なら、開いて取り消してください。</p>
            <ul className="divide-y divide-border">
              {outside.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-gap py-2">
                  <p className="min-w-0 text-base text-ink">
                    <span className="font-bold">{nameOf(s.resident_id)}</span> {sessionText(s)}
                  </p>
                  <button type="button" disabled={busy} onClick={() => openRow(s)} className={btn} aria-label={`${nameOf(s.resident_id)}さんの機能訓練の記録を開く（対象者でない方）`}>
                    記録を開く
                  </button>
                </li>
              ))}
            </ul>
            {rowMsg !== null && rowMsg.day === day && outside.some((s) => s.resident_id === rowMsg.rid) ? msgBox(rowMsg.msg) : null}
          </div>
        ) : null}
      </section>

      <section aria-labelledby="h-staffing" className="space-y-2 rounded-lg border border-border bg-surface p-2">
        <h2 id="h-staffing" className="text-lg font-bold leading-tight text-ink">
          その日の配置
        </h2>
        {data.staffing === null && !missing ? (
          <p role="alert" className="rounded border border-danger bg-danger-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>
            {MSG_STAFFING_UNREAD}
          </p>
        ) : null}
        {data.staffing !== null && trainers.length === 0 ? (
          <p role="status" className="rounded border border-warn bg-warn-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>この日の機能訓練指導員の配置が記録されていません。
          </p>
        ) : null}
        {dual.length > 0 ? (
          <p role="status" className="rounded border border-warn bg-warn-bg p-2 text-base text-ink">
            <span aria-hidden="true">▲ </span>
            {dual.map((id) => `${staffName(id)}さん`).join('・')}は、機能訓練指導員と看護職員の両方に入っています。兼務の時は時間帯を分けて書いてください。
          </p>
        ) : null}
        {staffingShown.length > 0 ? (
          <ul className="divide-y divide-border">
            {STAFFING_ROLES.flatMap((r) => staffingShown.filter((s) => s.role === r)).map((s) => {
              const p = s.id > 0 ? pendingRow('daycare_staffing', s.id) : undefined
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-gap py-2">
                  <p className="text-base text-ink">
                    <span className="font-bold">{STAFFING_ROLE_LABEL[s.role]}</span> {staffName(s.staff_id)}
                    {staffingTimeText(s) !== '' ? <span className="ml-2 text-ink2">{staffingTimeText(s)}</span> : null}
                    {s.id < 0 ? <span className="ml-2 text-sm text-warn">（送信待ち）</span> : null}
                    {p !== undefined ? (
                      <span className="ml-2 text-sm text-warn">（{p.stopped ? '止まっています' : p.kind === 'update' && p.deleted ? '外す・送信待ち' : '送信待ち'}）</span>
                    ) : null}
                  </p>
                  {s.id > 0 ? (
                    <button type="button" disabled={!canWrite || busy} onClick={() => setDelStaff(s)} className={btn} aria-label={`${STAFFING_ROLE_LABEL[s.role]} ${staffName(s.staff_id)}さんを配置から外す`}>
                      外す
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ) : null}
        {/* 前回の配置を写す（2026-12-31 案A）: その日の配置が1件も無く、14日までさかのぼって写す元がある時だけ */}
        {copyButton !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {copyButton}
            <span className="text-sm text-ink2">中身を確かめてから写します。</span>
          </div>
        ) : null}
        {/* min-w-0: fieldset は既定で中身の最小幅より狭くならず、選択欄の長い氏名に引っぱられて横にはみ出した（積み残し 47） */}
        <fieldset className="min-w-0 space-y-2" disabled={!canWrite || busy}>
          <legend className="text-base font-bold text-ink">配置に入れる</legend>
          <div className="flex flex-wrap gap-gap" role="group" aria-label="役割">
            {STAFFING_ROLES.map((r) => (
              <button key={r} type="button" aria-pressed={addRole === r} onClick={() => setAddRole(r)} className={chipCls(addRole === r)}>
                {addRole === r ? <span aria-hidden="true">✓ </span> : null}
                {STAFFING_ROLE_LABEL[r]}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-gap">
            <label className="min-w-0 max-w-full text-sm text-ink2">
              職員
              <select value={addStaffId} onChange={(e) => setAddStaffId(e.target.value)} className="mt-1 block min-h-tap max-w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink">
                <option value="">選んでください</option>
                {staffList.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm text-ink2">
              から（任意）
              <input type="time" value={addFrom} onChange={(e) => setAddFrom(e.target.value)} className="mt-1 block min-h-tap rounded border border-border-strong bg-surface px-2 text-lg text-ink" />
            </label>
            <label className="text-sm text-ink2">
              まで（任意）
              <input type="time" value={addTo} onChange={(e) => setAddTo(e.target.value)} className="mt-1 block min-h-tap rounded border border-border-strong bg-surface px-2 text-lg text-ink" />
            </label>
            <button type="button" disabled={addStaffId === ''} onClick={() => void addStaffing()} className={primaryBtn}>
              配置に入れる
            </button>
          </div>
        </fieldset>
        {staffMsg !== null && staffMsg.day === day ? msgBox(staffMsg.msg) : null}
      </section>

      <DaycareReviewDueSection
        today={today}
        residents={residents}
        copy={data.copy}
        role={role}
        actorId={actorId}
        blockedReason={homeVisitBlocked()}
        onSynced={scheduleReload}
        scope={week}
        arrived={targets}
      />

      <DaycareHomeVisitSection
        today={today}
        residents={residents}
        targets={targets}
        staff={staff}
        actorId={actorId}
        blockedReason={homeVisitBlocked()}
        refreshKey={dataTick}
        scope={week}
      />

      <ModalShell open={ed !== null} label={ed?.row === null ? '機能訓練を記録する' : '機能訓練の記録'} onClose={tryClose}>
        {editorPane}
      </ModalShell>
      {delSessionDialog}
      <ConfirmDialog
        open={delStaff !== null}
        title="配置から外しますか"
        body={delStaff === null ? '' : `${STAFFING_ROLE_LABEL[delStaff.role]} ${staffName(delStaff.staff_id)}さん${staffingTimeText(delStaff) !== '' ? `（${staffingTimeText(delStaff)}）` : ''}を、この日の配置から外します。`}
        confirmLabel="外す"
        danger
        onConfirm={() => void removeStaffing()}
        onCancel={() => setDelStaff(null)}
      />
      {copyDialog}
      <ModalShell open={bulk !== null} label="まとめて完了にする" onClose={closeBulk}>
        {bulk !== null && bulk.result !== undefined ? (
          <>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <h2 className="text-lg font-bold text-ink">まとめて完了の結果</h2>
              {msgBox({ tone: bulk.result.ok ? 'info' : 'warn', text: bulk.result.text })}
              {bulk.result.groups !== '' ? <p className="text-sm text-ink2">入った組と開始時刻: {bulk.result.groups}</p> : null}
              {bulk.result.saved.length > 0 ? (
                <ul className="divide-y divide-border" aria-label="完了にした方">
                  {bulk.result.saved.map((row) => {
                    const gone = bulk.result?.undone.includes(row.id) === true
                    return (
                      <li key={row.id} className="flex flex-wrap items-center justify-between gap-gap py-1">
                        <p className="min-w-0 text-base text-ink">
                          <span className="font-bold">{nameOf(row.resident_id)}</span>
                          <span className="ml-2 text-ink2">{gone ? '元に戻しました' : `開始 ${row.started_at.replace(/^0(\d)/, '$1')}・${row.duration_min ?? '—'}分 ${row.program}`}</span>
                        </p>
                        <button type="button" disabled={busy || gone} onClick={() => void undoBulkRow(row)} className={btn} aria-label={`${nameOf(row.resident_id)}さんの機能訓練の記録を元に戻す`}>
                          元に戻す
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : null}
              {rowMsg !== null && rowMsg.day === bulk.day && bulk.result.saved.some((r) => r.resident_id === rowMsg.rid) ? msgBox(rowMsg.msg) : null}
            </div>
            <div className="flex justify-end border-t border-border p-4">
              <button type="button" disabled={busy} onClick={closeBulk} className={btn}>
                閉じる
              </button>
            </div>
          </>
        ) : bulk !== null ? (
          <>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <h2 className="text-lg font-bold text-ink">まとめて完了にする（{fmtDayLabel(bulk.day)}）</h2>
              <p className="text-base font-bold leading-snug text-ink">{MSG_BULK_LEAD}</p>
              <p className="text-sm leading-snug text-ink2">
                前回と同じ内容・{TRAINING_DEFAULT_MIN}分・その時刻の配置の機能訓練指導員で記録します。
              </p>
              {bulkFirstN > 0 ? (
                <fieldset disabled={busy} className="min-w-0 space-y-1 rounded border border-border p-2">
                  <legend className="px-1 text-sm font-bold text-ink">前回の記録が無い方（{bulkFirstN}名）も選ぶ時は、内容を選ぶ</legend>
                  <div className="flex flex-wrap gap-gap">
                    {TRAINING_PROGRAM_CHIPS.map((c) => (
                      <button key={c} type="button" aria-pressed={bulk.program === c} onClick={() => setBulk((cur) => (cur === null ? cur : { ...cur, program: cur.program === c ? null : c }))} className={chipCls(bulk.program === c)}>
                        {bulk.program === c ? <span aria-hidden="true">✓ </span> : null}
                        {c}
                      </button>
                    ))}
                  </div>
                  <p className="text-sm text-ink2">{bulk.program === null ? '選ばなければ、前回の記録がある方だけが下に並びます。' : `前回の記録が無い方は「${bulk.program}」で並びます（前回がある方は前回の内容のまま）。もう一度押すと外れます。`}</p>
                </fieldset>
              ) : null}
              {bulkShown !== null && bulkShown.picks.length > 0 ? (
                <section aria-label="組と開始時刻" className="space-y-2 rounded border border-border-strong p-2">
                  <h3 className="text-base font-bold text-ink">組と開始時刻（選んだ {bulkOn.length}名）</h3>
                  <p className="text-sm text-ink2">初めの時刻は、この窓を開いた時刻に最後の組が終わる形で入れています</p>
                  <ul className="space-y-2">
                    {bulkGroupsShown.map((g) => {
                      const err = groupErrorText(g)
                      return (
                        <li key={g.index} className={`rounded border p-2 ${err !== null ? 'border-danger bg-danger-bg' : 'border-border'}`}>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-base font-bold text-ink">
                              {g.index + 1}組目（{g.members.length}名）
                            </span>
                            <label className="flex items-center gap-2 text-sm text-ink2">
                              開始
                              <input
                                type="time"
                                value={g.start}
                                disabled={busy}
                                onChange={(e) => setGroupTime(g.index, e.target.value)}
                                aria-label={`${g.index + 1}組目の開始時刻`}
                                aria-invalid={err !== null}
                                aria-describedby={err !== null ? `tr-bulk-g${g.index}` : undefined}
                                className="min-h-tap rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                              />
                            </label>
                            <span className="text-sm text-ink2">
                              {TRAINING_DEFAULT_MIN}分{g.instructor_id !== null ? `・指導員 ${staffName(g.instructor_id)}` : ''}
                            </span>
                            {g.edited ? (
                              <>
                                <span className="rounded border border-border-strong px-1 text-sm font-bold text-ink">
                                  <span aria-hidden="true">✎ </span>直した時刻
                                </span>
                                <button type="button" disabled={busy} onClick={() => resetGroupTime(g.index)} className={btn} aria-label={`${g.index + 1}組目の開始時刻を自動に戻す`}>
                                  自動に戻す
                                </button>
                              </>
                            ) : null}
                          </div>
                          <p className="text-sm leading-snug text-ink2">{g.members.length > 0 ? g.members.map((m) => nameOf(m.residentId)).join('・') : '下の一覧から、行った方を選んでください。'}</p>
                          {err !== null ? (
                            <p id={`tr-bulk-g${g.index}`} role="alert" className="text-sm font-bold text-danger">
                              <span aria-hidden="true">▲ </span>
                              {err}
                            </p>
                          ) : null}
                          {g.overlaps.length > 0 ? (
                            <p role="status" className="rounded border border-warn bg-warn-bg px-1 text-sm font-bold text-ink">
                              <span aria-hidden="true">⚠ </span>
                              {g.overlaps.map((i) => `${i + 1}組目`).join('・')}と時間が重なっています（同じ指導員）。
                            </p>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                  {bulkDisorder ? (
                    <p role="status" className="text-sm font-bold text-ink">
                      <span aria-hidden="true">⚠ </span>組の時刻の順が前後しています。
                    </p>
                  ) : null}
                  {bulkGroups.length > 1 ? (
                    <button
                      type="button"
                      disabled={busy || bulkGroups[0].error?.kind === 'time'}
                      onClick={() => setEdited((cur) => bulkAlignAfterFirst(cur.base, cur.edited, bulkGroups.length, cur.chain === true), true)}
                      className={btn}
                    >
                      後ろの組を{TRAINING_DEFAULT_MIN}分ずつにそろえる
                    </button>
                  ) : null}
                </section>
              ) : null}
              {bulkShown !== null && bulkShown.picks.length > 0 ? (
                <>
                  <div className="flex flex-wrap gap-gap">
                    <button type="button" disabled={busy || bulkOn.length === bulkShown.picks.length} onClick={() => setBulk((cur) => (cur === null ? cur : { ...cur, on: bulkShown.picks.map((x) => x.residentId) }))} className={btn}>
                      全員を選ぶ（{bulkShown.picks.length}名）
                    </button>
                    <button type="button" disabled={busy || bulkOn.length === 0} onClick={() => setBulk((cur) => (cur === null ? cur : { ...cur, on: [], edited: {}, chain: undefined, confirmedKey: '' }))} className={btn}>
                      選択を外す
                    </button>
                  </div>
                  <ul className="space-y-1" aria-label="まとめて完了にする方">
                    {bulkShown.picks.map((x) => {
                      const g = groupOf(x.residentId)
                      const on = g !== undefined
                      const ids = bulkOn.map((y) => y.residentId)
                      return (
                        <li key={x.residentId}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            disabled={busy}
                            onClick={() => setBulk((cur) => (cur === null ? cur : { ...cur, on: bulkDoneToggle(ids, x.residentId) }))}
                            className={`flex min-h-tap w-full items-start gap-2 rounded border px-2 py-1 text-left ${on ? 'border-2 border-primary bg-surface' : 'border-border-strong bg-surface'}`}
                          >
                            <span aria-hidden="true" className={`w-6 shrink-0 text-lg font-bold leading-tight ${on ? 'text-primary' : 'text-ink3'}`}>
                              {on ? '✔︎' : '□'}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-base font-bold leading-tight text-ink">
                                {nameOf(x.residentId)}
                                {g !== undefined ? (
                                  <span className="ml-2 text-sm font-bold text-primary">
                                    {g.index + 1}組目{g.start !== '' ? `・${timeShort(g.start)}` : ''}
                                  </span>
                                ) : null}
                              </span>
                              <span className="block text-sm leading-tight text-ink2">
                                {x.fromPrevious ? '前回と同じ' : '選んだ内容'}: {x.program}
                              </span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </>
              ) : (
                <p className="text-base text-ink">{bulkFirstN > 0 ? '前回の記録がある方がいません。上で内容を選ぶと、前回の記録が無い方を選べます。' : 'まとめて完了にできる方がいません。'}</p>
              )}
            </div>
            {bulkBlocked || bulkAsk || bulkOverlapN > 0 ? (
              <div className="space-y-1 border-t border-border px-4 pt-2">
                {bulkAsk ? (
                  <div role="alert" className="flex flex-wrap items-center gap-gap rounded border border-warn bg-warn-bg p-2">
                    <p className="min-w-0 flex-1 text-sm font-bold text-ink">
                      <span aria-hidden="true">▲ </span>
                      {MSG_BULK_MEMBERS}
                    </p>
                    <button type="button" disabled={busy} onClick={() => setBulk((cur) => (cur === null ? cur : { ...cur, confirmedKey: bulkKey }))} className={btn}>
                      確かめました
                    </button>
                  </div>
                ) : null}
                {bulkBlocked ? (
                  <p role="status" className="text-sm text-ink">
                    <span aria-hidden="true">▲ </span>入れられない組があります。上の「組と開始時刻」の赤い所を直してください。
                  </p>
                ) : null}
                {bulkOverlapN > 0 ? (
                  <p role="status" className="text-sm font-bold text-ink">
                    <span aria-hidden="true">⚠ </span>時間が重なる組が {bulkOverlapN} 組あります。
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className={`flex flex-wrap items-center justify-end gap-gap p-4 ${bulkBlocked || bulkAsk || bulkOverlapN > 0 ? '' : 'border-t border-border'}`}>
              <button type="button" disabled={busy} onClick={closeBulk} className={btn}>
                閉じる
              </button>
              <button type="button" disabled={!canWrite || busy || bulkOn.length === 0 || bulkBlocked || bulkAsk} onClick={() => void runBulk()} className={primaryBtn}>
                {busy ? '記録しています…' : `選んだ ${bulkOn.length}名を完了にする`}
              </button>
            </div>
          </>
        ) : null}
      </ModalShell>
      {marks.dialogs}
      <DaycareContactSectionDialog
        residentId={contactFor}
        name={contactFor === null ? '' : nameOf(contactFor)}
        day={day}
        today={today}
        fields={CONTACT_FIELDS_HERE}
        actorId={actorId}
        contacts={contacts}
        onClose={() => setContactFor(null)}
      />
      {toast}
    </div>
  )
}
