// デイ（せせらぎ）段階2b: 活動・レクの純ロジック（副作用なし・DB/DOM に触れない）。tests/daycare-activity.test.mjs から node で直接読む。
//
// ・表は daycare_activity_log（移行 0044）。1人1日1項目1行（部分 unique）。項目は定型のチップか自由入力（40字まで）
// ・参加の度合いは 参加（既定）・一部・見学・不参加。変える時だけもう1タップ
// ・2台で同じ方・同じ日・同じ項目を入れた時: 度合いが同じなら1行に合流（後の端末も成功）、違えば「先に記録があります」
// ・前回コピーは活動だけ（測った値＝食事量・水分はコピーしない＝Phase3 の 1章）
// 個人情報は扱わない（項目名・度合い・数値だけ。氏名は画面が持つ）。

import { daycareBulkRows } from './daycare.ts'
import type { DaycareBoardRow } from './daycare.ts'

export type ActivityParticipation = 'full' | 'partial' | 'observed' | 'declined'
export const ACTIVITY_PARTICIPATIONS: readonly ActivityParticipation[] = ['full', 'partial', 'observed', 'declined']
export const ACTIVITY_PARTICIPATION_LABEL: Record<ActivityParticipation, string> = {
  full: '参加',
  partial: '一部',
  observed: '見学',
  declined: '不参加',
}

/** 定型のチップ（代表者の決定 2026-10-22・段階2の計画の質問1）。〔その他〕は自由入力 */
export const DAYCARE_ACTIVITY_CHIPS: readonly string[] = ['体操', '脳トレ', '歌', '創作', '園芸', '散歩', '休息']
/** 項目の長さの上限（DB の check と同じ） */
export const ACTIVITY_LABEL_MAX = 40

/** 活動・レクの1行（daycare_activity_log・削除済みは持たない） */
export interface DaycareActivity {
  id: number
  resident_id: number
  /** 業務日（JST・YYYY-MM-DD） */
  day: string
  label: string
  participation: ActivityParticipation
  note: string | null
  recorded_by: number | null
  rev: number
}

/** 項目を送る形にそろえる: 全角・半角をそろえ（NFKC）、空白の並びを1つにし、前後の空白を落とす（同じ項目が2行にならない） */
export function normalizeActivityLabel(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/** 項目の検査（そろえた後の形で）。空・長すぎは理由の文 */
export function activityLabelError(text: string): string | null {
  const t = normalizeActivityLabel(text)
  if (t === '') return '項目を入れてください。'
  if ([...t].length > ACTIVITY_LABEL_MAX) return `項目は ${ACTIVITY_LABEL_MAX} 字までで入れてください。`
  return null
}

/** 受信した度合いの検査（4つ以外は null＝受信値を信じない） */
export function participationOf(v: unknown): ActivityParticipation | null {
  return typeof v === 'string' && (ACTIVITY_PARTICIPATIONS as readonly string[]).includes(v) ? (v as ActivityParticipation) : null
}

/** その方・その日の活動（定型のチップの順 → 自由入力は入れた順） */
export function activitiesOf(list: readonly DaycareActivity[], residentId: number, day: string): DaycareActivity[] {
  const rank = (a: DaycareActivity) => {
    const i = DAYCARE_ACTIVITY_CHIPS.indexOf(a.label)
    return i < 0 ? DAYCARE_ACTIVITY_CHIPS.length : i
  }
  return list
    .filter((a) => a.resident_id === residentId && a.day === day)
    .sort((a, b) => rank(a) - rank(b) || a.id - b.id)
}

/** 1つの活動の表示（参加は項目だけ・それ以外は度合いを添える） */
export function activityText(a: Pick<DaycareActivity, 'label' | 'participation'>): string {
  return a.participation === 'full' ? a.label : `${a.label}（${ACTIVITY_PARTICIPATION_LABEL[a.participation]}）`
}

/** デイの一覧の行の小さな印（記録なし／n件） */
export function activityChipText(count: number): string {
  return count <= 0 ? '記録なし' : `${count}件`
}

/**
 * 前回コピーの元: before より前の日のうち、いちばん新しい日の活動（項目・度合い）。無ければ null。
 * rows はその方の前の日の行（日の新しい順でなくてよい）
 */
export function previousActivities(
  rows: readonly Pick<DaycareActivity, 'day' | 'label' | 'participation'>[],
  before: string,
): { day: string; items: { label: string; participation: ActivityParticipation }[] } | null {
  let last: string | null = null
  for (const r of rows) if (r.day < before && (last === null || r.day > last)) last = r.day
  if (last === null) return null
  const seen = new Set<string>()
  const items: { label: string; participation: ActivityParticipation }[] = []
  for (const r of rows) {
    if (r.day !== last || seen.has(r.label)) continue
    seen.add(r.label)
    items.push({ label: r.label, participation: r.participation })
  }
  return { day: last, items }
}

/** 前回コピーで足す分（もう入っている項目は足さない） */
export function copyItems(
  prev: readonly { label: string; participation: ActivityParticipation }[],
  current: readonly Pick<DaycareActivity, 'label'>[],
): { label: string; participation: ActivityParticipation }[] {
  const have = new Set(current.map((c) => c.label))
  return prev.filter((p) => !have.has(p.label))
}

/** 活動一括の相手: 一括の画面と同じ（予定の方のうち休み・入院中を除く全員と、予定外で来た方＝daycareBulkRows・2026-10-24 §9.4 の4）。デイの一覧の並び */
export function activityTargets(rows: readonly Pick<DaycareBoardRow, 'residentId' | 'state' | 'planned' | 'hospitalized'>[]): number[] {
  return daycareBulkRows(rows).map((r) => r.residentId)
}

/**
 * 活動一括の列の見出しで「参加」を入れてよい方か（2026-12-16 本人指示で改めた）: 休みでも、到着の前の入院中でもない方。
 * 休みの方は今日の画面で休みにするので、それ以外の方は来ている前提で、到着を押す前（予定のまま）でも入れる。
 * それまで（2026-10-24 親の検収 中2）は来た方（在席・帰宅）だけだった
 */
export function activityDefaultChecked(row: (Pick<DaycareBoardRow, 'state'> & { hospitalized?: boolean }) | undefined): boolean {
  // 入院中の印は到着の前だけ外す（来て在席・帰宅になった方は入れる＝表の決まり daycareBulkRows と同じ・反証 中1）
  return row !== undefined && row.state !== 'absent' && !(row.state === 'planned' && row.hospitalized === true)
}

// ── 活動一括の表（2026-10-26 2回目・§9.3・§9.4。バイタル一括と同じ1行1人の表） ──

/** 表の枠を押した時の次の度合い: 無し → 参加 → 一部 → 見学 → 不参加 → 消す（null） */
export function nextParticipation(cur: ActivityParticipation | null): ActivityParticipation | null {
  if (cur === null) return 'full'
  const i = ACTIVITY_PARTICIPATIONS.indexOf(cur)
  return i < 0 || i === ACTIVITY_PARTICIPATIONS.length - 1 ? null : ACTIVITY_PARTICIPATIONS[i + 1]
}

/** 表の「その他」の列に並べる活動（定型のチップでない項目・入れた順） */
export function otherActivitiesOf(list: readonly DaycareActivity[], residentId: number, day: string): DaycareActivity[] {
  return list
    .filter((a) => a.resident_id === residentId && a.day === day && !DAYCARE_ACTIVITY_CHIPS.includes(a.label))
    .sort((a, b) => a.id - b.id)
}

/**
 * 列の見出しを押した時に「参加」を入れる相手: 表に出ている方のうち休み・入院中でない方（到着の前も入る＝activityDefaultChecked・2026-12-16 本人指示）で、
 * その項目の記録（送信待ちの追加・取り消しの送信待ちを含む）がまだ無い方。もう記録がある方（一部・見学など）は変えない
 */
export function columnFillTargets(
  rows: readonly (Pick<DaycareBoardRow, 'residentId' | 'state'> & { hospitalized?: boolean })[],
  hasRecord: (residentId: number) => boolean,
): number[] {
  return rows.filter((r) => activityDefaultChecked(r) && !hasRecord(r.residentId)).map((r) => r.residentId)
}

/** 列をまとめて空に戻す時の1人分の様子。cleared＝空に戻せた／queued＝取り消しの送信待ち／conflict＝他の端末が先に直していた／waiting＝送信待ち・保存中・止まっていて送っていない */
export type ActivityClearOutcome = 'cleared' | 'queued' | 'conflict' | 'waiting' | 'error'

/** 〔空に戻す〕の確かめの文: 消える記録の人数と度合いの内訳（一部・見学など、1人ずつ入れた分も消えることが分かるように） */
export function columnClearText(label: string, participations: readonly ActivityParticipation[]): string {
  const parts = ACTIVITY_PARTICIPATIONS.map((p) => ({ p, n: participations.filter((x) => x === p).length }))
    .filter((x) => x.n > 0)
    .map((x) => `${ACTIVITY_PARTICIPATION_LABEL[x.p]} ${x.n}人`)
  return `${label}の記録がある ${participations.length}人（${parts.join('・')}）を、まとめて空に戻します。1人ずつ入れた分も空になります。`
}

/** 〔空に戻す〕の結果の文（人数を数えて出す） */
export function clearResultText(label: string, outcomes: readonly ActivityClearOutcome[]): string {
  const n = (k: ActivityClearOutcome) => outcomes.filter((o) => o === k).length
  const parts: string[] = []
  if (n('cleared') > 0) parts.push(`${n('cleared')}人を空に戻しました`)
  if (n('queued') > 0) parts.push(`${n('queued')}人の取り消しはこの端末に保存しました（電波が戻ると自動で送信します）`)
  if (n('conflict') > 0) parts.push(`${n('conflict')}人は他の端末が先に直していたため、そのままです（確かめてから、もう一度押してください）`)
  if (n('waiting') > 0) parts.push(`${n('waiting')}人は送信待ち・保存中・送れずに止まっている記録のため、そのままです`)
  if (n('error') > 0) parts.push(`${n('error')}人は空に戻せませんでした（もう一度押してください）`)
  return `「${label}」: ${parts.length === 0 ? '空に戻す記録がありません' : parts.join('。')}。`
}

/** 追加の結果（1人分）。merged＝同じ項目・同じ度合いの行が先にあった（1行に合流）／taken＝違う度合いで先にあった */
export type ActivityAddOutcome = 'saved' | 'merged' | 'taken' | 'queued' | 'error'

/** まとめて記録の結果の文（人数を数えて出す） */
export function bulkResultText(label: string, outcomes: readonly ActivityAddOutcome[]): string {
  const n = (k: ActivityAddOutcome) => outcomes.filter((o) => o === k).length
  const parts: string[] = []
  if (n('saved') > 0) parts.push(`${n('saved')}人に入れました`)
  if (n('merged') > 0) parts.push(`${n('merged')}人は同じ記録が先にありました`)
  if (n('queued') > 0) parts.push(`${n('queued')}人はこの端末に保存しました（電波が戻ると自動で送信します）`)
  if (n('taken') > 0) parts.push(`${n('taken')}人は違う参加の度合いで先に記録がありました（その方の画面で確かめてください）`)
  if (n('error') > 0) parts.push(`${n('error')}人は保存できませんでした（もう一度押してください）`)
  return `「${label}」: ${parts.length === 0 ? '対象の方がいません' : parts.join('。')}。`
}
