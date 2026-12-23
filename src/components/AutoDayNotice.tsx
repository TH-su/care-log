// 開いたまま日付が変わった時の知らせ（バイタルのシート・食事のシート・外出・2026-12-23）。文と置き場所は仮置き
import { fmtDayLabel } from '../lib/format'
import type { AutoDayState } from '../lib/autoDay'

export function AutoDayNotice({
  state,
  shown,
  onOpenToday,
  what = '表示',
}: {
  state: AutoDayState
  shown: string
  onOpenToday: () => void
  /** 何が前の日のままか（「表示」「開始日」） */
  what?: string
}) {
  if (!state.held && !state.moved) return null
  return (
    <div role="status" className="rounded-lg border border-warn bg-warn-bg p-3 print:hidden">
      <p className="text-base text-ink">
        <span aria-hidden="true">▲ </span>
        {state.held
          ? `日付が変わりました（${what}は ${fmtDayLabel(shown)} のままです）。今日の記録は「今日を開く」を押してから入れてください。`
          : `日付が変わったので、${what}を今日（${fmtDayLabel(shown)}）に切り替えました。前の日の分を入れる時は、日付を戻してください。`}
      </p>
      <button
        type="button"
        onClick={state.held ? onOpenToday : state.dismiss}
        className="mt-2 min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary"
      >
        {state.held ? '今日を開く' : '閉じる'}
      </button>
      {state.held ? (
        <button type="button" onClick={state.keep} className="ml-2 mt-2 min-h-tap rounded border border-line bg-surface px-4 text-base text-ink">
          前の日の分を続ける
        </button>
      ) : null}
    </div>
  )
}
