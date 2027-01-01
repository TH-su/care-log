// デイ せせらぎ「4項目の表」（2026-12-26 本人の指示「バイタル・機能訓練・食事・排泄の4項目を同じ画面に並べる・画面移動なしに管理・閲覧できる・
// 入力済みの欄からグレーにしていき、未入力だけが目立って残る・特記事項がある時だけ記録し、決まった文章は用意しておく」）:
// バイタル・食事の画面（DaycareVitalsMealsPage・/record/daycare/vitals-meals）に足した 機能訓練｜排泄｜特記 の列。
//
// ・機能訓練: その日の実施記録を読むだけ（fetchTrainingSessions＝全員分を1本）。記録済みは内容と指導員をグレーで出し、未入力は黒地に「未」。
//   欄を押すと機能訓練の画面へ移る（入力・修正は機能訓練の画面＝保存の処理をここに写して二重に持たない）
// ・排泄: 排泄ケアアプリの記録を読むだけ（fetchExcretion＝全員分を1本・1人ずつ読まない）。その日の回数（尿n 便n）を出し、〔開く ›〕で
//   その方の排泄ケアアプリの画面へ（1人の画面と同じ行き先 haibenAppHref・押す直前に受け渡しのキーを書く）。「未」にしない・黒くしない・残りに数えない。
//   読めない時はこの列に「読めません」を出すだけ（表のほかの列は動く）
// ・特記: 行の右端の〔＋特記〕で小さな窓（ModalShell）を開き、決まった文から選ぶか自由に書いて、区分「デイ」の申し送りとして残す
//   （既存の insertNote だけ・新しい表や列は作らない。鍵は dcsp:<日>:<利用者id>:<送るたびの印>＝daycareFour.ts）。
//   読み取りは申し送りの印の部品（useDaycareNoteMarksDay）がその日の全員分を1本で読んだものを使う（読み取りを増やさない）。
//   2026-12-31: 今日の特記がある方の窓に、特記の一覧（文と時刻）と1件ずつの〔取り消す〕を出す。取り消しは日報と同じ関数（deleteNote＝見た行のままの時だけ
//   取り消す）・同じ守り（19時のロック・記録者・確かめの窓）。直すのは申し送りの画面（日報）で行う。19時のロック・送信待ちの扱いは申し送りの印と同じ
// ・表示はこの3つの読み込みを待たない（読めるまで「…」）。端末に業務データを残さない・console に出さない
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  DbError,
  NOTE_LOCKED_MESSAGE,
  cachedMyRole,
  canUnlockNotes,
  deleteNote,
  fetchMyRole,
  fetchTrainingSessions,
  insertNote,
  isNoteLockedError,
  isQueuePersisted,
  isTrainingMissingError,
  noteDeleted,
  pendingDaycareNoteMarks,
  pendingTrainingOps,
} from '../lib/db'
import type { DaycareDayNoteRow, MyRole, NoteMeta } from '../lib/db'
import { ConfirmDialog, LoadingBlock, ModalShell } from '../components/ui'
import {
  SPECIAL_NOTE_MAX,
  SPECIAL_NOTE_PHRASES,
  excretionCountText,
  normalizeSpecialNote,
  specialNoteDayPrefix,
  specialNoteError,
  specialNoteKey,
  specialNoteShort,
  specialNoteRowsOf,
  specialNoteTogglePhrase,
  parseSpecialNoteKey,
  FOUR_DONE_CLS,
} from '../lib/daycareFour'
import { haibenAppHref } from '../lib/daycarePerson'
import { TRAINING_CANCEL_REASON_LABEL, sessionOf } from '../lib/daycareTraining'
import type { DaycareTrainingSession } from '../lib/daycareTraining'
import { trainingFilled } from '../lib/daycareProgress'
import { excretionDayBlank, excretionFailMessage, excretionViewFor, fetchExcretion, MSG_EXCRETION_UNCONFIGURED } from '../lib/excretionClient'
import type { HbSnapshot } from '../lib/excretionClient'
import { lockState } from '../lib/noteLock'
import { noteTimeFor } from '../lib/nextMorning'
import { plainText } from '../lib/richText'
import { fmtTimeHM } from '../lib/format'
import type { Note, Resident, Staff } from '../lib/types'
import type { ShowToast } from '../lib/undoKey'

// 機能訓練の小さな窓（2026-12-26 本人の指示「機能訓練もこの表の中で入力できるようにして」）。保存の処理はこの表に写さず、
// 機能訓練の画面の「1人分だけの窓の形」（embed）をそのまま使う。欄を押した時に初めて読み込む（表の表示を遅くしない）
const TrainingEmbed = lazy(() => import('./DaycareTrainingPage').then((m) => ({ default: m.DaycareTrainingPage })))

const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから入れてください。'
const MSG_LOCKED_FIELD = '19:00 を過ぎたため、現場の端末ではこの日の特記（申し送り）を書けません（事務所のログインでできます）。'
const MSG_QUEUED = '電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'
const MSG_NOT_PERSISTED =
  '送信待ちにしましたが、端末に控えを残せませんでした（保存領域の空きが不足している可能性があります）。この画面を閉じずに電波の回復をお待ちください。'
const MSG_SAVE_FAILED = '特記を保存できませんでした。通信状態を確認して、もう一度押してください。'
const MSG_CANCEL_FAILED = '特記を取り消せませんでした。通信状態を確認して、もう一度押してください。'
const MSG_CANCEL_HELD = '他の端末で先に変更されていたため、取り消しを止めました。設定の「送れていない申し送り」で確かめてください。'

/** 申し送りの行の付帯情報（日報・申し送りの印と同じ形。送信待ちに積む時にどの日・区分の行かを残す） */
function noteMetaOf(n: Note): NoteMeta {
  return { note_on: n.note_on, shift: n.shift, resident_id: n.resident_id, after16: n.after16 }
}

/** 機能訓練の読み込み（rows＝null は読めない・missing＝表がまだ無い＝数えない） */
interface TrainingState {
  day: string
  rows: DaycareTrainingSession[] | null
  missing: boolean
}
/** 排泄の読み込み */
type ExState = { status: 'loading' } | { status: 'unconfigured' } | { status: 'error'; message: string } | { status: 'ok'; snap: HbSnapshot }

export interface DaycareFourInput {
  day: string
  today: string
  actorId: number | null
  residents: Resident[]
  staff: Staff[] | null
  /** 〔最新に更新〕で増える（読み直す。排泄は取り直す） */
  reloadKey: number
  /** その画面の入力が使えるか（旗・設定待ち）と、使えない時の理由（特記の保存に使う） */
  canWrite: boolean
  blockedReason: string | null
  /** その日のデイの申し送り（申し送りの印の部品が読んだもの。読めていない間は null）と、その読み直し */
  dayNotes: DaycareDayNoteRow[] | null
  reloadNotes: () => void
  /** 画面の知らせ */
  show: ShowToast
  /** 排泄ケアアプリへ移る直前に受け渡しのキーを書く（画面の一覧から） */
  handoff: () => void
}

export interface DaycareFourColumns {
  /** その方のその日の機能訓練の記録があるか（null＝読めていない・表がまだ無い＝数えない） */
  trainingFilledOf: (residentId: number) => boolean | null
  /** 機能訓練の欄（内容と指導員を2段で）。arrived＝到着した方（未入力を「未」と出す） */
  trainingCells: (residentId: number, name: string, arrived: boolean) => ReactNode
  /** 排泄の欄（今日の回数と〔開く ›〕を2段で） */
  excretionCells: (residentId: number, name: string) => ReactNode
  /** 特記の欄（〔＋特記〕か、今日の特記の文） */
  noteCell: (residentId: number, name: string) => ReactNode
  /** 特記の小さな窓（画面に1回置く） */
  dialogs: ReactNode
  /** 機能訓練を静かに読み直す（画面の購読・送信待ちが減った時に呼ぶ） */
  reload: () => void
}

export function useDaycareFourColumns({
  day,
  actorId,
  residents,
  staff,
  reloadKey,
  canWrite,
  blockedReason,
  dayNotes,
  reloadNotes,
  show,
  handoff,
}: DaycareFourInput): DaycareFourColumns {
  const dayRef = useRef(day)
  dayRef.current = day

  // ── 機能訓練（読むだけ・その日の全員分を1本） ──
  const [training, setTraining] = useState<TrainingState | null>(null)
  const trGen = useRef(0)
  const loadTraining = useCallback(async (target: string) => {
    const gen = ++trGen.current
    try {
      const rows = await fetchTrainingSessions(target)
      if (gen === trGen.current && target === dayRef.current) setTraining({ day: target, rows, missing: false })
    } catch (e) {
      if (gen === trGen.current && target === dayRef.current) setTraining({ day: target, rows: null, missing: isTrainingMissingError(e) })
    }
  }, [])
  useEffect(() => {
    void loadTraining(day)
  }, [day, reloadKey, loadTraining])
  const reload = useCallback(() => void loadTraining(dayRef.current), [loadTraining])
  const tr = training !== null && training.day === day ? training : null
  const staffName = (id: number | null) => (id === null ? '' : ((staff ?? []).find((s) => s.id === id)?.name ?? `職員ID ${id}`))
  const trainingFilledOf = (rid: number): boolean | null => {
    if (tr === null || tr.rows === null) return null
    return trainingFilled(tr.rows, pendingTrainingOps(), rid, day)
  }
  /** 機能訓練の窓を開いている方（d＝開いた時の日。日が替わったら閉じる） */
  const [trainFor, setTrainFor] = useState<{ rid: number; d: string } | null>(null)
  useEffect(() => {
    setTrainFor(null)
  }, [day])
  const openTraining = (rid: number) => setTrainFor({ rid, d: day })
  // 窓を閉じた時（保存できた時も）に、機能訓練の今日分を読み直して欄をグレーにする
  const closeTraining = useCallback(() => {
    setTrainFor(null)
    void loadTraining(dayRef.current)
  }, [loadTraining])
  const trainingCells = (rid: number, name: string, arrived: boolean): ReactNode => {
    // どの状態の欄も、押すとその場の小さな窓が開く（画面は移らない）
    const label = `機能訓練を入力：${name}さん`
    if (tr === null || tr.rows === null) {
      // 読んでいる間は「…」・読めない時は「読めません」（表がまだ無い時は「—」）
      const word = tr === null ? '…' : tr.missing ? '—' : '読めません'
      return (
        <td className="px-1 py-1">
          <button type="button" onClick={() => openTraining(rid)} aria-label={`${label}（${tr === null ? '読み込み中' : tr.missing ? '記録はまだ使えません' : '記録を読めません'}）`} className="flex min-h-tap w-full items-center rounded px-2 text-left text-sm text-ink2">
            {word}
          </button>
        </td>
      )
    }
    const s = sessionOf(tr.rows, rid, day)
    if (s === null) {
      const queued = trainingFilled([], pendingTrainingOps(), rid, day)
      if (queued) {
        return (
          <td className={`px-1 py-1 ${FOUR_DONE_CLS}`}>
            <button type="button" onClick={() => openTraining(rid)} aria-label={`${label}（送信待ち）`} className="flex min-h-tap w-full items-center rounded px-2 text-left text-sm">
              <span aria-hidden="true">↻ </span>送信待ち
            </button>
          </td>
        )
      }
      if (!arrived) {
        // 来所前・休みの方: 「未」と出さない（押すと同じ窓）
        return (
          <td className="px-1 py-1">
            <button type="button" onClick={() => openTraining(rid)} aria-label={`${label}（記録なし）`} className="flex min-h-tap w-full items-center rounded px-2 text-left text-sm text-ink2">
              —
            </button>
          </td>
        )
      }
      return (
        // 未入力: 白い地に太字の「未」（2026-12-31 に黒地をやめた・欄の上下は 4px あける＝隣の行の押す所と 8px）
        <td className="px-1 py-1">
          <button type="button" onClick={() => openTraining(rid)} aria-label={`${label}（未入力）`} className="flex min-h-tap w-full items-center justify-between gap-2 rounded border border-border-strong bg-surface px-2 text-base font-bold text-ink">
            <span>未</span>
            <span className="text-sm font-normal">
              入力<span aria-hidden="true"> ›</span>
            </span>
          </button>
        </td>
      )
    }
    const cancelled = s.result === 'cancelled'
    const program = cancelled ? `中止（${s.cancel_reason === null ? '' : TRAINING_CANCEL_REASON_LABEL[s.cancel_reason]}）` : s.program
    const who = staffName(s.instructor_id)
    return (
      // 記録済み: 内容（上の段）と指導員（下の段）をグレーで出す（1つの欄に2段＝iPad 横で横に送らずに収めるため。長い時は省略記号・全文は title と読み上げ）。
      // 押すと同じ窓で直せる
      <td className={`px-1 py-1 ${FOUR_DONE_CLS}`}>
        <button type="button" onClick={() => openTraining(rid)} title={`${program}／${who}`} aria-label={`${label}（記録済み ${program}・指導員 ${who}）`} className="flex min-h-tap w-full flex-col justify-center rounded px-1 text-left">
          <span className="block max-w-24 truncate text-sm leading-tight">{program}</span>
          <span className="block max-w-24 truncate text-sm leading-tight">{who}</span>
        </button>
      </td>
    )
  }
  /** 機能訓練の小さな窓（開いている時だけ置く＝読み込みは開いた時だけ） */
  const trainingDialog =
    trainFor !== null && trainFor.d === day ? (
      <Suspense
        fallback={
          <ModalShell open label="機能訓練" onClose={closeTraining}>
            <div className="p-4">
              <LoadingBlock label="機能訓練を読み込んでいます…" />
            </div>
          </ModalShell>
        }
      >
        <TrainingEmbed staff={staff} actorId={actorId} embed={{ residentId: trainFor.rid, day: trainFor.d, onClose: closeTraining, onSaved: reload, show }} />
      </Suspense>
    ) : null

  // ── 排泄（排泄ケアアプリを読むだけ・全員分を1回） ──
  const [ex, setEx] = useState<ExState>({ status: 'loading' })
  useEffect(() => {
    let alive = true
    setEx({ status: 'loading' })
    fetchExcretion({ force: reloadKey > 0 })
      .then((r) => {
        if (!alive) return
        if (r === null) setEx({ status: 'unconfigured' })
        else if (!r.ok) setEx({ status: 'error', message: excretionFailMessage(r.reason) })
        else setEx({ status: 'ok', snap: r.snap })
      })
      .catch(() => alive && setEx({ status: 'error', message: excretionFailMessage('network') }))
    return () => {
      alive = false
    }
  }, [reloadKey])
  const exSnap = ex.status === 'ok' ? ex.snap : null
  /** その日の回数の文（利用者ID → 文）。照合できない方・その日を出せない方は「—」 */
  const exText = useMemo(() => {
    const out = new Map<number, string>()
    if (exSnap === null) return out
    const now = Date.now()
    for (const r of residents) {
      const v = excretionViewFor(exSnap, r, residents, now)
      if (!v.linked) continue
      const d = v.days.find((x) => x.day === day) ?? null
      out.set(r.id, d === null || excretionDayBlank(v.dayOnly, d) ? '—' : excretionCountText(d))
    }
    return out
  }, [exSnap, residents, day])
  const excretionCells = (rid: number, name: string): ReactNode => {
    const text = ex.status === 'ok' ? (exText.get(rid) ?? '—') : ex.status === 'loading' ? '…' : ex.status === 'unconfigured' ? '—' : '読めません'
    const sr =
      ex.status === 'ok'
        ? text === '—'
          ? 'この日の記録はありません'
          : text
        : ex.status === 'loading'
          ? '読み込み中'
          : ex.status === 'unconfigured'
            ? MSG_EXCRETION_UNCONFIGURED
            : ex.message
    return (
      // 回数（上の段）と〔開く ›〕（下の段）を1つの押せる欄に（1つの欄に2段＝iPad 横で横に送らずに収めるため）。欄のどこを押しても、その方の排泄ケアアプリへ
      <td className="px-1 py-1">
        <a
          href={haibenAppHref(residents.find((r) => r.id === rid)?.source_id)}
          // 押した直前に受け渡しのキーを書き直す（排泄ケアアプリはデイの表示で開き、その方を選ぶ＝1人の画面と同じ道）
          onClick={handoff}
          onAuxClick={handoff}
          onContextMenu={handoff}
          title={ex.status === 'error' ? ex.message : undefined}
          aria-label={`排泄（${name}さん）: ${sr}。排泄ケアアプリで開く`}
          className="flex min-h-tap min-w-tap flex-col items-center justify-center whitespace-nowrap rounded"
        >
          <span className="font-num text-sm leading-tight text-ink2">{text}</span>
          <span className="text-sm leading-tight text-link underline underline-offset-2">
            開く<span aria-hidden="true"> ›</span>
          </span>
        </a>
      </td>
    )
  }

  // ── 特記（区分「デイ」の申し送りとして残す） ──
  const [role, setRole] = useState<MyRole | null | undefined>(cachedMyRole())
  useEffect(() => {
    let alive = true
    fetchMyRole()
      .then((r) => alive && setRole(r))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  /** 窓を開いている方（d＝開いた時の日。日が替わったら閉じる） */
  const [noteFor, setNoteFor] = useState<{ rid: number; name: string; d: string; token: string } | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteErr, setNoteErr] = useState<string | null>(null)
  const [noteBusy, setNoteBusy] = useState(false)
  const busyRef = useRef(false)
  /** 送れた特記の控え（読み直しが届くまで欄に出す。利用者ID → 文。日が替わったら捨てる） */
  const [landed, setLanded] = useState<{ day: string; rows: { key: string; rid: number; text: string }[] }>({ day, rows: [] })
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setNoteFor(null)
    setLanded({ day, rows: [] })
    setRemoved({ day, ids: [] })
    setCancelAsk(null)
  }, [day])
  /** 取り消した特記（読み直しが届くまで欄と一覧から外す。申し送りの id。日が替わったら捨てる） */
  const [removed, setRemoved] = useState<{ day: string; ids: number[] }>({ day, ids: [] })
  /** 取り消しの確かめの窓（押した時の人・日・見た行） */
  const [cancelAsk, setCancelAsk] = useState<{ rid: number; name: string; d: string; row: DaycareDayNoteRow; text: string } | null>(null)
  const openNote = (rid: number, name: string) => {
    // ロック中・記録者なしなど、書けない時は窓を開く前に理由を出す（書いた後で止めない・2026-12-31 反証レビューの軽い指摘）
    const why = precheck()
    if (why !== null) {
      show(`${name}さんの特記：${why}`)
      return
    }
    setNoteText('')
    setNoteErr(null)
    // 送り直しの印は窓を開いた時に決める（失敗に見えて実は届いていた後の送り直しも同じ鍵＝二重にならない）
    setNoteFor({ rid, name, d: day, token: Math.random().toString(36).slice(2, 10) || '0' })
  }
  const precheck = (): string | null => {
    if (!canWrite) return blockedReason ?? '入力できない状態です。'
    if (actorId === null) return MSG_NO_RECORDER
    if (lockState(day, 'daycare', false, Date.now()).locked && !canUnlockNotes(role)) return MSG_LOCKED_FIELD
    return null
  }
  const saveNote = async () => {
    if (noteFor === null || busyRef.current) return
    const { rid, name, d, token } = noteFor
    const why = precheck() ?? specialNoteError(noteText)
    const body = normalizeSpecialNote(noteText)
    if (why !== null || body === null) {
      setNoteErr(why)
      return
    }
    busyRef.current = true
    setNoteBusy(true)
    setNoteErr(null)
    try {
      // 窓を開いた時の印を使う: 送り直しは同じ鍵（二重にならない）・ほかの特記の鍵には当たらない
      const clientKey = specialNoteKey(d, rid, token)
      const res = await insertNote(
        {
          note_on: d,
          shift: 'daycare' as const,
          facility: null,
          category: null,
          resident_id: rid,
          role_tags: [],
          importance: 'normal' as const,
          body,
          // 記録日が今日の時だけ今の時刻（過去の日に誤った時刻を残さない・申し送りの印と同じ関数）
          occurred_at: noteTimeFor(d, 'daycare', new Date()),
          ongoing: false,
          ended_at: null,
          reporter_id: actorId,
          color: null,
          after16: false,
        },
        { clientKey },
      )
      setNoteFor(null)
      if (res === 'queued') {
        if (dayRef.current === d) show(`${name}さんの特記：${isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED}`)
        return
      }
      if (dayRef.current === d) {
        setLanded((prev) => (prev.day === d ? { day: d, rows: [...prev.rows, { key: clientKey, rid, text: body }] } : prev))
        show(`${name}さんの特記を申し送りにしました`)
      }
      reloadNotes()
    } catch (e) {
      setNoteErr(isNoteLockedError(e) ? NOTE_LOCKED_MESSAGE : e instanceof DbError ? e.message : MSG_SAVE_FAILED)
    } finally {
      busyRef.current = false
      setNoteBusy(false)
    }
  }
  // その日の特記（読んだ申し送り＋送れた控え＋この端末の送信待ち）。描画ごとに1回だけ組む
  // 取り消した特記（読み直しが届く前）は外す
  const removedIds = removed.day === day ? removed.ids : []
  const noteRows = (dayNotes ?? [])
    .filter((r) => !removedIds.includes(r.note.id))
    .map((r) => ({ clientKey: r.clientKey, deleted: r.deleted, body: plainText(r.note.body), residentId: r.note.resident_id, row: r }))
  const readKeys = new Set((dayNotes ?? []).map((r) => r.clientKey))
  const pendNotes = pendingDaycareNoteMarks(specialNoteDayPrefix(day))
  const noteCell = (rid: number, name: string): ReactNode => {
    const texts = specialNoteRowsOf(noteRows, day, rid).map((r) => r.body.trim())
    if (landed.day === day) for (const l of landed.rows) if (l.rid === rid && !readKeys.has(l.key)) texts.push(l.text)
    const pend = pendNotes.filter((p) => parseSpecialNoteKey(p.clientKey)?.residentId === rid)
    const stopped = pend.some((p) => p.state !== 'pending')
    // 止まった特記（断られた・送れない）の文は「書けた」ように出さない（2026-12-26 反証レビュー）: 送信待ちの分だけ文を出す
    for (const p of pend) if (p.state === 'pending' && p.body.trim() !== '') texts.push(p.body.trim())
    if (texts.length === 0 && stopped) {
      return (
        <td className="bg-danger-bg px-1 py-1">
          <button type="button" onClick={() => openNote(rid, name)} aria-label={`特記が送れていません：${name}さん。押すと書き直す`} className="min-h-tap min-w-tap whitespace-nowrap rounded px-1 text-sm font-bold text-danger">
            ▲送れていません
          </button>
        </td>
      )
    }
    if (texts.length === 0) {
      return (
        <td className="px-1 py-1">
          <button type="button" onClick={() => openNote(rid, name)} aria-label={`特記を書く：${name}さん`} className="min-h-tap min-w-tap whitespace-nowrap rounded px-1 text-sm text-link">
            ＋特記
          </button>
        </td>
      )
    }
    const all = texts.join('／')
    return (
      <td className="bg-warn-bg px-1 py-1">
        {/* 今日の特記がある方: 注意の地に文（長ければ先頭だけ・全文は title と読み上げ）。押すと、今日の特記の一覧（1件ずつ取り消せる）と、もう1件足す窓 */}
        <button
          type="button"
          onClick={() => openNote(rid, name)}
          title={all}
          aria-label={`特記：${name}さん ${all}${pend.length > 0 ? (stopped ? '（止まっている特記があります）' : '（送信待ち）') : ''}。押すと特記の一覧を開く（取り消す・足す）`}
          className="flex min-h-tap w-full items-center whitespace-nowrap rounded text-left text-sm font-bold text-warn"
        >
          {pend.length > 0 ? <span aria-hidden="true">{stopped ? '▲ ' : '↻ '}</span> : null}
          {specialNoteShort(all)}
        </button>
      </td>
    )
  }
  /** 窓に出す今日の特記（読めた申し送りだけ＝取り消せる行。送信待ち・読み直しの前の分は欄にだけ出る） */
  const listed = noteFor !== null && noteFor.d === day ? specialNoteRowsOf(noteRows, day, noteFor.rid) : []
  /** 〔取り消す〕: 書けない時は理由を窓に出す。できる時は窓を閉じて確かめの窓へ */
  const askCancel = (row: DaycareDayNoteRow, text: string) => {
    if (noteFor === null || busyRef.current) return
    const why = precheck()
    if (why !== null) {
      setNoteErr(why)
      return
    }
    setCancelAsk({ rid: noteFor.rid, name: noteFor.name, d: noteFor.d, row, text })
    setNoteFor(null)
  }
  /** 取り消しを送る（日報と同じ deleteNote＝見た行のままの時だけ取り消す・F09）。d・name は押した時の日・人 */
  const sendCancel = async () => {
    if (cancelAsk === null || busyRef.current) return
    const { name, d, row } = cancelAsk
    setCancelAsk(null)
    const why = precheck()
    if (why !== null) {
      show(`${name}さんの特記：${why}`)
      return
    }
    busyRef.current = true
    try {
      const res = await deleteNote({ id: row.note.id }, row.note, { meta: noteMetaOf(row.note), editedBy: actorId })
      if (res !== 'queued' && !noteDeleted(res)) {
        // 他の端末が先に直していた: 黙って消さない（止まった取り消しは設定の「送れていない申し送り」に出る）
        if (dayRef.current === d) show(`${name}さんの特記：${MSG_CANCEL_HELD}`)
        reloadNotes()
        return
      }
      // 送信待ちにした取り消しも欄からは外す（押した操作のとおりに見せる＝日報と同じ）
      setRemoved((prev) => (prev.day === d ? { day: d, ids: [...prev.ids, row.note.id] } : prev))
      if (dayRef.current === d) show(res === 'queued' ? `${name}さんの特記の取り消し：${isQueuePersisted() ? MSG_QUEUED : MSG_NOT_PERSISTED}` : `${name}さんの特記を取り消しました`)
      if (res !== 'queued') reloadNotes()
    } catch (e) {
      if (dayRef.current === d) show(`${name}さんの特記：${isNoteLockedError(e) ? NOTE_LOCKED_MESSAGE : e instanceof DbError ? e.message : MSG_CANCEL_FAILED}`)
    } finally {
      busyRef.current = false
    }
  }
  const cancelDialog = (
    <ConfirmDialog
      open={cancelAsk !== null}
      title={cancelAsk === null ? '' : `${cancelAsk.name}さんの特記「${specialNoteShort(cancelAsk.text, 12)}」を取り消しますか`}
      body="取り消すと、この表と申し送りの一覧から消えます（記録は復元できません）。よろしければ「取り消す」を押してください。"
      confirmLabel="取り消す"
      danger
      onConfirm={() => void sendCancel()}
      onCancel={() => {
        // やめた時は特記の窓（一覧）へ戻る（2026-12-31 反証レビュー。日が替わっていたら戻らない）
        const back = cancelAsk
        setCancelAsk(null)
        if (back !== null && back.d === dayRef.current) openNote(back.rid, back.name)
      }}
    />
  )
  const noteDialog = (
    <ModalShell open={noteFor !== null} label="特記を書く" onClose={() => (busyRef.current ? undefined : setNoteFor(null))} initialFocus={inputRef} narrow>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void saveNote()
        }}
      >
        <div className="space-y-3 p-4">
          <h2 className="text-lg font-bold text-ink">{noteFor?.name ?? ''}さんの特記</h2>
          {listed.length > 0 ? (
            // 今日の特記の一覧（文と時刻）と、1件ずつの〔取り消す〕（2026-12-31）
            <section aria-labelledby="dc-four-note-list" className="space-y-2">
              <h3 id="dc-four-note-list" className="text-sm font-bold text-ink2">
                今日の特記（{listed.length}件）
              </h3>
              <ul className="space-y-2">
                {listed.map((r) => {
                  const at = fmtTimeHM(r.row.note.occurred_at)
                  return (
                    <li key={r.row.note.id} className="flex items-center gap-gap rounded border border-border bg-surface2 px-2 py-1">
                      <p className="min-w-0 flex-1 break-words text-base text-ink">
                        {r.body.trim()}
                        {at !== '' ? <span className="ml-2 whitespace-nowrap font-num text-sm text-ink2">{at}</span> : null}
                      </p>
                      <button
                        type="button"
                        disabled={noteBusy}
                        onClick={() => askCancel(r.row, r.body.trim())}
                        aria-label={`特記「${r.body.trim()}」${at !== '' ? `（${at}）` : ''}を取り消す`}
                        className="min-h-tap shrink-0 whitespace-nowrap rounded border border-danger bg-surface px-3 text-base font-bold text-danger disabled:border-border disabled:text-ink3"
                      >
                        取り消す
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
          <p className="text-sm text-ink2">
            {listed.length > 0 ? 'もう1件足す時は、' : ''}決まった文を選ぶか、自由に書いてください。区分「デイ」の申し送りとして残ります（直すのは申し送りの画面です）。
          </p>
          <div className="flex flex-wrap gap-gap" role="group" aria-label="決まった文">
            {SPECIAL_NOTE_PHRASES.map((p) => {
              const on = noteText.trim().split('・').includes(p)
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    // もう一度押すと外れる（2026-12-31 反証レビューの軽い指摘）
                    setNoteText((cur) => specialNoteTogglePhrase(cur, p))
                    setNoteErr(null)
                  }}
                  className={
                    on
                      ? 'min-h-tap rounded border border-primary bg-primary px-3 text-base font-bold text-primary-ink'
                      : 'min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink'
                  }
                >
                  {on ? <span aria-hidden="true">✓ </span> : null}
                  {p}
                </button>
              )
            })}
          </div>
          <label className="block text-sm text-ink2">
            特記の文
            <input
              ref={inputRef}
              type="text"
              value={noteText}
              maxLength={SPECIAL_NOTE_MAX}
              onChange={(e) => {
                setNoteText(e.target.value)
                setNoteErr(null)
              }}
              aria-invalid={noteErr !== null ? true : undefined}
              aria-describedby={noteErr !== null ? 'dc-four-note-err' : undefined}
              className="mt-1 block min-h-tap w-full rounded border border-border-strong bg-surface px-2 text-lg text-ink"
            />
          </label>
          {noteErr !== null ? (
            <p id="dc-four-note-err" role="alert" className="rounded border border-danger bg-danger-bg p-2 text-sm text-ink">
              <span aria-hidden="true">▲ </span>
              {noteErr}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
          <button type="button" onClick={() => setNoteFor(null)} disabled={noteBusy} className="min-h-tap rounded border border-border-strong px-4 text-base text-ink disabled:text-ink3">
            キャンセル
          </button>
          <button type="submit" disabled={noteBusy} className="min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:opacity-60">
            {noteBusy ? '保存しています…' : '申し送りにする'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
  const dialogs = (
    <>
      {noteDialog}
      {cancelDialog}
      {trainingDialog}
    </>
  )

  return { trainingFilledOf, trainingCells, excretionCells, noteCell, dialogs, reload }
}
