// デイ（せせらぎ）段階3a: 個別機能訓練の実施記録とその日の配置の純ロジック（副作用なし・DB/DOM に触れない）。
// tests/daycare-training.test.mjs から node で直接読む（拡張子付きで import する）。
//
// ・表は daycare_training_sessions（1人1日1件）と daycare_staffing（移行 0046）。2026-10-23 代表者承認・段階3の計画 v1 の 1章・3章・8章
// ・完了・一部は 開始時刻・内容・時間・指導員・結果 が必須。中止は時間を持たず、理由が必須（その他は一言も）
// ・〔完了〕の既定: 内容＝その方の前回（中止を除く）・時間＝20分・指導員＝その日の配置の機能訓練指導員・開始時刻＝押した時刻−時間（来所時刻より前にはしない）
// ・前回コピーは内容だけ（DESIGN v1 の決まり。時間・結果はコピーしない）
// 個人情報は扱わない（内容・時刻・数値・職員ID だけ。氏名は画面が持つ）。
import { daycareBulkRows } from './daycare.ts'
import type { DaycareBoardRow } from './daycare.ts'
import type { DaycareAttendance } from './types.ts'

export type TrainingResult = 'done' | 'partial' | 'cancelled'
export const TRAINING_RESULTS: readonly TrainingResult[] = ['done', 'partial', 'cancelled']
export const TRAINING_RESULT_LABEL: Record<TrainingResult, string> = { done: '完了', partial: '一部', cancelled: '中止' }

export type TrainingCancelReason = 'condition' | 'refused' | 'time' | 'other'
export const TRAINING_CANCEL_REASONS: readonly TrainingCancelReason[] = ['condition', 'refused', 'time', 'other']
/** 中止の理由（代表者の決定 2026-10-23・段階3の計画の質問7）。欠席の方は対象者に出ないので入れない */
export const TRAINING_CANCEL_REASON_LABEL: Record<TrainingCancelReason, string> = {
  condition: '体調不良',
  refused: '本人の希望',
  time: '時間が取れなかった',
  other: 'その他',
}

export type StaffingRole = 'trainer' | 'nurse'
export const STAFFING_ROLES: readonly StaffingRole[] = ['trainer', 'nurse']
export const STAFFING_ROLE_LABEL: Record<StaffingRole, string> = { trainer: '機能訓練指導員', nurse: '看護職員' }

/** 内容の定型のチップ（初回の入れやすさのため。〔その他〕は自由入力） */
export const TRAINING_PROGRAM_CHIPS: readonly string[] = ['立ち上がり', '歩行', '筋力', 'バランス', '関節の運動', '手指の運動']
/** 内容の長さの上限（DB の check と同じ） */
export const TRAINING_PROGRAM_MAX = 100
/** 時間の既定（分・DESIGN v1）と範囲（DB の check と同じ） */
export const TRAINING_DEFAULT_MIN = 20
export const TRAINING_MIN_MIN = 1
export const TRAINING_MAX_MIN = 240
/** その他の一言・備考の長さの上限（DB の check と同じ） */
export const TRAINING_CANCEL_NOTE_MAX = 100
export const TRAINING_NOTE_MAX = 200

/** 実施記録の1行（daycare_training_sessions・削除済みは持たない） */
export interface DaycareTrainingSession {
  id: number
  resident_id: number
  /** 業務日（JST・YYYY-MM-DD） */
  day: string
  /** 開始時刻 'HH:MM'（秒は落とす） */
  started_at: string
  /** 実施した時間（分）。中止は null */
  duration_min: number | null
  program: string
  result: TrainingResult
  cancel_reason: TrainingCancelReason | null
  cancel_note: string | null
  instructor_id: number
  assisted_by: number | null
  note: string | null
  recorded_by: number | null
  rev: number
}

/** その日の配置の1行（daycare_staffing・削除済みは持たない） */
export interface DaycareStaffing {
  id: number
  day: string
  staff_id: number
  role: StaffingRole
  /** 'HH:MM' か null */
  from_time: string | null
  to_time: string | null
  note: string | null
  rev: number
}

/** 受信した結果・理由・役割の検査（知らない値は null＝受信値を信じない） */
export function trainingResultOf(v: unknown): TrainingResult | null {
  return typeof v === 'string' && (TRAINING_RESULTS as readonly string[]).includes(v) ? (v as TrainingResult) : null
}
export function cancelReasonOf(v: unknown): TrainingCancelReason | null {
  return typeof v === 'string' && (TRAINING_CANCEL_REASONS as readonly string[]).includes(v) ? (v as TrainingCancelReason) : null
}
export function staffingRoleOf(v: unknown): StaffingRole | null {
  return typeof v === 'string' && (STAFFING_ROLES as readonly string[]).includes(v) ? (v as StaffingRole) : null
}

/** 時刻を 'HH:MM' にそろえる（'10:05:00' → '10:05'）。読めなければ null */
export function hhmm(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/.exec(v.trim())
  return m === null ? null : `${m[1]}:${m[2]}`
}

/** 内容を送る形にそろえる: 全角・半角をそろえ（NFKC）、空白の並びを1つにし、前後の空白を落とす */
export function normalizeProgram(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/** 時間の入力（全角・空白を許す）を数にする。整数でなければ null */
export function parseMinutes(text: string): number | null {
  const t = text.normalize('NFKC').trim()
  if (!/^\d{1,3}$/.test(t)) return null
  return Number(t)
}

/** 実施記録の入力（画面の小窓の値） */
export interface TrainingInput {
  result: TrainingResult
  /** 'HH:MM' */
  started_at: string
  /** 時間の入力（文字）。中止の時は使わない */
  minutes: string
  program: string
  instructor_id: number | null
  assisted_by: number | null
  cancel_reason: TrainingCancelReason | null
  cancel_note: string
  note: string
}

/** 欄ごとの理由（無ければ空） */
export type TrainingInputErrors = Partial<Record<'started_at' | 'minutes' | 'program' | 'instructor_id' | 'cancel_reason' | 'cancel_note' | 'note', string>>

/**
 * 実施記録の入力の検査（DB の check と同じ決まり）。完了・一部は 開始時刻・内容・時間・指導員 が必須。
 * 中止は時間を持たず、理由が必須（その他は一言も・空白だけは不可）
 */
export function trainingInputErrors(v: TrainingInput): TrainingInputErrors {
  const out: TrainingInputErrors = {}
  if (hhmm(v.started_at) === null) out.started_at = '開始時刻を入れてください。'
  const program = normalizeProgram(v.program)
  if (program === '') out.program = '内容を入れてください。'
  else if ([...program].length > TRAINING_PROGRAM_MAX) out.program = `内容は ${TRAINING_PROGRAM_MAX} 字までで入れてください。`
  if (v.instructor_id === null) out.instructor_id = '指導員を選んでください。'
  if (v.result === 'cancelled') {
    if (v.cancel_reason === null) out.cancel_reason = '中止の理由を選んでください。'
    else if (v.cancel_reason === 'other' && v.cancel_note.trim() === '') out.cancel_note = 'その他の理由を一言入れてください。'
    // 一言は「その他」の時だけ送るので、長さもその時だけ見る（理由を替えた後の見えない一言で保存できなくしない＝直しの確認の反証 軽2）
    else if (v.cancel_reason === 'other' && [...v.cancel_note].length > TRAINING_CANCEL_NOTE_MAX) out.cancel_note = `一言は ${TRAINING_CANCEL_NOTE_MAX} 字までで入れてください。`
  } else {
    const m = parseMinutes(v.minutes)
    if (m === null) out.minutes = '時間（分）を数字で入れてください。'
    else if (m < TRAINING_MIN_MIN || m > TRAINING_MAX_MIN) out.minutes = `時間は ${TRAINING_MIN_MIN}〜${TRAINING_MAX_MIN} 分で入れてください。`
  }
  if ([...v.note].length > TRAINING_NOTE_MAX) out.note = `備考は ${TRAINING_NOTE_MAX} 字までで入れてください。`
  return out
}

/**
 * 実施記録の修正（payload）をいまの行（row）に重ねると、データベースに必ず断られるか（0046 の check: 中止には時間が無く理由がある・
 * 中止でなければ時間があり理由が無い・「その他」は一言が要る）。修正は変えた欄だけを送るので、時間だけ・理由だけの修正が、
 * ほかの端末の中止・実施と重なると当たる。設定の「送れていない記録」で、押しても断られるボタンを出さないために使う
 */
export function trainingFixRefused(payload: Record<string, unknown>, row: Record<string, unknown>): boolean {
  const after = (k: string) => (Object.prototype.hasOwnProperty.call(payload, k) ? payload[k] : row[k]) ?? null
  const cancelled = after('result') === 'cancelled'
  const reason = after('cancel_reason')
  if (cancelled !== (after('duration_min') === null) || cancelled !== (reason !== null)) return true
  const word = after('cancel_note')
  return reason === 'other' && (typeof word !== 'string' || word.trim() === '')
}

/** 送る形（検査を通った入力だけを渡す）。中止は時間を送らず、中止でなければ理由を送らない（DB の両向きの check に合わせる） */
export function trainingPayload(v: TrainingInput): {
  result: TrainingResult
  started_at: string
  duration_min: number | null
  program: string
  instructor_id: number
  assisted_by: number | null
  cancel_reason: TrainingCancelReason | null
  cancel_note: string | null
  note: string | null
} {
  const cancelled = v.result === 'cancelled'
  const note = v.note.trim() === '' ? null : v.note
  // 一言は「その他」の時だけ送る（理由を替えた後に、見えない一言を残さない＝段階3a の反証 軽6）
  const cancelNote = cancelled && v.cancel_reason === 'other' && v.cancel_note.trim() !== '' ? v.cancel_note.trim() : null
  return {
    result: v.result,
    started_at: hhmm(v.started_at) ?? '00:00',
    duration_min: cancelled ? null : (parseMinutes(v.minutes) ?? TRAINING_DEFAULT_MIN),
    program: normalizeProgram(v.program),
    instructor_id: v.instructor_id ?? 0,
    assisted_by: v.assisted_by,
    cancel_reason: cancelled ? v.cancel_reason : null,
    cancel_note: cancelled ? cancelNote : null,
    note,
  }
}

/** 日本時間の 0 時からの分を 'HH:MM' に（範囲の外は 0〜23:59 に収める） */
export function minToHhmm(min: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.floor(min)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * 開始時刻の既定: 押した時刻から時間を引いた時刻（〔完了〕は訓練の後に押すため・段階3の計画の質問6）。0 時より前にはしない。
 * 来所時刻（'HH:MM'）が分かる時は、来所より前にしない（来所直後に押すと来所前の時刻になるため・第6弾3）。
 * 来所時刻が押した時刻より後（端末の時計のずれ・入れ間違い）の時は、押した時刻より後にもしない
 */
export function defaultStartTime(nowMin: number, minutes: number = TRAINING_DEFAULT_MIN, arrivedAt: string | null = null): string {
  const start = nowMin - minutes
  const a = hhmm(arrivedAt)
  if (a === null) return minToHhmm(start)
  const arrivedMin = Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5))
  return minToHhmm(Math.max(start, Math.min(arrivedMin, nowMin)))
}

/** 開始時刻の既定を来所時刻へ寄せたか（寄せた時は 開始＋時間 が押した時刻より後になるので、一押しで保存せず小窓で確かめてもらう） */
export function startFloored(nowMin: number, minutes: number = TRAINING_DEFAULT_MIN, arrivedAt: string | null = null): boolean {
  return defaultStartTime(nowMin, minutes, arrivedAt) !== defaultStartTime(nowMin, minutes)
}

/** その日のその方の来所時刻（'HH:MM'・休みと時刻の無い行は見ない・2行あれば早い方）。無ければ null */
export function arrivedAtOf(list: readonly Pick<DaycareAttendance, 'resident_id' | 'day' | 'arrived_at' | 'absent'>[], residentId: number, day: string): string | null {
  let best: string | null = null
  for (const r of list) {
    if (r.resident_id !== residentId || r.day !== day || r.absent) continue
    const a = hhmm(r.arrived_at)
    if (a !== null && (best === null || a < best)) best = a
  }
  return best
}

/** その方の前回の内容（day より前の日の、中止でない記録のうち、いちばん新しい日の内容）。無ければ null */
export function previousProgram(list: readonly DaycareTrainingSession[], residentId: number, day: string): string | null {
  let best: DaycareTrainingSession | null = null
  for (const s of list) {
    if (s.resident_id !== residentId || s.day >= day || s.result === 'cancelled') continue
    if (best === null || s.day > best.day || (s.day === best.day && s.id > best.id)) best = s
  }
  return best?.program ?? null
}

/** 内容を項目ごとに分ける（表で1項目1行に出すため・2026-12-26 本人の指示）。区切りは「・」「、」「，」「,」と改行。
 * 括弧の中と、数字にはさまれた「,」「，」では分けない（「歩行（杖・見守り）」「1,000歩」はそのまま）。項目が無ければ元の文のまま */
export function programItems(program: string): string[] {
  const chars = [...program]
  const parts: string[] = ['']
  let depth = 0
  chars.forEach((c, i) => {
    if (c === '（' || c === '(') depth += 1
    else if (c === '）' || c === ')') depth = Math.max(0, depth - 1)
    const inNumber = (c === ',' || c === '，') && /[0-9０-９]/.test(chars[i - 1] ?? '') && /[0-9０-９]/.test(chars[i + 1] ?? '')
    if (c === '\n' || (depth === 0 && !inNumber && '・、，,'.includes(c))) parts.push('')
    else parts[parts.length - 1] += c
  })
  const items = parts.map((x) => x.trim()).filter((x) => x !== '')
  return items.length > 0 ? items : [program]
}

/** その日の実施記録（その方の1件・無ければ null） */
export function sessionOf(list: readonly DaycareTrainingSession[], residentId: number, day: string): DaycareTrainingSession | null {
  return list.find((s) => s.resident_id === residentId && s.day === day) ?? null
}

/**
 * 今日の対象者: 一括の画面と同じ（予定の方のうち休み・入院中を除く全員と、予定外で来た方＝daycareBulkRows・2026-10-24 §9.4 の4。
 * それまでは段階3の計画の 6章で在席・帰宅だけ）。名簿に無い方は出さない
 */
export function trainingTargets(rows: readonly Pick<DaycareBoardRow, 'residentId' | 'state' | 'planned' | 'hospitalized'>[]): number[] {
  return daycareBulkRows(rows).map((r) => r.residentId)
}

/**
 * 〔完了〕の指導員の既定（段階3a の反証 中1）。その日の機能訓練指導員のうち、開始時刻 at（'HH:MM'）を含む時間帯の方
 * （時間帯の無い行は終日、片側だけ時刻がある行は無い側を一日の端とみなす）が1人に決まる時だけ、その方。at が空の時は、その日の指導員が1人だけならその方。
 * 決まらない（0人・2人以上）時は null（〔完了〕は小窓を開き、職員に選んでもらう）
 */
export function instructorFor(list: readonly DaycareStaffing[], day: string, at: string): number | null {
  const t = hhmm(at)
  const ids = new Set<number>()
  for (const s of list) {
    if (s.day !== day || s.role !== 'trainer') continue
    // 片側だけ時刻がある行は、無い側を一日の始まり・終わりとみなす（「〜12:00」の方を午後に選ばない＝直しの確認の反証 軽1）
    if (t !== null && !((s.from_time ?? '00:00') <= t && t < (s.to_time ?? '24:00'))) continue
    ids.add(s.staff_id)
  }
  return ids.size === 1 ? [...ids][0] : null
}

/** その日の記録のうち、今日の対象者に入っていない方の記録（到着を取り消した・欠席にした方など。画面は別の一覧で直せるように出す） */
export function sessionsOutsideTargets(list: readonly DaycareTrainingSession[], targets: readonly number[], day: string): DaycareTrainingSession[] {
  return list.filter((s) => s.day === day && !targets.includes(s.resident_id))
}

/** その日の配置の機能訓練指導員（職員ID・重なりなし・配置の順） */
export function trainersOf(list: readonly DaycareStaffing[], day: string): number[] {
  const out: number[] = []
  for (const s of list) if (s.day === day && s.role === 'trainer' && !out.includes(s.staff_id)) out.push(s.staff_id)
  return out
}

/**
 * 時間帯を分けずに、同じ日に機能訓練指導員と看護職員の両方に入っている職員（兼務の時は勤務表等で時間を明確に分けるとされる
 * ＝段階3の計画 3.4・11.2）。どちらかの行の時間帯が空なら数える。止めずに知らせるだけ
 */
export function dualRoleWithoutTime(list: readonly DaycareStaffing[], day: string): number[] {
  const out: number[] = []
  const rows = list.filter((s) => s.day === day)
  for (const t of rows) {
    if (t.role !== 'trainer') continue
    const n = rows.filter((s) => s.staff_id === t.staff_id && s.role === 'nurse')
    if (n.length === 0) continue
    const untimed = (s: DaycareStaffing) => s.from_time === null || s.to_time === null
    if ((untimed(t) || n.some(untimed)) && !out.includes(t.staff_id)) out.push(t.staff_id)
  }
  return out
}

/** 配置の時間帯の表示（'9:00〜10:00'・無ければ ''） */
export function staffingTimeText(s: Pick<DaycareStaffing, 'from_time' | 'to_time'>): string {
  const f = (t: string | null) => (t === null ? '' : t.replace(/^0(\d)/, '$1'))
  if (s.from_time === null && s.to_time === null) return ''
  return `${f(s.from_time)}〜${f(s.to_time)}`
}

/** 実施記録の1行の要約（一覧・1人の画面のカード） */
export function sessionText(s: DaycareTrainingSession): string {
  const t = s.started_at.replace(/^0(\d)/, '$1')
  if (s.result === 'cancelled') {
    const why = s.cancel_reason === null ? '' : TRAINING_CANCEL_REASON_LABEL[s.cancel_reason]
    return `中止（${why}${s.cancel_reason === 'other' && s.cancel_note ? `・${s.cancel_note}` : ''}）${t}`
  }
  return `${TRAINING_RESULT_LABEL[s.result]} ${t}〜 ${s.duration_min ?? '—'}分 ${s.program}`
}

// ── 始めやすくする（2026-12-31 代表者の決定 案A）: 配置を前回から写す・複数の方をまとめて〔完了〕 ──

/** 配置を写す元をさかのぼる日数（その日より前の 14日まで） */
export const STAFFING_COPY_BACK_DAYS = 14

/** 'YYYY-MM-DD' の n 日後（暦の計算だけ・時差を持ち込まない） */
function shiftDay(iso: string, n: number): string {
  const t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)
  return new Date(t).toISOString().slice(0, 10)
}

/** 写す配置の1件（役割・職員・時間帯。番号・日は持たない） */
export interface StaffingCopyItem {
  staff_id: number
  role: StaffingRole
  from_time: string | null
  to_time: string | null
}

/**
 * 配置を写す元: day より前（STAFFING_COPY_BACK_DAYS 日まで）で、配置が1件以上あるいちばん近い日と、その日の配置
 * （役割の順＝機能訓練指導員→看護職員、その中は入れた順。同じ職員・役割・開始の時刻は1件にまとめる）。無ければ null
 */
export function staffingCopySource(rows: readonly DaycareStaffing[], day: string): { day: string; items: StaffingCopyItem[] } | null {
  const oldest = shiftDay(day, -STAFFING_COPY_BACK_DAYS)
  let from: string | null = null
  for (const r of rows) if (r.day < day && r.day >= oldest && (from === null || r.day > from)) from = r.day
  if (from === null) return null
  const seen = new Set<string>()
  const items: StaffingCopyItem[] = []
  for (const role of STAFFING_ROLES) {
    const ofRole = rows.filter((r) => r.day === from && r.role === role).sort((a, b) => a.id - b.id)
    for (const r of ofRole) {
      const key = `${r.staff_id}:${r.role}:${r.from_time ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ staff_id: r.staff_id, role: r.role, from_time: r.from_time, to_time: r.to_time })
    }
  }
  return { day: from, items }
}

/** 写す分と写さない分に分ける（今は居ない職員＝active の一覧に無い方は写さない） */
export function staffingCopyPlan(items: readonly StaffingCopyItem[], activeStaffIds: ReadonlySet<number>): { copy: StaffingCopyItem[]; skip: StaffingCopyItem[] } {
  return { copy: items.filter((x) => activeStaffIds.has(x.staff_id)), skip: items.filter((x) => !activeStaffIds.has(x.staff_id)) }
}

/** まとめて〔完了〕の1組の人数（小集団の記録。選んだ方を並びの順にこの人数ずつの組に分ける・代表者の決定 2026-12-31） */
export const TRAINING_BULK_GROUP_SIZE = 5

/** まとめて〔完了〕の窓に並べる1人分（内容と、その日の来所時刻。開始時刻・指導員は組ごとに決める） */
export interface BulkDonePick {
  residentId: number
  program: string
  /** 内容が前回の内容か（false＝窓で選んだ定型の内容） */
  fromPrevious: boolean
  /** その日の来所時刻 'HH:MM'（分からなければ null） */
  arrivedAt: string | null
}

/** まとめての窓に並ばない理由（先に当たったものを1つ） */
export type BulkDoneSkip = 'recorded' | 'notArrived' | 'noProgram'

/**
 * まとめて〔完了〕の窓に並べる方: 今日の対象者のうち、まだ記録が無く（送信待ちを含めて）・在席していて（帰宅済みの方は出さない）・
 * 内容がある方。内容は前回の内容。前回の無い方は、program（窓で選んだ定型の内容）がある時だけその内容で並ぶ（前回がある方は前回のまま）。
 * 今日でない日は誰も並べない（過去の日は1人ずつ入れる）。並びは targets のまま。開始時刻と指導員は組ごとに bulkGroupPlan が決める
 */
export function bulkDonePicks(a: {
  targets: readonly number[]
  day: string
  today: string
  /** その日の記録がある方（この端末の送信待ちの追加を含む） */
  recorded: ReadonlySet<number>
  /** 在席している方（到着していて、まだ帰宅していない方） */
  arrived: ReadonlySet<number>
  recent: readonly DaycareTrainingSession[]
  attendance: readonly Pick<DaycareAttendance, 'resident_id' | 'day' | 'arrived_at' | 'absent'>[]
  program: string | null
}): { picks: BulkDonePick[]; skipped: Record<BulkDoneSkip, number[]> } {
  const picks: BulkDonePick[] = []
  const skipped: Record<BulkDoneSkip, number[]> = { recorded: [], notArrived: [], noProgram: [] }
  if (a.day !== a.today) return { picks, skipped }
  const chosen = a.program === null ? '' : normalizeProgram(a.program)
  for (const rid of a.targets) {
    if (a.recorded.has(rid)) {
      skipped.recorded.push(rid)
      continue
    }
    if (!a.arrived.has(rid)) {
      skipped.notArrived.push(rid)
      continue
    }
    const prev = previousProgram(a.recent, rid, a.day)
    const program = prev !== null && normalizeProgram(prev) !== '' ? prev : chosen
    if (program === '') {
      skipped.noProgram.push(rid)
      continue
    }
    picks.push({ residentId: rid, program, fromPrevious: program === prev, arrivedAt: arrivedAtOf(a.attendance, rid, a.day) })
  }
  return { picks, skipped }
}

/** ✔︎の付け外し（人数の上限は無い）: 付いていれば外す。付いていなければ足す */
export function bulkDoneToggle(on: readonly number[], residentId: number): number[] {
  return on.includes(residentId) ? on.filter((id) => id !== residentId) : [...on, residentId]
}

/** 実際に入れる方: 窓に並んでいる方（picks）のうち✔︎を付けた方だけ・窓の並びのまま */
export function bulkDoneChosen(picks: readonly BulkDonePick[], on: readonly number[]): BulkDonePick[] {
  return picks.filter((x) => on.includes(x.residentId))
}

const hhmmToMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

/** 組の時刻の基準: 窓を開いた時の時刻（'HH:MM'）。窓を開いた時に1度だけ控え、その後は時計で動かさない */
export function bulkBaseStart(nowMin: number): string {
  return minToHhmm(nowMin)
}

/**
 * 組の開始時刻（index は 0 から・groupCount は今の組の数）: 人が直した時刻（edited・組の番号ごと）があればそれ。無ければ、
 * 最後の組が基準（base＝窓を開いた時の時刻）に終わる形で逆算する＝k 組目（1始まり）は 基準 − 訓練の時間×(組の数−k+1)。
 * 1組だけの時は1回押しの〔完了〕と同じ（基準−時間）。前の日へはまたがない（その日の 0:00 で止める）。
 * chain（〔後ろの組を20分ずつにそろえる〕を押した後）の時は、直していない2組目以降を「前の組＋訓練の時間」で続ける
 * （後から組が増えても、そろえた並びの後ろに続き、同じ時刻の組を作らない）。前の組の時刻が読めない時は逆算に戻る。
 * 人が直した値は空・崩れた形でもそのまま返す（検査は bulkGroupPlan）
 */
export function bulkGroupStart(base: string, edited: Readonly<Record<number, string>>, index: number, groupCount: number, chain = false): string {
  const e = edited[index]
  if (e !== undefined) return e
  if (chain && index > 0) {
    const prev = hhmm(bulkGroupStart(base, edited, index - 1, groupCount, true))
    if (prev !== null) return minToHhmm(hhmmToMin(prev) + TRAINING_DEFAULT_MIN)
  }
  const b = hhmm(base)
  return b === null ? '' : minToHhmm(hhmmToMin(b) - TRAINING_DEFAULT_MIN * (Math.max(groupCount, index + 1) - index))
}

/**
 * 〔後ろの組を20分ずつにそろえる〕: 1組目の今の表示の時刻を「直した時刻」として固定し、2組目以降を、1組目から訓練の時間ずつ後ろの
 * 「直した時刻」にした edited を返す（1組目が読めなければそのまま）。後から増える組は bulkGroupStart の chain で前の組＋時間に続ける
 */
export function bulkAlignAfterFirst(base: string, edited: Readonly<Record<number, string>>, groupCount: number, chain = false): Record<number, string> {
  const first = hhmm(bulkGroupStart(base, edited, 0, groupCount, chain))
  const out: Record<number, string> = { ...edited }
  if (first === null) return out
  for (let i = 0; i < groupCount; i++) out[i] = minToHhmm(hhmmToMin(first) + TRAINING_DEFAULT_MIN * i)
  return out
}

/** 組の数（選んだ人数から） */
export function bulkGroupCount(chosenCount: number): number {
  return Math.ceil(chosenCount / TRAINING_BULK_GROUP_SIZE)
}

/** 組の数を超えた番号の直しを捨てる（組が減った後に、また増えた組へ前の直しが付かないように）。まだ誰も選んでいない時は1組目の枠の直しだけ残す */
export function bulkPruneEdited(edited: Readonly<Record<number, string>>, groupCount: number): Record<number, string> {
  const keep = Math.max(groupCount, 1)
  const out: Record<number, string> = {}
  for (const [k, v] of Object.entries(edited)) if (Number(k) < keep) out[Number(k)] = v
  return out
}

/**
 * 時刻を直した組の顔ぶれの指紋（組の番号と、その組の方の番号の並び）。直した組が無ければ ''。
 * 直した時刻は組の番号に付くので、顔ぶれが変わると別の方の時刻になる。指紋が変わったら、人に確かめてもらう
 */
export function bulkEditedKey(chosenIds: readonly number[], edited: Readonly<Record<number, string>>): string {
  const count = bulkGroupCount(chosenIds.length)
  const parts: string[] = []
  for (let i = 0; i < count; i++) {
    if (edited[i] === undefined) continue
    parts.push(`${i}:${chosenIds.slice(i * TRAINING_BULK_GROUP_SIZE, (i + 1) * TRAINING_BULK_GROUP_SIZE).join(',')}`)
  }
  return parts.join('|')
}

/** 直した組の顔ぶれが、人が最後に確かめた時（時刻を直した時・〔確かめました〕を押した時）から変わったか。直した組が無ければ false */
export function bulkConfirmNeeded(key: string, confirmedKey: string): boolean {
  return key !== '' && key !== confirmedKey
}

/** 組の時刻が、組の番号の順に並んでいないか（読める時刻だけで見る・同じ時刻は数えない）。止めずに知らせるだけ */
export function bulkTimesOutOfOrder(groups: readonly Pick<BulkGroup, 'start'>[]): boolean {
  let prev: string | null = null
  for (const g of groups) {
    const t = hhmm(g.start)
    if (t === null) continue
    if (prev !== null && t < prev) return true
    prev = t
  }
  return false
}

/** 結果の組ごとの行: 実際に入った人数で数え、0名の組は出さない（'1組目 9:00（5名）・3組目 9:40（2名）'） */
export function bulkResultGroupsText(groups: readonly { index: number; start: string; saved: number }[]): string {
  return groups
    .filter((g) => g.saved > 0)
    .map((g) => `${g.index + 1}組目 ${g.start.replace(/^0(\d)/, '$1')}（${g.saved}名）`)
    .join('・')
}

/** 組を入れられない理由。time＝時刻が空・形が違う／beforeArrival＝who の方の来所より前／future＝今より先／noInstructor＝その時間帯の指導員が1人に決まらない */
export type BulkGroupError = { kind: 'time'; text: string } | { kind: 'beforeArrival'; who: number[] } | { kind: 'future' } | { kind: 'noInstructor' }

/** まとめて〔完了〕の1組（index は 0 から） */
export interface BulkGroup {
  index: number
  members: BulkDonePick[]
  /** 画面に出ている時刻＝入る時刻（人が直した値は崩れていてもそのまま） */
  start: string
  /** 人が直した時刻か */
  edited: boolean
  /** その時間帯の機能訓練指導員（1回押しの〔完了〕と同じ決まり＝instructorFor）。決まらなければ null */
  instructor_id: number | null
  error: BulkGroupError | null
  /** 同じ指導員で時間が重なっている、前の組の index（止めずに知らせるだけ） */
  overlaps: number[]
}

/**
 * 選んだ方（窓の並びのまま）を TRAINING_BULK_GROUP_SIZE 名ずつの組に分け、組ごとの開始時刻・指導員・入れられない理由を決める。
 * 人が直していない組の時刻は、組の数が変わるたびに「最後の組が基準に終わる形」で出し直す（直した組は保つ）。
 * 時刻の検査は、1人ずつの保存の検査（trainingInputErrors の開始時刻）と同じ決まりに、来所より前・今より先（開始が今より後）を足したもの。
 * 終わり（開始＋時間）が今より後になるのは止めない（1人ずつの小窓の保存でも止めていないため）
 */
export function bulkGroupPlan(a: {
  chosen: readonly BulkDonePick[]
  base: string
  edited: Readonly<Record<number, string>>
  nowMin: number
  staffing: readonly DaycareStaffing[]
  day: string
  /** 〔後ろの組を20分ずつにそろえる〕を押した後か（直していない組を前の組＋時間で続ける） */
  chain?: boolean
}): BulkGroup[] {
  const groups: BulkGroup[] = []
  const count = bulkGroupCount(a.chosen.length)
  for (let i = 0; i < count; i++) {
    const members = a.chosen.slice(i * TRAINING_BULK_GROUP_SIZE, (i + 1) * TRAINING_BULK_GROUP_SIZE)
    const start = bulkGroupStart(a.base, a.edited, i, count, a.chain === true)
    const bad = trainingInputErrors({ result: 'done', started_at: start, minutes: String(TRAINING_DEFAULT_MIN), program: 'x', instructor_id: 1, assisted_by: null, cancel_reason: null, cancel_note: '', note: '' }).started_at
    const t = hhmm(start)
    let error: BulkGroupError | null = null
    let instructor_id: number | null = null
    if (bad !== undefined || t === null) error = { kind: 'time', text: bad ?? '開始時刻を入れてください。' }
    else {
      const early = members.filter((m) => {
        const arr = hhmm(m.arrivedAt)
        return arr !== null && t < arr
      })
      instructor_id = instructorFor(a.staffing, a.day, t)
      if (early.length > 0) error = { kind: 'beforeArrival', who: early.map((m) => m.residentId) }
      else if (hhmmToMin(t) > a.nowMin) error = { kind: 'future' }
      else if (instructor_id === null) error = { kind: 'noInstructor' }
    }
    const overlaps: number[] = []
    if (t !== null && instructor_id !== null) {
      for (const g of groups) {
        const gt = hhmm(g.start)
        if (gt === null || g.instructor_id !== instructor_id) continue
        if (Math.abs(hhmmToMin(gt) - hhmmToMin(t)) < TRAINING_DEFAULT_MIN) overlaps.push(g.index)
      }
    }
    groups.push({ index: i, members: [...members], start, edited: a.edited[i] !== undefined, instructor_id, error, overlaps })
  }
  return groups
}

/** まとめて〔完了〕の結果の文（入った数・送信待ちの数・入らなかった方と理由を、あるものだけ正直に並べる） */
export function bulkDoneSummary(r: { saved: number; queued: number; failed: readonly { name: string; why: string }[] }): string {
  const parts: string[] = []
  if (r.saved > 0) parts.push(`${r.saved}名を完了にしました。`)
  if (r.queued > 0) parts.push(`${r.queued}名は電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。`)
  if (r.failed.length > 0) parts.push(`${r.failed.length}名は入りませんでした（${r.failed.map((f) => `${f.name}さん: ${f.why}`).join('／')}）。`)
  if (parts.length === 0) parts.push('完了にした方はいません。')
  return parts.join('')
}
