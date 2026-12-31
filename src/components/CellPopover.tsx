// セルや欄に紐づく小さな窓（食事一覧の食事・水分と、デイのバイタル・食事の昼食で使う）
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** 窓を出す位置（画面座標。基準の要素の実測から毎回作り直す） */
interface AnchorPos {
  left: number
  top?: number
  bottom?: number
}

/** 窓の幅（px）。水分の窓は既定の幅、食事の窓（主食・副食を左右に並べる）は広い幅 */
const POPOVER_W = 256
export const POPOVER_W_WIDE = 352
/** 重なりの順。保存の知らせ（z-50）より上＝知らせが窓の数字を隠さない（知らせは窓を閉じると見える） */
const POPOVER_Z = 60
/** セルとパネルの間隔（8px グリッド＝--sp-2 と同値） */
const POPOVER_GAP = 8

export interface CellPopoverProps {
  label: string
  onClose: () => void
  /** 渡すと、この見出しの右に〔閉じる〕を置く（下の段を作らない＝背の高い窓を短くする）。無ければ〔閉じる〕は下 */
  head?: ReactNode
  /** 窓の幅（px。画面が狭い時は画面の幅まで縮む） */
  width?: number
  /**
   * 窓の基準にする要素。渡すと body の直下に描く（重なりの順を閉じ込める表＝isolate の中でも、見出しやナビの下に隠れない）。
   * 開いた時に窓へフォーカスを移す。無ければ今までどおりセル（親の td）の中に描く
   */
  anchor?: HTMLElement | null
  /** 〔閉じる〕を置かない（中身が自分の〔閉じる〕を持つ時） */
  closeButton?: boolean
  /** 置き場所の基準にする範囲（既定は基準の要素そのもの）。隣り合う欄へ移っても窓を動かしたくない時に渡す */
  rectOf?: (cell: HTMLElement) => DOMRect
  /** 窓の外でも、押した時に閉じない所（別の欄へそのまま移る時。その画面が確定と移動を受け持つ） */
  isInside?: (target: Element) => boolean
  children: ReactNode
}

/**
 * セルの直下に出す非モーダルの吹き出し。
 * - DOM 上はセル（td）の中に置くので、セル内の入力欄から Tab でそのまま中身へ入れる
 * - position: fixed で表の横スクロール枠に切り取られないようにし、位置は親セルの実測から出す
 *   （スクロール・リサイズでは閉じずに追従する。入力中に画面が動いても編集が中断しない）
 * - Esc と枠外タップで閉じる
 * - mousedown の既定動作を止めて、入力中のセルからフォーカスが外れないようにする
 */
export function CellPopover({ label, onClose, head, width = POPOVER_W, anchor = null, closeButton: showClose = true, rectOf, isInside, children }: CellPopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<AnchorPos | null>(null)
  const rectOfRef = useRef(rectOf)
  rectOfRef.current = rectOf
  const isInsideRef = useRef(isInside)
  isInsideRef.current = isInside

  // 親セルの現在位置から吹き出しの位置を出す（開いた時点の座標を持ち回らない＝ずれない）
  const place = useCallback(() => {
    const el = ref.current
    const cell = anchor ?? el?.parentElement
    if (!el || !cell) return
    const r = rectOfRef.current?.(cell) ?? cell.getBoundingClientRect()
    const w = el.offsetWidth
    const maxLeft = Math.max(POPOVER_GAP, window.innerWidth - w - POPOVER_GAP)
    const left = Math.min(Math.max(POPOVER_GAP, r.left), maxLeft)
    // 高さは実測（食事の窓は水分の窓より高い）。下 → 上の順に入る方へ出す
    const h = el.offsetHeight
    const below = r.bottom + POPOVER_GAP
    if (below + h + POPOVER_GAP <= window.innerHeight) {
      setPos({ left, top: below })
      return
    }
    if (r.top - POPOVER_GAP - h >= POPOVER_GAP) {
      setPos({ left, bottom: window.innerHeight - r.top + POPOVER_GAP })
      return
    }
    // 上にも下にも入らない時（iPhone など）は、画面の中に収まる高さまで寄せ、押したセルを隠さないよう横へ逃がす。
    // 横にも空きが無ければ重なる（どの方のどの食事かは窓の見出しに出している）
    const top = Math.max(POPOVER_GAP, window.innerHeight - POPOVER_GAP - h)
    const right = r.right + POPOVER_GAP
    const leftSide = r.left - POPOVER_GAP - w
    setPos({ left: right <= maxLeft ? right : leftSide >= POPOVER_GAP ? leftSide : left, top })
  }, [anchor])

  useLayoutEffect(() => {
    place()
  }, [place])

  // body の直下に描く時は、Tab で中へ入れるよう窓へフォーカスを移す（位置が決まるまで見えない＝移せないので、決まってから）
  const placed = pos !== null
  useEffect(() => {
    if (placed && anchor) ref.current?.focus({ preventScroll: true })
  }, [placed, anchor])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onPointer = (e: PointerEvent) => {
      const el = ref.current
      if (!el) return
      const t = e.target
      // 吹き出しの中と、吹き出しを抱えているセルの中は「外側」とみなさない
      if (t instanceof Node && (el.contains(t) || (anchor ?? el.parentElement)?.contains(t))) return
      if (t instanceof Element && isInsideRef.current?.(t)) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [anchor, onClose, place])

  // 位置が決まるまでは描画しない（一瞬だけ左上に出るのを防ぐ）
  const style: CSSProperties = pos
    ? { position: 'fixed', zIndex: POPOVER_Z, width, left: pos.left, top: pos.top, bottom: pos.bottom }
    : { position: 'fixed', zIndex: POPOVER_Z, width, left: 0, top: 0, visibility: 'hidden' }

  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      className="min-h-tap shrink-0 rounded border border-border-strong px-4 text-base text-ink"
    >
      閉じる
    </button>
  )

  const panel = (
    <div
      ref={ref}
      tabIndex={anchor ? -1 : undefined}
      data-cell-popover=""
      role="group"
      aria-label={label}
      style={style}
      onMouseDown={(e) => e.preventDefault()}
      className="max-h-screen max-w-full overflow-y-auto rounded-lg border border-border-strong bg-surface p-3 text-base text-ink focus:outline-none"
    >
      {head ? (
        <div className="flex items-start justify-between gap-gap">
          <div className="min-w-0">{head}</div>
          {closeButton}
        </div>
      ) : null}
      {children}
      {head || !showClose ? null : <div className="mt-3 flex justify-end">{closeButton}</div>}
    </div>
  )
  return anchor ? createPortal(panel, document.body) : panel
}
