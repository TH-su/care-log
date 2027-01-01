// デイ（せせらぎ）段階2b: 活動・レクをまとめて記録する画面（/record/daycare/bulk・?day= で業務日）。
// 2026-10-22 代表者承認・段階2の計画 v1 の 1.1（まとめて記録）／1.2（活動〔全員〕は2タップ）。
//
// ・2026-10-26（2回目・§9.3・§9.4）: バイタル一括と同じ「1行1人の表」にした。それまでの上の区画（活動を1つ選ぶチップ・
//   入れる方のチェック・〔チェックした n人に入れる〕）と下の「1人ずつの活動」の一覧は、この表が同じ役をする
// ・行: 一括の画面と同じ方（予定の方のうち休み・入院中を除く全員と予定外で来た方＝activityTargets・2026-10-24 §9.4 の4）。並びは五十音のまま
// ・列: 氏名（左に残す）｜定型の7つ（DAYCARE_ACTIVITY_CHIPS の順）｜その他（自由入力の項目を小さなボタンで並べ、末尾に〔＋〕）
// ・枠を押すたびに 無し → 参加 → 一部 → 見学 → 不参加 → 消す（nextParticipation）。消した時は確かめを挟まず、トーストの〔元に戻す〕で
//   消す前の度合いに戻す（取り消しが送信待ちの時も出す。db.ts が取り消しの後に送る＝activityDeletePending）。
//   トーストが出ている間に続けて消した分は、1つのトーストでまとめて戻す（2件目を消しても1件目を戻せる＝反証 中1）
// ・到着の記録の有無で入力を止めない・確かめも挟まない（2026-12-16 本人指示: 休みの方は今日の画面で休みにするので、それ以外の方は
//   来ている前提。後から書き足す・直すこともあるため、いつでも入れられるようにする。それまでの「まだ到着していません。記録しますか」は外した）
// ・列の見出しを押すと、表に出ている方（休み・入院中を除く）のうち、その項目の記録の無い方にまとめて「参加」で入れる（columnFillTargets・確かめの小窓つき）。
//   もう記録がある方は変えない
// ・2026-12-25 本人指示: その小窓に〔空に戻す〕を置く（間違って全員に入れた時に列をまとめて空にする）。人数と度合いの内訳を確かめてから、
//   1人ずつ softDeleteDaycareActivity で取り消す。戻す時は同じトーストの〔元に戻す〕で全員分。記録の無い方がいない列は、すぐ〔空に戻す〕の確かめを出す
// ・送信待ちの重ね方・合流・食い違い・知らせの文は1人の画面の活動の欄（DaycareActivitySection）と同じ。送信待ちの追加・修正・
//   取り消しの枠は届くまで押せない。保存中の枠も押せない（前の保存の結果＝新しい rev の行の上に次を送る）
// ・保存は1人ずつ insertDaycareActivity・updateDaycareActivity・softDeleteDaycareActivity（2台で同じレクを入れても、同じ度合いなら
//   1行に合流・違えば「先に記録があります」）
// ・画面の名前は「活動一括」（2026-10-24 §9.4。それまでは「活動をまとめて」。ルートと切り替えの key は変えない）
// ・入力解禁は活動だけの旗 input_enabled_daycare_activity。表が無い DB は「設定待ち」
// ・端末に業務データを残さない（localStorage を使わない）。送り先（人・日・項目）は押した時に固定する
// ・2026-11-10 計画D: 行の右に「⚐ 申し送り」（ワンタップ・DaycareNoteMarkDay.tsx）。その日の活動（サーバーの行）をまとめた文で区分「デイ」の
//   申し送りを1件作る。印の読み込みはその日の全員分を1本（購読は足さない）。申し送りへの書き込みは印の部品の中だけ

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  DbError,
  FORBIDDEN_REASON,
  OUTDATED_REASON,
  fetchAllResidents,
  fetchDaycareActivities,
  fetchDaycareAttendance,
  fetchDaycareDay,
  fetchDaycarePlan,
  getKindInputGate,
  insertDaycareActivity,
  isActivityMissingError,
  isQueuePersisted,
  isSelfWrite,
  kindBlockedMessage,
  pendingActivityOps,
  queuePending,
  queueSubscribe,
  softDeleteDaycareActivity,
  subscribeDaycareActivityChanges,
  subscribeDaycareChanges,
  updateDaycareActivity,
} from '../lib/db'
import type { PendingActivityOp } from '../lib/db'
import { RecorderBar } from '../components/RecorderBar'
import { useDaycareDayState } from '../hooks/useDaycareDayState'
import { DaycareChangesUnreadNote } from '../components/DaycareTodoPanel'
import { DaycareRowBlankMark, DaycareRowBlankSr, DaycareUnfilledCount } from '../components/DaycareUnfilledCount'
import { ConfirmDialog, ErrorBlock, LoadingBlock, ModalShell, useToast } from '../components/ui'
import { useDaycareNoteMarksDay } from '../components/DaycareNoteMarkDay'
import { DaycareContactEntryButton, DaycareContactSectionDialog } from '../components/DaycareContactSectionDialog'
import { DaycareContactSectionList } from '../components/DaycareContactSectionList'
import { useDaycareContactNotes } from '../hooks/useDaycareContactNotes'
import { contactFieldValue, normalizeNoteText } from '../lib/daycareContact'
import type { ContactSectionField } from '../lib/daycareContact'
import { activityDayMarkText } from '../lib/daycareNoteMark'
import { writeDaycareHandoffFor } from '../lib/daycareHandoff'
import { buildDaycareBoard } from '../lib/daycare'
import {
  ACTIVITY_LABEL_MAX,
  ACTIVITY_PARTICIPATION_LABEL,
  DAYCARE_ACTIVITY_CHIPS,
  activityLabelError,
  activityTargets,
  activitiesOf,
  activityText,
  bulkResultText,
  clearResultText,
  columnClearText,
  columnFillTargets,
  nextParticipation,
  normalizeActivityLabel,
  otherActivitiesOf,
} from '../lib/daycareActivity'
import type { ActivityAddOutcome, ActivityClearOutcome, ActivityParticipation, DaycareActivity } from '../lib/daycareActivity'
import { daycareAheadLimit, personPath, readDaycareDayAhead } from '../lib/daycarePerson'
import {
  DAYCARE_BLANK_CELL_CLS,
  DAYCARE_CATEGORY_CLS,
  activityCellsFilled,
  activityShownCells,
  bulkBlankSummary,
  daycareCameMark,
  daycareRowTone,
  recordBlankFields,
} from '../lib/daycareProgress'
import { addDays, fmtDayLabel, todayIso } from '../lib/format'
import type { DaycareAttendance, DaycareDay, DaycarePlanRow, DaycarePlanSource, Resident, Staff } from '../lib/types'
import { careNotesPath } from '../lib/daycareRoutes'
import { useTableFit } from '../lib/useTableFit'
import { undoActionSeq } from '../lib/undoKey'
import { DaycareNav } from './DaycarePage'

const ERR_LOAD = 'デイの記録を読み込めませんでした。通信状態を確認して、再試行してください。'
const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから入れてください。'
const MSG_GATE_UNKNOWN =
  'デイの活動の記録を使える期間かどうかを確認できませんでした（通信エラー）。電波状態を確認して、再試行してください。記録の閲覧はこのままできます。'
const MSG_MISSING = 'デイの活動の記録はまだ使えません（サーバー側の設定待ち）。管理者に連絡してください。'
// 送信待ちの文は1人の画面の活動の欄（DaycareActivitySection）と同じ
const MSG_QUEUED = '電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'
const MSG_NOT_PERSISTED =
  '送信できませんでした。この端末にも保存できていません（保存領域の空きが不足している可能性があります）。この画面を閉じずに、電波が戻ってからもう一度押してください。'

/** まとめて記録の画面のルート（業務日は ?day= で持つ。今日は付けない） */
export function bulkPath(day: string, today: string): string {
  return `/record/daycare/bulk${day === today ? '' : `?day=${day}`}`
}

interface BulkData {
  day: string
  planRows: DaycarePlanRow[]
  planSource: DaycarePlanSource
  attendance: DaycareAttendance[]
  /** null＝読めない（表が無い・通信エラー） */
  activities: DaycareActivity[] | null
  activityMissing: boolean
}

/** 行の下の一言（key＝`${rid}:${day}`）。queued＝送信待ちにした旨（その方・その日の送信待ちが無くなったら外す） */
type Msg = { tone: 'info' | 'warn' | 'danger'; text: string; queued?: true }
type AddOp = Extract<PendingActivityOp, { kind: 'add' }>
type UpdOp = Extract<PendingActivityOp, { kind: 'update' }>

/** 表の枠1つ（その方・その日・その項目）の様子 */
interface Cell {
  /** サーバーの行（生きている行）。無ければ null */
  row: DaycareActivity | null
  /** 枠に出す度合い（送信待ちの変更・追加を重ねた値）。null＝記録なし */
  shown: ActivityParticipation | null
  /** 送信待ち（追加・度合いの変更・取り消し）。届くまで押せない */
  waiting: boolean
  /** 取り消しの送信待ち（届くまで同じ項目は入れられない） */
  deleting: boolean
  /** 押せない（送信待ち・止まった追加だけで行が無い） */
  locked: boolean
  /** 止まった送信待ちの知らせ（▲。行の下に出す）。止まった変更と止まった追加が両方ある時は両方（1人の画面の活動の欄と同じ）。無ければ空 */
  stopped: string[]
}

/** 〔元に戻す〕で戻す1件（人・日・項目・消す前の度合いは消した時に固定する） */
interface UndoItem {
  rid: number
  day: string
  label: string
  before: ActivityParticipation
  name: string
  queued: boolean
  /** 消す操作の番号（応答を待つ間に別の操作をしたら、知らせを Command＋Z の対象にしない・lib/undoKey.ts）。offerUndoFromNow が付ける */
  since?: number
}
/** 〔元に戻す〕のトーストが出ている長さ（ui.tsx の TOAST_UNDO_MS と同じ）。この間に続けて消した分は1つのトーストでまとめて戻す */
const UNDO_WINDOW_MS = 8000

const toneCls: Record<Msg['tone'], string> = {
  info: 'border-primary bg-surface',
  warn: 'border-warn bg-warn-bg',
  danger: 'border-danger bg-danger-bg',
}

export interface DaycareActivityBulkPageProps {
  staff?: Staff[] | null
  actorId?: number | null
}

/** この画面から書く連絡帳の欄（2026-11-18 代表者の決定: 行動・ご様子の欄は活動の画面に置く） */
const CONTACT_FIELDS_HERE: readonly ContactSectionField[] = ['activity_note', 'behavior_note']

export function DaycareActivityBulkPage({ staff = undefined, actorId = null }: DaycareActivityBulkPageProps = {}) {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const [today, setToday] = useState(todayIso())
  const day = readDaycareDayAhead(search.get('day'), today)
  const [data, setData] = useState<BulkData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [residents, setResidents] = useState<Resident[]>([])
  const [gate, setGate] = useState<{ value: boolean; observed: boolean; forbidden?: true; outdated?: true } | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{ day: string; tone: 'info' | 'warn'; text: string } | null>(null)
  const [pending, setPending] = useState<PendingActivityOp[]>(() => pendingActivityOps())
  /** 保存中（応答待ち）の枠（`${day}:${rid}:${label}`）。その枠は押せない */
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [msgs, setMsgs] = useState<Map<string, Msg>>(new Map())
  /** 列の見出しの確かめの小窓（入れる項目） */
  const [fillAsk, setFillAsk] = useState<string | null>(null)
  /** 〔空に戻す〕の確かめの小窓（空にする項目） */
  const [clearAsk, setClearAsk] = useState<string | null>(null)
  /** ほかの活動を入れる小窓（rid=null は「その他」の見出しから＝まとめて入れる） */
  const [otherAsk, setOtherAsk] = useState<{ rid: number | null; day: string } | null>(null)
  const [otherText, setOtherText] = useState('')
  const otherInput = useRef<HTMLInputElement>(null)
  /** 〔元に戻す〕のまとまり（トーストが出ている間に続けて消した分。2件目を消しても1件目を戻せるように＝反証 中1） */
  const undoBatch = useRef<{ at: number; items: UndoItem[] }>({ at: 0, items: [] })
  const { toast, show } = useToast()
  const genRef = useRef(0)
  /** いま走っている読み直しが静かな読み直し（他の端末の変更・送信待ちの減り）の時、その gen。書けた時に捨てるのに使う */
  const quietGen = useRef<number | null>(null)
  const dayRef = useRef(day)
  dayRef.current = day
  /** いまの記録者（〔元に戻す〕は消した時の画面の関数で走るので、記録者は押した時の値を ref から読む＝確認の反証 軽3） */
  const actorRef = useRef(actorId)
  actorRef.current = actorId
  // 連絡帳の項目ごとの記載（2026-11-18 本人指示）: その日の連絡帳の行（行のボタンの「✓」）と、書く小窓を開いている方
  const contacts = useDaycareContactNotes(day, reloadKey)
  const [contactFor, setContactFor] = useState<number | null>(null)
  // 日を変えたら小窓を閉じる（ほかの日の方へ書かない）
  useEffect(() => setContactFor(null), [day])
  /** その方の連絡帳に、この画面の欄のどれかが書いてあるか */
  const contactWritten = (rid: number): boolean => {
    const n = contacts.noteOf(rid)
    return CONTACT_FIELDS_HERE.some((f) => normalizeNoteText(contactFieldValue(n, f)) !== null)
  }

  useEffect(() => {
    const t = window.setInterval(() => setToday(todayIso()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    let alive = true
    setGate(null)
    getKindInputGate('daycare_activity')
      .then((g) => alive && setGate(g))
      .catch(() => alive && setGate({ value: false, observed: false }))
    fetchAllResidents()
      .then((all) => alive && setResidents(all))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [reloadKey])

  const load = useCallback(async (target: string, quiet: boolean) => {
    const gen = ++genRef.current
    quietGen.current = quiet ? gen : null
    if (!quiet) {
      setLoading(true)
      setError(null)
    }
    try {
      let snapshot: DaycareDay | null = null
      let missing = false
      try {
        snapshot = await fetchDaycareDay(target)
      } catch (e) {
        if (e instanceof DbError && e.kind === 'server') missing = true
        else throw e
      }
      const usable = snapshot !== null && snapshot.plan_source !== 'unknown'
      let activityMissing = false
      const [plan, attendance, activities] = await Promise.all([
        usable ? Promise.resolve(null) : fetchDaycarePlan(target),
        missing ? Promise.resolve([] as DaycareAttendance[]) : fetchDaycareAttendance(target),
        fetchDaycareActivities(target).catch((e: unknown) => {
          if (isActivityMissingError(e)) activityMissing = true
          return null
        }),
      ])
      if (gen !== genRef.current || target !== dayRef.current) return
      setData({
        day: target,
        planRows: usable && snapshot !== null ? snapshot.plan_rows : (plan?.rows ?? []),
        planSource: usable && snapshot !== null ? snapshot.plan_source : (plan?.source ?? 'unknown'),
        attendance,
        activities,
        activityMissing,
      })
      setError(null)
    } catch {
      if (gen !== genRef.current) return
      if (!quiet) setError(ERR_LOAD)
    } finally {
      if (gen === genRef.current) {
        setLoading(false)
        quietGen.current = null
      }
    }
  }, [])

  // 日の切り替えと〔最新に更新〕: その場限りの一言・小窓は外して読み直す（送信待ちの重ね表示は送信待ちから出し直す）
  useEffect(() => {
    setResult(null)
    setMsgs(new Map())
    setFillAsk(null)
    setClearAsk(null)
    setOtherAsk(null)
    void load(day, false)
  }, [day, reloadKey, load])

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
    const offB = subscribeDaycareActivityChanges(onChange)
    let last = queuePending()
    const offQ = queueSubscribe((n) => {
      setPending(pendingActivityOps())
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

  // 送信待ちにした旨の一言は、その方・その日の送信待ち（止まっていない分）が無くなったら外す（1人の画面の活動の欄と同じ）
  useEffect(() => {
    setMsgs((cur) => {
      let next: Map<string, Msg> | null = null
      for (const [k, m] of cur) {
        if (m.queued !== true) continue
        const [ridText, d] = k.split(':')
        const rid = Number(ridText)
        const ids = new Set((data?.activities ?? []).filter((a) => a.resident_id === rid && a.day === d).map((a) => a.id))
        const still = pending.some((p) => (p.stopped ? false : p.kind === 'add' ? p.residentId === rid && p.day === d : ids.has(p.rowId)))
        if (!still) {
          next = next ?? new Map(cur)
          next.delete(k)
        }
      }
      return next ?? cur
    })
  }, [pending, data])

  // ── 表の横スクロールの枠（バイタル一括と同じ）。表が枠より広い（横にスクロールできる）時だけ手がかりを出す ──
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
  const targets = board === null ? [] : activityTargets(board.rows)
  const nameOf = (id: number) => residents.find((r) => r.id === id)?.name ?? `利用者ID ${id}`
  const missing = data?.activityMissing ?? false
  const canWrite = gate !== null && gate.observed && gate.value === true && !missing && data !== null && data.activities !== null
  const rowOf = (rid: number) => board?.rows.find((r) => r.residentId === rid)

  // その日のサーバーの行（`${rid}\t${label}` → 行）と、この端末の送信待ちの重ね（1人の画面の活動の欄の shown を全員分に広げたもの）
  const rowsByKey = useMemo(() => {
    const m = new Map<string, DaycareActivity>()
    for (const a of data?.activities ?? []) if (a.day === day) m.set(`${a.resident_id}\t${a.label}`, a)
    return m
  }, [data, day])
  const overlay = useMemo(() => {
    const upd = new Map<number, UpdOp>()
    const stoppedUpd = new Map<number, UpdOp>()
    for (const p of pending) {
      if (p.kind !== 'update') continue
      if (p.stopped) stoppedUpd.set(p.rowId, p)
      else upd.set(p.rowId, p)
    }
    const adds = pending.filter((p): p is AddOp => p.kind === 'add' && p.day === day)
    return { upd, stoppedUpd, adds }
  }, [pending, day])

  const stoppedAddText = (label: string, p: AddOp) =>
    `「${label}」は、他の端末の記録と食い違って止まっています（この端末で押した度合い: ${ACTIVITY_PARTICIPATION_LABEL[p.participation]}）。設定の「送れていない記録」で確かめてください。`
  const stoppedUpdText = (label: string, p: UpdOp) =>
    `${
      p.deleted
        ? `「${label}」の、この端末の取り消しは、他の端末の変更と食い違って止まっています（送っていません）。`
        : `「${label}」で、この端末で押した〔${p.participation === null ? '変更' : ACTIVITY_PARTICIPATION_LABEL[p.participation]}〕は、他の端末の変更と食い違って止まっています（送っていません）。`
    }枠の度合いはサーバーの値です。設定の「送れていない記録」で確かめてください。`

  const cellOf = (rid: number, label: string): Cell => {
    const a = rowsByKey.get(`${rid}\t${label}`) ?? null
    const mine = overlay.adds.filter((p) => p.residentId === rid && p.label === label)
    const liveAdd = mine.find((p) => !p.stopped)
    const stoppedAdd = mine.find((p) => p.stopped)
    const addNote = stoppedAdd === undefined ? [] : [stoppedAddText(label, stoppedAdd)]
    if (a !== null) {
      const p = overlay.upd.get(a.id)
      const st = overlay.stoppedUpd.get(a.id)
      // 止まった度合いの変更・取り消しはサーバーの値で出して行の下で知らせる。止まった追加は、同じ項目の行がサーバーにあっても知らせる
      // （押した人が食い違いに気づけるように）。両方ある時は両方（1人の画面の活動の欄と同じ＝反証 軽8）
      const stopped = [...(st === undefined ? [] : [stoppedUpdText(label, st)]), ...addNote]
      const deleting = p?.deleted === true
      // 取り消しの送信待ちの後に〔元に戻す〕で入れ直した分は、届いた後の度合いで出す（db.ts が取り消しの後に送る）
      if (deleting && liveAdd !== undefined) return { row: a, shown: liveAdd.participation, waiting: true, deleting: false, locked: true, stopped }
      return { row: a, shown: p?.participation ?? a.participation, waiting: p !== undefined, deleting, locked: p !== undefined, stopped }
    }
    // 送信待ちの追加は、まだ載っていない項目だけ重ねる
    if (liveAdd !== undefined) {
      return { row: null, shown: liveAdd.participation, waiting: true, deleting: false, locked: true, stopped: addNote }
    }
    if (stoppedAdd !== undefined) {
      return { row: null, shown: stoppedAdd.participation, waiting: false, deleting: false, locked: true, stopped: addNote }
    }
    return { row: null, shown: null, waiting: false, deleting: false, locked: false, stopped: [] }
  }
  /** その項目の記録（送信待ちの追加・取り消しの送信待ち・保存中＝応答待ちを含む）があるか。列の見出しの一括の相手を選ぶのに使う
   *  （応答待ちの方へ一括で2回目を送らない＝反証 軽5） */
  const has = (rid: number, l: string) =>
    rowsByKey.has(`${rid}\t${l}`) || overlay.adds.some((p) => p.residentId === rid && p.label === l) || busy.has(`${day}:${rid}:${l}`)
  /** 「その他」の列に並べる項目（サーバーの行は入れた順 → まだ載っていない送信待ちの追加） */
  const otherLabelsOf = (rid: number): string[] => {
    const labels = otherActivitiesOf(data?.activities ?? [], rid, day).map((a) => a.label)
    for (const p of overlay.adds) {
      if (p.residentId === rid && !DAYCARE_ACTIVITY_CHIPS.includes(p.label) && !labels.includes(p.label)) labels.push(p.label)
    }
    return labels
  }
  const targetRows = targets.flatMap((rid) => {
    const r = rowOf(rid)
    return r === undefined ? [] : [r]
  })
  const fillTargets = (l: string) => columnFillTargets(targetRows, (rid) => has(rid, l))

  /** 〔空に戻す〕の相手: 表に出ている方のうち、その項目の記録がある方。送信待ち・保存中・止まっている分は送れないので分けて数える */
  const clearTargets = (l: string) => {
    const rows: DaycareActivity[] = []
    let waiting = 0
    for (const rid of targets) {
      const c = cellOf(rid, l)
      if (c.locked || c.stopped.length > 0 || busy.has(`${day}:${rid}:${l}`)) waiting += 1
      else if (c.row !== null) rows.push(c.row)
    }
    return { rows, waiting }
  }

  const precheck = (): string | null => {
    if (missing) return MSG_MISSING
    if (!canWrite) {
      return gate?.forbidden
        ? FORBIDDEN_REASON
        : gate?.outdated
          ? OUTDATED_REASON
          : gate?.observed
            ? kindBlockedMessage('daycare_activity')
            : MSG_GATE_UNKNOWN
    }
    if (actorRef.current === null) return MSG_NO_RECORDER
    return null
  }

  // 申し送りの印（2026-11-10 計画D）。入力が使えるかと理由はこの画面の旗（活動だけの旗）のまま。記録者・19時のロックは部品が見る
  const MSG_NOTE_AHEAD = '先の日の申し送りは、その日になってから作ってください。'
  // 申し送りの印は今日までだけ（先の日の活動から、まだ来ていない日の申し送りを作らない＝反証 中3）
  const marks = useDaycareNoteMarksDay({ day, actorId, canWrite: canWrite && day <= today, blockedReason: !canWrite ? precheck() : day > today ? MSG_NOTE_AHEAD : null, refreshKey: reloadKey, show })

  const say = (key: string, tone: Msg['tone'], text: string, queued = false) =>
    setMsgs((cur) => new Map(cur).set(key, queued ? { tone, text, queued: true } : { tone, text }))
  const clearMsg = (key: string) =>
    setMsgs((cur) => {
      if (!cur.has(key)) return cur
      const next = new Map(cur)
      next.delete(key)
      return next
    })
  const queuedText = () => (isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED)
  const errText = (e: unknown, fallback: string) => (e instanceof DbError ? e.message : fallback)
  const setBusyKey = (k: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev)
      if (on) next.add(k)
      else next.delete(k)
      return next
    })
  /** 書く前に始まった静かな読み直しは、書いた後に返ると書く前の行（古い rev）で上書きするので捨てて、読み直し直す（反証 軽11）。
   *  捨てるのは静かな読み直しだけ（日の切り替え・〔最新に更新〕の読み込みは捨てない） */
  const dropStaleReload = () => {
    if (quietGen.current !== null && quietGen.current === genRef.current) {
      genRef.current += 1
      quietGen.current = null
      scheduleReload()
    }
  }
  /** 書けた行を画面の行に映す（次に押した時は、この新しい rev の行の上に送る） */
  const putRow = (d: string, row: DaycareActivity) => {
    dropStaleReload()
    setData((cur) =>
      cur === null || cur.day !== d || cur.activities === null ? cur : { ...cur, activities: [...cur.activities.filter((x) => x.id !== row.id), row] },
    )
  }
  const dropRow = (d: string, id: number) => {
    dropStaleReload()
    setData((cur) => (cur === null || cur.day !== d || cur.activities === null ? cur : { ...cur, activities: cur.activities.filter((x) => x.id !== id) }))
  }

  /** 1項目を足す（送り先は押した時の人・日に固定）。fromUndo＝〔元に戻す〕（取り消しの送信待ちでも、消す前の度合いで入れ直す） */
  const add = async (rid: number, d: string, rawLabel: string, participation: ActivityParticipation, fromUndo = false): Promise<boolean> => {
    const key = `${rid}:${d}`
    const why = precheck()
    if (why !== null) {
      say(key, 'warn', why)
      return false
    }
    const label = normalizeActivityLabel(rawLabel)
    const bad = activityLabelError(label)
    if (bad !== null) {
      say(key, 'warn', bad)
      return false
    }
    // 取り消しの送信待ちの項目は、届くまで入れない（入れ直すと先の行に合流し、後から届いた取り消しで入れ直しまで消えるため＝2b の反証 中1）。
    // 〔元に戻す〕だけは入れ直す（db.ts は取り消しの送信待ちの行に合流させず、送信待ちに積んで取り消しの後に送る）
    const bk = `${d}:${rid}:${label}`
    if (!fromUndo) {
      const c = cellOf(rid, label)
      if (c.deleting) {
        say(key, 'warn', `「${label}」は取り消しの送信待ちです。取り消しが届いてから入れ直してください。`)
        return false
      }
      // 〔＋〕で、送信待ち（取り消しと〔元に戻す〕の入れ直しの両方を含む）・保存中の項目を入れると、同じ項目の追加が2つ積まれる（反証 軽7）
      if (c.locked || busy.has(bk)) {
        // 止まった送信待ちは届かないので「届いてから」と言わない（確認の反証 軽2）
        say(
          key,
          'warn',
          c.stopped.length > 0 && !c.waiting && !busy.has(bk)
            ? `「${label}」は送れずに止まっています。設定の「送れていない記録」で確かめてください。`
            : `「${label}」は送信待ち・保存中です。届いてから押してください。`,
        )
        return false
      }
    }
    setBusyKey(bk, true)
    try {
      const r = await insertDaycareActivity({ resident_id: rid, day: d, label, participation, recorded_by: actorRef.current })
      if (r.kind === 'queued') {
        setPending(pendingActivityOps())
        say(key, isQueuePersisted() ? 'info' : 'danger', `「${label}」：${queuedText()}`, true)
        return true
      }
      if (r.kind === 'taken') {
        const was = r.row === null ? '' : `（${ACTIVITY_PARTICIPATION_LABEL[r.row.participation]}）`
        say(key, 'warn', `「${label}」は先に記録があります${was}。いまの内容に読み直しました。確かめてから、必要なら度合いを変えてください。`)
        scheduleReload()
        return false
      }
      putRow(d, r.row)
      if (r.kind === 'merged') {
        // 別の端末の記録に合流した: 〔元に戻す〕は出さない（消すと先の端末の記録が消える）
        say(key, 'info', `「${label}」は同じ記録が先にありました（1件にまとめました）。`)
        return true
      }
      clearMsg(key)
      return true
    } catch (e) {
      say(key, 'danger', errText(e, '保存できませんでした。通信状態を確認して、もう一度押してください。'))
      return false
    } finally {
      setBusyKey(bk, false)
    }
  }

  const setParticipation = async (a: DaycareActivity, p: ActivityParticipation) => {
    const key = `${a.resident_id}:${a.day}`
    const why = precheck()
    if (why !== null) {
      say(key, 'warn', why)
      return
    }
    const bk = `${a.day}:${a.resident_id}:${a.label}`
    setBusyKey(bk, true)
    try {
      const r = await updateDaycareActivity(a, { participation: p }, { editedBy: actorId })
      if (r === 'queued') {
        setPending(pendingActivityOps())
        say(key, isQueuePersisted() ? 'info' : 'danger', `「${a.label}」の度合い：${queuedText()}`, true)
      } else if (r === 'conflict') {
        say(key, 'warn', `「${a.label}」は他の端末が先に直していました。最新の内容に読み直しました。確かめてから、もう一度押してください。`)
        scheduleReload()
      } else {
        putRow(a.day, r)
        clearMsg(key)
      }
    } catch (e) {
      say(key, 'danger', errText(e, '保存できませんでした。通信状態を確認して、もう一度押してください。'))
    } finally {
      setBusyKey(bk, false)
    }
  }

  /** 〔元に戻す〕: まとめた分を消す前の度合いで入れ直す。違う日を開いている時・戻せなかった分がある時は、トーストで結果を返す
   *  （行の下の知らせは開いている日にしか見えないため＝反証 軽6） */
  const undoAll = async (items: UndoItem[]) => {
    const failed: UndoItem[] = []
    setResult(null)
    // まとめて戻している間は、枠・列の見出しを押せない（戻す途中の方へ別の度合いを入れない）
    if (items.length > 1) setRunning(true)
    for (const it of items) {
      if (!(await add(it.rid, it.day, it.label, it.before, true))) failed.push(it)
    }
    if (items.length > 1) setRunning(false)
    const away = items.some((it) => it.day !== dayRef.current)
    // 戻している間に別の枠を消して、新しい〔元に戻す〕のトーストが出ている時は置き換えない（その〔元に戻す〕を消さない＝確認の反証 軽1）。
    // 戻せなかった分は add が行の下にも知らせている
    if (undoBatch.current.items.length > 0 && Date.now() - undoBatch.current.at < UNDO_WINDOW_MS) return
    if (failed.length > 0) {
      const f = failed[0]
      show(
        `${f.name}さんの「${f.label}」（${fmtDayLabel(f.day)}）${failed.length > 1 ? `ほか${failed.length - 1}件` : ''}を戻せませんでした。その日を開いて確かめ、もう一度入れてください。`,
      )
    } else if (away) {
      show(items.length === 1 ? `${items[0].name}さんの「${items[0].label}」（${fmtDayLabel(items[0].day)}）を戻しました` : `取り消した活動${items.length}件を戻しました`)
    }
  }
  /** 消した分を〔元に戻す〕のトーストに出す。トーストが出ている間に続けて消した分は、1つのトーストでまとめて戻す（反証 中1） */
  const offerUndo = (...its: UndoItem[]) => {
    const it = its[its.length - 1]
    const now = Date.now()
    const b = undoBatch.current
    const items = now - b.at < UNDO_WINDOW_MS ? [...b.items.filter((x) => !its.some((y) => x.rid === y.rid && x.day === y.day && x.label === y.label)), ...its] : its
    undoBatch.current = { at: now, items }
    const waiting = items.some((x) => x.queued) ? '（送信待ちを含む）' : ''
    show(
      items.length === 1
        ? `${it.name}さんの活動「${it.label}」を取り消しました${it.queued ? '（送信待ち）' : ''}`
        : `活動を${items.length}件取り消しました${waiting}（いちばん新しい分: ${it.name}さんの「${it.label}」）。〔元に戻す〕で${items.length}件とも戻します`,
      () => {
        undoBatch.current = { at: 0, items: [] }
        void undoAll(items)
      },
      // いま応答が返った分の番号で見る
      { since: it.since },
    )
  }

  /** 押した時の操作の番号を付けて offerUndo に渡す（消す処理の頭＝await より前で作る） */
  const offerUndoFromNow = () => {
    const since = undoActionSeq()
    return (...its: UndoItem[]) => offerUndo(...its.map((it) => ({ ...it, since })))
  }

  /** 不参加の次＝消す。確かめは挟まず、トーストの〔元に戻す〕で消す前の度合いに戻す（取り消しが送信待ちの時も出す＝親の補足 2026-10-26） */
  const remove = async (a: DaycareActivity, name: string) => {
    const offerUndo = offerUndoFromNow()
    const key = `${a.resident_id}:${a.day}`
    const why = precheck()
    if (why !== null) {
      say(key, 'warn', why)
      return
    }
    // 戻す先（人・日・項目・度合い）は消す時に固定する
    const item = { rid: a.resident_id, day: a.day, label: a.label, before: a.participation, name }
    const bk = `${a.day}:${a.resident_id}:${a.label}`
    setBusyKey(bk, true)
    try {
      const r = await softDeleteDaycareActivity(a, { editedBy: actorId })
      if (r === 'queued') {
        // 行は落とさない（取り消しが届くまで、列の見出しの一括の相手から外すため＝取り消しの送信待ちは「記録あり」と数える）
        setPending(pendingActivityOps())
        say(key, isQueuePersisted() ? 'info' : 'danger', `「${a.label}」の取り消し：${queuedText()}`, true)
        offerUndo({ ...item, queued: true })
      } else if (r === true) {
        dropRow(a.day, a.id)
        clearMsg(key)
        offerUndo({ ...item, queued: false })
      } else {
        say(key, 'warn', `「${a.label}」は他の端末が先に直していました。最新の内容に読み直しました。確かめてから、もう一度押してください。`)
        scheduleReload()
      }
    } catch (e) {
      say(key, 'danger', errText(e, '取り消せませんでした。通信状態を確認して、もう一度押してください。'))
    } finally {
      setBusyKey(bk, false)
    }
  }

  /** 枠を押した: 無し → 参加 → 一部 → 見学 → 不参加 → 消す（送り先は押した時の人・日・項目に固定） */
  const cycle = async (rid: number, label: string) => {
    const d = day
    const why = precheck()
    if (why !== null) {
      say(`${rid}:${d}`, 'warn', why)
      return
    }
    const cell = cellOf(rid, label)
    if (cell.locked || busy.has(`${d}:${rid}:${label}`)) return
    const a = cell.row
    if (a === null) {
      await add(rid, d, label, 'full')
      return
    }
    const next = nextParticipation(a.participation)
    if (next === null) await remove(a, nameOf(rid))
    else await setParticipation(a, next)
  }

  const openOther = (rid: number | null) => {
    setOtherText('')
    setOtherAsk({ rid, day })
  }
  /** 〔＋〕: 書けない時は理由を出す（到着の有無では止めない） */
  const plusFor = (rid: number) => {
    const why = precheck()
    if (why !== null) {
      say(`${rid}:${day}`, 'warn', why)
      return
    }
    openOther(rid)
  }

  /** 「その他」の見出し: 書けない時は理由を出す。書ける時は項目を入れる小窓（入れた後に askFill と同じ確かめ） */
  const askOther = () => {
    const why = precheck()
    if (why !== null) {
      setResult({ day, tone: 'warn', text: why })
      return
    }
    openOther(null)
  }

  /** 列の見出しを押した: 相手（休み・到着前の入院中を除く、記録の無い方）がいれば確かめの小窓を出す */
  const askFill = (l: string) => {
    const why = precheck()
    if (why !== null) {
      setResult({ day, tone: 'warn', text: why })
      return
    }
    if (fillTargets(l).length === 0) {
      // 記録の無い方がいない（全員に入れた後）: 入れる相手がいないので、すぐ〔空に戻す〕の確かめを出す
      const c = clearTargets(l)
      if (c.rows.length > 0) setClearAsk(l)
      else if (c.waiting > 0) setResult({ day, tone: 'warn', text: clearResultText(l, new Array<ActivityClearOutcome>(c.waiting).fill('waiting')) })
      else setResult({ day, tone: 'info', text: bulkResultText(l, []) })
      return
    }
    setFillAsk(l)
  }

  /** 〔空に戻す〕: その項目の記録を1人ずつ取り消す。消した分は1つのトーストの〔元に戻す〕で全員分を戻せる */
  const runClear = async (l: string) => {
    const offerUndo = offerUndoFromNow()
    setClearAsk(null)
    const d = day
    const why = precheck()
    if (why !== null) {
      setResult({ day: d, tone: 'warn', text: why })
      return
    }
    // 相手は押した時の様子で選び直す（小窓を開いている間に変わった分に合わせる）
    const { rows, waiting } = clearTargets(l)
    const outcomes: ActivityClearOutcome[] = new Array<ActivityClearOutcome>(waiting).fill('waiting')
    const undo: UndoItem[] = []
    setResult(null)
    setRunning(true)
    for (const a of rows) {
      try {
        const r = await softDeleteDaycareActivity(a, { editedBy: actorId })
        if (r === true) {
          outcomes.push('cleared')
          dropRow(d, a.id)
          clearMsg(`${a.resident_id}:${d}`)
        } else if (r === 'queued') outcomes.push('queued')
        else {
          outcomes.push('conflict')
          continue
        }
        undo.push({ rid: a.resident_id, day: d, label: l, before: a.participation, name: nameOf(a.resident_id), queued: r === 'queued' })
      } catch {
        outcomes.push('error')
      }
    }
    setRunning(false)
    setPending(pendingActivityOps())
    const lost = outcomes.includes('queued') && !isQueuePersisted()
    const bad = lost || outcomes.some((o) => o !== 'cleared' && o !== 'queued')
    setResult({ day: d, tone: bad ? 'warn' : 'info', text: `${clearResultText(l, outcomes)}${lost ? MSG_NOT_PERSISTED : ''}` })
    if (undo.length > 0) offerUndo(...undo)
    scheduleReload()
  }

  const runBulk = async (l: string) => {
    setFillAsk(null)
    const d = day
    const why = precheck()
    if (why !== null) {
      setResult({ day: d, tone: 'warn', text: why })
      return
    }
    // 相手は押した時（〔入れる〕）の様子で選び直す（小窓を開いている間に入った記録は変えない）
    const ids = fillTargets(l)
    if (ids.length === 0) {
      setResult({ day: d, tone: 'info', text: bulkResultText(l, []) })
      return
    }
    setRunning(true)
    const outcomes: ActivityAddOutcome[] = []
    for (const rid of ids) {
      try {
        const r = await insertDaycareActivity({ resident_id: rid, day: d, label: l, recorded_by: actorId })
        outcomes.push(r.kind)
        if (r.kind === 'saved' || r.kind === 'merged') putRow(d, r.row)
      } catch {
        outcomes.push('error')
      }
    }
    setRunning(false)
    setPending(pendingActivityOps())
    const bad = outcomes.some((o) => o === 'taken' || o === 'error')
    setResult({ day: d, tone: bad ? 'warn' : 'info', text: bulkResultText(l, outcomes) })
    scheduleReload()
  }

  const otherErr = otherText === '' ? null : activityLabelError(otherText)
  const submitOther = () => {
    const ask = otherAsk
    if (ask === null || otherText.trim() === '' || otherErr !== null) return
    const l = normalizeActivityLabel(otherText)
    setOtherAsk(null)
    setOtherText('')
    if (ask.day !== day) return
    if (ask.rid === null) askFill(l)
    else void add(ask.rid, ask.day, l, 'full')
  }

  const goDay = (d: string) => navigate(bulkPath(d, today), { replace: true })

  // 上の段・説明・凡例は詰める（2026-11-09 代表者の指示「一括入力の画面で、もっと多くの行が出るように」）
  const header = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-gap">
        <DaycareNav current="activity" handoff={() => writeDaycareHandoffFor({ rows: board?.rows ?? null, residents, boardDay: data?.day ?? null, today })} />
        <RecorderBar actorId={actorId} staff={staff ?? null} />
      </div>
      <div className="flex flex-wrap items-center gap-gap" role="group" aria-label="日付">
        <button
          type="button"
          onClick={() => goDay(addDays(day, -1))}
          className="min-h-tap min-w-tap rounded border border-border-strong bg-surface px-3 text-lg text-ink"
          aria-label="前の日へ"
        >
          <span aria-hidden="true">‹</span>
        </button>
        <span className="min-w-28 text-center text-lg font-bold text-ink" aria-live="polite">
          {fmtDayLabel(day)}
          {day === today ? <span className="ml-2 text-base text-ok">今日</span> : null}
        </span>
        <button
          type="button"
          onClick={() => goDay(addDays(day, 1) > daycareAheadLimit(today) ? day : addDays(day, 1))}
          disabled={day >= daycareAheadLimit(today)}
          className="min-h-tap min-w-tap rounded border border-border-strong bg-surface px-3 text-lg text-ink disabled:text-ink3"
          aria-label="次の日へ"
        >
          <span aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          onClick={() => setReloadKey((n) => n + 1)}
          className="min-h-tap rounded border border-border-strong bg-surface px-3 text-sm text-ink"
        >
          最新に更新
        </button>
        {/* 活動を入れた後にそのまま文にする（2026-12-30）。先の日は書けないので出さない */}
        {day <= today ? (
          <Link to={careNotesPath(day, today)} className="inline-flex min-h-tap items-center rounded border border-primary bg-surface px-3 text-sm font-bold text-primary">
            個別記録を書く
          </Link>
        ) : null}
      </div>
      {missing ? (
        <p role="alert" className="rounded-lg border border-warn bg-warn-bg p-3 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {MSG_MISSING}
        </p>
      ) : gate !== null && !(gate.observed && gate.value === true) ? (
        <p role="status" className="rounded-lg border border-warn bg-warn-bg px-3 py-1.5 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {gate.forbidden
            ? FORBIDDEN_REASON
            : gate.outdated
              ? OUTDATED_REASON
              : gate.observed
                ? `${kindBlockedMessage('daycare_activity')}。記録の閲覧はできます。`
                : MSG_GATE_UNKNOWN}
        </p>
      ) : null}
      {dayState.unread ? <DaycareChangesUnreadNote onRetry={() => void dayState.refresh()} /> : null}
    </div>
  )

  if ((loading && data === null) || (data !== null && data.day !== day && error === null)) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-2">
        {header}
        <LoadingBlock label="その日の活動を読み込んでいます…" />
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

  const readable = data.activities !== null
  // 未入力の数（2026-11-09 計画B2: 到着を問わず1人1欄で数える）。入力済み＝活動の枠のどれかに記録がある（画面に出している値＝送信待ちを含む・
  // 2026-11-09 計画B）。重ね方は枠（cellOf）と同じ決まりの純関数 activityShownCells（今日の画面の印・切り替えの数と同じ関数＝反証 中1）
  const filledOf = new Map<number, boolean>(targets.map((rid) => [rid, activityCellsFilled(activityShownCells(data.activities ?? [], pending, rid, day))]))
  const unfilled = bulkBlankSummary(targets.map((rid) => recordBlankFields(filledOf.get(rid) ?? false)))
  /**
   * 枠1つ（定型の列は大きな枠・「その他」の列は項目つきの小さなボタン）。blank＝その方の活動の記録が1つも無い（読めている時だけ）:
   * 定型の枠を空の枠の見た目にし、「—」を「未」にする（2026-11-09 計画B2。どれか1つでも記録があれば行全体を今の見た目に戻す）
   */
  const cellButton = (rid: number, name: string, label: string, small: boolean, blank = false) => {
    const c = cellOf(rid, label)
    const saving = busy.has(`${day}:${rid}:${label}`)
    const blankWord = blank && c.shown === null
    const word = !readable ? '？' : blankWord ? '未' : c.shown === null ? '—' : ACTIVITY_PARTICIPATION_LABEL[c.shown]
    const stopped = c.stopped.length > 0
    const mark = saving || c.waiting || c.deleting ? '↻' : stopped ? '▲' : ''
    const after = nextParticipation(c.row?.participation ?? null)
    const now = !readable ? '読み込めませんでした' : c.shown === null ? '記録なし' : ACTIVITY_PARTICIPATION_LABEL[c.shown]
    const status = saving ? '保存中' : c.deleting ? '取り消しの送信待ち' : c.waiting ? '送信待ち' : stopped ? '送れずに止まっています' : ''
    const head = `${name}さんの${label}（いま: ${now}${status !== '' ? `・${status}` : ''}）。`
    // 押せない時は「押すと…」と言わない（旗が閉じている・一括の最中も＝反証 軽3）
    const ariaLabel = !readable
      ? head
      : saving || c.locked
        ? stopped && !c.waiting && !saving
          ? `${head}押せません。設定の「送れていない記録」で確かめてください`
          : `${head}届くまで押せません`
        : running
          ? `${head}まとめて入れている間は押せません`
          : !canWrite
            ? `${head}いまは押せません（画面の上の知らせを見てください）`
            : `${head}押すと${after === null ? '消します（〔元に戻す〕で戻せます）' : ACTIVITY_PARTICIPATION_LABEL[after]}`
    const tone =
      stopped
        ? 'border-2 border-warn bg-warn-bg'
        : blank && readable
          ? DAYCARE_BLANK_CELL_CLS
          : c.shown !== null && readable
            ? 'border-2 border-primary bg-accent-bg'
            : 'border border-border-strong bg-surface'
    const text = (
      <span aria-hidden="true">
        <span className={`font-bold ${c.deleting ? 'line-through' : ''} ${blankWord ? 'text-warn' : c.shown === null ? 'text-ink2' : 'text-ink'}`}>{small ? `${label}：${word}` : word}</span>
        {mark !== '' ? <span className="ml-1 text-ink">{mark}</span> : null}
      </span>
    )
    return (
      <button
        key={label}
        type="button"
        onClick={() => void cycle(rid, label)}
        disabled={!canWrite || running || saving || c.locked}
        aria-label={ariaLabel}
        className={
          small
            ? `min-h-tap max-w-full rounded px-2 text-left text-base disabled:opacity-100 ${tone}`
            : `flex min-h-tap w-full min-w-tap items-center justify-center rounded px-2 text-center text-base disabled:opacity-100 ${tone}`
        }
      >
        {text}
      </button>
    )
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-2">
      {header}

      <section aria-labelledby="h-bulk" className="min-w-0 space-y-2 rounded-lg border border-border bg-surface p-2">
        {/* 見出しと未入力の数を1段に並べる（2026-11-09 計画B。幅が足りない時は折り返す）。活動を読めない時は数を出さない
            （下の「読み込めませんでした」の知らせのまま） */}
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id="h-bulk" className="text-lg font-bold leading-tight text-ink">
            活動一括
          </h2>
          {readable && targets.length > 0 ? <DaycareUnfilledCount counts={unfilled} /> : null}
        </div>
        <p className="text-sm leading-snug text-ink2">
          枠を押すたびに「参加 → 一部 → 見学 → 不参加 → 消す」と変わります（消した時は画面の下に出る〔元に戻す〕で戻せます）。消した直後なら、Mac は Command＋Z、Windows は Ctrl＋Z でも戻せます（入力欄の中では文字の取り消しになります）。列の見出しを押すと、記録の無い方にまとめて「参加」で入れます（休みの方は表に出ません・もう記録がある方は変えません）。間違えて入れた時は、同じ見出しから〔空に戻す〕でまとめて空にできます。到着を押す前でも入れられます。
        </p>
        {data.activities === null && !missing ? (
          <div role="alert" className="space-y-2 rounded border border-danger bg-danger-bg p-2 text-base text-ink">
            <p>
              <span aria-hidden="true">▲ </span>活動の記録を読み込めませんでした（表の「？」は読めていない枠です）。通信状態を確認して、〔最新に更新〕を押してください。
            </p>
          </div>
        ) : null}
        {result !== null && result.day === day ? (
          <p role="status" className={`rounded border p-2 text-base text-ink ${result.tone === 'info' ? 'border-primary bg-surface' : 'border-warn bg-warn-bg'}`}>
            <span aria-hidden="true">{result.tone === 'info' ? 'ⓘ ' : '⚠ '}</span>
            {result.text}
          </p>
        ) : null}
        {running ? (
          <p role="status" className="text-base text-ink2">
            <span aria-hidden="true">↻ </span>まとめて保存しています…
          </p>
        ) : null}

        {targets.length === 0 ? (
          <p className="text-base text-ink2">この日の予定の方がいません（休み・入院中の方は出しません）。予定外で来た方は、今日の画面の〔予定にない方を追加〕で足したカードを押し、〔予定外で到着〕を押すと、ここに出ます。</p>
        ) : (
          <>
            {/* 印の意味（色だけに頼らない）。表が画面より広い時だけ横スクロールの手がかりを出す（バイタル一括と同じ） */}
            <p className="text-sm leading-tight text-ink2">
              <span aria-hidden="true">↻</span>＝送信待ち・保存中（届くまで押せません）　<span aria-hidden="true">▲</span>＝送れずに止まっています（行の下の文を見てください）　取り消し線＝取り消しの送信待ち
            </p>
            {tableScrolls ? (
              <p className="text-sm text-ink2">
                <span aria-hidden="true">⇆ </span>
                表は横にスクロールできます（氏名の列は左に残ります）
              </p>
            ) : null}
            {/* 2026-10-26（2回目）: バイタル一括と同じ1行1人の表。横スクロールはこの枠の中だけ（ページ全体を広げない）。
                relative は表の中の読み上げ用の文字の基準をこの枠にするため */}
            <div
              ref={setTableBox}
              role="region"
              aria-label={`${fmtDayLabel(day)}の活動一括の表${tableScrolls ? '（横にスクロールできます）' : ''}`}
              tabIndex={tableScrolls || tableScrollsY ? 0 : undefined}
              className="dc-table-fit relative isolate overflow-auto"
            >
              <table className="w-full min-w-max border-collapse text-base">
                <caption className="sr-only">{fmtDayLabel(day)}の活動一括の表（枠を押すと 参加・一部・見学・不参加・消す の順に変わります）</caption>
                <thead>
                  <tr className="border-b border-border-strong bg-surface2 text-left">
                    {/* 氏名の列は横スクロールしても左に残す（sticky）。背景は見出し行と同じ色 */}
                    <th scope="col" className="sticky left-0 top-0 z-30 bg-surface2 px-2 py-2 text-sm font-bold text-ink2">
                      <span className="dc-vital-name block">氏名</span>
                    </th>
                    {/* 列の見出しはボタン: 記録の無い方（到着の前の方も入る）にまとめて「参加」（確かめの小窓つき）。
                        2026-11-09 計画B3: 見出しの帯は分類の色（活動＝コーラル＝tokens.css の --c-cat-activity*）。氏名の列は今の灰のまま */}
                    {DAYCARE_ACTIVITY_CHIPS.map((c) => (
                      <th key={c} scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.activity.band} px-1 py-1`}>
                        <button
                          type="button"
                          disabled={!canWrite || running}
                          onClick={() => askFill(c)}
                          aria-label={`「${c}」を、記録の無い方にまとめて「参加」で入れる・まとめて空に戻す`}
                          className="min-h-tap w-full min-w-tap rounded border border-border-strong bg-surface px-2 text-base font-bold text-ink disabled:text-ink3"
                        >
                          {c}
                        </button>
                      </th>
                    ))}
                    <th scope="col" className={`sticky top-0 z-20 ${DAYCARE_CATEGORY_CLS.activity.band} px-1 py-1`}>
                      <button
                        type="button"
                        disabled={!canWrite || running}
                        onClick={askOther}
                        aria-label="その他：ほかの活動を、記録の無い方にまとめて「参加」で入れる（項目を入れてから確かめます）"
                        className="min-h-tap w-full min-w-tap rounded border border-border-strong bg-surface px-2 text-base font-bold text-ink disabled:text-ink3"
                      >
                        その他
                      </button>
                    </th>
                    {/* 2026-11-10 計画D: 申し送りの列（見出しの帯は今の灰＝分類の色の外。iPad 横 1180px で横に送らずに入る＝実測 847px／枠 1034px） */}
                    <th scope="col" className="sticky top-0 z-20 bg-surface2 px-1 py-2 text-sm font-bold text-ink2">
                      申し送り
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {targets.map((rid, pi) => {
                    const name = nameOf(rid)
                    // 行の地は1人ずつ交互（2026-11-09 計画B3）。知らせの行と左に残る氏名の列（sticky）も同じ地
                    const rowBg = daycareRowTone(pi)
                    // 来た・まだ（○ 来所前／● 在席 9:32／✓ 帰宅 15:28）。2026-11-09 計画B で食事一括・今日のカードと同じ記号・言葉にそろえた
                    // （それまでは来ていない方だけ「（未到着）」）。来ていない方の枠も確かめを挟まずに入れられる（2026-12-16 本人指示）
                    const cm = daycareCameMark(rowOf(rid))
                    const others = readable ? otherLabelsOf(rid) : []
                    const stoppedNotes = readable ? [...DAYCARE_ACTIVITY_CHIPS, ...others].flatMap((l) => cellOf(rid, l).stopped) : []
                    const m = msgs.get(`${rid}:${day}`)
                    // 申し送りの印（2026-11-10 計画D）: その日の活動（サーバーの行・表の並び）をまとめた文。文はサーバーの行だけで作るので、その方の
                    // 活動に保存中・送信待ち・止まった変更・まとめて入れている最中がある間は押せない（文が記録と食い違わないように＝反証 軽4。バイタルと同じ決まり）
                    const dayText = readable ? activityDayMarkText(activitiesOf(data.activities ?? [], rid, day).map((a) => activityText(a))) : null
                    const actUnsent =
                      readable &&
                      [...DAYCARE_ACTIVITY_CHIPS, ...others].some((l) => {
                        const c = cellOf(rid, l)
                        return c.waiting || c.deleting || c.stopped.length > 0 || busy.has(`${day}:${rid}:${l}`)
                      })
                    const markNote = marks.note(rid, { kind: 'activityDay' }, name, dayText, readable)
                    const detail = stoppedNotes.length > 0 || m !== undefined || markNote !== null
                    // 活動の記録が1つも無い行（読めている時だけ・2026-11-09 計画B2）
                    const rowBlank = readable && filledOf.get(rid) === false
                    return (
                      <Fragment key={rid}>
                        <tr className={`align-middle ${rowBg} ${detail ? '' : 'border-b border-border'}`}>
                          {/* 氏名の列は横スクロールしても左に残す（sticky）。背景は行と同じ地（下を流れる欄を透かさない） */}
                          <th scope="row" className={`sticky left-0 z-10 ${rowBg} px-2 py-1 text-left font-normal`}>
                            {/* 氏名の列の幅は dc-vital-name で決める（札が長くても列を広げず、中で折り返す）。
                                氏名を押すと1人の記録へ（2026-11-09: 〔記録 ›〕のボタンを氏名のリンクにまとめ、行の高さを押せる下限の近くまで
                                下げた＝代表者の指示「もっと多くの行が出るように」。押せる高さは 44px・食事一括の氏名と同じ形） */}
                            <div className="dc-vital-name">
                              <Link
                                to={personPath(rid, day, today)}
                                aria-label={`${name}さん（${cm.word}）の1日の記録を開く（活動の度合い・前回と同じ）`}
                                className="flex min-h-tap flex-col justify-center rounded underline-offset-2 hover:underline"
                              >
                                <span className="text-base font-bold leading-tight text-link">
                                  {name}
                                  <span aria-hidden="true"> ›</span>
                                  {/* 空の欄がある行の印（2026-11-09 計画B2）。リンクは aria-label で読むので、読み上げの文はリンクの外に置く */}
                                  {rowBlank ? <DaycareRowBlankMark sr={false} /> : null}
                                </span>
                                {/* 来た・まだの印（印だけ。来所前の方も枠を押せば入れられる＝2026-12-16 本人指示） */}
                                <span className={`text-sm leading-tight ${cm.textCls}`}>
                                  <span aria-hidden="true">{cm.mark} </span>
                                  {cm.word}
                                </span>
                              </Link>
                              {rowBlank ? <DaycareRowBlankSr /> : null}
                            </div>
                          </th>
                          {DAYCARE_ACTIVITY_CHIPS.map((c) => (
                            <td key={c} className="px-1 py-1">
                              {cellButton(rid, name, c, false, rowBlank)}
                            </td>
                          ))}
                          <td className="px-1 py-1">
                            <div className="flex flex-wrap items-center gap-gap" role="group" aria-label={`${name}さんのほかの活動`}>
                              {others.map((l) => cellButton(rid, name, l, true))}
                              <button
                                type="button"
                                disabled={!canWrite || running}
                                onClick={() => plusFor(rid)}
                                aria-label={`${name}さんにほかの活動を足す`}
                                className="min-h-tap min-w-tap rounded border border-border-strong bg-surface px-2 text-lg font-bold text-ink disabled:text-ink3"
                              >
                                ＋
                              </button>
                            </div>
                          </td>
                          <td className="px-1 py-1">
                            {/* 2026-11-18 本人指示: 連絡帳（活動・行動・ご様子）の入口を申し送りの右に並べる（列を足さない＝行の高さ・知らせの行のまたがりを変えない・仮置き） */}
                            <div className="flex items-center gap-gap">
                            {marks.button({
                              residentId: rid,
                              name,
                              rec: { kind: 'activityDay' },
                              text: dayText,
                              known: readable,
                              why: !readable
                                ? '活動の記録を読み込めていないため、申し送りにできません。'
                                : running
                                  ? 'まとめて入れている間は、申し送りにできません。'
                                  : actUnsent
                                    ? '活動に保存中・送信待ち・止まった変更があるため、申し送りにできません（届いてから押してください）。'
                                    : dayText === null
                                      ? '活動の記録が無いため、申し送りにできません（記録してから押してください）。'
                                      : null,
                            })}
                            <DaycareContactEntryButton
                              name={name}
                              written={contactWritten(rid)}
                              disabled={contacts.loading || contacts.blockedReason !== null}
                              onClick={() => setContactFor(rid)}
                              sectionLabel="連絡帳の活動・行動・ご様子"
                            />
                            </div>
                          </td>
                        </tr>
                        {detail ? (
                          <tr className={`${rowBg} border-b border-border`}>
                            {/* 知らせの行は表の幅を広げない（バイタル一括と同じ形）。幅0＋最小100% の箱で表の幅の計算から外し、
                                文は表の枠の幅で折り返して、横スクロールしても左に残す（sticky） */}
                            {/* 2026-11-10 計画D: 申し送りの列を足したので +3 */}
                            <td colSpan={DAYCARE_ACTIVITY_CHIPS.length + 3} className="p-0">
                              <div className="w-0 min-w-full">
                                <div className="sticky left-0 space-y-1 px-2 pb-2" style={{ maxWidth: tableBoxWidth > 0 ? tableBoxWidth : undefined }}>
                                  {stoppedNotes.map((t) => (
                                    <p key={t} role="alert" className="rounded border border-warn bg-warn-bg p-2 text-sm text-ink">
                                      <span aria-hidden="true">▲ </span>
                                      <span className="sr-only">{name}さん：</span>
                                      {t}
                                    </p>
                                  ))}
                                  {m !== undefined ? (
                                    <p role="status" className={`rounded border p-2 text-base text-ink ${toneCls[m.tone]}`}>
                                      <span aria-hidden="true">{m.tone === 'info' ? 'ⓘ ' : '⚠ '}</span>
                                      <span className="sr-only">{name}さん：</span>
                                      {m.text}
                                    </p>
                                  ) : null}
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
      </section>

      <ModalShell open={otherAsk !== null} label="ほかの活動" onClose={() => setOtherAsk(null)} initialFocus={otherInput} narrow>
        {otherAsk !== null ? (
          <>
            <div className="space-y-3 p-4">
              <h2 className="text-lg font-bold text-ink">
                {otherAsk.rid === null ? 'ほかの活動を一括で入れる' : `${nameOf(otherAsk.rid)}さんにほかの活動を足す`}
              </h2>
              <label className="block text-sm text-ink2">
                ほかの活動（{ACTIVITY_LABEL_MAX}字まで）
                <input
                  ref={otherInput}
                  type="text"
                  value={otherText}
                  maxLength={ACTIVITY_LABEL_MAX * 2}
                  onChange={(e) => setOtherText(e.target.value)}
                  aria-invalid={otherErr !== null}
                  aria-describedby={otherErr !== null ? 'bulk-other-err' : undefined}
                  className="mt-1 block min-h-tap w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
                />
                {otherErr !== null ? (
                  <span id="bulk-other-err" className="mt-1 block text-sm text-danger">
                    {otherErr}
                  </span>
                ) : null}
              </label>
              {otherAsk.rid === null ? <p className="text-sm text-ink2">次の画面で、入れる人数を確かめてから入れます。</p> : null}
            </div>
            <div className="flex justify-end gap-gap border-t border-border p-4">
              <button type="button" onClick={() => setOtherAsk(null)} className="min-h-tap rounded border border-border-strong px-4 text-base text-ink">
                閉じる
              </button>
              <button
                type="button"
                disabled={!canWrite || otherText.trim() === '' || otherErr !== null}
                onClick={submitOther}
                className="min-h-tap rounded border-2 border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border-strong disabled:bg-surface disabled:text-ink3"
              >
                {otherAsk.rid === null ? '次へ' : '足す'}
              </button>
            </div>
          </>
        ) : null}
      </ModalShell>
      <ConfirmDialog
        open={fillAsk !== null}
        title={fillAsk === null ? '' : `「${fillAsk}」をまとめて入れますか`}
        body={fillAsk === null ? '' : `${fillAsk}を、記録の無い ${fillTargets(fillAsk).length}人に「参加」で入れます（到着を押す前の方も入ります）。もう記録がある方は変えません。`}
        confirmLabel="入れる"
        onConfirm={() => fillAsk !== null && void runBulk(fillAsk)}
        onCancel={() => setFillAsk(null)}
        extra={
          fillAsk !== null && clearTargets(fillAsk).rows.length > 0
            ? {
                label: '空に戻す',
                onClick: () => {
                  setClearAsk(fillAsk)
                  setFillAsk(null)
                },
              }
            : undefined
        }
      />
      <ConfirmDialog
        open={clearAsk !== null}
        title={clearAsk === null ? '' : `「${clearAsk}」をまとめて空に戻しますか`}
        body={clearAsk === null ? '' : columnClearText(clearAsk, clearTargets(clearAsk).rows.map((a) => a.participation))}
        confirmLabel="空に戻す"
        danger
        onConfirm={() => clearAsk !== null && void runClear(clearAsk)}
        onCancel={() => setClearAsk(null)}
      />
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
