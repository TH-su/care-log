// カルテの氏名の下に出す「この方の画面：」の帯（同じ方のほかの業務アプリの画面へ・同じタブで移る）。画面だけ（印刷しない）
import type { Resident } from '../lib/types'
import { isFieldDevice, personScreenLinks } from '../lib/personScreens'

export function PersonScreens({ resident }: { resident: Pick<Resident, 'source_id' | 'needs_review'> }) {
  const links = personScreenLinks(resident, isFieldDevice())
  if (links.length === 0) return null
  return (
    <nav aria-label="この方の画面" className="mt-2 flex items-center gap-x-2 overflow-x-auto print:hidden lg:flex-wrap lg:overflow-visible">
      <span className="shrink-0 text-sm text-ink2">この方の画面：</span>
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
