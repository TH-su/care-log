// 「指示・決定事項」の窓（0071・2026-12-08 本人指示）の決まりの純関数。画面は components/DecisionBoard.tsx。
// 拡張子付きで import する（tests から直接読めるようにするため）。個人情報は扱わない。

import { addDays } from './format.ts'
import type { Note, NoteCategory } from './types.ts'
import { hasSchedule } from './noteCategory.ts'

/**
 * 窓の〔過去分〕から開く検索画面の行き先（2026-12-09 本人指示）。印は決まった2つだけを URL に載せる
 * （氏名・記事の中身・番号は載せない）。検索画面は markFromSearch で読み、知らない値は無視する
 */
export type PastMark = 'decision' | 'office_notice'
export const PAST_MARK_PARAM = 'mark'
export function pastSearchPath(mark: PastMark): string {
  return `/search?${PAST_MARK_PARAM}=${mark}`
}
export function markFromSearch(search: string): PastMark | null {
  const v = new URLSearchParams(search).get(PAST_MARK_PARAM)
  return v === 'decision' || v === 'office_notice' ? v : null
}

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


/** 「指示・決定事項」の印の付いた行の地の色（明るい黄色・画面だけ。2026-12-08 本人指示）。行の色・自由な色より先に当てる */
export const DECISION_ROW_HEX = '#fff59d'

/** 「事務連絡」の印の付いた行の地の色（薄い緑・画面だけ。ボタンの緑 #b2fc86 を白と半々に混ぜた色・2026-12-09 本人指示） */
export const OFFICE_ROW_HEX = '#d8fdc2'

/**
 * 画面で行に敷く自由な色（指示・決定事項の行は明るい黄色、事務連絡の行は薄い緑、それ以外は選んだ自由な色）。
 * 両方の印がある行は指示・決定事項の黄色を先にする（期限のある指示を目立たせる・仮置き）。
 * 分類に「予定」がある行は、事務連絡の印があっても薄い緑を敷かず、予定のピンクのままにする（2026-12-09 本人指示）
 */
export function noteRowHex(n: {
  decision?: boolean | null
  office_notice?: boolean | null
  categories?: readonly NoteCategory[] | null
  color_hex?: string | null
}): string | null {
  if (n.decision === true) return DECISION_ROW_HEX
  if (n.office_notice === true && !hasSchedule(n.categories ?? undefined)) return OFFICE_ROW_HEX
  return n.color_hex ?? null
}

/**
 * 「事務連絡」の窓に出す行（0072・2026-12-09 本人指示・純関数）。印があり・取り消していない行を、期限なしで新しい順に並べる
 * （記録日の降順 → 書いた時刻の降順 → id の降順）
 */
export function pickOfficeRows<T extends Pick<Note, 'id' | 'note_on' | 'office_notice'> & { created_at?: string }>(rows: readonly T[]): T[] {
  return rows
    .filter((n) => n.office_notice === true)
    .sort((a, b) =>
      a.note_on !== b.note_on
        ? a.note_on < b.note_on ? 1 : -1
        : (a.created_at ?? '') !== (b.created_at ?? '')
          ? (a.created_at ?? '') < (b.created_at ?? '') ? 1 : -1
          : b.id - a.id,
    )
}
