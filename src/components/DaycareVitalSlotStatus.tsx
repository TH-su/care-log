// デイの測定1回の保存の状態（送信中・送信待ち・食い違い・拒否・保存済み）の表示。バイタル・食事の表と1人の画面で同じ物を使う
// （2026-12-31 に1人の画面でもバイタルを入れられるようにした時に、DaycareVitalsMealsPage.tsx から移した。中身は変えていない）。

import type { CellConflict } from '../lib/db'
import { DAYCARE_VITAL_LABEL } from '../lib/daycare'
import type { DaycareVitalField } from '../lib/daycare'

const MSG_QUEUED = '電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'
const MSG_NOT_PERSISTED =
  '送信できませんでした。この端末にも保存できていません（保存領域の空きが不足している可能性があります）。この画面を閉じずに、電波が戻ってからもう一度入れてください。'

/** 1回の測定の保存の状態（画面だけ） */
export type SlotState =
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'queued'; persisted: boolean }
  | { kind: 'held' }
  | { kind: 'conflict'; conflicts: CellConflict[] }
  | { kind: 'error'; text: string }

/** 欄に出す値の形（体温は小数第1位まで・無い時は —） */
export const fmtVal = (f: DaycareVitalField, v: number | null | undefined): string =>
  v === null || v === undefined ? '—' : f === 'temp' ? v.toFixed(1) : String(v)

/** 1回の測定の保存の状態（記号＋文字） */
export function SlotStatus({
  st,
  pend,
  onTake,
  onMine,
}: {
  st: SlotState | undefined
  pend: 'pending' | 'conflict' | 'rejected' | null
  onTake: (c: CellConflict[]) => void
  onMine: (c: CellConflict[]) => void
}) {
  if (st?.kind === 'conflict' && st.conflicts.length > 0) {
    return (
      <div role="alert" className="w-full rounded border border-warn bg-warn-bg p-2 text-sm text-ink">
        <p>
          <span aria-hidden="true">▲ </span>他の端末が先に記録しました（測定済み）。
          {st.conflicts
            .map((c) => {
              const f = c.field as DaycareVitalField
              const label = DAYCARE_VITAL_LABEL[f] ?? c.field
              const sv = typeof c.server === 'number' ? fmtVal(f, c.server) : c.server == null ? '—' : String(c.server)
              const mv = typeof c.mine === 'number' ? fmtVal(f, c.mine) : c.mine == null ? '—' : String(c.mine)
              return `${label}: いまの値 ${sv}（あなた ${mv}）`
            })
            .join('・')}
        </p>
        <div className="mt-2 flex flex-wrap gap-gap">
          <button type="button" onClick={() => onTake(st.conflicts)} className="min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink">
            いまの値にする
          </button>
          <button type="button" onClick={() => onMine(st.conflicts)} className="min-h-tap rounded border border-primary bg-surface px-3 text-base text-primary">
            あなたの値で直す
          </button>
        </div>
      </div>
    )
  }
  if (st?.kind === 'error') {
    return (
      <p role="alert" className="rounded border border-danger bg-danger-bg p-2 text-sm text-ink">
        <span aria-hidden="true">▲ </span>
        {st.text}
      </p>
    )
  }
  if (st?.kind === 'saving') return <p className="text-sm text-ink2" role="status">↻ 送信中…</p>
  if (st?.kind === 'queued' || pend === 'pending') {
    const persisted = st?.kind === 'queued' ? st.persisted : true
    return (
      <p className="text-sm text-ink2" role="status">
        <span aria-hidden="true">⚠ </span>
        {persisted ? MSG_QUEUED : MSG_NOT_PERSISTED}
      </p>
    )
  }
  if (st?.kind === 'held' || pend === 'conflict') {
    return (
      <p className="text-sm text-ink" role="status">
        <span aria-hidden="true">▲ </span>他の端末の記録と食い違って止まっています。〔最新に更新〕で読み直し、もう一度入れてください。
      </p>
    )
  }
  if (pend === 'rejected') {
    return (
      <p className="text-sm text-ink" role="status">
        <span aria-hidden="true">▲ </span>サーバーに受け付けられなかった値があります。値を確かめて入れ直してください。
      </p>
    )
  }
  if (st?.kind === 'saved') return <p className="text-sm text-ok" role="status">✓ 保存済み</p>
  return null
}
