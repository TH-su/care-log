// 今日の画面の「確かめること」・帰りの抜け・出欠の確かめの判定（2026-12-23・段1b・本人指示）。純関数・通信しない。
//
// 「承認後の予定 × 今の状態 × 自動の記録か」の1つの表（daycareTodoOf）で決め、1人に出すのは1つだけ。
// 個人情報: 氏名は扱わない（利用者の番号だけ）。

import { comesAfterAutoBath, DAYCARE_AUTO_BATH_AT, hmOf, planHm } from './daycare.ts'
import type { DaycareBoardRow } from './daycare.ts'
import type { DaycareDayState } from './daycareChanges.ts'
import type { BathRecord } from './types.ts'

// ── 確かめること ─────────────────────────────────────────────

export type DaycareTodoKind =
  /** 休みの承認があるが、自動の到着のまま */
  | 'absentPresent'
  /** 休みの承認があるが、記録が無い */
  | 'absentMissing'
  /** 追加・時間の変更が承認されたが、自動の休みのまま */
  | 'restButComing'
  /** 来る時刻が変わったが、自動の到着が前の時刻のまま */
  | 'arriveTime'
  /** 追加・時間の変更の方が、来る時刻を60分過ぎても記録が無い */
  | 'noArrival'
  /** 帰る時刻が変わったが、前の予定の時刻で帰りが入ったまま */
  | 'leaveTime'
  /** 12:30 より後に来る方に、来る前の 12:30 の入浴が「済」で入ったまま */
  | 'bathEarly'
  /** 来ているのに、入浴が「入浴していない（欠席）」のまま */
  | 'bathCancelled'
  /** 自動の到着だけで、デイの記録が1つも無い */
  | 'onlyArrival'

/**
 * rest＝休みにする・came＝今の時刻で到着・here＝来ています・unrest＝休みを取り消す・keepRest＝休みのままにする・
 * arriveAt＝到着を予定の時刻に・unarrive＝到着を取り消す（来る時刻の前）・keepTime＝到着はそのまま・
 * leaveAt＝帰りを予定の時刻に・unleave＝帰りを取り消す（帰る時刻の前）・keepLeave＝帰りはそのまま・bathBack＝入浴を予定に戻す
 */
export type DaycareTodoAction =
  | 'rest'
  | 'came'
  | 'here'
  | 'unrest'
  | 'keepRest'
  | 'arriveAt'
  | 'unarrive'
  | 'keepTime'
  | 'leaveAt'
  | 'unleave'
  | 'keepLeave'
  | 'bathBack'

export interface DaycareTodo {
  residentId: number
  kind: DaycareTodoKind
  actions: DaycareTodoAction[]
  /** 予定の始まりと終わり（'HH:MM'・arriveAt と leaveAt の時刻） */
  start: string | null
  end: string | null
}

/** デイの記録（バイタル・活動・機能訓練・人が入れた入浴）があるか。1つでも読めない項目があれば unknown */
export type DaycareRecordPresence = 'some' | 'none' | 'unknown'

export interface DaycareTodoContext {
  /** 過ぎた日を見ている */
  pastDay: boolean
  /** いまの時刻 'HH:MM' */
  nowHm: string
  /** 自動の到着の時刻 'HH:MM' */
  arrive: string
  bathOf: (residentId: number) => Pick<BathRecord, 'result' | 'cancel_reason' | 'auto'> | null
  recordsOf: (residentId: number) => DaycareRecordPresence
}

/** 来所だけの方を確かめ始める時刻（午前の記録が出そろう頃・仮置き） */
export const ONLY_ARRIVAL_FROM = '13:00'
/** 自動の到着・休みが入るのを待つ分（定時の処理は5分ごと） */
const AUTO_WAIT_MIN = 10
/** 自動の到着が取り戻す分（過ぎたら自動では入らない） */
const AUTO_WINDOW_MIN = 60

/** 'HH:MM' に分を足す（日をまたぐ時は '23:59' で止める） */
export function addMinutesHm(hm: string, min: number): string {
  const t = Math.min(23 * 60 + 59, Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) + min)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

/** 自動の到着・休みが入り終わっているはずの時刻を過ぎたか */
export function autoSettled(ctx: Pick<DaycareTodoContext, 'pastDay' | 'nowHm' | 'arrive'>): boolean {
  return ctx.pastDay || ctx.nowHm >= addMinutesHm(ctx.arrive, AUTO_WAIT_MIN)
}

/**
 * 出欠の「確かめること」。見るのは「人がその方について確かめたか」:
 * ・到着 … 自動の印が付いたまま＝まだ誰も確かめていない（帰りを入れた後でも同じ。帰りの時刻は、来た事の根拠にならない）
 * ・休み … 自動で入れた休みで、その後に誰も直していない（職員が押した〔休み〕は、変更の承認の後に分かった事なので残す。
 *   自動の到着を職員が〔休み〕にした行も同じ＝edited で見分ける）
 * ・帰り … 予定の時刻のまま入れた印（left_auto）が付いたまま
 */
function attendanceTodo(row: DaycareBoardRow, ctx: DaycareTodoContext): DaycareTodo | null {
  const ch = row.change ?? null
  const a = row.attendance
  const todo = (kind: DaycareTodoKind, actions: DaycareTodoAction[]): DaycareTodo => ({
    residentId: row.residentId,
    kind,
    actions,
    start: ch?.start ?? null,
    end: ch?.end ?? null,
  })
  const here = row.state === 'present' || row.state === 'left'
  const arrivedByAuto = here && a?.arrived_auto === true && a.recorded_by === null
  const waiting = row.state === 'planned' && !row.hospitalized && ch?.away !== true

  if (ch?.kind === 'absent') {
    if (here) return arrivedByAuto ? todo('absentPresent', ['rest', 'here']) : null
    return waiting && autoSettled(ctx) ? todo('absentMissing', ['rest', 'came']) : null
  }
  if (ch !== null && ch.start !== null) {
    /** 来る時刻になったか（前の間は、到着を入れさせない＝来なかった時に来所が残る） */
    const due = ctx.pastDay || ctx.nowHm >= ch.start
    if (row.state === 'absent') {
      if (a === null || a.recorded_by !== null || a.edited === true) return null
      return todo('restButComing', due ? ['arriveAt', 'came', 'keepRest'] : ['unrest', 'keepRest'])
    }
    if (arrivedByAuto && ch.moved && hmOf(a?.arrived_at) !== ch.start) {
      // 前の予定の帰りが、変わった後の来る時刻より前に入っている時は、先に帰りを取り消す（到着だけは直せない＝帰りより後の到着になる）
      const leftBefore = row.state === 'left' && (hmOf(a?.left_at) ?? '') < ch.start
      if (due) return todo('arriveTime', [leftBefore ? 'unleave' : 'arriveAt', 'keepTime'])
      if (row.state === 'present') return todo('arriveTime', ['unarrive', 'keepTime'])
    }
    const left = hmOf(a?.left_at)
    if (row.state === 'left' && a?.left_auto === true && ch.end !== null && left !== ch.end && ch.end >= (hmOf(a.arrived_at) ?? '')) {
      // 帰る時刻の前は、帰りを入れさせない（まだ来ていない時刻の帰りが残り、印も外れて二度と聞かれない）
      return todo('leaveTime', ctx.pastDay || ctx.nowHm >= ch.end ? ['leaveAt', 'keepLeave'] : ['unleave', 'keepLeave'])
    }
    if (waiting && (ctx.pastDay || ctx.nowHm > addMinutesHm(ch.start, AUTO_WINDOW_MIN))) return todo('noArrival', ['arriveAt', 'rest'])
  }
  if (arrivedByAuto && (ctx.pastDay || ctx.nowHm >= ONLY_ARRIVAL_FROM) && ctx.recordsOf(row.residentId) === 'none') return todo('onlyArrival', ['rest', 'here'])
  return null
}

/** その方の「確かめること」（無ければ null）。予定が2件ある方・記録が2つある方は、どの予定の話か決められないので出欠は出さない */
export function daycareTodoOf(row: DaycareBoardRow, ctx: DaycareTodoContext): DaycareTodo | null {
  const att = row.dup ? null : attendanceTodo(row, ctx)
  return att ?? bathTodo(row, ctx)
}

/** 入浴の「確かめること」（出欠の直しが無い方に出す） */
function bathTodo(row: DaycareBoardRow, ctx: DaycareTodoContext): DaycareTodo | null {
  const here = row.state === 'present' || row.state === 'left'
  const bath = ctx.bathOf(row.residentId)
  if (bath === null) return null
  // 来る前（または 12:30 より後に来た）なのに、12:30 の入浴が入ったまま。到着の直しと一緒に戻せなかった時（圏外・他の端末と重なった）もここで残る。
  // 休業日の「訪問介護で入浴」は、デイに来る時刻と関係が無いので出さない
  const notYet = row.state === 'planned' || (here && (hmOf(row.attendance?.arrived_at) ?? '') > DAYCARE_AUTO_BATH_AT)
  if (!row.dup && notYet && comesAfterAutoBath(row.change) && bath.auto && bath.result !== 'cancel' && bath.result !== 'visit') {
    return { residentId: row.residentId, kind: 'bathEarly', actions: ['bathBack'], start: row.change?.start ?? null, end: null }
  }
  if (!here || bath.result !== 'cancel' || bath.cancel_reason !== 'absent') return null
  return { residentId: row.residentId, kind: 'bathCancelled', actions: ['bathBack'], start: null, end: null }
}

const TODO_ORDER: readonly DaycareTodoKind[] = ['absentPresent', 'restButComing', 'absentMissing', 'arriveTime', 'noArrival', 'leaveTime', 'bathEarly', 'bathCancelled', 'onlyArrival']

/**
 * 一覧の全員の「確かめること」（急ぐ順・同じ種類は一覧の並びのまま）。
 * 「来所だけ」は、来ている方の半分より多く当たる時は出さない（その日の記録をまだ入れ始めていないだけで、休みの見分けにならない）。
 * その方に入浴の直しが残っていれば、代わりにそちらを出す（「来所だけ」と一緒に消さない・反証4回目 中3）
 */
export function daycareTodos(rows: readonly DaycareBoardRow[], ctx: DaycareTodoContext): DaycareTodo[] {
  const each = rows.map((r) => ({ row: r, todo: daycareTodoOf(r, ctx) }))
  const here = rows.filter((r) => r.state === 'present' || r.state === 'left').length
  const notStarted = each.filter((x) => x.todo?.kind === 'onlyArrival').length * 2 > here
  const all = each.map((x) => (notStarted && x.todo?.kind === 'onlyArrival' ? bathTodo(x.row, ctx) : x.todo)).filter((t): t is DaycareTodo => t !== null)
  return TODO_ORDER.flatMap((k) => all.filter((t) => t.kind === k))
}

// ── 帰り ────────────────────────────────────────────────────

export interface DaycareLeavePlan {
  /** 予定の時刻で帰りを入れられる方（到着の行の番号つき） */
  due: { residentId: number; end: string }[]
  /** 帰りがまだで、先に出欠を確かめる方（休みの承認がある・来所だけ） */
  hold: number[]
  /** 帰りがまだで、予定の時刻では入れられない方（予定の時刻が無い・到着の方が遅い・予定が2件） */
  manual: number[]
  /** due のうち、到着だけでデイの記録が1つも無い方（来所だけの知らせを出さない日でも、入れる前の窓で名前を見せる） */
  noRecord: number[]
}

/** その方の帰る予定の時刻（予定が複数ならいちばん遅い時刻。読めない時は null） */
function planEndOf(row: DaycareBoardRow): string | null {
  const ends = row.plans.map((p) => planHm(p.end)).filter((x): x is string => x !== null)
  return ends.length === 0 ? null : ends.reduce((a, b) => (b > a ? b : a))
}

/**
 * 帰りがまだの方を分ける。数えるのは在席のままで、帰る予定の時刻を過ぎた方（過ぎた日は全員）。
 * 予定の時刻が無い方は、その日のいちばん遅い予定の時刻を過ぎてから数える
 */
export function daycareLeavePlan(
  rows: readonly DaycareBoardRow[],
  todos: readonly DaycareTodo[],
  ctx: Pick<DaycareTodoContext, 'pastDay' | 'nowHm' | 'recordsOf'>,
): DaycareLeavePlan {
  const out: DaycareLeavePlan = { due: [], hold: [], manual: [], noRecord: [] }
  const uncertain = new Set(todos.filter((t) => t.kind === 'absentPresent' || t.kind === 'onlyArrival' || t.kind === 'arriveTime').map((t) => t.residentId))
  const lastEnd = rows.map(planEndOf).reduce<string | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null)
  for (const r of rows) {
    if (r.state !== 'present') continue
    const end = planEndOf(r)
    const passed = ctx.pastDay || (end !== null ? ctx.nowHm >= end : lastEnd !== null && ctx.nowHm >= lastEnd)
    if (!passed) continue
    const arrived = hmOf(r.attendance?.arrived_at)
    if (uncertain.has(r.residentId)) out.hold.push(r.residentId)
    else if (end === null || r.dup || arrived === null || arrived > end) out.manual.push(r.residentId)
    else {
      out.due.push({ residentId: r.residentId, end })
      if (r.attendance?.arrived_auto === true && ctx.recordsOf(r.residentId) === 'none') out.noRecord.push(r.residentId)
    }
  }
  return out
}

/**
 * 出欠の確かめがまだか（自動の到着が入り終わった後・まだ誰も確かめていない）。
 * 過ぎた日は、その日の変更の控えがある日だけ（この仕組みを使い始める前の日は数えない）
 */
export function attendanceCheckNeeded(state: DaycareDayState, ctx: Pick<DaycareTodoContext, 'pastDay' | 'nowHm' | 'arrive'>): boolean {
  if (!state.on || state.check !== null) return false
  return ctx.pastDay ? state.changes !== null : autoSettled(ctx)
}
