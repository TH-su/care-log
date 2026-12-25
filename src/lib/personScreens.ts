// 「この方の画面：」の行き先（同じ方のほかの業務アプリの画面へ移る・2026-12-25 本人の指示）。
//
// ・行き先へ渡すのは入居者マスタの番号（residents.source_id）だけ。氏名は URL に載せない
// ・番号の形が正しくない方・マスタ同期で確認待ちの方（needs_review）は何も出さない（取り違え防止。医療の欄と同じ判定）
// ・現場の端末（介護ツールの端末の設定 su_device_role が field）では、事務所向けの画面を出さない（介護ツールの同じ帯と同じ決まり）
// 並び順は介護ツールの su-resident-hop.js とそろえる。
import type { Resident } from './types.ts'
import { medicalLinkable } from './glance.ts'

const MASTER_ID_RE = /^[0-9A-Za-z_-]{1,32}$/

interface PersonScreen {
  label: string
  path: string
  query: string
  /** 事務所向け（現場の端末では出さない） */
  office?: boolean
}

const PERSON_SCREENS: readonly PersonScreen[] = [
  { label: '入居者マスタ', path: '../care-tools/resident-master.html', query: 'id', office: true },
  { label: 'フェイスシート', path: '../care-tools/facesheet.html', query: 'masterId' },
  { label: '週間計画', path: '../care-tools/care-schedule.html', query: 'masterId', office: true },
  { label: '体重管理', path: '../care-tools/weight-record.html', query: 'masterId' },
  { label: '排泄ケア記録', path: '../haiben-record/haiben-record.html', query: 'masterId' },
  { label: '受診連絡', path: '../care-tools/hospital-visit.html', query: 'resident', office: true },
  { label: '事故報告書', path: '../care-tools/accident-report.html', query: 'resident', office: true },
]

/** 入居者マスタの番号として正しい形か */
export function isMasterId(v: string): boolean {
  return MASTER_ID_RE.test(v)
}

/** この方の行き先の一覧（出せない時は空） */
export function personScreenLinks(
  resident: Pick<Resident, 'source_id' | 'needs_review'> | null | undefined,
  field: boolean,
): { label: string; href: string }[] {
  if (!resident || !medicalLinkable(resident)) return []
  const id = String(resident.source_id).trim()
  if (!isMasterId(id)) return []
  return PERSON_SCREENS.filter((s) => !(field && s.office)).map((s) => ({
    label: s.label,
    href: `${s.path}?${s.query}=${encodeURIComponent(id)}`,
  }))
}

/** 現場の端末か（読めない時は今までどおり全部出す） */
export function isFieldDevice(): boolean {
  try {
    return window.localStorage.getItem('su_device_role') === 'field'
  } catch {
    return false
  }
}

/** 入居者マスタの番号から、この端末の名簿の方を1人だけ決める（いない・2人以上・確認待ちは null） */
export function residentByMasterId<T extends Pick<Resident, 'source_id' | 'needs_review'>>(
  residents: readonly T[],
  masterId: string,
): T | null {
  if (!isMasterId(masterId)) return null
  const hit = residents.filter((r) => medicalLinkable(r) && String(r.source_id).trim() === masterId)
  return hit.length === 1 ? hit[0] : null
}
