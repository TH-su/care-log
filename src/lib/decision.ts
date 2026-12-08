// 「指示・決定事項」の窓（0071・2026-12-08 本人指示）の決まりの純関数。画面は components/DecisionBoard.tsx。
// 拡張子付きで import する（tests から直接読めるようにするため）。個人情報は扱わない。

import { addDays } from './format.ts'
import type { Note } from './types.ts'

/** 窓に出す日数（今日を含めて7日＝本人指示「過去１週間」） */
export const DECISION_DAYS = 7

/** 窓の表示の期限の最初の日（今日から6日前）。これより前の日の行は保護した行だけを出す */
export function decisionSince(today: string): string {
  return addDays(today, -(DECISION_DAYS - 1))
}

/** 保護していない行が窓に出る最後の日（記録日＋6日） */
export function decisionUntil(noteOn: string): string {
  return addDays(noteOn, DECISION_DAYS - 1)
}

/**
 * 窓に出す行を決めて並べる（純関数）。印があり・取り消していない行のうち、記録日が since 以降か保護した行。
 * 並びは新しい順（記録日の降順 → 書いた時刻の降順 → id の降順）
 */
export function pickDecisionRows<T extends Pick<Note, 'id' | 'note_on' | 'decision' | 'decision_keep'> & { created_at?: string }>(
  rows: readonly T[],
  since: string,
): T[] {
  return rows
    .filter((n) => n.decision === true && (n.note_on >= since || n.decision_keep === true))
    .sort((a, b) =>
      a.note_on !== b.note_on
        ? a.note_on < b.note_on ? 1 : -1
        : (a.created_at ?? '') !== (b.created_at ?? '')
          ? (a.created_at ?? '') < (b.created_at ?? '') ? 1 : -1
          : b.id - a.id,
    )
}

