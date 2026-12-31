// デイ（せせらぎ）の個別記録の画面（/record/daycare/notes・?day= で業務日・?rid= で開く方）。2026-12-30 本人指示。
//
// ・左（狭い画面では上）に今日の方の一覧と5項目の印、右に1人分の5項目（入浴・体操・起立訓練・行動観察・食事）。項目を開いて言葉を押すと
//   文になる（daycareCareText.ts・外部の AI は使わない）。〔別の言い方〕で言い回しが変わる。いつもと違う事は手で打つ（音声でも入る）
// ・〔前回と今日の記録から入れる〕: 書いていない項目に、その方の前回の言葉と、今日の記録（昼食の量・参加した活動・体操）を下書きとして
//   入れる。言い回しは前回と変える。前回の手で打った文は写さない。入れただけでは保存しない（職員が読んで〔保存〕を押す）。
//   入浴していない日・体操に不参加の日は、その項目を入れない
// ・保存は変えた項目だけ・rev 照合。他の端末が先に書いていた時は上書きせず、その文を見せて下書きを残す（saveDaycareCareRecord）
// ・書きかけは人ごとに画面のメモリだけに持つ（ほかの方を開いても消えない）。端末に残さない。離れる前に確かめる（registerUnsaved）
// ・書ける条件は連絡帳と同じ: 入力解禁 input_enabled_daycare／記録者がいる／未来の日は書けない／過去の日は事務所のログインだけ
// ・登録した言葉（2026-12-31・0079）: 各項目の終わりで、ボタンの言葉と出る文を職員が足す・直す・外す（DaycareCarePhrases.tsx）。
//   いつもと違う事の欄に打った文を、そのまま言葉として登録することもできる
// ・内部の記録。ご家族へ渡す連絡帳には載せない。氏名・記録を console に出さない
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  DbError,
  FORBIDDEN_REASON,
  OUTDATED_REASON,
  cachedMyRole,
  fetchAllResidents,
  fetchBathDay,
  fetchDaycareActivities,
  fetchDaycareAttendance,
  fetchDaycareCarePhrases,
  fetchDaycareCarePrev,
  fetchDaycareCareRecords,
  fetchDaycareDay,
  fetchDaycareIntake,
  fetchDaycarePlan,
  fetchMyRole,
  fetchVoiceInputSettings,
  getKindInputGate,
  isCareMissingError,
  kindBlockedMessage,
  removeDaycareCarePhrase,
  removeDaycareCareRecord,
  saveDaycareCarePhrase,
  saveDaycareCareRecord,
  subscribeMyRole,
} from '../lib/db'
import type { MyRole } from '../lib/db'
import { DaycareCarePhrases, emptyPhraseForm, isPhraseFormDirty } from '../components/DaycareCarePhrases'
import type { PhraseForm } from '../components/DaycareCarePhrases'
import { DaycareChangesUnreadNote } from '../components/DaycareTodoPanel'
import { RecorderBar } from '../components/RecorderBar'
import { VOICE_LIVE_MSG, voiceActiveNow } from '../components/VoiceInputButton'
import { VoiceInsertButton, onceVoiceLoader } from '../components/VoiceInsertButton'
import { ConfirmDialog, ErrorBlock, LoadingBlock } from '../components/ui'
import { useDaycareDayState } from '../hooks/useDaycareDayState'
import { buildDaycareBoard, canEditPastDaycareTimes, daycareBathShortLabel, daycareBathStatus } from '../lib/daycare'
import { activityTargets } from '../lib/daycareActivity'
import type { DaycareActivity } from '../lib/daycareActivity'
import {
  CARE_BODY_MAX,
  CARE_FREE_MAX,
  CARE_GROUPS,
  CARE_KINDS,
  CARE_KIND_LABEL,
  CARE_PHRASE_MAX,
  activityPicks,
  baseSeed,
  careBodyError,
  carePhraseError,
  careRecordOf,
  carryPicks,
  choiceOfDraft,
  draftOfRow,
  draftText,
  exercisePicks,
  isDraftDirty,
  mealPick,
  mealPickLabel,
  phrasePick,
  pickSeed,
  previousCare,
  toggleCarePick,
} from '../lib/daycareCareText'
import type { CareDraft, CareKind, CarePhrase, DaycareCareRecord } from '../lib/daycareCareText'
import { loadDaycareDayParts } from '../lib/daycareDayLoad'
import type { DaycareDayParts, DaycareDayReaders } from '../lib/daycareDayLoad'
import { writeDaycareHandoffFor } from '../lib/daycareHandoff'
import { personPath, readPersonDay } from '../lib/daycarePerson'
import { daycareCameMark } from '../lib/daycareProgress'
import { careNotesPath } from '../lib/daycareRoutes'
import { addDays, fmtDayLabel, todayIso } from '../lib/format'
import { registerUnsaved } from '../lib/leaveGuard'
import type { Resident, Staff } from '../lib/types'
import { DaycareNav } from './DaycarePage'

const ERR_LOAD = 'デイの記録を読み込めませんでした。通信状態を確認して、再試行してください。'
const MSG_MISSING = 'デイの個別記録はまだ使えません（サーバー側の設定待ち）。管理者に連絡してください。'
const MSG_GATE_UNKNOWN = 'デイの記録を使える期間かどうかを確認できませんでした（通信エラー）。電波状態を確認して、〔最新に更新〕を押してください。'
const MSG_PAST_OFFICE = '過去の日の個別記録は、事務所のログインでだけ書けます（現場の端末は当日だけ）。'
const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから保存してください。'
const MSG_OFFLINE = '保存できませんでした。通信状態を確認して、もう一度押してください（入れた文は残しています）。'

const DAY_READERS: DaycareDayReaders = {
  day: fetchDaycareDay,
  plan: fetchDaycarePlan,
  attendance: fetchDaycareAttendance,
  baths: fetchBathDay,
  // バイタルはこの画面では使わない（読みに行かない）
  vitals: () => Promise.resolve([]),
  intake: fetchDaycareIntake,
  activities: fetchDaycareActivities,
  isServerMissing: (e) => e instanceof DbError && e.kind === 'server',
}

const BTN = 'inline-flex min-h-tap items-center justify-center rounded border border-border-strong bg-surface px-3 text-base text-ink disabled:border-border disabled:text-ink3'
const BTN_LINE = 'inline-flex min-h-tap items-center justify-center rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3'
const BTN_PRIMARY =
  'inline-flex min-h-tap items-center justify-center rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface disabled:text-ink3'

/** 一覧の印の1文字（読み上げは項目の名前） */
const KIND_SHORT: Record<CareKind, string> = { bath: '浴', exercise: '体', stand: '起', behavior: '行', meal: '食' }

interface PageData {
  day: string
  parts: DaycareDayParts
  records: DaycareCareRecord[] | null
  careMissing: boolean
}
type Note = { tone: 'ok' | 'warn' | 'danger'; text: string }
type Ask = { kind: 'remake'; item: CareKind; pick: string } | { kind: 'remove'; item: CareKind } | { kind: 'phrase'; row: CarePhrase } | { kind: 'day'; to: string }

/** 個別記録の文はそのままの字（申し送りの太字・斜体の印は使わない） */
const careTextOf = (r: DaycareCareRecord): string => r.body
const NO_PHRASES: readonly CarePhrase[] = []
const keyOf = (rid: number, kind: CareKind) => `${rid}:${kind}`

export interface DaycareCarePageProps {
  staff?: Staff[] | null
  actorId?: number | null
}

export function DaycareCarePage({ staff = undefined, actorId = null }: DaycareCarePageProps = {}) {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const [today, setToday] = useState(todayIso())
  const day = readPersonDay(search.get('day'), today)
  const ridParam = Number(search.get('rid'))
  const [data, setData] = useState<PageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [residents, setResidents] = useState<Resident[]>([])
  const [gate, setGate] = useState<{ value: boolean; observed: boolean; forbidden?: true; outdated?: true } | null>(null)
  const [role, setRole] = useState<MyRole | null | undefined>(cachedMyRole())
  /** 書きかけ（`${rid}:${kind}`・この業務日の分だけ） */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, CareDraft>>(new Map())
  const [notes, setNotes] = useState<ReadonlyMap<string, Note>>(new Map())
  /** 開いている項目 */
  const [open, setOpen] = useState<CareKind | null>('bath')
  /** 人ごとの前回（null＝読めない） */
  const [prevs, setPrevs] = useState<ReadonlyMap<number, DaycareCareRecord[] | null>>(new Map())
  const [saving, setSaving] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  /** 保存の帯に出す知らせ（トーストは文と保存のボタンに重なるので使わない） */
  const [said, setSaid] = useState('')
  /** 登録した言葉（全項目。null＝読めない） */
  const [phrases, setPhrases] = useState<CarePhrase[] | null>(null)
  const dict = phrases ?? NO_PHRASES
  /** 書きかけの登録と、その知らせ（項目ごと） */
  const [forms, setForms] = useState<Partial<Record<CareKind, PhraseForm>>>({})
  const [formErr, setFormErr] = useState<Partial<Record<CareKind, string>>>({})
  const [registering, setRegistering] = useState(false)
  const editorRef = useRef<HTMLElement>(null)
  const genRef = useRef(0)
  const dayRef = useRef(day)
  dayRef.current = day

  useEffect(() => {
    const t = window.setInterval(() => setToday(todayIso()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    let alive = true
    setGate(null)
    getKindInputGate('daycare')
      .then((g) => alive && setGate(g))
      .catch(() => alive && setGate({ value: false, observed: false }))
    fetchAllResidents()
      .then((all) => alive && setResidents(all))
      .catch(() => {})
    const askRole = () => void fetchMyRole().then((r) => alive && setRole(r))
    askRole()
    const off = subscribeMyRole(askRole)
    return () => {
      alive = false
      off()
    }
  }, [reloadKey])

  // 日を変えたら書きかけ・知らせ・前回を持ち越さない（日を変える前に、書きかけがあれば確かめる＝goDay）
  useEffect(() => {
    setDrafts(new Map())
    setNotes(new Map())
    setPrevs(new Map())
  }, [day])

  useEffect(() => {
    const gen = ++genRef.current
    setError(null)
    let careMissing = false
    Promise.all([
      loadDaycareDayParts(day, DAY_READERS),
      fetchDaycareCareRecords(day).catch((e: unknown) => {
        careMissing = isCareMissingError(e)
        return null
      }),
      fetchDaycareCarePhrases().catch(() => null),
    ])
      .then(([parts, records, words]) => {
        if (gen !== genRef.current) return
        setData({ day, parts, records, careMissing })
        setPhrases((old) => words ?? old)
      })
      .catch(() => {
        if (gen === genRef.current) setError(ERR_LOAD)
      })
  }, [day, reloadKey])

  const dayState = useDaycareDayState(day, reloadKey)
  const dayChanges = dayState.state?.changes ?? null
  const cur = data !== null && data.day === day ? data : null
  const board = useMemo(() => {
    if (cur === null) return null
    const { snapshot, plan, attendance } = cur.parts
    const usable = snapshot !== null && snapshot.plan_source !== 'unknown'
    return buildDaycareBoard({
      planRows: usable && snapshot !== null ? snapshot.plan_rows : (plan?.rows ?? []),
      source: usable && snapshot !== null ? snapshot.plan_source : (plan?.source ?? 'unknown'),
      residents,
      attendance,
      changes: dayChanges,
    })
  }, [cur, residents, dayChanges])
  const targets = useMemo(() => (board === null ? [] : activityTargets(board.rows)), [board])
  const nameOf = (id: number) => residents.find((r) => r.id === id)?.name ?? `利用者ID ${id}`
  const records = cur?.records ?? null

  // 開く方: 道の rid（今日の一覧にいる方だけ）→ 一覧の先頭
  const rid = targets.includes(ridParam) ? ridParam : (targets[0] ?? null)
  const row = board?.rows.find((r) => r.residentId === rid)

  // ── 今日の記録（言葉の元になる事実） ──
  const facts = useMemo(() => {
    const out: Record<CareKind, string[]> = { bath: [], exercise: [], stand: [], behavior: [], meal: [] }
    if (rid === null || cur === null) return out
    const lunch = cur.parts.intake?.meals.find((m) => m.meal.resident_id === rid && m.meal.meal_slot === 'lunch')?.meal
    const amt = mealPick(lunch)
    if (amt !== null) out.meal = [amt]
    const acts: DaycareActivity[] = (cur.parts.activities ?? []).filter((a) => a.resident_id === rid)
    out.behavior = activityPicks(acts)
    out.exercise = exercisePicks(acts)
    return out
  }, [rid, cur])
  const bath = useMemo(() => {
    if (rid === null || cur === null || !cur.parts.bathsOk) return null
    return daycareBathStatus(cur.parts.baths.find((b) => b.resident_id === rid) ?? null, row?.bathingPlanned ?? false)
  }, [rid, cur, row])
  const exerciseOff =
    rid !== null && (cur?.parts.activities ?? []).some((a) => a.resident_id === rid && a.label === '体操' && (a.participation === 'declined' || a.participation === 'observed'))

  // ── 前回（開いた方の分だけ読む。読めなくても書ける） ──
  const prevReady = rid !== null && prevs.has(rid)
  useEffect(() => {
    if (rid === null || records === null || prevReady) return
    let alive = true
    fetchDaycareCarePrev(rid, day)
      .then((rows) => alive && setPrevs((m) => new Map(m).set(rid, rows)))
      .catch(() => alive && setPrevs((m) => new Map(m).set(rid, null)))
    return () => {
      alive = false
    }
  }, [rid, day, records, prevReady])
  const prev = useMemo(() => (rid === null ? {} : previousCare(prevs.get(rid) ?? [], rid, day)), [prevs, rid, day])

  // ── 書けるか ──
  const gateOpen = gate !== null && gate.observed && gate.value === true
  const blocked: string | null =
    cur?.careMissing === true
      ? MSG_MISSING
      : day < today && !canEditPastDaycareTimes(role)
        ? MSG_PAST_OFFICE
        : gate === null || gateOpen
          ? null
          : gate.forbidden
            ? FORBIDDEN_REASON
            : gate.outdated
              ? OUTDATED_REASON
              : gate.observed
                ? `${kindBlockedMessage('daycare')}。記録の閲覧はできます。`
                : MSG_GATE_UNKNOWN
  const canEdit = blocked === null && gateOpen && records !== null && !saving

  // ── 書きかけ ──
  const recordOf = (r: number, kind: CareKind) => (records === null ? null : careRecordOf(records, r, day, kind))
  /** 今の下書き（無ければ、保存した行か空から始めた形。空の時は今日の記録の言葉を初めから選んでおく） */
  const draftOf = (r: number, kind: CareKind): CareDraft => {
    const d = drafts.get(keyOf(r, kind))
    if (d !== undefined) return d
    const saved = recordOf(r, kind)
    if (saved !== null) return draftOfRow(saved, dict)
    return { p: r === rid ? facts[kind] : [], s: baseSeed(r, day), f: '', text: null, base: null }
  }
  const dirtyKinds = (r: number): CareKind[] => CARE_KINDS.filter((k) => {
    const d = drafts.get(keyOf(r, k))
    return d !== undefined && isDraftDirty(k, d, dict)
  })
  const anyDirty = [...drafts].some(([k, d]) => isDraftDirty(k.slice(k.indexOf(':') + 1) as CareKind, d, dict))
  const anyDirtyRef = useRef(false)
  anyDirtyRef.current = anyDirty || Object.values(forms).some((f) => f !== undefined && isPhraseFormDirty(f))
  useEffect(() => registerUnsaved(() => anyDirtyRef.current), [])

  const setDraft = (kind: CareKind, d: CareDraft) => {
    if (rid === null) return
    setDrafts((m) => new Map(m).set(keyOf(rid, kind), d))
    setSaid('')
    setNote(rid, kind, null)
  }
  const setNote = (r: number, kind: CareKind, n: Note | null) =>
    setNotes((m) => {
      const next = new Map(m)
      if (n === null) next.delete(keyOf(r, kind))
      else next.set(keyOf(r, kind), n)
      return next
    })

  /** 言葉を押した。手で直した文がある時は、作り直してよいか確かめる */
  const press = (kind: CareKind, pick: string, sure = false) => {
    if (rid === null || !canEdit) return
    const d = draftOf(rid, kind)
    if (d.text !== null && d.text.trim() !== '' && !sure) {
      setAsk({ kind: 'remake', item: kind, pick })
      return
    }
    const p = toggleCarePick(kind, d.p, pick)
    setDraft(kind, { ...d, p, text: null })
  }
  const reword = (kind: CareKind) => {
    if (rid === null) return
    const d = draftOf(rid, kind)
    setDraft(kind, { ...d, text: null, s: pickSeed(kind, d.p, d.s + 1, [draftText(kind, { ...d, text: null }, dict), prev[kind]?.body], d.f, dict) })
  }

  /** 書いていない項目に、前回の言葉と今日の記録を下書きとして入れる（保存はしない） */
  const fillable = (kind: CareKind): string[] => {
    if (rid === null || recordOf(rid, kind) !== null) return []
    const d = drafts.get(keyOf(rid, kind))
    if (d !== undefined && draftText(kind, d, dict) !== '') return []
    if (kind === 'bath' && (bath === null || bath.kind === 'notBathed' || bath.kind === 'noPlan')) return []
    if (kind === 'exercise' && exerciseOff) return []
    return carryPicks(kind, prev[kind]?.choice.p ?? [], facts[kind], dict)
  }
  const fillKinds = canEdit && prevReady ? CARE_KINDS.filter((k) => fillable(k).length > 0) : []
  const fillAll = () => {
    if (rid === null) return
    const next = new Map(drafts)
    for (const k of fillKinds) {
      const p = fillable(k)
      next.set(keyOf(rid, k), { p, s: pickSeed(k, p, baseSeed(rid, day), [prev[k]?.body], '', dict), f: '', text: null, base: null })
    }
    setDrafts(next)
    setOpen(null)
    setSaid(`${fillKinds.map((k) => CARE_KIND_LABEL[k]).join('・')}の下書きを入れました。読んで確かめてから保存してください。`)
  }

  const putRecord = (r: number, kind: CareKind, saved: DaycareCareRecord | null) =>
    setData((d) =>
      d === null || d.day !== day || d.records === null
        ? d
        : { ...d, records: [...d.records.filter((x) => !(x.resident_id === r && x.kind === kind)), ...(saved === null ? [] : [saved])] },
    )

  const goPerson = (r: number) => {
    navigate(careNotesPath(day, today, r), { replace: true })
    // まだの項目を開く（入浴の予定も記録も無い方は、入浴を飛ばす）
    const noBath = cur?.parts.bathsOk === true && !(board?.rows.find((x) => x.residentId === r)?.bathingPlanned ?? false) && !cur.parts.baths.some((b) => b.resident_id === r)
    setOpen(CARE_KINDS.find((k) => recordOf(r, k) === null && !(k === 'bath' && noBath)) ?? null)
    // 一覧が上にある狭い画面では、書く所の頭へ送る
    window.requestAnimationFrame(() => editorRef.current?.scrollIntoView({ block: 'start' }))
  }
  const nextRid = rid === null ? null : (targets[targets.indexOf(rid) + 1] ?? null)

  /** 変えた項目だけをまとめて送る（人と日は押した時のもので固定） */
  const save = async (thenNext: boolean) => {
    if (rid === null || !canEdit || actorId === null) return
    const r = rid
    const d0 = day
    const kinds = dirtyKinds(r)
    if (kinds.length === 0) {
      if (thenNext && nextRid !== null) goPerson(nextRid)
      return
    }
    if (voiceActiveNow()) {
      setNote(r, kinds[0], { tone: 'warn', text: VOICE_LIVE_MSG })
      return
    }
    setSaving(true)
    const ok = await Promise.all(
      kinds.map(async (kind) => {
        const d = draftOf(r, kind)
        try {
          const res = await saveDaycareCareRecord({ residentId: r, day: d0, kind, body: draftText(kind, d, dict), choice: choiceOfDraft(d), base: d.base, recordedBy: actorId, editedBy: actorId })
          if (dayRef.current !== d0) return true
          putRecord(r, kind, res.row)
          if (res.kind === 'saved') {
            setDrafts((m) => {
              const next = new Map(m)
              next.delete(keyOf(r, kind))
              return next
            })
            setNote(r, kind, null)
            return true
          }
          // 上書きしていない。いまの行を次の保存の基準にして、下書きは残す
          setDrafts((m) => new Map(m).set(keyOf(r, kind), { ...d, base: res.row }))
          setNote(r, kind, {
            tone: 'warn',
            text:
              res.row === null
                ? '他の端末がこの記録を取り消していました。もう一度〔保存〕を押すと、この文で書き直します。'
                : `他の端末が先に書いていました（いまの文:「${careTextOf(res.row)}」）。もう一度〔保存〕を押すと、この文に置き換わります。`,
          })
          return false
        } catch (e) {
          setNote(r, kind, { tone: 'danger', text: e instanceof DbError ? e.message : MSG_OFFLINE })
          return false
        }
      }),
    )
    setSaving(false)
    if (dayRef.current !== d0) return
    const bad = kinds.find((_, i) => !ok[i])
    if (bad !== undefined) {
      setOpen(bad)
      setSaid(`▲ ${CARE_KIND_LABEL[bad]}は保存できていません。項目の知らせを読んでください。`)
      return
    }
    setSaid(`✓ ${nameOf(r)}さんの${kinds.map((k) => CARE_KIND_LABEL[k]).join('・')}を保存しました。`)
    if (thenNext && nextRid !== null) goPerson(nextRid)
  }

  const remove = async (kind: CareKind) => {
    if (rid === null) return
    const saved = recordOf(rid, kind)
    if (saved === null) return
    setSaving(true)
    try {
      const res = await removeDaycareCareRecord(saved, actorId)
      if (res === 'removed') {
        putRecord(rid, kind, null)
        setDrafts((m) => {
          const next = new Map(m)
          next.delete(keyOf(rid, kind))
          return next
        })
        setNote(rid, kind, { tone: 'ok', text: '記録を取り消しました' })
      } else {
        putRecord(rid, kind, res.row)
        setNote(rid, kind, { tone: 'warn', text: '他の端末が先に直していたので、取り消していません。いまの文を確かめてください。' })
      }
    } catch (e) {
      setNote(rid, kind, { tone: 'danger', text: e instanceof DbError ? e.message : MSG_OFFLINE })
    } finally {
      setSaving(false)
    }
  }

  // ── 言葉の登録 ──
  const canRegister = gateOpen && cur?.careMissing !== true && actorId !== null && phrases !== null && !registering
  const setForm = (kind: CareKind, f: PhraseForm | null) => {
    setForms((m) => ({ ...m, [kind]: f ?? undefined }))
    setFormErr((m) => ({ ...m, [kind]: undefined }))
  }
  const putPhrase = (id: number, row: CarePhrase | null) =>
    setPhrases((l) => {
      const cur = l ?? []
      if (row === null) return cur.filter((x) => x.id !== id)
      return cur.some((x) => x.id === id) ? cur.map((x) => (x.id === id ? row : x)) : [...cur, row]
    })
  /** 登録する。いつもと違う事の欄から作った時だけ、その文を言葉に置き換える（ほかは登録だけ＝その方の文に勝手に足さない） */
  const register = async (kind: CareKind) => {
    const f = forms[kind]
    if (f === undefined || !canRegister) return
    const fail = (text: string) => setFormErr((m) => ({ ...m, [kind]: text }))
    const why = carePhraseError(f, kind, dict, f.base?.id ?? null)
    if (why !== null) {
      fail(why)
      return
    }
    const r = rid
    const d0 = day
    setRegistering(true)
    try {
      const res = await saveDaycareCarePhrase({ kind, label: f.label, texts: f.texts, base: f.base, by: actorId })
      if (res.kind === 'conflict') {
        if (f.base !== null) putPhrase(f.base.id, res.row)
        setForms((m) => ({ ...m, [kind]: { ...f, base: res.row } }))
        fail(res.row === null ? '他の端末がこの言葉を外していました。もう一度押すと、新しく登録します。' : `他の端末が先に直していました（いまの文:「${res.row.texts.join('／')}」）。もう一度押すと、この内容に置き換わります。`)
        return
      }
      const { row } = res
      putPhrase(row.id, row)
      setForm(kind, null)
      const swap = f.base === null && f.from !== null && r !== null && dayRef.current === d0 && canEdit
      if (swap) {
        const start = draftOf(r, kind)
        setDrafts((m) => {
          const d = m.get(keyOf(r, kind)) ?? start
          if (d.text !== null || d.f !== f.from) return m
          return new Map(m).set(keyOf(r, kind), { ...d, p: [...d.p, phrasePick(row.id)], f: '' })
        })
      }
      setSaid(`✓ 「${row.label}」を登録しました。${swap ? 'この方の文にも入っています。' : 'ボタンを押すと文に入ります。'}`)
    } catch (e) {
      fail(e instanceof DbError ? e.message : MSG_OFFLINE)
    } finally {
      setRegistering(false)
    }
  }
  const dropPhrase = async (p: CarePhrase) => {
    setRegistering(true)
    try {
      const res = await removeDaycareCarePhrase(p, actorId)
      putPhrase(p.id, res === 'removed' ? null : res)
      setSaid(res === 'removed' ? `「${p.label}」を登録から外しました。` : `▲ 他の端末が「${p.label}」を直していたので、外していません。いまの内容を確かめてください。`)
    } catch (e) {
      setSaid(`▲ ${e instanceof DbError ? e.message : MSG_OFFLINE}`)
    } finally {
      setRegistering(false)
    }
  }

  const goDay = (to: string, sure = false) => {
    if (anyDirty && !sure) setAsk({ kind: 'day', to })
    else navigate(careNotesPath(to, today), { replace: true })
  }
  const answer = () => {
    const a = ask
    setAsk(null)
    if (a === null) return
    if (a.kind === 'remake') press(a.item, a.pick, true)
    else if (a.kind === 'remove') void remove(a.item)
    else if (a.kind === 'phrase') void dropPhrase(a.row)
    else goDay(a.to, true)
  }

  const voiceLoad = useMemo(() => onceVoiceLoader(fetchVoiceInputSettings), [])

  const header = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-gap">
        <DaycareNav current="care" handoff={() => writeDaycareHandoffFor({ rows: board?.rows ?? null, residents, boardDay: cur?.day ?? null, today })} />
        <RecorderBar actorId={actorId} staff={staff ?? null} />
      </div>
      <div className="flex flex-wrap items-center gap-gap" role="group" aria-label="日付">
        <h1 className="mr-2 text-lg font-bold text-ink">個別記録</h1>
        <button type="button" onClick={() => goDay(addDays(day, -1))} className={`${BTN} min-w-tap text-lg`} aria-label="前の日へ">
          <span aria-hidden="true">‹</span>
        </button>
        <span className="min-w-28 text-center text-lg font-bold text-ink" aria-live="polite">
          {fmtDayLabel(day)}
          {day === today ? <span className="ml-2 text-base text-ok">今日</span> : null}
        </span>
        <button type="button" onClick={() => goDay(addDays(day, 1))} disabled={day >= today} className={`${BTN} min-w-tap text-lg`} aria-label="次の日へ">
          <span aria-hidden="true">›</span>
        </button>
        <button type="button" onClick={() => setReloadKey((n) => n + 1)} className={BTN}>
          最新に更新
        </button>
      </div>
      {blocked !== null ? (
        <p role="status" className="rounded-lg border border-warn bg-warn-bg px-3 py-1.5 text-base text-ink">
          <span aria-hidden="true">▲ </span>
          {blocked}
        </p>
      ) : cur !== null && records === null ? (
        <p role="alert" className="rounded-lg border border-danger bg-danger-bg px-3 py-1.5 text-base text-ink">
          <span aria-hidden="true">▲ </span>個別記録を読み込めませんでした。通信状態を確認して、〔最新に更新〕を押してください（読めるまで書けません）。
        </p>
      ) : null}
      {dayState.unread ? <DaycareChangesUnreadNote onRetry={() => void dayState.refresh()} /> : null}
    </div>
  )

  if (cur === null) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-2">
        {header}
        {error !== null ? <ErrorBlock message={error} onRetry={() => setReloadKey((n) => n + 1)} /> : <LoadingBlock label="その日の記録を読み込んでいます…" />}
      </div>
    )
  }

  /** 一覧の1人分の印 */
  const markOf = (r: number, k: CareKind): { sign: string; word: string; cls: string } => {
    const d = drafts.get(keyOf(r, k))
    if (d !== undefined && isDraftDirty(k, d, dict)) return { sign: '✎', word: '未保存', cls: 'border-warn bg-warn-bg text-ink' }
    if (recordOf(r, k) !== null) return { sign: '✓', word: '保存済み', cls: 'border-ok bg-ok-bg text-ink' }
    return { sign: '', word: records === null ? '読めません' : 'まだ', cls: 'border-border bg-surface text-ink2' }
  }
  const doneCount = targets.filter((r) => CARE_KINDS.some((k) => recordOf(r, k) !== null)).length
  const dirtyNow = rid === null ? [] : dirtyKinds(rid)

  const itemCard = (kind: CareKind) => {
    if (rid === null) return null
    const isOpen = open === kind
    const d = draftOf(rid, kind)
    const saved = recordOf(rid, kind)
    const touched = drafts.has(keyOf(rid, kind))
    const text = draftText(kind, d, dict)
    const dirty = touched && isDraftDirty(kind, d, dict)
    const n = notes.get(keyOf(rid, kind))
    const p = prev[kind]
    const id = `dcn-${rid}-${kind}`
    const why = text === '' ? null : careBodyError(text)
    const status = dirty ? '✎ 未保存' : saved !== null ? '✓ 保存済み' : ''
    const hint =
      kind === 'bath' && bath !== null
        ? `今日の入浴: ${daycareBathShortLabel(bath)}`
        : kind === 'exercise' && exerciseOff
          ? '今日の体操: 不参加・見学'
          : kind === 'meal' && facts.meal.length > 0
            ? `今日の昼食: ${mealPickLabel(facts.meal[0])}`
            : ''
    return (
      <li key={kind} className={`rounded-lg border bg-surface ${isOpen ? 'border-primary' : 'border-border'}`}>
        <button type="button" aria-expanded={isOpen} aria-controls={`${id}-body`} onClick={() => setOpen(isOpen ? null : kind)} className="flex min-h-tap w-full items-start gap-gap px-3 py-2 text-left">
          <span className="w-20 shrink-0 text-base font-bold text-ink">
            <span aria-hidden="true">{isOpen ? '▾ ' : '▸ '}</span>
            {CARE_KIND_LABEL[kind]}
          </span>
          <span className="min-w-0 flex-1 text-base text-ink">
            {isOpen ? <span className="text-ink2">{hint}</span> : text !== '' && (touched || saved !== null) ? text : <span className="text-ink2">{hint === '' ? 'まだ書いていません' : hint}</span>}
          </span>
          {status !== '' ? <span className={`shrink-0 text-sm font-bold ${dirty ? 'text-warn' : 'text-ok'}`}>{status}</span> : null}
        </button>
        {n !== undefined ? (
          <p
            role={n.tone === 'danger' ? 'alert' : 'status'}
            className={`mx-3 mb-2 rounded border p-2 text-sm text-ink ${n.tone === 'danger' ? 'border-danger bg-danger-bg' : n.tone === 'warn' ? 'border-warn bg-warn-bg' : 'border-border bg-surface2'}`}
          >
            {n.tone === 'ok' ? null : <span aria-hidden="true">▲ </span>}
            {n.text}
          </p>
        ) : null}
        {isOpen ? (
          <div id={`${id}-body`} className="space-y-2 border-t border-border p-3">
            {p !== undefined ? <p className="text-sm text-ink2">{`前回 ${fmtDayLabel(p.day)}: ${careTextOf(p)}`}</p> : null}
            <div className="grid gap-x-4 gap-y-gap lg:grid-cols-2">
              {CARE_GROUPS[kind].map((g) => {
                // 昼食の量: 食事の記録がある時は、その値のボタンを先頭に置く
                const extra = kind === 'meal' && g.id === 'amt' ? [...new Set([...facts.meal, ...d.p])].filter((x) => x.startsWith('amt.m')) : []
                const chips = [...extra.map((x) => ({ pick: x, label: `記録: ${mealPickLabel(x)}` })), ...g.chips.map((c) => ({ pick: `${g.id}.${c.id}`, label: c.label }))]
                return (
                  <div key={g.id} role="group" aria-label={`${CARE_KIND_LABEL[kind]}の${g.label}`} className={`flex items-start gap-gap ${chips.length > 3 || chips.map((c) => c.label).join('').length > 12 ? 'lg:col-span-2' : ''}`}>
                    <span className="flex min-h-tap w-20 shrink-0 items-center text-sm font-bold text-ink2">{g.label}</span>
                    <div className="flex min-w-0 flex-1 flex-wrap gap-gap">
                      {chips.map((c) => {
                        const on = d.p.includes(c.pick)
                        return (
                          <button
                            key={c.pick}
                            type="button"
                            aria-pressed={on}
                            disabled={!canEdit}
                            onClick={() => press(kind, c.pick)}
                            className={`inline-flex min-h-tap min-w-tap items-center justify-center rounded px-3 text-base text-ink disabled:text-ink3 ${on ? 'border-2 border-primary bg-accent-bg font-bold' : 'border border-border-strong bg-surface'}`}
                          >
                            {on ? <span aria-hidden="true">✓ </span> : null}
                            {c.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
              <DaycareCarePhrases
                id={id}
                kind={kind}
                phrases={phrases === null ? null : dict.filter((x) => x.kind === kind)}
                picks={d.p}
                canPress={canEdit}
                canRegister={canRegister}
                form={forms[kind] ?? null}
                error={formErr[kind] ?? null}
                busy={registering}
                onPress={(x) => press(kind, x)}
                onForm={(f) => setForm(kind, f)}
                onSave={() => void register(kind)}
                onRemove={(x) => setAsk({ kind: 'phrase', row: x })}
              />
            </div>
            {d.text === null ? (
              <div className="space-y-1">
                <label htmlFor={`${id}-free`} className="block text-sm font-bold text-ink2">
                  いつもと違う事（発熱・ゴロ音など。手で打つと文の最後に付きます）
                </label>
                <textarea
                  id={`${id}-free`}
                  value={d.f}
                  maxLength={CARE_FREE_MAX}
                  rows={2}
                  disabled={!canEdit}
                  onChange={(e) => setDraft(kind, { ...d, f: e.target.value })}
                  className="block w-full scroll-mb-64 rounded border border-border-strong bg-surface p-2 text-base text-ink disabled:bg-surface2 disabled:text-ink3"
                />
                <VoiceInsertButton
                  targetId={`${id}-free`}
                  value={d.f}
                  onChange={(v) => setDraft(kind, { ...d, f: v })}
                  disabled={!canEdit}
                  targetLabel={`${CARE_KIND_LABEL[kind]}のいつもと違う事`}
                  loadSettings={voiceLoad}
                  maxLength={CARE_FREE_MAX}
                />
                {d.f.trim() !== '' && d.f.trim().length <= CARE_PHRASE_MAX && forms[kind] === undefined ? (
                  <button type="button" disabled={!canRegister} onClick={() => setForm(kind, { ...emptyPhraseForm(d.f.trim()), from: d.f })} className={BTN}>
                    この文を言葉に登録
                  </button>
                ) : null}
              </div>
            ) : null}
            {/* できた文: 言葉を押している間も見えるように、下の保存の帯の上に残す（言葉を登録している間は、欄に重なるので残さない） */}
            <div className={`${forms[kind] === undefined ? 'dc-care-text ' : ''}space-y-1 rounded border-2 border-primary bg-surface p-2`}>
              {d.text === null ? (
                <p aria-live="polite" className={`text-base leading-relaxed ${text === '' ? 'text-ink2' : 'text-ink'}`}>
                  {text === '' ? '言葉を押すと、ここに文ができます。' : text}
                </p>
              ) : (
                <textarea
                  aria-label={`${CARE_KIND_LABEL[kind]}の文`}
                  value={d.text}
                  maxLength={CARE_BODY_MAX}
                  rows={4}
                  disabled={!canEdit}
                  onChange={(e) => setDraft(kind, { ...d, text: e.target.value })}
                  className="block w-full rounded border border-border-strong bg-surface p-2 text-base text-ink disabled:bg-surface2 disabled:text-ink3"
                />
              )}
              {why !== null ? (
                <p role="alert" className="text-sm text-danger">
                  <span aria-hidden="true">▲ </span>
                  {why}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-gap">
                {d.text === null ? (
                  <>
                    {!touched && saved === null && text !== '' ? (
                      <button type="button" disabled={!canEdit} onClick={() => setDraft(kind, d)} className={BTN_LINE}>
                        この文を使う
                      </button>
                    ) : null}
                    <button type="button" disabled={!canEdit || d.p.length === 0} onClick={() => reword(kind)} className={BTN}>
                      <span aria-hidden="true">↻ </span>別の言い方
                    </button>
                    <button type="button" disabled={!canEdit || text === ''} onClick={() => setDraft(kind, { ...d, text })} className={BTN}>
                      文を手で直す
                    </button>
                  </>
                ) : (
                  <span className="text-sm text-ink2">手で直した文です。言葉を押すと、文を作り直します。</span>
                )}
                {saved !== null ? (
                  <button type="button" disabled={!canEdit} onClick={() => setAsk({ kind: 'remove', item: kind })} className={`${BTN} ml-auto`}>
                    この記録を取り消す
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </li>
    )
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-2">
      {header}
      {targets.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-3 text-base text-ink2">この日の予定の方がいません（休み・入院中の方は出しません）。</p>
      ) : (
        <div className="dc-care-grid">
          <section aria-label="今日の方" className="dc-care-list rounded-lg border border-border bg-surface">
            <p className="border-b border-border px-3 py-2 text-sm text-ink2">
              書いた方 <span className="font-num font-bold text-ink">{doneCount}</span>／{targets.length}名
            </p>
            <ul>
              {targets.map((r) => {
                const cm = daycareCameMark(board?.rows.find((x) => x.residentId === r))
                return (
                  <li key={r} className="border-b border-border last:border-b-0">
                    <button
                      type="button"
                      aria-current={r === rid ? 'true' : undefined}
                      onClick={() => goPerson(r)}
                      className={`flex min-h-tap w-full items-center gap-2 px-2 py-1 text-left ${r === rid ? 'bg-accent-bg font-bold' : ''}`}
                    >
                      <span className={`shrink-0 text-sm ${cm.textCls}`} title={cm.word}>
                        <span aria-hidden="true">{cm.mark}</span>
                        <span className="sr-only">{cm.word}</span>
                      </span>
                      <span className="min-w-0 flex-1 truncate text-base text-ink">{nameOf(r)}</span>
                      <span className="flex shrink-0 gap-0.5">
                        {CARE_KINDS.map((k) => {
                          const m = markOf(r, k)
                          return (
                            <span key={k} className={`inline-flex h-7 w-6 flex-col items-center justify-center rounded-sm border text-sm font-normal leading-none ${m.cls}`}>
                              <span aria-hidden="true">{m.sign === '' ? KIND_SHORT[k] : m.sign}</span>
                              <span className="sr-only">
                                {CARE_KIND_LABEL[k]}: {m.word}
                              </span>
                            </span>
                          )
                        })}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
            <p className="border-t border-border px-3 py-2 text-sm text-ink2">印: 浴・体・起・行・食（✓ 保存済み／✎ 未保存）</p>
          </section>

          {rid !== null ? (
            <section ref={editorRef} aria-labelledby="h-care" className="min-w-0 scroll-mt-16 space-y-2">
              <div className="flex flex-wrap items-center gap-gap">
                <h2 id="h-care" className="text-lg font-bold text-ink">
                  {nameOf(rid)} 様
                </h2>
                <Link to={personPath(rid, day, today)} className="inline-flex min-h-tap items-center px-1 text-base text-primary underline">
                  1人の記録
                </Link>
                <button type="button" onClick={fillAll} disabled={fillKinds.length === 0} className={`${BTN_LINE} ml-auto`}>
                  前回と今日の記録から入れる
                </button>
              </div>
              {actorId === null && blocked === null ? (
                <p role="status" className="rounded border border-warn bg-warn-bg p-2 text-base text-ink">
                  <span aria-hidden="true">▲ </span>
                  {MSG_NO_RECORDER}
                </p>
              ) : null}
              {prevs.get(rid) === null ? <p className="text-sm text-ink2">前回の記録を読み込めませんでした（書くことはできます）。</p> : null}
              <ul className="space-y-2">{CARE_KINDS.map(itemCard)}</ul>
              <div className="sticky bottom-14 z-10 flex items-center justify-end gap-gap rounded-lg border border-border-strong bg-surface p-2 lg:bottom-0">
                <p role="status" className="mr-auto hidden min-w-0 flex-1 text-sm text-ink2 sm:block">
                  {saving ? '保存しています…' : said !== '' ? said : dirtyNow.length > 0 ? `未保存: ${dirtyNow.map((k) => CARE_KIND_LABEL[k]).join('・')}` : ''}
                </p>
                <button type="button" onClick={() => void save(false)} disabled={!canEdit || actorId === null || dirtyNow.length === 0} className={BTN}>
                  保存
                </button>
                <button type="button" onClick={() => void save(true)} disabled={!canEdit || actorId === null || (nextRid === null && dirtyNow.length === 0)} className={BTN_PRIMARY}>
                  {dirtyNow.length > 0 ? (nextRid === null ? '保存して終わる' : '保存して次の方へ') : '次の方へ'}
                </button>
              </div>
            </section>
          ) : null}
        </div>
      )}
      <ConfirmDialog
        open={ask !== null}
        title={ask?.kind === 'remake' ? '手で直した文を作り直しますか' : ask?.kind === 'remove' ? 'この記録を取り消しますか' : ask?.kind === 'phrase' ? `「${ask.row.label}」を登録から外しますか` : '保存していない文があります'}
        body={
          ask?.kind === 'remake'
            ? '選んだ言葉から文を作り直します。手で直した所は消えます。'
            : ask?.kind === 'remove'
              ? '画面から外れます。取り消した記録は、変更の記録に残ります。'
              : ask?.kind === 'phrase'
                ? 'ボタンが全員の画面から消えます。書き終えた個別記録の文は変わりません。'
                : 'ほかの日へ移ると、保存していない文は消えます。'
        }
        confirmLabel={ask?.kind === 'remake' ? '作り直す' : ask?.kind === 'remove' ? '取り消す' : ask?.kind === 'phrase' ? '外す' : '保存せずに移る'}
        danger={ask?.kind !== 'remake'}
        onConfirm={answer}
        onCancel={() => setAsk(null)}
      />
    </div>
  )
}

export default DaycareCarePage
