// 事故・ヒヤリハットの入口（ルート /incident・/incident/new・/incident/summary）。2026-12-25 本人の指示「入口を1つに」。
//
// 書く所・一覧・集計は介護ツールの「事故報告書」に一本化した。ここは行き先を選ぶだけ（保存しない・記録を読まない）。
// 与薬チェックなどから ?resident=<ケアログの利用者 id> で来た時は、その方の事故報告書を直接開けるようにする。
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { fetchAllResidents, peekAllResidents } from '../lib/cachedReads'
import { ACCIDENT_REPORT_HREF, accidentReportHref, HIYARI_HREF } from '../lib/accidentLinks'
import type { Resident } from '../lib/types'
import { SectionCard } from '../components/ui'

const CARD =
  'flex min-h-20 w-full flex-col items-center justify-center gap-1 rounded-lg border border-primary bg-surface px-3 py-3 text-center text-lg font-bold text-primary'

export function IncidentEntryPage() {
  const { search } = useLocation()
  const raw = new URLSearchParams(search).get('resident') ?? ''
  const residentId = /^\d{1,9}$/.test(raw) ? Number(raw) : null
  const [residents, setResidents] = useState<Resident[] | null>(() => peekAllResidents() ?? null)

  useEffect(() => {
    if (residentId === null) return
    let alive = true
    fetchAllResidents()
      .then((r) => {
        if (alive) setResidents(r)
      })
      .catch(() => {
        // 名簿が読めなくても、方を選ぶ所からは書ける（行き止まりにしない）
      })
    return () => {
      alive = false
    }
  }, [residentId])

  const target = residentId === null ? null : (residents?.find((r) => r.id === residentId) ?? null)
  const href = accidentReportHref(target)
  const direct = target !== null && href !== ACCIDENT_REPORT_HREF

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4">
      <SectionCard title="事故・ヒヤリハットを記録する">
        <p className="text-base text-ink">
          記録・一覧・委員会の集計は、介護ツールの「事故報告書」にまとまりました。どちらかを選んでください。
        </p>
        <ul className="mt-3 grid grid-cols-1 gap-gap sm:grid-cols-2">
          <li>
            <a href={href} className={CARD}>
              事故が起きた
              <span className="text-sm font-normal text-ink2">
                {direct ? `${target.name} 様の事故報告書を書く` : '事故報告書を書く・一覧・集計を見る'}
              </span>
            </a>
          </li>
          <li>
            <a href={HIYARI_HREF} className={CARD}>
              ヒヤリとした
              <span className="text-sm font-normal text-ink2">事故にはならなかった。短く書く</span>
            </a>
          </li>
        </ul>
      </SectionCard>
    </div>
  )
}

export default IncidentEntryPage
