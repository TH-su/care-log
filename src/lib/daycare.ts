// デイ（せせらぎ）の記録 段階1 の純ロジック（2026-10-22 代表承認・0041_daycare_stage1.sql）。副作用なし・DB/DOM に触れない。
//
//   デイの測定の冪等キー … daycareVitalKey・parseDaycareVitalKey・nextDaycareSeq（'dc:<業務日>:<利用者id>:<回>'）
//     既存の vitals の kind 'observation' のまま、このキーでデイの測定と見分ける（0011・vitals の制約は変えない）。
//     2台が同じ人の同じ回を測ると同じキー＝同じ行に合流し、0011 の欄ごとの判定で後着が「競合」になる（中10）。
//     取り消した回のキーは使い直さない（0011 は取り消した行を作り直さない）＝次の回は「取り消した回も含めた最大＋1」。
//   到着・在席・帰宅・欠席 … attendanceState・validateAttendance（到着の1タップで在席）
//   1日の一覧 … buildDaycareBoard（予定の行＋記録のある人＋予定外に足した人。照合できない予定は数だけ）
//   テンキー … keypadAppend・keypadComplete・keypadValue（体温 365→36.5・血圧の上と脈は先頭が1か2なら3桁 など）
//   範囲・上下逆 … vitalRangeError・bpPairError（範囲外と上下逆は保存しない＝代表者の回答 5.2 の10）
//   判定 … vitalLevel（施設の基準。SpO2 は既存の個別の下限 spo2LevelFor を使う＝既存の画面と同じ印）
//   欠席の日の入浴 … absentBathAction（その日の行を読んだ結果から、追加・更新・そのままを決める）
//   前回値 … previousVitalOf
//
// 拡張子付きで import する（tests から node で直接読めるようにするため）。個人情報は扱わない（型と計算だけ）。

import {
  BATH_CANCEL_REASON_LABEL,
  BATH_RESULT_LABEL,
  DAYCARE_VITAL_KEY_PREFIX,
  VITAL_RANGE,
} from './types.ts'
import type {
  BathRecord,
  BathResult,
  DaycareAbsentReason,
  DaycareAttendance,
  DaycarePlanRow,
  DaycarePlanSource,
  Level,
  Resident,
  Vital,
} from './types.ts'
import { DAYCARE_ABSENT_REASON_VALUES } from './types.ts'
import { applyDayChanges, changesByResident } from './daycareChanges.ts'
import type { DaycareDayChange, DaycareRowChange } from './daycareChanges.ts'
import { spo2LevelFor } from './vitalAlerts.ts'
import type { ResidentTargets } from './vitalAlerts.ts'
import { diaBpLevelBy, pulseLevelBy, sysBpLevelBy, tempLevelBy, vitalThresholds } from './vitalThresholds.ts'
import type { VitalThresholds } from './vitalThresholds.ts'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

// ══════════════════════════════════════════════════════════════
// デイの測定の冪等キー
// ══════════════════════════════════════════════════════════════

/** client_key を持つバイタル（デイの画面の読み取りだけが client_key を読む） */
export interface KeyedVital extends Vital {
  client_key: string | null
}

/** デイの測定の冪等キー（'dc:2026-10-22:12:1'） */
export function daycareVitalKey(day: string, residentId: number, seq: number): string {
  return `${DAYCARE_VITAL_KEY_PREFIX}${day}:${residentId}:${seq}`
}

const DC_KEY_RE = /^dc:(\d{4}-\d{2}-\d{2}):([1-9]\d{0,17}):([1-9]\d{0,3})$/

/** キーを読む。デイの測定のキーでなければ null */
export function parseDaycareVitalKey(ck: unknown): { day: string; residentId: number; seq: number } | null {
  if (typeof ck !== 'string') return null
  const m = DC_KEY_RE.exec(ck)
  if (m === null) return null
  const residentId = Number(m[2])
  const seq = Number(m[3])
  if (!Number.isSafeInteger(residentId) || !Number.isSafeInteger(seq)) return null
  return { day: m[1], residentId, seq }
}

export function isDaycareVitalKey(ck: unknown): boolean {
  return parseDaycareVitalKey(ck) !== null
}

/**
 * その人・その日の次の回（取り消した回も含めて使った最大＋1。無ければ1）。
 * keys には取り消した行のキーも渡す（取り消した回のキーを使い直すと、0011 が「行が無い」で止める）
 */
export function nextDaycareSeq(keys: readonly string[], day: string, residentId: number): number {
  let max = 0
  for (const k of keys) {
    const p = parseDaycareVitalKey(k)
    if (p !== null && p.day === day && p.residentId === residentId && p.seq > max) max = p.seq
  }
  return max + 1
}

/** 1人の、その日のデイの測定の行（1回目・再測定）。vital=null は「まだ測っていない（この回のキーで新しく作る）」 */
export interface DaycareVitalSlot {
  residentId: number
  seq: number
  key: string
  vital: KeyedVital | null
}

/**
 * 1人の、その日のデイの測定の並び（回の小さい順）。生きている行が無ければ、次の回のキーの空の行を1つ返す
 * （画面はそこへ入れる）。extraSeqs は画面で〔＋再測定〕を押して足した、まだ保存していない回
 */
export function daycareVitalSlots(
  live: readonly KeyedVital[],
  allKeys: readonly string[],
  residentId: number,
  day: string,
  extraSeqs: readonly number[] = [],
): DaycareVitalSlot[] {
  const out: DaycareVitalSlot[] = []
  const seen = new Set<number>()
  for (const v of live) {
    const p = parseDaycareVitalKey(v.client_key)
    if (p === null || p.residentId !== residentId || p.day !== day || v.resident_id !== residentId) continue
    if (seen.has(p.seq)) continue
    seen.add(p.seq)
    out.push({ residentId, seq: p.seq, key: v.client_key as string, vital: v })
  }
  for (const s of extraSeqs) {
    if (seen.has(s)) continue
    seen.add(s)
    out.push({ residentId, seq: s, key: daycareVitalKey(day, residentId, s), vital: null })
  }
  if (out.length === 0) {
    const seq = nextDaycareSeq(allKeys, day, residentId)
    out.push({ residentId, seq, key: daycareVitalKey(day, residentId, seq), vital: null })
  }
  return out.sort((a, b) => a.seq - b.seq)
}

// ══════════════════════════════════════════════════════════════
// 到着・在席・帰宅・欠席
// ══════════════════════════════════════════════════════════════

/** planned=予定（まだ来ていない）/ present=在席（到着の1タップで在席）/ left=帰宅 / absent=欠席 */
export type AttendanceState = 'planned' | 'present' | 'left' | 'absent'

export function attendanceState(a: Pick<DaycareAttendance, 'absent' | 'arrived_at' | 'left_at'> | null | undefined): AttendanceState {
  if (a === null || a === undefined) return 'planned'
  if (a.absent) return 'absent'
  if (a.left_at !== null) return 'left'
  if (a.arrived_at !== null) return 'present'
  return 'planned'
}

/** 端末の時刻（端末＝JST 運用）を 'HH:MM' に */
export function nowHm(d: Date = new Date()): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 予定の時刻（'9:30' のような1桁の時も）を 'HH:MM' に。読めなければ null（時刻を入れる小窓の初めの値に使う） */
export function planHm(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^\s*(\d{1,2}):(\d{2})/.exec(v)
  return m === null ? null : hmOf(`${m[1].padStart(2, '0')}:${m[2]}`)
}

/** 'HH:MM' か 'HH:MM:SS' を 'HH:MM' に。読めなければ null */
export function hmOf(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(v)
  if (m === null) return null
  const s = `${m[1]}:${m[2]}`
  return HM_RE.test(s) ? s : null
}

export interface AttendanceInput {
  absent: boolean
  absent_reason: DaycareAbsentReason | null
  arrived_at: string | null
  left_at: string | null
}

/** 保存前の検証（DB の check 0041 と同じ規則）。通らなければ理由の文 */
export function validateAttendance(v: AttendanceInput): { ok: true } | { ok: false; message: string } {
  if (v.absent) {
    // 「後で」（0047 の〔休み〕の1タップ）も受け付ける（選択肢に出すのは5つ＝types.ts の DAYCARE_ABSENT_REASONS）
    if (v.absent_reason === null || !DAYCARE_ABSENT_REASON_VALUES.includes(v.absent_reason)) {
      return { ok: false, message: '欠席の理由を選んでください。' }
    }
    if (v.arrived_at !== null || v.left_at !== null) {
      return { ok: false, message: '欠席の日は到着・帰宅の時刻を持てません。到着の記録を取り消してから欠席にしてください。' }
    }
    return { ok: true }
  }
  if (v.absent_reason !== null) return { ok: false, message: '欠席でない日に欠席の理由は付けられません。' }
  if (v.arrived_at !== null && !HM_RE.test(v.arrived_at)) return { ok: false, message: '到着の時刻を読み取れませんでした。' }
  if (v.left_at !== null) {
    if (!HM_RE.test(v.left_at)) return { ok: false, message: '帰宅の時刻を読み取れませんでした。' }
    if (v.arrived_at === null) return { ok: false, message: '到着を記録してから帰宅を記録してください。' }
    if (v.left_at < v.arrived_at) return { ok: false, message: '帰宅の時刻が到着より前になっています。時刻を確かめてください。' }
  }
  return { ok: true }
}

/**
 * 人が手を入れていない自動の到着・帰宅だけの行か（0047）。〔休み〕の1タップで、押した瞬間に定時の処理の到着が先に入った時、
 * この形なら読み直してそのまま休みに直す（人の記録が先にあった時は「先に記録があります」で止める）
 */
export function isAutoOnlyAttendance(a: DaycareAttendance | null | undefined): boolean {
  if (a === null || a === undefined || a.absent || a.recorded_by !== null) return false
  if (a.arrived_at === null || a.arrived_auto !== true) return false
  return a.left_at === null || a.left_auto === true
}

/** 人が入れた到着・帰宅の時刻があるか（自動の時刻だけなら false）。〔休み〕で人の記録を消す時だけ確かめを挟む */
export function hasManualTimes(a: DaycareAttendance | null | undefined): boolean {
  if (a === null || a === undefined) return false
  return (a.arrived_at !== null && a.arrived_auto !== true) || (a.left_at !== null && a.left_auto !== true)
}

// ── 過去の日の到着・帰宅の時刻（代表者の決定 2026-10-22・移行 0042） ──────────

/** 過去の日の到着・帰宅の時刻を入力・修正できる役割か（事務所・管理者）。分からない（null・undefined）は現場と同じ＝false */
export function canEditPastDaycareTimes(role: string | null | undefined): boolean {
  return role === 'office' || role === 'admin'
}

/**
 * 到着・帰宅の時刻を変える操作をしてよいか（画面の出し分け。DB は 0042 のトリガで同じ規則を守る）。
 * 今日は誰でも（いまの時刻で押す）。過去の日は事務所・管理者だけ（時刻を入れる・直す・取り消す・時刻の入った方を欠席にする）
 */
export function canChangeDaycareTimes(day: string, today: string, role: string | null | undefined): boolean {
  if (day > today) return false
  if (day === today) return true
  return canEditPastDaycareTimes(role)
}

// ══════════════════════════════════════════════════════════════
// 1日の一覧（予定 ∪ 記録のある人 ∪ 予定外に足した人）
// ══════════════════════════════════════════════════════════════

export interface DaycarePlanEntry {
  start: string | null
  end: string | null
  bathing: boolean
}

export interface DaycareBoardRow {
  residentId: number
  /** その日の予定（時間順。同じ人の2件は2つ並べる＝1枠に畳まない） */
  plans: DaycarePlanEntry[]
  /** 予定がある（名簿と照合できた予定が1件以上） */
  planned: boolean
  /** 週間計画にこの方の記録が2つ以上ある（予定 要確認。時間は出さない） */
  dup: boolean
  /** 週間計画で入院中 */
  hospitalized: boolean
  /** 入浴の予定がある（12:30 の自動の入浴が行を作る相手を含む） */
  bathingPlanned: boolean
  attendance: DaycareAttendance | null
  state: AttendanceState
  /** 予定に無い（記録がある・画面で足した） */
  extra: boolean
  /**
   * 12:30 の自動の入浴（0016 の care_auto_bath）が行を作る相手（予定の bath_resident_id）。休みの直後の〔元に戻す〕で、
   * 休みで作った入浴の行を自動と同じ区分に戻すのは、この相手で 12:30 より前の時だけ（それ以外は行を取り消す＝反証 中4）
   */
  autoBath?: boolean
  /** デイ利用表で承認済みの当日の変更（段1b・daycareChanges.ts。無い方・分からない時は null か無し） */
  change?: DaycareRowChange | null
}

export interface DaycareBoardCounts {
  /** 予定の方（入院中を除く） */
  planned: number
  present: number
  left: number
  absent: number
  /** 予定のうち、まだ到着も欠席も記録していない方 */
  waiting: number
  hospitalized: number
}

export interface DaycareBoard {
  source: DaycarePlanSource
  rows: DaycareBoardRow[]
  /** 名簿に無い方（外部利用者・名簿の在籍者に居ない利用者No）の数（予定の記録の数で数える） */
  notInRoster: number
  /** 週間計画と照合できない予定（氏名の食い違い・氏名で絞れない）の数 */
  unconfirmed: number
  counts: DaycareBoardCounts
}

/** 時刻の並べ替えのキー（'9:30'→'09:30'。読めなければ後ろ） */
function timeKey(t: string | null): string {
  if (t === null) return '99:99'
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  return m === null ? '99:99' : `${m[1].padStart(2, '0')}:${m[2]}`
}

/**
 * 五十音の並べ替えのキー（2026-10-24 代表者の決定・§9.4）: ふりがな（無ければ氏名）を NFKC にそろえ、カタカナをひらがなにする。
 * どちらも無い（名簿に居ない）方は null＝後ろ
 */
export function kanaSortKey(r: { name?: string | null; kana?: string | null } | undefined): string | null {
  if (r === undefined) return null
  const src = typeof r.kana === 'string' && r.kana.trim() !== '' ? r.kana : typeof r.name === 'string' && r.name.trim() !== '' ? r.name : null
  if (src === null) return null
  return src
    .normalize('NFKC')
    .trim()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

const KANA_COLLATOR = new Intl.Collator('ja')

/**
 * 1日の一覧を組む。並びは氏名の五十音（ふりがな、無ければ氏名。同じなら利用者ID）。予定外・予定 要確認も五十音の位置に入れる
 * （2026-10-24 代表者の決定「デイの並びは居室順と関係ないので五十音順」。名簿の取得の並び＝居室順は care-log 全体の共有なので変えない）。
 * 名簿（residents）は退居された方も含めて渡してよい（記録のある方の名前を引くため）。予定の照合はサーバー（daycare_plan）の結果をそのまま使う
 */
export function buildDaycareBoard(p: {
  planRows: readonly DaycarePlanRow[]
  source: DaycarePlanSource
  residents: readonly (Pick<Resident, 'id'> & Partial<Pick<Resident, 'name' | 'kana'>>)[]
  attendance: readonly DaycareAttendance[]
  extraIds?: readonly number[]
  /** デイ利用表の承認済みの当日の変更（段1b）。渡さない・null の時は、曜日の予定のまま（月の実績など） */
  changes?: readonly DaycareDayChange[] | null
}): DaycareBoard {
  const changes = p.changes ?? []
  const planRows = applyDayChanges(p.planRows, changes)
  const changeOf = changesByResident(changes)
  const sortKey = new Map<number, string | null>()
  for (const r of p.residents) sortKey.set(r.id, kanaSortKey(r))
  const byResident = new Map<number, DaycareBoardRow>()
  const notInRoster = new Set<string>()
  const unconfirmed = new Set<string>()
  const att = new Map<number, DaycareAttendance>()
  for (const a of p.attendance) {
    const cur = att.get(a.resident_id)
    if (cur === undefined || a.id > cur.id) att.set(a.resident_id, a)
  }
  const ensure = (residentId: number, extra: boolean): DaycareBoardRow => {
    let row = byResident.get(residentId)
    if (row === undefined) {
      const a = att.get(residentId) ?? null
      row = {
        residentId,
        plans: [],
        planned: false,
        dup: false,
        hospitalized: false,
        bathingPlanned: false,
        attendance: a,
        state: attendanceState(a),
        extra,
      }
      byResident.set(residentId, row)
    }
    return row
  }
  for (const r of planRows) {
    if (r.sched_id === null) continue
    if (r.match === 'external' || r.match === 'absent_roster') {
      notInRoster.add(r.sched_id)
      continue
    }
    if (r.match !== 'mid' && r.match !== 'name') {
      unconfirmed.add(r.sched_id)
      continue
    }
    if (r.resident_id === null) {
      unconfirmed.add(r.sched_id)
      continue
    }
    const row = ensure(r.resident_id, false)
    row.extra = false
    row.planned = true
    row.dup = row.dup || r.dup
    row.hospitalized = row.hospitalized || r.hospitalized
    row.bathingPlanned = row.bathingPlanned || r.bathing
    row.plans.push({ start: r.start_time, end: r.end_time, bathing: r.bathing })
  }
  for (const a of att.values()) ensure(a.resident_id, true)
  for (const id of p.extraIds ?? []) ensure(id, true)
  // 12:30 の自動の入浴が行を作る相手（cron と同じ規則・氏名を見ない）は、照合できない予定（氏名の食い違い）でも
  // 入浴の予定ありとする＝その方を予定外で足して欠席にした時も、入浴を「中止・欠席」にする（反証レビュー重大1）
  const autoBath = new Set<number>()
  for (const r of planRows) if (r.sched_id !== null && typeof r.bath_resident_id === 'number') autoBath.add(r.bath_resident_id)
  const rows = [...byResident.values()]
  for (const r of rows) {
    r.autoBath = autoBath.has(r.residentId)
    if (r.autoBath) r.bathingPlanned = true
    r.change = changeOf.get(r.residentId) ?? null
    // 承認済みの休みの方（移行 0075）と、時間の変更で 12:30 より後に来る方（移行 0077）には、12:30 の自動の入浴は入らない＝入浴は職員が記録する
    if (noAutoBath(r.change)) r.autoBath = false
  }
  for (const r of rows) r.plans.sort((a, b) => timeKey(a.start).localeCompare(timeKey(b.start)))
  rows.sort((a, b) => {
    const ka = sortKey.get(a.residentId) ?? null
    const kb = sortKey.get(b.residentId) ?? null
    if (ka !== kb) {
      if (ka === null) return 1
      if (kb === null) return -1
      const c = KANA_COLLATOR.compare(ka, kb)
      if (c !== 0) return c
    }
    return a.residentId - b.residentId
  })
  const counts: DaycareBoardCounts = { planned: 0, present: 0, left: 0, absent: 0, waiting: 0, hospitalized: 0 }
  for (const r of rows) {
    if (r.hospitalized && r.state === 'planned') {
      counts.hospitalized += 1
      continue
    }
    if (r.planned) counts.planned += 1
    if (r.state === 'present') counts.present += 1
    else if (r.state === 'left') counts.left += 1
    else if (r.state === 'absent' || isRestApproved(r)) counts.absent += 1
    else if (r.planned) counts.waiting += 1
  }
  // 曜日の予定が無い日（none）でも、追加の方がいれば予定のある日として出す
  const source = p.source === 'none' && rows.some((r) => r.planned) ? 'kv' : p.source
  return { source, rows, notInRoster: notInRoster.size, unconfirmed: unconfirmed.size, counts }
}

/** デイ利用表で休みを承認済みで、来た記録（在席・帰宅）も休みの記録もまだ無い方（段1b）。一覧・件数・印では休みと同じに扱う */
export function isRestApproved(row: Pick<DaycareBoardRow, 'state' | 'change'>): boolean {
  return row.state === 'planned' && row.change?.kind === 'absent'
}

/**
 * 一括の画面（バイタル一括・食事一括・活動一括・機能訓練）に出す方（2026-10-24 代表者の決定 §9.4 の4）: 予定の方のうち、
 * 休み・入院中を除く全員（到着の前の方も入る）と、予定外で来た方（在席・帰宅）。並びは一覧のまま（五十音）。
 * 休みの承認がある方は、来た記録（在席・帰宅）が付くまで出さない（段1b）
 */
export function daycareBulkRows<T extends Pick<DaycareBoardRow, 'residentId' | 'state' | 'planned' | 'hospitalized' | 'change'>>(rows: readonly T[]): T[] {
  return rows.filter(
    (r) => r.state === 'present' || r.state === 'left' || (r.state === 'planned' && r.planned && !r.hospitalized && !isRestApproved(r)),
  )
}

/**
 * 一括の画面に出す方（daycareBulkRows）の source_id（利用者No）を一覧の並びのまま返す。排泄ケアアプリへの受け渡し（§9.7）の
 * キーはこの結果から作る。名簿に居ない方・source_id の空の方は除く。同じ source_id は1回だけ
 */
export function daycareBulkSourceIds(
  rows: readonly Pick<DaycareBoardRow, 'residentId' | 'state' | 'planned' | 'hospitalized' | 'change'>[],
  residents: readonly Pick<Resident, 'id' | 'source_id'>[],
): string[] {
  const sid = new Map<number, string>()
  for (const r of residents) if (typeof r.source_id === 'string' && r.source_id.trim() !== '') sid.set(r.id, r.source_id.trim())
  const out: string[] = []
  for (const r of daycareBulkRows(rows)) {
    const s = sid.get(r.residentId)
    if (s !== undefined && !out.includes(s)) out.push(s)
  }
  return out
}

/** 予定の時間の表示（'9:30〜12:00／13:00〜15:30'）。時刻の無い予定は '時間未定' */
export function fmtPlanTimes(plans: readonly DaycarePlanEntry[]): string {
  const hm = (t: string | null) => {
    if (t === null) return null
    const m = /^(\d{1,2}):(\d{2})/.exec(t)
    return m === null ? null : `${Number(m[1])}:${m[2]}`
  }
  const parts = plans.map((x) => {
    const s = hm(x.start)
    const e = hm(x.end)
    if (s === null && e === null) return '時間未定'
    return `${s ?? '?'}〜${e ?? '?'}`
  })
  return parts.join('／')
}

// ══════════════════════════════════════════════════════════════
// テンキー（一括バイタル）
// ══════════════════════════════════════════════════════════════

export type DaycareVitalField = 'temp' | 'sys_bp' | 'dia_bp' | 'pulse' | 'spo2'
/**
 * 5つの欄の順（体温 → 血圧の上 → 下 → 脈 → SpO2）。1人の画面の並び・送る値の並びはこの順のまま。
 * バイタル一括の列の並びと欄送りの順は DC_BULK_VITAL_ORDER（2026-11-09 計画B2）
 */
export const DAYCARE_VITAL_FIELDS: readonly DaycareVitalField[] = ['temp', 'sys_bp', 'dia_bp', 'pulse', 'spo2']
/**
 * バイタル一括の列の並びと欄送りの順（2026-11-09 計画B2・代表者の指示「KT は SpO2 の右側に」）:
 * 血圧の上 → 下 → 脈 → SpO2 → 体温。体温の次は次の方の血圧の上
 */
export const DC_BULK_VITAL_ORDER: readonly DaycareVitalField[] = ['sys_bp', 'dia_bp', 'pulse', 'spo2', 'temp']
/** バイタル一括の次の欄（DC_BULK_VITAL_ORDER の次）。体温（最後の欄）の次は null（次の方へ） */
export function nextBulkVitalField(f: DaycareVitalField): DaycareVitalField | null {
  const i = DC_BULK_VITAL_ORDER.indexOf(f)
  return i < 0 || i >= DC_BULK_VITAL_ORDER.length - 1 ? null : DC_BULK_VITAL_ORDER[i + 1]
}
export const DAYCARE_VITAL_LABEL: Record<DaycareVitalField, string> = {
  temp: '体温',
  sys_bp: '血圧の上',
  dia_bp: '血圧の下',
  pulse: '脈',
  spo2: 'SpO2',
}
export const DAYCARE_VITAL_UNIT: Record<DaycareVitalField, string> = {
  temp: '℃',
  sys_bp: 'mmHg',
  dia_bp: 'mmHg',
  pulse: '回/分',
  spo2: '%',
}
/** 表の列の見出し（定時バイタルの表と同じ短い呼び名。読み上げは DAYCARE_VITAL_LABEL・今日の画面の改善 2回目 2026-10-24） */
export const DAYCARE_VITAL_HEAD: Record<DaycareVitalField, string> = {
  temp: 'KT',
  sys_bp: '上',
  dia_bp: '下',
  pulse: 'P',
  spo2: 'SpO2',
}

/**
 * 表の「状態」の列に出す短い印（今日の画面の改善 2回目）。kind は画面の保存の状態、pend は送信待ちの状態。
 * 食い違い・止まり・拒否・失敗 → ▲ 要確認／送信中 → ↻ 送信中／送信待ち → ⚠ 未送信／保存できた → ✓ 保存済み／無し → null。
 * 詳しい文と解き方のボタンは行の下に出す（SlotStatus）
 */
export function dcVitalSlotMark(
  kind: 'saving' | 'saved' | 'queued' | 'held' | 'conflict' | 'error' | undefined,
  pend: 'pending' | 'conflict' | 'rejected' | null,
): { mark: string; text: string; tone: 'ok' | 'info' | 'warn' } | null {
  if (kind === 'conflict' || kind === 'error' || kind === 'held' || pend === 'conflict' || pend === 'rejected') return { mark: '▲', text: '要確認', tone: 'warn' }
  if (kind === 'saving') return { mark: '↻', text: '送信中', tone: 'info' }
  if (kind === 'queued' || pend === 'pending') return { mark: '⚠', text: '未送信', tone: 'warn' }
  if (kind === 'saved') return { mark: '✓', text: '保存済み', tone: 'ok' }
  return null
}

/** その欄の桁数（入れた時点で決まる）。体温は小数点なしなら3桁 */
function digitsWanted(field: DaycareVitalField, first: string): number {
  if (field === 'temp') return 3
  if (field === 'sys_bp' || field === 'pulse') return first === '1' || first === '2' ? 3 : 2
  return first === '1' ? 3 : 2 // dia_bp・spo2
}

/**
 * テンキーの1キーを足した入力（数字・小数点）。足せないキーは今の入力のまま返す
 * （体温以外の小数点・2つ目の小数点・桁の上限を超える数字・小数第2位）
 */
export function keypadAppend(field: DaycareVitalField, buf: string, key: string): string {
  if (key === '.') {
    if (field !== 'temp' || buf.includes('.') || buf === '') return buf
    return `${buf}.`
  }
  if (!/^\d$/.test(key)) return buf
  if (field === 'temp' && buf.includes('.')) {
    const frac = buf.split('.')[1] ?? ''
    return frac.length >= 1 ? buf : buf + key
  }
  const digits = buf.replace('.', '')
  if (digits.length >= 3) return buf
  return buf + key
}

/** その欄が埋まった（次の欄へ自動で進む）か */
export function keypadComplete(field: DaycareVitalField, buf: string): boolean {
  if (buf === '') return false
  if (field === 'temp' && buf.includes('.')) return /^\d{2}\.\d$/.test(buf)
  const digits = buf.replace('.', '')
  return digits.length >= digitsWanted(field, digits[0])
}

/** 入力の文字を数にする（体温 '365'→36.5・'36.5'→36.5・'37'→37）。読めなければ null。範囲は見ない */
export function keypadValue(field: DaycareVitalField, buf: string): number | null {
  const s = buf.replace(/\.$/, '')
  if (s === '') return null
  if (field === 'temp') {
    if (/^\d{3}$/.test(s)) return Number(`${s.slice(0, 2)}.${s.slice(2)}`)
    if (/^\d{1,2}(\.\d)?$/.test(s)) return Number(s)
    return null
  }
  return /^\d{1,3}$/.test(s) ? Number(s) : null
}

/** 範囲外なら理由の文（保存しない）。範囲は DB の check と同じ VITAL_RANGE */
export function vitalRangeError(field: DaycareVitalField, v: number | null): string | null {
  if (v === null) return null
  const [lo, hi] = VITAL_RANGE[field]
  if (!Number.isFinite(v) || v < lo || v > hi) {
    const shown = field === 'temp' ? v.toFixed(1) : String(v)
    const range = field === 'temp' ? `${lo.toFixed(1)}〜${hi.toFixed(1)}` : `${lo}〜${hi}`
    return `${DAYCARE_VITAL_LABEL[field]}は ${range} で入れてください（入れた値: ${shown}）。`
  }
  return null
}

/** 血圧の上下が逆（上 ≦ 下）なら理由の文（保存しない）。片方が空なら見ない */
export function bpPairError(sys: number | null, dia: number | null): string | null {
  if (sys === null || dia === null) return null
  if (sys <= dia) return `血圧の上（${sys}）が下（${dia}）以下になっています。測り直して入れてください。`
  return null
}

/**
 * 判定（SpO2 は既存の個別の下限＝resident_targets を使う。既存の画面と同じ印）。
 * t＝その方のその日の基準（段階2d-2: 個人の閾値＝vitalLimits.ts の thresholdsLookup）。省くと施設の基準（いまの基準値）
 */
export function vitalLevel(field: DaycareVitalField, v: number | null, target?: ResidentTargets | null, t: VitalThresholds = vitalThresholds()): Level {
  if (v === null) return null
  if (field === 'temp') return tempLevelBy(v, t)
  if (field === 'sys_bp') return sysBpLevelBy(v, t)
  if (field === 'dia_bp') return diaBpLevelBy(v, t)
  if (field === 'pulse') return pulseLevelBy(v, t)
  return spo2LevelFor(v, target ?? null, t)
}

/** 判定の言葉（色だけに頼らない＝記号と並べて出す） */
export const LEVEL_WORD: Record<Exclude<Level, null>, string> = {
  'danger-high': '危険・高い',
  'warn-high': '注意・高い',
  'warn-low': '注意・低い',
  'danger-low': '危険・低い',
}

/** 1回の測定に基準を外れた欄があるか（〔＋再測定〕を出す）。t＝その方のその日の基準（段階2d-2・省くと施設の基準） */
export function vitalNeedsRecheck(v: Partial<Record<DaycareVitalField, number | null>>, target?: ResidentTargets | null, t: VitalThresholds = vitalThresholds()): boolean {
  return DAYCARE_VITAL_FIELDS.some((f) => vitalLevel(f, v[f] ?? null, target, t) !== null)
}

/**
 * 最初に基準を外れた欄（再測定はそこから入れ始める）。無ければ並びの先頭（省くと体温）。t＝その方のその日の基準（段階2d-2・省くと施設の基準）。
 * order＝欄の並び（2026-11-09 計画B2: バイタル一括は DC_BULK_VITAL_ORDER を渡す。省くと今までと同じ DAYCARE_VITAL_FIELDS）
 */
export function firstAbnormalField(
  v: Partial<Record<DaycareVitalField, number | null>>,
  target?: ResidentTargets | null,
  t: VitalThresholds = vitalThresholds(),
  order: readonly DaycareVitalField[] = DAYCARE_VITAL_FIELDS,
): DaycareVitalField {
  return order.find((f) => vitalLevel(f, v[f] ?? null, target, t) !== null) ?? order[0] ?? 'temp'
}

// ══════════════════════════════════════════════════════════════
// 欠席の日の入浴（その日の行を読む → あれば更新 → 無ければ追加 → 23505 なら読み直して更新）
// ══════════════════════════════════════════════════════════════

export type AbsentBathAction =
  /** 入浴の予定も行も無い（何もしない） */
  | { kind: 'none' }
  /** 行が無く入浴の予定がある → 「中止・欠席」を追加する（12:30 の自動の行を作らせない） */
  | { kind: 'insert' }
  /** 行がある → 「中止・欠席」に直す。confirm=true は人が記録した入浴（入浴した）を直す＝確認を挟む */
  | { kind: 'update'; record: BathRecord; confirm: boolean }
  /** 既に「中止」（欠席以外の理由・人の記録）→ 人の記録を残す（理由を上書きしない） */
  | { kind: 'keep'; record: BathRecord }
  /** 既に「中止・欠席」 */
  | { kind: 'already'; record: BathRecord }

export function absentBathAction(existing: BathRecord | null, bathingPlanned: boolean): AbsentBathAction {
  if (existing === null) return bathingPlanned ? { kind: 'insert' } : { kind: 'none' }
  if (existing.result === 'cancel') {
    if (existing.cancel_reason === 'absent') return { kind: 'already', record: existing }
    if (existing.auto) return { kind: 'update', record: existing, confirm: false }
    return { kind: 'keep', record: existing }
  }
  // 自動の行（全身浴・休業日の訪問）は確認なしで直す。人が記録した入浴は確認を挟む
  return { kind: 'update', record: existing, confirm: !existing.auto }
}

/**
 * デイの到着・欠席の修正（payload）を送る前に、行（row）がほかの端末で取り消された・休みに変わっているか。
 * 取り消した行にも休みの印や時刻が残り、休みの行は時刻が空なので、送った列だけを見ると「届いていた」と同じ形になる
 * （〔休みのままにする〕〔帰りを取り消す〕が知らせずに捨てられていた・段1b の反証4回目 重1）。
 * ・db.ts の再送: この時は「届いていた」とせず、止めて知らせる（届いた後に他の端末が変えた時も区別できないので、残す側へ倒す）
 * ・設定の「送れていない記録」: この端末の内容では直せない（取り消した行は直せない・休みの行には時刻だけを書けない）ので、取り下げだけを出す
 */
export function daycareChangedSince(payload: Record<string, unknown>, row: Record<string, unknown>): boolean {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(payload, k)
  if (!has('deleted_at') && row.deleted_at !== null && row.deleted_at !== undefined) return true
  // 時刻だけを直す書き込みは、休みでない行にしか出さない（休みの付け外しは absent を必ず一緒に送る）
  return !has('absent') && (has('arrived_at') || has('left_at')) && row.absent === true
}

/**
 * デイの到着・欠席の修正（payload）をいまの行（row）に重ねると、データベースに必ず断られるか（決まりは保存前の検証 validateAttendance と同じ1つ）。
 * 例: 休みの印だけを送る〔休みのままにする〕や休みの理由だけの修正が、ほかの端末の〔到着〕と重なった時（見直し6回目 中2）・
 * 〔帰宅〕が、ほかの端末の到着の取り消しと重なった時
 */
export function daycareFixRefused(payload: Record<string, unknown>, row: Record<string, unknown>): boolean {
  const after = (k: string) => (Object.prototype.hasOwnProperty.call(payload, k) ? payload[k] : row[k]) ?? null
  return !validateAttendance({
    absent: after('absent') === true,
    absent_reason: after('absent_reason') as DaycareAbsentReason | null,
    arrived_at: hmOf(after('arrived_at')),
    left_at: hmOf(after('left_at')),
  }).ok
}

/**
 * 過去の日のデイの到着・欠席の書き込みが、現場のログインでは必ず断られる形か（サーバーの守り 0042・0043 と同じ決まり。設定の「送れていない記録」の
 * 出し分けだけに使う＝最後に決めるのはサーバー）。過去の日の行だと分かっている時に呼ぶ。
 * ・追加（row が null）: 到着・帰宅の時刻が入っている時
 * ・修正: 到着・帰宅の時刻が変わる時（消す時も）・時刻の入った行を取り消す時。時刻の無い休み・理由や備考だけの修正・時刻が同じままの修正は通る
 * 決まりの表は tests/daycare-past-day-table.mjs（サーバーの試験と同じ表。条件を足す時は、先に表を直す）
 */
export function daycarePastTimesRefused(payload: Record<string, unknown>, row: Record<string, unknown> | null): boolean {
  if (row === null) return hmOf(payload.arrived_at) !== null || hmOf(payload.left_at) !== null
  const has = (k: string) => Object.prototype.hasOwnProperty.call(payload, k)
  if (['arrived_at', 'left_at'].some((k) => has(k) && hmOf(payload[k]) !== hmOf(row[k]))) return true
  const dead = (v: unknown) => v !== null && v !== undefined
  return has('deleted_at') && dead(payload.deleted_at) && !dead(row.deleted_at) && (hmOf(row.arrived_at) !== null || hmOf(row.left_at) !== null)
}

// ══════════════════════════════════════════════════════════════
// デイの画面の入浴の状態（2026-10-22 親セッション経由の本番の実測: 12:30 の自動の「全身浴」は誰も確かめないまま残っていた）
// 自動の記録（auto=true）は「確かめていない予定値」として見分け、〔予定どおり実施〕の1タップで人の記録にする。
// ※入浴の画面（既存 BathRecordPage）は 2026-10-01 代表指示どおり自動の印を出さないまま（この区別はデイの画面だけ）
// 2026-10-23 代表者の決定（今日の画面の改善 3）: 自動の全身浴は「済」とだけ出す（「自動」の文字は出さない）・「入浴 未確認」の
// 数から外す（前の決定「▲ 未確認」を改める）。予定があって 12:30 より前の方は「予定」と出す
// ══════════════════════════════════════════════════════════════

/** 12:30 の自動の入浴（0015・0016 の care_auto_bath）の時刻（日本時間 'HH:MM'） */
export const DAYCARE_AUTO_BATH_AT = '12:30'

/** その日の変更（時間の変更・追加）で、来るのが 12:30 の自動の入浴より後になった方か */
export function comesAfterAutoBath(c: DaycareBoardRow['change']): boolean {
  return (c?.kind === 'time' || c?.kind === 'extra') && c.start !== null && c.start > DAYCARE_AUTO_BATH_AT
}

/**
 * その日の変更で、12:30 の自動の入浴が入らない方か（承認済みの休み・12:30 より後に来る方。変更の無い方・旗が切の時は false）。
 * 休業日の「訪問介護で入浴」（visit）は、デイに来る時刻と関係が無いので、休みの承認の時だけ入らない。
 * サーバー（移行 0077）は、12:30 の時に人が到着を入れていた方には変更があっても入れるが、端末の値からは「12:30 の時」が分からない
 * （14:10 に入れた到着・印の列が返らない行）。分からない時は入浴を「未」にする＝入浴していないのに「済」を残さない側へ倒す。
 * 決まりの表は tests/daycare-bath-table.mjs（サーバーの試験と同じ表。条件を足す時は、先に表を直す）
 */
export function noAutoBath(c: DaycareBoardRow['change'], result: BathResult = 'full'): boolean {
  return c?.kind === 'absent' || (result !== 'visit' && comesAfterAutoBath(c))
}

/**
 * この方に 12:30 の自動の入浴が入るかを、画面では決められないか（段1b の旗が入の時だけ。切の時は false＝今までどおり）。
 * 当日の変更は、どなたの分か決められた方にしか付かない。週間計画に記録が2つある方・氏名の食い違いなどで照合できない方・変更を読めない時は、
 * 「変更が無い」のか「分からない」のか区別できない。サーバーは記録の番号と利用者No で見て入れないことがあるので、
 * 〔休み〕→〔元に戻す〕で入浴を「済」にせず「未」に戻す（見直し6回目 中1・noAutoBath と同じ側へ倒す）
 */
export function autoBathUnknown(row: Pick<DaycareBoardRow, 'dup' | 'planned'>, s: { on: boolean; unread: boolean }): boolean {
  return s.unread || (s.on && (row.dup || !row.planned))
}

export type DaycareBathStatus =
  /** 入浴の予定も記録も無い */
  | { kind: 'noPlan' }
  /** 入浴の予定があり、まだ記録が無い（12:30 より前など） */
  | { kind: 'todo' }
  /** 自動の記録（cron が予定から作った・まだ誰も確かめていない） */
  | { kind: 'auto'; record: BathRecord }
  /** 人が記録した入浴（全身浴・シャワー浴・部分浴・清拭・訪問介護で入浴） */
  | { kind: 'done'; record: BathRecord }
  /** 人が記録した「入浴していない」（中止・欠席） */
  | { kind: 'notBathed'; record: BathRecord }

export function daycareBathStatus(record: BathRecord | null, bathingPlanned: boolean): DaycareBathStatus {
  if (record === null) return bathingPlanned ? { kind: 'todo' } : { kind: 'noPlan' }
  if (record.auto) return { kind: 'auto', record }
  if (record.result === 'cancel') return { kind: 'notBathed', record }
  return { kind: 'done', record }
}

/** 画面の一言（記号＋文字。色だけに頼らない） */
export function daycareBathLabel(st: DaycareBathStatus): string {
  if (st.kind === 'noPlan') return '予定なし'
  if (st.kind === 'todo') return '予定'
  // 自動の記録は入ったことを前提にする（代表者の決定 3・「自動」の文字は出さない）
  if (st.kind === 'auto') return '済'
  if (st.kind === 'done') return `✓ ${BATH_RESULT_LABEL[st.record.result]}`
  const r = st.record.cancel_reason
  return `入浴していない（${r === null ? '理由なし' : BATH_CANCEL_REASON_LABEL[r]}）`
}

/**
 * 一覧の1行に出す短い一言（記号＋文字。色だけに頼らない・代表者の決定 2026-10-23 の 1人1行）。自動の行も「済」
 * （「自動」の文字は出さない）。入浴していない時は「中止（理由）」
 */
export function daycareBathShortLabel(st: DaycareBathStatus): string {
  if (st.kind === 'noPlan') return '予定なし'
  if (st.kind === 'todo') return '予定'
  if (st.kind === 'auto') return '済'
  if (st.kind === 'done') return `✓ ${BATH_RESULT_LABEL[st.record.result]}`
  const r = st.record.cancel_reason
  return `中止（${r === null ? '理由なし' : BATH_CANCEL_REASON_LABEL[r]}）`
}

/** まだ人が確かめていない（予定あり・未記録か、自動の記録のまま） */
export function bathNeedsCheck(st: DaycareBathStatus): boolean {
  return st.kind === 'todo' || st.kind === 'auto'
}

/**
 * 件数の帯の「入浴 未確認」に数えるか（代表者の決定 2026-10-23 の 3）。自動の行（済）は数えない。
 * ・在席・帰宅の方: 予定があって行が無いまま 12:30 を過ぎた時（自動が入らなかった＝旗・照合の都合）だけ。12:30 より前は「予定」で数えない。
 *   過去の日は、予定があって行が無ければ数える
 * ・休みの方: 自動の行が残っている時（入浴の旗の封鎖・通信の失敗などで「中止（休み）」に直せなかった）
 * ・それ以外（予定・入院中など）は数えない
 */
export function bathCountsUnchecked(
  st: DaycareBathStatus,
  state: AttendanceState,
  opts: { pastDay: boolean; nowHm: string },
): boolean {
  if (state === 'present' || state === 'left') return st.kind === 'todo' && (opts.pastDay || opts.nowHm >= DAYCARE_AUTO_BATH_AT)
  if (state === 'absent') return st.kind === 'auto'
  return false
}

// ══════════════════════════════════════════════════════════════
// 前回値・絞り込み
// ══════════════════════════════════════════════════════════════

// ── 日報の「発熱者」に載せるデイの測定（代表者の決定 2026-10-22） ──────────

/**
 * 発熱（注意の高値以上＝今の基準 37.5℃以上）か。タイムラインの「▲発熱」（TimelinePage の isFever）と同じ判定。
 * t＝その方のその日の基準（段階2d-2: 個人の閾値）。省くと施設の基準
 */
export function isFeverTemp(temp: number | null | undefined, t: VitalThresholds = vitalThresholds()): boolean {
  const lv = tempLevelBy(typeof temp === 'number' ? temp : null, t)
  return lv === 'warn-high' || lv === 'danger-high'
}

/**
 * 日報の発熱者（kind='observation'）に載せる行。デイの測定（冪等キー dc: の行＝daycareIds）は、その方のその日のデイの測定に
 * 1回でも発熱があれば全部載せ（再測定の経過が見える）、無ければ載せない。デイ以外の行（日報で入れた発熱者）は今までどおり全部。
 * daycareIds が分からない（undefined）時は今までどおり全部載せる（消すより載せる）。
 * keepIds＝日報で直している最中の行（止まった控え・送信待ち）。その方のデイの測定は発熱が無くても載せ続ける（隠すと「他の端末で
 * 取り消された」と誤って裁かれ、送信待ちの印も見えなくなるため＝反証レビュー4巡目 F1・F9）
 * tFor＝その方のその日の基準（段階2d-2: 個人の閾値。日報の日の分）。省くと施設の基準
 */
export function dailyFeverObservations<T extends { id: number; resident_id: number; temp: number | null }>(
  list: readonly T[],
  daycareIds: readonly number[] | undefined,
  keepIds?: ReadonlySet<number>,
  tFor?: (residentId: number) => VitalThresholds,
): T[] {
  if (daycareIds === undefined) return [...list]
  const dc = new Set(daycareIds)
  const shown = new Set<number>()
  for (const v of list)
    if (dc.has(v.id) && (isFeverTemp(v.temp, tFor?.(v.resident_id)) || (keepIds !== undefined && keepIds.has(v.id)))) shown.add(v.resident_id)
  return list.filter((v) => !dc.has(v.id) || shown.has(v.resident_id))
}

/**
 * 控え（止まっている行）の行キーを、いまの並びで付け直す。日報の発熱者の行キーは「その方の中で何番目か」で決まるため、
 * デイの測定の出し入れで同じ方の日報の行の位置が変わると、古いキーの控えは〔くらべて選ぶ〕と一言を出す行を失う
 * （反証レビュー5巡目 中1）。keyOf が null（いまの一覧に無い行）の控えはそのまま。
 * 戻り値: next＝付け直した控え（変わらなければ null）・moves＝[古いキー, 新しいキー]（一言を移すため）
 */
export function rekeyHeld<T extends { rowKey: string }>(
  held: Readonly<Record<number, T>>,
  keyOf: (id: number) => string | null,
): { next: Record<number, T> | null; moves: [string, string][]; stay: string[] } {
  let next: Record<number, T> | null = null
  const moves: [string, string][] = []
  const stay: string[] = []
  for (const [idText, c] of Object.entries(held)) {
    const id = Number(idText)
    const k = keyOf(id)
    if (k === null || k === c.rowKey) {
      stay.push(c.rowKey)
      continue
    }
    next = next ?? { ...held }
    next[id] = { ...c, rowKey: k }
    moves.push([c.rowKey, k])
  }
  return { next, moves, stay }
}

/**
 * 行の一言を、控えの行キーの付け直しに合わせて移す（反証レビュー6巡目 軽1）。一言は「行」に1つなので、1件ずつ順に移すと
 * 連鎖（f-0→f-1・f-1→f-2）で一言が消えたり別の控えの一言が付いたりする。先に移す一言を全部集め、移し元を全部消してから、
 * 空いている移し先に入れる。動かない控えが残る行（stay）の一言は、その控えのものなので動かさない
 */
export function moveRowStatuses<S>(
  prev: Readonly<Record<string, S>>,
  moves: readonly (readonly [string, string])[],
  stay: readonly string[],
): Record<string, S> {
  const stays = new Set(stay)
  const carry: [string, S][] = []
  const from = new Set<string>()
  for (const [f, t] of moves) {
    if (stays.has(f) || from.has(f)) continue
    const st = prev[f]
    if (st === undefined) continue
    from.add(f)
    carry.push([t, st])
  }
  const next: Record<string, S> = { ...prev }
  for (const f of from) delete next[f]
  for (const [t, st] of carry) if (next[t] === undefined) next[t] = st
  return next
}

/**
 * 前回値: その方の直近の測定（種類を問わない・その日のデイの測定を除く）。並びは測定日 → 測定時刻 → id の新しい順。
 * 欄ごとに「値のある直近」を選ぶ（血圧だけ測った日の後でも体温の前回が出る）
 */
export function previousVitalOf(
  rows: readonly KeyedVital[],
  residentId: number,
  day: string,
): Partial<Record<DaycareVitalField, { value: number; on: string }>> {
  const mine = rows
    .filter((v) => v.resident_id === residentId && v.measured_on <= day)
    .filter((v) => !(v.measured_on === day && isDaycareVitalKey(v.client_key)))
    .slice()
    .sort((a, b) =>
      a.measured_on !== b.measured_on
        ? b.measured_on.localeCompare(a.measured_on)
        : (b.measured_at ?? '').localeCompare(a.measured_at ?? '') || b.id - a.id,
    )
  const out: Partial<Record<DaycareVitalField, { value: number; on: string }>> = {}
  for (const f of DAYCARE_VITAL_FIELDS) {
    const hit = mine.find((v) => v[f] !== null && v[f] !== undefined)
    if (hit !== undefined) out[f] = { value: hit[f] as number, on: hit.measured_on }
  }
  return out
}

/**
 * バイタル一括の絞り込み（UI 状態・既知値だけ）。planned＝予定の方（daycareBulkRows・既定）／all＝全員（休み・入院を含む）。
 * 2026-10-24（§9.4 の4）に「到着した方」（'present'）を外した。端末に 'present' が残っていても新しい既定（planned）に読み替える
 */
export type DcVitalsFilter = 'planned' | 'all'
export const DC_VITALS_FILTERS: readonly DcVitalsFilter[] = ['planned', 'all']
export function readDcVitalsFilter(raw: unknown): DcVitalsFilter {
  return typeof raw === 'string' && (DC_VITALS_FILTERS as readonly string[]).includes(raw) ? (raw as DcVitalsFilter) : 'planned'
}

/** 'YYYY-MM-DD' の形か */
export function isDay(v: unknown): v is string {
  return typeof v === 'string' && DAY_RE.test(v)
}

/**
 * 止まった（競合した）欄の「あなたの値」を、いまの送信待ちの値に置き換える。止まった後に打ち直すと送信待ちの値だけが
 * 新しくなり、競合した時に控えた値は古いまま残るため（反証レビュー2巡目 中1）。送信待ちに無い欄はそのまま
 */
export function overlayPendingMine<T extends { field: string; mine: unknown }>(conflicts: T[], pendingValues: Record<string, unknown> | null): T[] {
  if (pendingValues === null) return conflicts
  return conflicts.map((c) => (Object.prototype.hasOwnProperty.call(pendingValues, c.field) ? { ...c, mine: pendingValues[c.field] } : c))
}

// ── 日付の切り替え・読み直しの前の片づけ（反証レビュー3巡目） ──────────

/** 片づけで送れなかった・捨てた測定（kept＝入力を画面に残した／false＝上下逆で捨てた） */
export interface DaycareReleaseIssue {
  key: string
  kept: boolean
  reason: string
}

/**
 * 片づけで送る欄。送っている最中の欄は除く（二重に送らない）。上だけ・下だけ・ほかの欄もそのまま送る
 * （下を入れたが送れなかった時に、上だけ送って下を捨てない＝3巡目 軽3）
 */
export function releaseEditsOf(
  draft: Partial<Record<DaycareVitalField, number | null>> | undefined,
  inflight: ReadonlySet<string> | undefined,
): Partial<Record<DaycareVitalField, number | null>> {
  const out: Partial<Record<DaycareVitalField, number | null>> = {}
  if (draft === undefined) return out
  for (const f of DAYCARE_VITAL_FIELDS) {
    if (!(f in draft)) continue
    if (inflight !== undefined && inflight.has(f)) continue
    out[f] = draft[f] ?? null
  }
  return out
}

/** 止めた理由の一覧から、入力が無くなった（ほかの経路で送れた）残しの項目を外す。捨てた項目は押して移るまで残す */
export function pruneReleaseIssues(issues: readonly DaycareReleaseIssue[], hasDraft: (key: string) => boolean): DaycareReleaseIssue[] {
  return issues.filter((i) => !i.kept || hasDraft(i.key))
}

/** 止めた理由の帯に出す「誰の何回目か」（絞り込みで行が見えない方でも分かるように） */
export function releaseIssueLabel(key: string, nameOf: (residentId: number) => string): string {
  const k = parseDaycareVitalKey(key)
  if (k === null) return '（測定を特定できません）'
  return `${nameOf(k.residentId)}（${k.seq > 1 ? `再測定 ${k.seq - 1}` : '1回目'}）`
}

/**
 * 送った欄が全部、送信待ちの控えに同じ値で残っているか。サーバーに拒まれた値は「止まった送信」として控えに残り、
 * 未送信の一覧から確かめられる（消えない）ため、片づけでは載ったとみなして移ってよい（3巡目 軽2）
 */
export function editsHeldInQueue(
  edits: Partial<Record<DaycareVitalField, number | null>>,
  pendingValues: Record<string, unknown> | null | undefined,
): boolean {
  if (pendingValues === null || pendingValues === undefined) return false
  const fs = Object.keys(edits)
  if (fs.length === 0) return false
  return fs.every(
    (f) => Object.prototype.hasOwnProperty.call(pendingValues, f) && (pendingValues[f] ?? null) === (edits[f as DaycareVitalField] ?? null),
  )
}

// ── 今日の画面の改善 3回目（2026-10-24）: care-log の食事の画面の「デイ」の印 ──

/** 食事の画面の「デイ」の印の鍵（利用者 × 日） */
export function daycareArrivalKey(residentId: number, day: string): string {
  return `${residentId}:${day}`
}

/**
 * その日にデイへ到着した記録がある方の鍵の集まり。到着の時刻があり、休みでない記録だけ（消した記録は読み込みで除く）。
 * 定時の処理が入れた到着も含める（記録としては到着）。形の崩れた行は数えない
 */
export function daycareArrivalKeys(rows: readonly { resident_id: unknown; day: unknown; arrived_at: unknown; absent: unknown }[]): Set<string> {
  const out = new Set<string>()
  for (const r of rows) {
    const id = typeof r.resident_id === 'number' ? r.resident_id : Number(r.resident_id)
    if (!Number.isSafeInteger(id) || id <= 0) continue
    if (typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue
    if (r.absent === true) continue
    if (typeof r.arrived_at !== 'string' || r.arrived_at === '') continue
    out.add(daycareArrivalKey(id, r.day))
  }
  return out
}
