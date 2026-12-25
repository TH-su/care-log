// 事故・ヒヤリハットの記録先（2026-12-25 本人の指示「入口を1つに」）。
//
// 書く所・一覧・委員会の集計は、介護ツールの「事故報告書」に一本化した（ケアログ側の記録は0件だったため、写すものは無い）。
// ここは行き先の住所だけを持つ。渡すのは入居者マスタの番号だけ（氏名は URL に載せない）。
import type { Resident } from './types.ts'
import { medicalLinkable } from './glance.ts'
import { isMasterId } from './personScreens.ts'

export const ACCIDENT_REPORT_HREF = '../care-tools/accident-report.html'
export const HIYARI_HREF = `${ACCIDENT_REPORT_HREF}?view=hiyari`

/** その方の事故報告書を開く住所。番号が正しくない・マスタ同期で確認待ちの方は、方を選ぶ所から（取り違え防止） */
export function accidentReportHref(resident: Pick<Resident, 'source_id' | 'needs_review'> | null | undefined): string {
  if (!resident || !medicalLinkable(resident)) return ACCIDENT_REPORT_HREF
  const id = String(resident.source_id).trim()
  return isMasterId(id) ? `${ACCIDENT_REPORT_HREF}?resident=${encodeURIComponent(id)}` : ACCIDENT_REPORT_HREF
}
