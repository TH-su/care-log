// カルテの氏名の下に出す「この方の画面：」の帯（同じ方のほかの業務アプリの画面へ・同じタブで移る）。画面だけ（印刷しない）
// 先頭の「デイの記録」だけはこのアプリの中の画面（その方の今日の「デイ 1人の記録」）へ移る
import { Link } from 'react-router-dom'
import type { Resident } from '../lib/types'
import { isFieldDevice, personScreenLinks } from '../lib/personScreens'

export function PersonScreens({
  resident,
  daycareTo,
}: {
  resident: Pick<Resident, 'source_id' | 'needs_review'>
  /** その方の「デイ 1人の記録」（今日）への行き先。渡した時だけ先頭に出す（2026-12-26 本人の指示・アプリの中の移動なので番号は名簿の id） */
  daycareTo?: string
}) {
  const links = personScreenLinks(resident, isFieldDevice())
  if (links.length === 0 && daycareTo === undefined) return null
  return (
    <nav aria-label="この方の画面" className="mt-2 flex items-center gap-x-2 overflow-x-auto print:hidden lg:flex-wrap lg:overflow-visible">
      <span className="shrink-0 text-sm text-ink2">この方の画面：</span>
      {daycareTo !== undefined ? (
        <Link
          to={daycareTo}
          className="inline-flex min-h-tap shrink-0 items-center whitespace-nowrap rounded border border-border-strong bg-surface px-3 text-sm text-link"
        >
          デイの記録
        </Link>
      ) : null}
      {links.map((l) => (
        <a
          key={l.label}
          href={l.href}
          className="inline-flex min-h-tap shrink-0 items-center whitespace-nowrap rounded border border-border-strong bg-surface px-3 text-sm text-link"
        >
          {l.label}
        </a>
      ))}
    </nav>
  )
}
