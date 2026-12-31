// メニューの「デイ」の札の数え方（2026-12-31）。到着した方のうち、バイタルが未入力（数える回の5欄に空きがある）の人数。
// ・数え方は4項目の表の「バイタル n」の札と同じ純関数（daycareProgress.ts の countedVitalBlank）を使う（二重に持たない）
// ・★この部品は、札を初めて読む時にだけ読み込む（useDaycareNavBadge が import() で呼ぶ）。デイの数え方の部品（daycare.ts・daycareProgress.ts ほか）を
//   最初に読み込む部品へ引き込まない＝起動を遅くしない。札の文・時刻の決まり（軽い）は daycareNavBadge.ts
import { attendanceState } from './daycare.ts'
import type { DaycareVitalField, KeyedVital } from './daycare.ts'
import { fourArrived } from './daycareFour.ts'
import { countedVitalBlank, daycareVitalSlotsWithPending, unmeasuredSlotSeqs, vitalShownValue } from './daycareProgress.ts'
import type { DaycareVitalUnmeasured } from './daycareProgress.ts'

/** 今日 到着した方（在席・帰宅）の利用者ID。同じ方の行が複数ある時は新しい行（id の大きい方）で決める＝一覧（buildDaycareBoard）と同じ */
export function arrivedResidentIds(
  attendance: readonly { id: number; resident_id: number; absent: boolean; arrived_at: string | null; left_at: string | null }[],
): number[] {
  const latest = new Map<number, (typeof attendance)[number]>()
  for (const a of attendance) {
    const cur = latest.get(a.resident_id)
    if (cur === undefined || a.id > cur.id) latest.set(a.resident_id, a)
  }
  const out: number[] = []
  for (const [rid, a] of latest) if (fourArrived(attendanceState(a))) out.push(rid)
  return out.sort((x, y) => x - y)
}

/**
 * バイタルが未入力の人数。arrived＝到着した方・live＝その日のデイの測定（生きている行）・keys＝その日の測定のキーの全部（取り消した行も含む）・
 * unmeasured＝〔未測定〕の印・pendingOf(key)＝その回のキーの送信待ち（無ければ null）
 */
export function navVitalBlankPeople(p: {
  day: string
  arrived: readonly number[]
  live: readonly KeyedVital[]
  keys: readonly string[]
  unmeasured: readonly DaycareVitalUnmeasured[]
  pendingOf: (key: string, residentId: number) => { values: Record<string, unknown> } | null
}): number {
  const liveKeys = p.live.map((v) => v.client_key)
  let n = 0
  for (const rid of p.arrived) {
    const markSeqs = unmeasuredSlotSeqs(p.unmeasured, rid, p.day, liveKeys, p.keys)
    const slots = daycareVitalSlotsWithPending(p.live, p.keys, rid, p.day, markSeqs, (key) => p.pendingOf(key, rid) !== null)
    const { blank } = countedVitalBlank(
      slots,
      (s) => s.vital !== null || p.pendingOf(s.key, rid) !== null,
      (s, f: DaycareVitalField) => vitalShownValue(p.pendingOf(s.key, rid), s.vital, f).v,
      p.unmeasured,
      rid,
      p.day,
    )
    if (blank > 0) n += 1
  }
  return n
}
