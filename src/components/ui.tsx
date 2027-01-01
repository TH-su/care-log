// 共通UI部品（contracts.md「src/components/ui.tsx が export する共通部品」の実装）。
//
// 規律（docs/design/contracts.md §共通規律）:
// - Tailwind はトークン由来クラスのみ。角括弧で値を直書きする arbitrary value と色・px直書きは書かない
// - タップ要素は min-h-tap（44px）＋隣接 gap は gap-gap（8px）
// - 色だけで意味を伝えない（記号・文字を必ず併記）
// - 実名・記録本文をコード・コメント・placeholder に書かない（表示は実行時の props のみ）
// - console 出力を持たない

import { normalizeReporterName, REPORTER_NAME_MAX } from '../lib/reporterName'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { hasNoteAlias, LEVEL_MARK, noteDisplayName } from '../lib/types'
import type { Level, Resident, Staff } from '../lib/types'
import { registerUndoTarget, undoActionSeq } from '../lib/undoKey'
import type { ShowToast, ToastOptions } from '../lib/undoKey'

// ══════════════════════════════════════════════════════════════
// Chip
// ══════════════════════════════════════════════════════════════

export type ChipTone = 'plain' | 'warn' | 'danger' | 'ok' | 'info' | 'accent'

const CHIP_TONE: Record<ChipTone, string> = {
  plain: 'bg-surface2 text-ink2 border-border',
  warn: 'bg-warn-bg text-warn border-warn',
  danger: 'bg-danger-bg text-danger border-danger',
  ok: 'bg-ok-bg text-ok border-ok',
  info: 'bg-info-bg text-info border-info',
  accent: 'bg-accent-bg text-accent border-accent',
}

export interface ChipProps {
  children: ReactNode
  tone?: ChipTone
  onClick?: () => void
  className?: string
}

/**
 * 見た目 min-height 32px（min-h-8）のチップ。
 * onClick 有り＝ボタンになり、擬似要素 ::before を上下 6px はみ出させて
 * 縦のヒット領域を 32+6+6=44px に拡張する（ui-design.md §2【#5】）。
 * 横方向は拡張しないため、隣接チップを gap-gap（8px）で並べればヒット重複は起きない。
 * ※チップを折り返して並べる側は行間も gap-gap 以上あけること（縦拡張どうしの重なり防止）。
 */
export function Chip({ children, tone = 'plain', onClick, className = '' }: ChipProps) {
  const base = `inline-flex min-h-8 items-center gap-1 border px-3 py-1 text-sm ${CHIP_TONE[tone]}`
  if (!onClick) {
    // 押せない札は丸いまま（丸い札＝押せないことを形でも見分ける）
    return <span className={`${base} rounded-full ${className}`}>{children}</span>
  }
  // 押せるチップ（ボタン）の角は 6px（2026-10-24 今日の画面の改善 3回目・決定5＝ボタンの角を care-log 全体へ）
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${base} rounded relative before:absolute before:inset-x-0 before:-inset-y-1.5 ${className}`}
    >
      {children}
    </button>
  )
}

// ══════════════════════════════════════════════════════════════
// LevelCell
// ══════════════════════════════════════════════════════════════

// 記号体系（ui-design.md §2）: ↑↑赤=危険高値／↑黄=注意高値／↓黄=注意低値／↓↓青(info)=危険低値。
// 色だけに頼らないよう、可視の記号（LEVEL_MARK）＋スクリーンリーダー向けの語を併記する。
const LEVEL_STYLE: Record<Exclude<Level, null>, string> = {
  'danger-high': 'bg-danger-bg text-danger font-bold',
  'warn-high': 'bg-warn-bg text-warn font-bold',
  'warn-low': 'bg-warn-bg text-warn font-bold',
  'danger-low': 'bg-info-bg text-info font-bold',
}

const LEVEL_TEXT: Record<Exclude<Level, null>, string> = {
  'danger-high': '危険な高値',
  'warn-high': '注意が必要な高値',
  'warn-low': '注意が必要な低値',
  'danger-low': '危険な低値',
}

export interface LevelCellProps {
  value: number | null
  level: Level
  digits?: number
}

/** バイタル1値の表示。null は「—」＝未測定（未取込とは区別する）。 */
export function LevelCell({ value, level, digits = 0 }: LevelCellProps) {
  if (value == null) {
    return (
      <span className="tabular text-ink3">
        <span className="sr-only">未測定</span>
        <span aria-hidden="true">—</span>
      </span>
    )
  }
  return (
    <span
      className={`tabular inline-block rounded-sm px-1 ${level ? LEVEL_STYLE[level] : 'text-ink'}`}
    >
      {value.toFixed(digits)}
      {level ? (
        <>
          <span aria-hidden="true">{LEVEL_MARK[level]}</span>
          <span className="sr-only">（{LEVEL_TEXT[level]}）</span>
        </>
      ) : null}
    </span>
  )
}

// ══════════════════════════════════════════════════════════════
// SectionCard
// ══════════════════════════════════════════════════════════════

export interface SectionCardProps {
  title?: string
  children: ReactNode
  className?: string
  /** 画面内の移動ボタンの飛び先（指定した時だけ id と、移動後にフォーカスを受けるための tabIndex=-1 を付ける） */
  id?: string
}

export function SectionCard({ title, children, className = '', id }: SectionCardProps) {
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={`rounded-lg border border-border bg-surface p-4 ${className}`}
    >
      {title ? <h2 className="mb-2 text-lg font-bold text-ink">{title}</h2> : null}
      {children}
    </section>
  )
}

// ══════════════════════════════════════════════════════════════
// 3状態（ローディング／エラー／空）
// ══════════════════════════════════════════════════════════════

export interface LoadingBlockProps {
  label?: string
}

/** スケルトン3行＋状況テキスト。動きは付けない（reduced-motion 環境での高速点滅を避ける）。 */
export function LoadingBlock({ label = '読み込み中です…' }: LoadingBlockProps) {
  return (
    <div role="status" aria-live="polite" className="p-4">
      <p className="text-sm text-ink2">{label}</p>
      <div className="mt-3 space-y-2" aria-hidden="true">
        <div className="h-4 w-full rounded-sm bg-surface2" />
        <div className="h-4 w-3/4 rounded-sm bg-surface2" />
        <div className="h-4 w-1/2 rounded-sm bg-surface2" />
      </div>
    </div>
  )
}

export interface ErrorBlockProps {
  /** 「何が起きたか＋次にどうすればよいか」の順で書く（エラーコードだけにしない）。 */
  message: string
  onRetry?: () => void
}

export function ErrorBlock({ message, onRetry }: ErrorBlockProps) {
  return (
    <div role="alert" className="rounded-lg border border-danger bg-danger-bg p-4">
      <p className="text-base text-ink">
        <span aria-hidden="true">▲ </span>
        <span className="sr-only">エラー: </span>
        {message}
      </p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary"
        >
          再試行する
        </button>
      ) : null}
    </div>
  )
}

export interface EmptyBlockProps {
  message: string
  actionLabel?: string
  onAction?: () => void
}

export function EmptyBlock({ message, actionLabel, onAction }: EmptyBlockProps) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 text-center">
      <p className="text-base text-ink2">{message}</p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="mt-3 min-h-tap rounded border border-primary px-4 text-base font-bold text-primary"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// モーダル共通（fixed オーバーレイ＋role="dialog"＋aria-label）
// ══════════════════════════════════════════════════════════════

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/**
 * ダイアログの a11y 共通処理。
 * - 開いたら初期フォーカス（指定が無ければパネル自身）／閉じたら元の要素へ戻す
 * - Tab はパネル内で循環（背後のUIへ抜けない）
 * - Escape は onClose がある時だけ閉じる（必須選択のピッカーは閉じられない＝仕様どおり）
 * - 背面スクロールを止め、閉じたら元の値へ戻す
 */
function useDialog(open: boolean, onClose?: () => void, initialFocus?: RefObject<HTMLElement>, restoreNoScroll = false) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<(() => void) | undefined>(onClose)
  const focusRef = useRef<RefObject<HTMLElement> | undefined>(initialFocus)
  const noScrollRef = useRef(restoreNoScroll)

  // 毎レンダーで最新のハンドラを保持する（インライン関数で effect が再実行されるのを防ぐ）
  useEffect(() => {
    closeRef.current = onClose
    focusRef.current = initialFocus
    noScrollRef.current = restoreNoScroll
  })

  useEffect(() => {
    if (!open) return
    const restore = document.activeElement as HTMLElement | null
    const prevOverflow = document.body.style.overflow
    const prevPadding = document.body.style.paddingRight
    // 画面を動かさない窓（restoreNoScroll）は、幅をとるスクロールバーが消えて本文が横に広がり折り返しが変わる（上下にずれる）のを、
    // 消えた幅の余白で埋める（2026-11-20 反証 要確認。重ねて出すスクロールバーの端末では幅が 0 で何もしない）
    const gutter = noScrollRef.current ? window.innerWidth - document.documentElement.clientWidth : 0
    document.body.style.overflow = 'hidden'
    if (gutter > 0) document.body.style.paddingRight = `${gutter}px`
    ;(focusRef.current?.current ?? panelRef.current)?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (closeRef.current) {
          e.preventDefault()
          closeRef.current()
        }
        return
      }
      if (e.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
      if (gutter > 0) document.body.style.paddingRight = prevPadding
      // 窓の中のボタンで別の日へ移った時は、元の要素へ戻すついでに画面を元の場所へ引き戻さない（restoreNoScroll）
      if (noScrollRef.current) restore?.focus?.({ preventScroll: true })
      else restore?.focus?.()
    }
  }, [open])

  return panelRef
}

export interface ModalShellProps {
  open: boolean
  label: string
  onClose?: () => void
  initialFocus?: RefObject<HTMLElement>
  /** 幅を1段狭める（申し送りの詳細のように中身が短い窓。既定は max-w-md） */
  narrow?: boolean
  /** 広い窓（約 62rem・一覧を読む窓。指示・決定事項） */
  wide?: boolean
  /**
   * 窓を「いま見えている範囲」（visualViewport）に合わせて置く（既定 false＝従来どおり）。
   * 背後の画面が横にはみ出していると、固定配置の基準（レイアウト上の画面）が見えている範囲より
   * 広くなり、窓の右側が切れる。指定した窓だけ、見えている範囲の位置・大きさに合わせる防御
   */
  fitVisualViewport?: boolean
  /** 閉じた時に元の要素へフォーカスを戻すが、画面はその要素の所へ動かさない（窓から別の場所へ移る窓・既定 false＝従来どおり） */
  restoreNoScroll?: boolean
  children: ReactNode
}

/** 見えている範囲（visualViewport）の位置と大きさ。対応していない環境・無効時は undefined（従来どおり） */
function useVisualViewportBox(enabled: boolean): CSSProperties | undefined {
  const [box, setBox] = useState<CSSProperties | undefined>(undefined)
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const vv = window.visualViewport
    if (!vv) return
    const update = () =>
      setBox({
        left: vv.offsetLeft,
        top: vv.offsetTop,
        width: vv.width,
        height: vv.height,
        right: 'auto',
        bottom: 'auto',
      })
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      setBox(undefined)
    }
  }, [enabled])
  return box
}

/**
 * 浮いた窓（フロートウィンドウ）の共通の器。
 * 背面を覆い、Esc で閉じ、Tab はこの窓の中で循環し、閉じたら元の要素へフォーカスが戻る。
 * この画面の外（日報の詳細など）からも使えるように公開している。
 */
export function ModalShell({
  open,
  label,
  onClose,
  initialFocus,
  narrow = false,
  wide = false,
  fitVisualViewport = false,
  restoreNoScroll = false,
  children,
}: ModalShellProps) {
  const panelRef = useDialog(open, onClose, initialFocus, restoreNoScroll)
  const box = useVisualViewportBox(open && fitVisualViewport)
  if (!open) return null
  return (
    <div className="cl-modal-root fixed inset-0 z-50 flex items-center justify-center p-4" style={box}>
      {/* 背景の覆い。トークン色に不透明度を掛けるため、独立要素に opacity を当てる。
          閉じられるダイアログでは覆い自体を native button にする（div+onClick を作らない）。
          tabIndex=-1 でタブ順には入れず、キーボードは Esc と各ボタンで閉じる。 */}
      {onClose ? (
        <button
          type="button"
          aria-label="閉じる"
          tabIndex={-1}
          onClick={onClose}
          className="absolute inset-0 cursor-default bg-ink opacity-60"
        />
      ) : (
        <div className="absolute inset-0 bg-ink opacity-60" aria-hidden="true" />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`relative flex max-h-full w-full ${narrow ? 'max-w-sm' : wide ? 'max-w-[61.5rem]' : 'max-w-md'} flex-col rounded-lg border border-border-strong bg-surface`}
      >
        {children}
      </div>
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// ConfirmDialog
// ══════════════════════════════════════════════════════════════

export interface ConfirmDialogProps {
  open: boolean
  title: string
  body?: string
  confirmLabel?: string
  /** 破壊的操作。塗りつぶしではなく枠線ボタンにする（デザインシステム規約） */
  danger?: boolean
  /** もう1つの操作（左端の枠線ボタン）・消す側の操作に使う。渡した時だけ出す */
  extra?: { label: string; onClick: () => void }
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = '実行する',
  danger = false,
  extra,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // 初期フォーカスは「キャンセル」＝安全側に置く
  const cancelRef = useRef<HTMLButtonElement>(null)
  return (
    <ModalShell open={open} label={title} onClose={onCancel} initialFocus={cancelRef}>
      <div className="p-4">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        {body ? <p className="mt-2 text-base text-ink2">{body}</p> : null}
      </div>
      <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
        {extra ? (
          <button
            type="button"
            onClick={extra.onClick}
            className="mr-auto min-h-tap rounded border border-danger px-4 text-base font-bold text-danger"
          >
            {extra.label}
          </button>
        ) : null}
        <button
          type="button"
          ref={cancelRef}
          onClick={onCancel}
          className="min-h-tap rounded border border-border-strong px-4 text-base text-ink"
        >
          キャンセル
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={
            danger
              ? 'min-h-tap rounded border border-danger px-4 text-base font-bold text-danger'
              : 'min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink'
          }
        >
          {danger ? <span aria-hidden="true">▲ </span> : null}
          {confirmLabel}
        </button>
      </div>
    </ModalShell>
  )
}

// ══════════════════════════════════════════════════════════════
// useToast
// ══════════════════════════════════════════════════════════════

/** Undo 付きトーストの表示時間（contracts.md「Undo は8秒」） */
const TOAST_UNDO_MS = 8000
/** Undo 無しトーストの表示時間（仮定値。契約に定めが無いため 4 秒） */
const TOAST_PLAIN_MS = 4000

interface ToastState extends ToastOptions {
  msg: string
  undo?: () => void
}

export function useToast(): { toast: ReactNode; show: ShowToast } {
  const [state, setState] = useState<ToastState | null>(null)
  const timerRef = useRef<number | null>(null)
  const undoButtonRef = useRef<HTMLButtonElement | null>(null)
  const toastBoxRef = useRef<HTMLDivElement | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const hide = useCallback(() => {
    clearTimer()
    setState(null)
  }, [clearTimer])

  const show = useCallback(
    (msg: string, undo?: () => void, opts?: ToastOptions) => {
      clearTimer()
      setState({ msg, undo, since: opts?.since })
      timerRef.current = window.setTimeout(
        () => setState(null),
        undo ? TOAST_UNDO_MS : TOAST_PLAIN_MS,
      )
    },
    [clearTimer],
  )

  /** 「元に戻す」を押す（ボタンと Command＋Z で同じ道） */
  const pressUndo = useCallback(
    (fn: () => void) => {
      hide()
      fn()
    },
    [hide],
  )

  // 出た直後（別の操作をするまで）だけ Command＋Z（Ctrl＋Z）でも押せるようにする（lib/undoKey.ts）。消えた・置き換わった・画面を離れた時は
  // 描き直しと同時に外す（useEffect だと、消えてから外れるまでに間が空く）
  const undo = state?.undo
  useLayoutEffect(() => {
    if (!undo) return
    // 保存の応答を待つ間に別の操作があった: 知らせとボタンは出すが、キーでは戻さない（直前の操作ではないため）
    if (state.since !== undefined && undoActionSeq() > state.since) return
    return registerUndoTarget({
      press: () => pressUndo(undo),
      isShown: () => undoButtonRef.current?.isConnected === true,
      contains: (t) => t instanceof Node && toastBoxRef.current?.contains(t) === true,
    })
  }, [state, undo, pressUndo])

  const toast = useMemo(
    () => (
      // ライブリージョンは常設し、中身だけ差し替える（読み上げの取りこぼし防止）。
      // bottom-20 は下タブ（56px）を避ける位置。pointer-events-none で背面操作を妨げない。
      // --toast-top・--toast-bottom は、下に別の部品（デイのバイタル・食事のテンキー）を出している間だけ、その画面が付ける（知らせを
      // 画面の上の方へ出す＝2026-11-09 計画B3 の反証 中2・確認の反証 軽1）。付けない画面は今までどおり bottom-20（5rem）
      <div
        className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center p-4"
        style={{ top: 'var(--toast-top, auto)', bottom: 'var(--toast-bottom, 5rem)' }}
      >
        <div
          ref={toastBoxRef}
          role="status"
          aria-live="polite"
          className={
            state
              ? 'pointer-events-auto flex w-full max-w-md flex-wrap items-center gap-gap rounded-lg border border-border-strong bg-surface p-3'
              : ''
          }
        >
          {state ? (
            <>
              {/* 本文は最低でも約10文字分（入りきらなければ1行いっぱい）の幅を持つ。狭い画面・大きい文字では
                  ボタンが次の行へ回り、本文が1文字ずつ縦に並ばない。広い画面では従来どおり1行に並ぶ */}
              <span className="min-w-[min(10em,100%)] flex-1 text-base text-ink">{state.msg}</span>
              {undo ? (
                <button
                  type="button"
                  ref={undoButtonRef}
                  onClick={() => pressUndo(undo)}
                  className="min-h-tap shrink-0 rounded border border-primary px-3 text-base font-bold text-primary"
                >
                  元に戻す
                </button>
              ) : null}
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={hide}
                className="min-h-tap min-w-tap shrink-0 rounded text-base text-ink2"
              >
                <span aria-hidden="true">✕</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
    ),
    [state, undo, hide, pressUndo],
  )

  return { toast, show }
}

// ══════════════════════════════════════════════════════════════
// useToastHost（F64・2026-10-10）
// ══════════════════════════════════════════════════════════════
// useToast は通知の state を呼び出し側の画面に持つので、通知が出る時と消える時に画面全体を描き直す
// （日報の10日表示では1回あたり数十〜百数十 ms。iPhone で文字入力がもたつく）。
// useToastHost は同じ見た目・同じ呼び方（{ toast, show }）のまま、通知の state を小さな部品（ToastHost）の中に持つ。
// show は ref 経由で部品へ渡すだけなので、通知の出し入れで呼び出し側の画面は描き直さない。
// 既存の useToast は変えない（使っている画面の挙動はそのまま）。差し替えるかは各画面が決める。

interface ToastHandle {
  show: (msg: string, undo?: () => void) => void
}

/** 通知の state を自分で持つ部品（useToastHost の中だけで使う） */
function ToastHost({
  handleRef,
  pendingRef,
}: {
  handleRef: { current: ToastHandle | null }
  pendingRef: { current: ToastState | null }
}) {
  const { toast, show } = useToast()
  useEffect(() => {
    const handle: ToastHandle = { show }
    handleRef.current = handle
    // 部品が描かれる前に頼まれた通知があれば、ここで出す（取りこぼさない）
    const waiting = pendingRef.current
    if (waiting !== null) {
      pendingRef.current = null
      show(waiting.msg, waiting.undo)
    }
    return () => {
      if (handleRef.current === handle) handleRef.current = null
    }
  }, [handleRef, pendingRef, show])
  return <>{toast}</>
}

/**
 * useToast と同じ呼び方の通知。通知の出し入れで呼び出し側を描き直さない（F64）。
 * toast（描く物）と show（出す関数）はどちらも作り直さない＝依存に入れても effect・memo を壊さない
 */
export function useToastHost(): { toast: ReactNode; show: (msg: string, undo?: () => void) => void } {
  const handleRef = useRef<ToastHandle | null>(null)
  const pendingRef = useRef<ToastState | null>(null)
  const show = useCallback((msg: string, undo?: () => void) => {
    const h = handleRef.current
    if (h !== null) h.show(msg, undo)
    else pendingRef.current = { msg, undo }
  }, [])
  const toast = useMemo(() => <ToastHost handleRef={handleRef} pendingRef={pendingRef} />, [])
  return { toast, show }
}

// ══════════════════════════════════════════════════════════════
// SegmentPicker
// ══════════════════════════════════════════════════════════════

export interface SegmentOption {
  value: string
  label: string
}

export interface SegmentPickerProps {
  options: SegmentOption[]
  value: string
  onChange: (value: string) => void
  ariaLabel?: string
}

/** 選択中は 色＋太字＋「✓」の3点で示す（色だけに頼らない）。 */
export function SegmentPicker({ options, value, onChange, ariaLabel }: SegmentPickerProps) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex flex-wrap gap-gap">
      {options.map((o) => {
        const selected = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(o.value)}
            className={
              selected
                ? 'min-h-tap flex-1 rounded border border-primary bg-primary px-3 text-base font-bold text-primary-ink'
                : 'min-h-tap flex-1 rounded border border-border bg-surface px-3 text-base text-ink'
            }
          >
            <span aria-hidden="true" className={selected ? '' : 'invisible'}>
              ✓
            </span>
            <span>{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// ピッカーモーダル（職員・利用者）
// ══════════════════════════════════════════════════════════════

/** 絞込用キー: カタカナ→ひらがな・英字は小文字・空白を除去して部分一致させる */
function kanaKey(s: string): string {
  return s
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '')
    .toLowerCase()
}

interface FilterFieldProps {
  id: string
  value: string
  onChange: (v: string) => void
}

function FilterField({ id, value, onChange }: FilterFieldProps) {
  return (
    <div className="border-b border-border p-3">
      <label htmlFor={id} className="block text-sm text-ink2">
        絞り込み
      </label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        placeholder="氏名の一部を入力"
        className="mt-1 min-h-tap w-full rounded border border-border bg-surface px-3 text-base text-ink"
      />
    </div>
  )
}

export interface StaffPickerModalProps {
  open: boolean
  staff: Staff[]
  onPick: (id: number) => void
  /** 省略時は閉じられない（起動時の必須選択に使う） */
  onClose?: () => void
  title?: string
  /**
   * 選んである職員を外す操作（例: 申し送りの記入者を空欄にする）。渡した時だけ一覧の先頭にボタンを出す
   * （出勤者など、外す操作の無い用途では渡さない）
   */
  onClear?: () => void
  /** 外す操作のボタンの文言（onClear を渡す時。既定「選んだ職員を外す」） */
  clearLabel?: string
  /**
   * 先に出す職員（例: 申し送りの記入者を選ぶ時の、その日の出勤者・2026-11-07 代表者の決定）。1人以上いる時だけ、
   * 開いた時はこの職員だけを並べ、下の「ほかの職員から選ぶ」で staff の全員を出す。氏名で絞る時は全員から探す。
   * 省略・null・0人の時は今までどおり staff の全員を出す
   */
  primary?: Staff[] | null
  /** 先に出す職員の見出し（既定「この日の出勤者」） */
  primaryTitle?: string
  /**
   * 一覧に無い名前を書いて決める（例: 申し送りの記入者に応援・実習生の名前を書く・2026-11-07 本人指示）。
   * 渡した時だけ窓の下に「一覧に無い名前を書く」の欄を出す。渡す名前は前後の空白を除いた1〜20字
   */
  onFreeName?: (name: string) => void
}

export function StaffPickerModal({
  open,
  staff,
  onPick,
  onClose,
  title = '記録する職員を選ぶ',
  onClear,
  clearLabel = '選んだ職員を外す',
  primary = null,
  primaryTitle = 'この日の出勤者',
  onFreeName,
}: StaffPickerModalProps) {
  const [q, setQ] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [free, setFree] = useState('')
  const fieldId = useId()
  const primaryHeadId = useId()
  const freeId = useId()
  const freeName = normalizeReporterName(free)

  // 閉じ直したとき絞込語・「ほかの職員」を開いた印が残らないようにする（前回の操作を持ち越さない）
  useEffect(() => {
    if (!open) {
      setQ('')
      setShowAll(false)
      setFree('')
    }
  }, [open])
  /** 先に出す職員だけを並べている間（絞込語が空・ほかの職員を開いていない・先に出す職員が1人以上） */
  const primaryOnly = !showAll && kanaKey(q) === '' && Array.isArray(primary) && primary.length > 0

  const list = useMemo(() => {
    const key = kanaKey(q)
    if (!key) return staff
    return staff.filter((s) => kanaKey(s.name).includes(key))
  }, [staff, q])

  return (
    <ModalShell open={open} label={title} onClose={onClose}>
      <div className="flex items-center justify-between gap-gap border-b border-border p-3">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        {onClose ? (
          <button
            type="button"
            aria-label="閉じる"
            onClick={onClose}
            className="min-h-tap min-w-tap shrink-0 rounded text-base text-ink2"
          >
            <span aria-hidden="true">✕</span>
          </button>
        ) : null}
      </div>
      <FilterField id={fieldId} value={q} onChange={setQ} />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {onClear ? (
          <button
            type="button"
            onClick={onClear}
            className="mb-2 min-h-tap w-full rounded border border-border-strong bg-surface px-3 text-left text-base text-ink"
          >
            <span aria-hidden="true">✕ </span>
            {clearLabel}
          </button>
        ) : null}
        {primaryOnly ? (
          <>
            <p id={primaryHeadId} className="mb-2 text-sm font-bold text-ink2">
              {primaryTitle}
            </p>
            <ul className="space-y-2" aria-labelledby={primaryHeadId}>
              {(primary ?? []).map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => onPick(s.id)}
                    className="min-h-tap w-full rounded border border-border-strong bg-surface px-3 py-2 text-left text-base font-bold text-ink"
                  >
                    {s.name}
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="mt-3 min-h-tap w-full rounded border border-primary bg-surface px-3 text-left text-base font-bold text-primary"
            >
              ほかの職員から選ぶ
            </button>
          </>
        ) : staff.length === 0 ? (
          <EmptyBlock message="職員の一覧がまだありません。設定タブでマスタ同期を実行してください。" />
        ) : list.length === 0 ? (
          <EmptyBlock message="該当する職員がいません。入力した文字を減らしてお試しください。" />
        ) : (
          <ul className="space-y-2">
            {list.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onPick(s.id)}
                  className="min-h-tap w-full rounded border border-border bg-surface px-3 py-2 text-left text-base text-ink"
                >
                  {s.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {onFreeName ? (
          // 一覧に無い名前を書く（応援・実習生など・2026-11-07 本人指示）。窓を閉じると書いた文字は消える（端末に残さない）
          <form
            className="mt-4 border-t border-border pt-3"
            onSubmit={(ev) => {
              ev.preventDefault()
              if (freeName === null) return
              // 一覧の職員と同じ名前を書いた時は、その職員を選ぶ（同じ人が名前だけで別人として残らないように）
              const key = kanaKey(freeName)
              const same = staff.filter((s) => kanaKey(s.name) === key)
              if (same.length === 1) onPick(same[0].id)
              else onFreeName(freeName)
            }}
          >
            <label htmlFor={freeId} className="block text-sm font-bold text-ink2">
              一覧に無い名前を書く
            </label>
            <div className="mt-1 flex gap-gap">
              <input
                id={freeId}
                type="text"
                value={free}
                maxLength={REPORTER_NAME_MAX + 10}
                autoComplete="off"
                onChange={(e) => setFree(e.target.value)}
                // 日本語入力の確定の Enter では決めない（確定のたびに窓が閉じないように）
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault()
                }}
                className="min-h-tap min-w-0 flex-1 rounded border border-border-strong bg-surface px-3 text-base text-ink"
              />
              <button
                type="submit"
                disabled={freeName === null}
                className="min-h-tap shrink-0 rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3"
              >
                この名前にする
              </button>
            </div>
            {free.trim() !== '' && freeName === null ? (
              <p className="mt-1 text-sm text-ink2">名前は{REPORTER_NAME_MAX}字までで書いてください。</p>
            ) : null}
          </form>
        ) : null}
      </div>
    </ModalShell>
  )
}

export interface ResidentPickerModalProps {
  open: boolean
  residents: Resident[]
  /** allowAll で「スタッフへ（全体）」を選んだ場合は null が返る */
  onPick: (id: number | null) => void
  onClose: () => void
  allowAll?: boolean
  /**
   * 申し送りの対象を選ぶ時だけ true。
   * 「申し送りでの表示名」を大きく出し、マスタの氏名を小さく下に添える
   * （選ぶ瞬間に本名で確かめられるようにする＝取り違え防止。2026-09-01 指示）。
   * false の画面（バイタル・食事・外出外泊）は今までどおりマスタの氏名だけを出す。
   */
  useNoteAlias?: boolean
}

export function ResidentPickerModal({
  open,
  residents,
  onPick,
  onClose,
  allowAll = false,
  useNoteAlias = false,
}: ResidentPickerModalProps) {
  const [q, setQ] = useState('')
  const fieldId = useId()
  const title = '対象を選ぶ'

  useEffect(() => {
    if (!open) setQ('')
  }, [open])

  const list = useMemo(() => {
    const key = kanaKey(q)
    if (!key) return residents
    // 絞り込みは表示名でもマスタの氏名でも当たるようにする。
    // 表示名しか知らない人・本名しか知らない人のどちらでも探せるようにするため
    return residents.filter((r) =>
      [r.name, noteDisplayName(r), r.kana ?? '', r.room ?? ''].some((f) => kanaKey(f).includes(key)),
    )
  }, [residents, q])

  return (
    <ModalShell open={open} label={title} onClose={onClose}>
      <div className="flex items-center justify-between gap-gap border-b border-border p-3">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        <button
          type="button"
          aria-label="閉じる"
          onClick={onClose}
          className="min-h-tap min-w-tap shrink-0 rounded text-base text-ink2"
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
      <FilterField id={fieldId} value={q} onChange={setQ} />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {allowAll ? (
          <button
            type="button"
            onClick={() => onPick(null)}
            className="mb-2 min-h-tap w-full rounded border border-info bg-info-bg px-3 text-left text-base text-info"
          >
            <span aria-hidden="true">ⓘ </span>
            スタッフへ（全体）
          </button>
        ) : null}
        {residents.length === 0 ? (
          <EmptyBlock message="利用者の一覧がまだありません。設定タブでマスタ同期を実行してください。" />
        ) : list.length === 0 ? (
          <EmptyBlock message="該当する利用者がいません。入力した文字を減らしてお試しください。" />
        ) : (
          <ul className="space-y-2">
            {list.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onPick(r.id)}
                  className="flex min-h-tap w-full items-center gap-gap rounded border border-border bg-surface px-3 py-2 text-left text-base text-ink"
                >
                  {/* 200%文字でも欠けないよう固定幅ではなく最小幅で揃える */}
                  <span className="tabular min-w-12 shrink-0 text-sm text-ink3">
                    {r.room ?? '—'}
                  </span>
                  {/* 申し送りでは表示名を主に、マスタの氏名を小さく下に添える。
                      表示名を設定していない方は今までどおり氏名1行だけ */}
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold">
                      {useNoteAlias ? noteDisplayName(r) : r.name}
                    </span>
                    {useNoteAlias && hasNoteAlias(r) ? (
                      <span className="block text-sm font-normal text-ink2">{r.name}</span>
                    ) : null}
                  </span>
                  {r.needs_review ? (
                    <span className="shrink-0 text-sm text-warn">
                      <span aria-hidden="true">▲</span>
                      <span className="sr-only">要確認</span>
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ModalShell>
  )
}
