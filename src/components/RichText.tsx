// 申し送りの本文の太字・斜体を描く部品と、入力欄の〔太字〕〔斜体〕ボタン（2026-12-08 本人指示）。
// 印の決まりは lib/richText.ts。描くのは React の要素だけ（innerHTML は使わない）。
// 紙では太さ・斜めを付けない（印刷の行の折り返し・ページ数を変えないため・各要素の print: の指定。sheet.css の印刷の塊は変えない）。

import { Fragment, type ReactNode, type RefObject } from 'react'
import { hasRich, parseRich, toggleRich, type RichKind, type RichNode } from '../lib/richText'

function draw(nodes: RichNode[], key: string): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}.${i}`
    if (n.t === 'text') return <Fragment key={k}>{n.s}</Fragment>
    return n.t === 'b' ? (
      <strong key={k} className="rt-b print:[font-weight:inherit]">
        {draw(n.c, k)}
      </strong>
    ) : (
      <em key={k} className="rt-i print:[font-style:inherit]">
        {draw(n.c, k)}
      </em>
    )
  })
}

/** 本文を描く。印の無い本文はそのままの文字（今までと同じ） */
export function RichText({ text }: { text: string | null | undefined }) {
  const s = typeof text === 'string' ? text : ''
  if (!hasRich(s)) return <>{s}</>
  return <>{draw(parseRich(s), 'r')}</>
}

/** Mac・iPhone・iPad か（⌘ を使う端末。Ctrl+B は入力欄の「1文字戻る」なので奪わない） */
function isApple(): boolean {
  try {
    return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)
  } catch {
    return false
  }
}

/** ⌘B・⌘I（Mac・iPad）／Ctrl+B・Ctrl+I（Windows など）を太字・斜体の種類に読み替える（それ以外は null） */
export function richKeyKind(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  apple: boolean = isApple(),
): RichKind | null {
  const mod = apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (!mod || e.altKey || e.shiftKey) return null
  const k = e.key.toLowerCase()
  return k === 'b' ? 'b' : k === 'i' ? 'i' : null
}

/**
 * 入力欄の選んだ範囲に印を付ける（外す）。新しい本文を onChange で渡し、描き直した後に選んだ範囲を戻す。
 * 入力欄が無い・読めない時は何もしない
 */
export function applyRich(el: HTMLTextAreaElement | null, kind: RichKind, onChange: (value: string) => void): void {
  if (el === null) return
  const next = toggleRich(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, kind)
  onChange(next.value)
  // 描き直した後（React が value を入れた後）に、選んだ範囲を戻す
  window.requestAnimationFrame(() => {
    try {
      if (el.value === next.value) {
        el.focus()
        el.setSelectionRange(next.start, next.end)
      }
    } catch {
      // 選んだ範囲を戻せなくても、本文は入っている
    }
  })
}

/**
 * 〔太字〕〔斜体〕のボタン。押しても入力欄から焦点を外さない（外れると改行のセルは確定して閉じるため・pointerdown を止める）。
 * skipTab（日報のセル）: Tab ではボタンへ移らない（入力欄の blur でセルが閉じ、ボタンごと消えて焦点を失うため。
 * キーボードでは ⌘/Ctrl+B・I を使う）。登録の画面ではボタンにも Tab で届く
 */
export function RichTools({
  areaRef,
  onChange,
  disabled = false,
  className = '',
  skipTab = false,
}: {
  areaRef: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
  skipTab?: boolean
}) {
  const btn =
    'rt-tool min-h-tap min-w-tap rounded-md border border-border-strong bg-surface px-2 text-base leading-none text-ink disabled:opacity-50'
  return (
    <div role="group" aria-label="文字の飾り" className={`flex items-center gap-1 print:hidden ${className}`}>
      <button
        type="button"
        disabled={disabled}
        tabIndex={skipTab ? -1 : undefined}
        aria-label="選んだ文字を太字にする（もう一度押すと戻す）"
        onPointerDown={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => applyRich(areaRef.current, 'b', onChange)}
        className={`${btn} font-bold`}
      >
        太字
      </button>
      <button
        type="button"
        disabled={disabled}
        tabIndex={skipTab ? -1 : undefined}
        aria-label="選んだ文字を斜体にする（もう一度押すと戻す）"
        onPointerDown={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => applyRich(areaRef.current, 'i', onChange)}
        className={`${btn} italic`}
      >
        斜体
      </button>
    </div>
  )
}
