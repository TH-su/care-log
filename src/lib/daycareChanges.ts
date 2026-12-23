// デイ利用表の当日の変更（休み・追加・時間の変更）の形と、その日の予定への重ね方（2026-12-23・段1b・本人指示）。
//
// ・変更はサーバー（移行 0076 の daycare_day_state）が週間計画から読み、名簿と照合して返す。ここは重ねるだけ（純関数・通信しない）
// ・予定の行は元のまま持ち、一覧（buildDaycareBoard）を作る時に毎回重ねる。重ねた結果を保存・控えに入れない（二重に重ならない）
// ・「確かめること」の判定は daycareTodo.ts
// 個人情報: 氏名・理由の文は扱わない（利用者の番号だけ）。

import type { DaycarePlanMatch, DaycarePlanRow } from './types.ts'

/** absent＝休み・extra＝追加（その曜日の予定が無い方）・time＝時間の変更 */
export type DaycareChangeKind = 'absent' | 'extra' | 'time'

/** 承認済みの当日の変更1件（週間計画の記録1つにつき1件） */
export interface DaycareDayChange {
  sched_id: string
  resident_id: number | null
  match: DaycarePlanMatch | null
  /** 同じ方の記録が週間計画に2つ以上ある */
  dup: boolean
  hospitalized: boolean
  kind: DaycareChangeKind
  /** 来る時刻・帰る時刻（'HH:MM'・休みは null） */
  start_time: string | null
  end_time: string | null
  bathing: boolean
  /** 来る時刻が、いつもの始まりと違う（自動の到着と同じ判定をサーバーが返す） */
  moved: boolean
  /** 入院中か外泊中（自動の到着・休みを入れない方） */
  away: boolean
}

/** 承認待ちの申し出1件（承認は事務所がデイ利用表で行う） */
export interface DaycarePendingChange {
  sched_id: string
  resident_id: number | null
  kind: DaycareChangeKind
  start_time: string | null
  end_time: string | null
}

export interface DaycareDayState {
  /** 旗（app_settings の daycare_day_todo_enabled）。切の時は、変更を重ねず、帯も出さない */
  on: boolean
  /** 自動の到着の時刻（'HH:MM'） */
  arrive: string
  /** null＝変更が分からない（読めない・過ぎた日で控えが無い）。空の一覧＝変更なし */
  changes: DaycareDayChange[] | null
  /** null＝承認待ちを読めない */
  pending: DaycarePendingChange[] | null
  /** 出欠を確かめた時刻（ISO）と職員 */
  check: { at: string; by: number | null } | null
}

/** 旗が切・口が無い時の形（何も重ねず、何も出さない） */
export const DAYCARE_STATE_OFF: DaycareDayState = { on: false, arrive: '09:00', changes: [], pending: [], check: null }

/** 一覧の行に付ける変更（時刻はそろえた 'HH:MM'） */
export interface DaycareRowChange {
  kind: DaycareChangeKind
  start: string | null
  end: string | null
  moved: boolean
  away: boolean
}

/**
 * 予定の行に当日の変更を重ねる（デイ利用表の dayView と同じ決まり）。元の行は書き換えない。
 * ・休み: 予定の行は残す（消すと、記録の無い方が一覧から消える）
 * ・時間の変更: その記録の予定を、変更後の時刻の1件にまとめる（同じ曜日に2件ある方も1件。入浴の予定は引き継ぐ）
 * ・追加: その記録に予定の行が無い時だけ、1件足す（写しを作った後に承認された分もここで入る）
 */
export function applyDayChanges(planRows: readonly DaycarePlanRow[], changes: readonly DaycareDayChange[]): DaycarePlanRow[] {
  if (changes.length === 0) return [...planRows]
  /** 週間計画の記録の番号と利用者の番号の組（同じ番号の記録が2つあっても、別の方の変更を重ねない） */
  const keyOf = (x: { sched_id: string | null; resident_id: number | null }) => `${x.sched_id}|${x.resident_id}`
  const timeOf = new Map(changes.filter((c) => c.kind === 'time').map((c) => [keyOf(c), c]))
  const planned = new Set<string>()
  const out: DaycarePlanRow[] = []
  for (const r of planRows) {
    const c = r.sched_id === null ? undefined : timeOf.get(keyOf(r))
    if (r.sched_id === null || c === undefined) {
      out.push(r)
      if (r.sched_id !== null) planned.add(keyOf(r))
      continue
    }
    const first = out.find((x) => x.sched_id !== null && keyOf(x) === keyOf(r))
    if (first !== undefined) {
      first.bathing = first.bathing || r.bathing
      first.bath_resident_id = first.bath_resident_id ?? r.bath_resident_id
      continue
    }
    planned.add(keyOf(r))
    out.push({ ...r, start_time: c.start_time, end_time: c.end_time })
  }
  for (const c of changes) {
    if (c.kind !== 'extra' || planned.has(keyOf(c))) continue
    out.push({
      sched_id: c.sched_id,
      event_id: null,
      resident_id: c.resident_id,
      match: c.match,
      dup: c.dup,
      external: c.match === 'external',
      hospitalized: c.hospitalized,
      start_time: c.start_time,
      end_time: c.end_time,
      bathing: c.bathing,
      // 12:30 の自動の入浴は曜日の予定だけを見る（追加の方の入浴は職員が記録する）
      bath_resident_id: null,
      plan_rev: null,
      updated_at: null,
    })
  }
  return out
}

/** 利用者ごとの変更（名簿と照合できた方だけ。同じ方の記録が2つある時は、誰の変更か決められないので付けない） */
export function changesByResident(changes: readonly DaycareDayChange[]): Map<number, DaycareRowChange> {
  const out = new Map<number, DaycareRowChange>()
  for (const c of changes) {
    if (c.resident_id === null || c.dup) continue
    out.set(c.resident_id, { kind: c.kind, start: c.start_time, end: c.end_time, moved: c.moved, away: c.away })
  }
  return out
}
