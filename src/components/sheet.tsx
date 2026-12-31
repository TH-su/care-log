// スプシ模倣UIの共通部品（docs/design/sheet-contracts.md §4 の実装）。
//
// 規律（contracts.md §共通規律／sheet-contracts.md §8）:
// - Tailwind は角括弧の arbitrary value を書かない。色はトークン由来クラス、
//   シートの寸法は src/styles/sheet.css の CSS 変数（--sheet-font / --sheet-row-h / --w-* 等）を
//   inline style から var() 参照で使う（px の直書きをしない）
// - 色だけで意味を伝えない（しきい値は LEVEL_MARK の記号、行の色は名前を必ず併記）
// - 実名・記録本文をコード・コメント・placeholder に書かない（表示は実行時の props のみ）
// - console 出力を持たない
// - 編集可否は onCommit の有無で決まる。入力封鎖中（native_input_enabled=false）は
//   呼び出し側が onCommit を渡さない＝読み取り専用になる（理由文は各ページが出す）
// - 空の確定（値を消す操作）はそのまま onCommit('') として渡す。取り消し手段（Undo）は
//   呼び出し側が用意する（contracts.md「破壊的操作は確認 or Undo」）

import {
  Children,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
// DOM の KeyboardEvent（document のリスナー）と混ざらないよう React 側は別名で受ける
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react'
import { LEVEL_MARK, NOTE_COLOR_LABEL, ZOOM_STEPS } from '../lib/types'
import type { Level, NoteColor } from '../lib/types'
import { COLOR_SWATCHES, colorHexLabel, INK_ON_LIGHT, normalizeColorHex } from '../lib/noteColor'
import { applyZoom, DEFAULT_ZOOM, getZoom, readZoom, setZoom, snapZoom, subscribeZoom, ZOOM_MAX, ZOOM_MIN } from '../lib/zoom'
import type { BusyText } from '../lib/presence'
import { BUSY_RING, BusyMark } from './presence'
import { applyRich, richKeyKind, RichText, RichTools } from './RichText'
import { plainText } from '../lib/richText'

// ══════════════════════════════════════════════════════════════
// 表示倍率（LS.zoom ↔ documentElement の --sheet-zoom）。読み書き・丸め・購読は lib/zoom.ts
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// 一覧の表示条件（日数・フロア）の保存 — 画面ごとに別の値を持つ
// ══════════════════════════════════════════════════════════════

/**
 * 表示条件を持つ一覧（契約 §6 バイタル＝4日/1階・§7 食事＝11日/全と既定が違う）。
 * daily は日報の表示単位（10日 / 20日・2026-08-28 の追加指示・2026-12-09 に1日を20日へ変えた）。
 * 保存するのは**表示単位（UI状態）だけ**で、見ていた日付は保存しない
 * （日付は業務データに紐づく＝取り違えの危険があるため。dev-principles 原則11）。
 */
export type SheetScope = 'vitals' | 'meals' | 'daily'

const SCOPE_TAG: Record<SheetScope, string> = { vitals: 'v', meals: 'm', daily: 'd' }
/** 値に使えるのは日数（数字）とフロア（数字 / all / other）だけ。区切り文字は入らない */
const PREF_VALUE_RE = /^[0-9a-z]+$/

/**
 * 保存済みの値を画面別に取り出す。書式は 'v:<バイタル>|m:<食事>'。
 * 旧形式（素の値だけ）・壊れた値は「未保存」として扱う＝どちらの画面の値か分からないものを
 * 片方へ適用しない（既知値のホワイトリスト照合は呼び出し側が値そのものに対して行う）。
 */
function parsePrefs(raw: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (raw === null) return out
  for (const part of raw.split('|')) {
    const i = part.indexOf(':')
    if (i <= 0) continue
    const value = part.slice(i + 1)
    if (PREF_VALUE_RE.test(value)) out[part.slice(0, i)] = value
  }
  return out
}

/**
 * 一覧の表示条件（LS.sheetDays / LS.sheetFloor）を画面別に読む。
 * types.ts は変更禁止でキーを増やせないため、1つのキーの中に画面別の値を並べて持つ。
 * 未保存・壊れた値は null（＝呼び出し側の既定へ倒す）。
 */
export function readSheetPref(key: string, scope: SheetScope): string | null {
  try {
    if (typeof window === 'undefined') return null
    return parsePrefs(window.localStorage.getItem(key))[SCOPE_TAG[scope]] ?? null
  } catch {
    return null // 参照できない環境（プライベートモード等）でも表示は続ける
  }
}

/** 同じキーに入っている「もう一方の画面の値」は書き換えない */
export function writeSheetPref(key: string, scope: SheetScope, value: string): void {
  if (!PREF_VALUE_RE.test(value)) return
  try {
    if (typeof window === 'undefined') return
    const cur = parsePrefs(window.localStorage.getItem(key))
    cur[SCOPE_TAG[scope]] = value
    const next = Object.values(SCOPE_TAG)
      .filter((tag) => cur[tag] !== undefined)
      .map((tag) => `${tag}:${cur[tag]}`)
      .join('|')
    window.localStorage.setItem(key, next)
  } catch {
    // 保存できなくても当セッションの表示は成立させる（安全側フォールバック）
  }
}

// ══════════════════════════════════════════════════════════════
// SheetFrame
// ══════════════════════════════════════════════════════════════

export interface SheetFrameProps {
  children: ReactNode
  className?: string
}

/** 表の枠の高さを同期で測り直す合図（上部の操作を印刷用に開いた形へ描き直した直後に CollapsibleBar が出す） */
export const SHEET_REMEASURE_EVENT = 'cl-sheet-remeasure'

/** 高さ上限を使う枠の目印（sheet.css の .sheet-frame-fit）。この枠だけ実測して変数を書き戻す */
const FIT_CLASS = 'sheet-frame-fit'

/**
 * 枠より下に積まれている高さ（px）。
 * 「枠の後ろに続く兄弟の高さ」＋「祖先の下余白・下罫線」を body まで足し上げる。
 * **枠自身の高さに依存しない値**なので、上限を当てた後に測り直しても同じ値になる
 * （document の scrollHeight から引く出し方は、内容が短い時に上限が縮み続けるので使わない）。
 * fixed / absolute の要素（下部タブなど）は流れの高さを取らないので数えない
 * ＝下部タブぶんの逃げは、その上の要素が持つ下余白として数えられる。
 */
function spaceBelow(el: HTMLElement): number {
  /** 数値にならない値（auto 等）は 0 として扱う */
  const num = (v: string): number => Number.parseFloat(v) || 0
  let total = 0
  let node: HTMLElement = el
  while (node.parentElement !== null) {
    const ncs = window.getComputedStyle(node)
    total += num(ncs.marginBottom)
    for (let s = node.nextElementSibling; s !== null; s = s.nextElementSibling) {
      if (!(s instanceof HTMLElement)) continue
      const cs = window.getComputedStyle(s)
      if (cs.display === 'none' || cs.position === 'fixed' || cs.position === 'absolute') continue
      // 余白の相殺は数えきれないので外寸で概算する（多めに見る＝枠がはみ出す側へ倒さない）
      total += s.getBoundingClientRect().height + num(cs.marginTop) + num(cs.marginBottom)
    }
    const parent = node.parentElement
    const pcs = window.getComputedStyle(parent)
    total += num(pcs.paddingBottom) + num(pcs.borderBottomWidth)
    if (parent === document.body) break
    node = parent
  }
  return total
}

/**
 * 倍率つきのシート枠。子はテーブル。横スクロールはこのコンポーネントが持つ。
 * - 居室・氏名の左固定（position: sticky）はこの枠が横スクロールの器になることで効く
 * - 見出し行の上固定を効かせたい場合は、呼び出し側が className に `sheet-frame-fit` を渡す。
 *   与えない場合は縦はページ側がスクロールする
 * - 文字サイズは --sheet-font（sheet.css が --sheet-zoom を掛けて算出）を1か所で当て、
 *   セルは継承する＝倍率切替が表全体に一度に効く
 */
export function SheetFrame({ children, className = '' }: SheetFrameProps) {
  const ref = useRef<HTMLDivElement>(null)
  const fit = className.split(/\s+/).includes(FIT_CLASS)

  // ZoomBar を置かない画面でも保存済み倍率で表示されるようにする（冪等）
  useEffect(() => {
    applyZoom(readZoom())
  }, [])

  // 2本指のピンチ・トラックパッドのピンチで倍率を変える（2026-09-29）
  usePinchZoom(ref)

  /**
   * 高さ上限（sheet.css の .sheet-frame-fit）に使う実測値を書き戻す。
   * 上に積まれる UI の高さは画面ごと・文字サイズごと・折り返しごとに違うため、
   * 定数（旧 --sheet-chrome: 12rem）では食事一覧のように操作バーが高い画面で
   * 枠が画面外へはみ出し、上固定の見出しごと流れてしまう。
   * 描画前に確定させたいので useLayoutEffect で測る。
   */
  useLayoutEffect(() => {
    const el = ref.current
    if (!fit || el === null) return
    let raf = 0

    const write = (name: string, px: number) => {
      const next = `${Math.round(Math.max(0, px))}px`
      // 同じ値なら書かない（再レイアウト → 再観測の往復を止める）
      if (el.style.getPropertyValue(name) !== next) el.style.setProperty(name, next)
    }
    const measure = () => {
      raf = 0
      // ページ最上部を基準にした枠の上端（今のスクロール量に左右されない）
      write('--sheet-frame-top', el.getBoundingClientRect().top + window.scrollY)
      write('--sheet-frame-below', spaceBelow(el))
    }
    const schedule = () => {
      if (raf === 0) raf = window.requestAnimationFrame(measure)
    }

    measure()
    // 上下に積まれる UI は、文字サイズ・折り返し・案内帯の出入りで高さが変わる。
    // ResizeObserver が無い環境でも表示は成立させる（初回の実測＋画面回転・リサイズだけで追う）
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    ro?.observe(document.body)
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', schedule)
    // 印刷の直前は同期で測り直す（上部の操作を畳んでいた画面でも、開いた形で測った高さで紙に出す＝どの開閉状態で
    // 印刷しても同じ紙にする・2026-09-30）。上部の操作が開いた形に描き直した合図（SHEET_REMEASURE_EVENT）でも測る。
    // 印刷の後は次の描画で測り直す（畳んだ形へ戻った高さ）
    const measureNow = () => {
      if (raf !== 0) window.cancelAnimationFrame(raf)
      measure()
    }
    window.addEventListener('beforeprint', measureNow)
    window.addEventListener(SHEET_REMEASURE_EVENT, measureNow)
    window.addEventListener('afterprint', schedule)
    return () => {
      if (raf !== 0) window.cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', schedule)
      window.removeEventListener('beforeprint', measureNow)
      window.removeEventListener(SHEET_REMEASURE_EVENT, measureNow)
      window.removeEventListener('afterprint', schedule)
      // 変数を残さない（次に開く画面の暫定値を汚さない）
      el.style.removeProperty('--sheet-frame-top')
      el.style.removeProperty('--sheet-frame-below')
    }
  }, [fit])

  return (
    <div
      ref={ref}
      role="region"
      aria-label="シート表（横にスクロールできます）"
      tabIndex={0}
      className={`w-full overflow-auto overscroll-x-contain ${className}`}
      // 枠の中では指でのページ全体の拡大を起こさない（2本指は枠の倍率の変更に使う）。枠の外のページ拡大
      // （見えにくい人の拡大）は奪わない＝この枠の中だけ
      style={{ fontSize: 'var(--sheet-font)', touchAction: 'pan-x pan-y' }}
    >
      {children}
    </div>
  )
}

/** トラックパッドのピンチ（ctrl+wheel）が止まってから倍率を確定するまでの待ち（ms） */
const WHEEL_COMMIT_MS = 150

/** Safari の GestureEvent（型定義に無いので必要な分だけ） */
type SafariGestureEvent = Event & { scale: number; clientX: number; clientY: number }

/**
 * 枠の中のピンチで表示倍率を変える（日報・バイタル一覧・食事一覧の共通の枠・2026-09-29）。
 * 性能の約束（2026-09-29 の軽量化で外した「常時の touchmove」を戻さない）:
 * - touchstart は passive で受ける。指が2本になった時だけ touchmove を付け、指が離れたら外す
 * - ピンチの途中は枠の中身に CSS の transform: scale で見た目だけを出す（rAF で間引く・React は描き直さない）
 * - 指を離した時に1回だけ倍率を確定して transform を外す（--sheet-zoom を書くだけ＝打ちかけの入力はそのまま）
 * - 2本指の真ん中にあった内容が、確定の後も同じ位置に来るよう枠のスクロール位置を合わせる
 * - Mac のトラックパッドは Chrome が ctrl+wheel、Safari が gesture 系で来る。どちらも枠でだけ受けてページの拡大を止める。
 *   wheel の受け手は ctrl でない時（普通のスクロール）はすぐ返す。確定は止まってから WHEEL_COMMIT_MS 後
 */
function usePinchZoom(ref: RefObject<HTMLDivElement>): void {
  useEffect(() => {
    const el = ref.current
    if (el === null) return
    /** 指で触れる端末（iPhone）。Safari はタッチのピンチでも gesture 系を出すので、そちらは止めるだけにする */
    const hasTouch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0
    let session: { z0: number; scale: number; cx: number; cy: number; ox: number; oy: number; content: HTMLElement } | null = null
    let raf = 0
    let wheelTimer: ReturnType<typeof setTimeout> | null = null
    let dist0 = 0

    const begin = (cx: number, cy: number): void => {
      const content = el.firstElementChild
      if (!(content instanceof HTMLElement)) return
      const r = content.getBoundingClientRect()
      const ox = cx - r.left
      const oy = cy - r.top
      content.style.transformOrigin = `${ox}px ${oy}px`
      content.style.willChange = 'transform'
      session = { z0: getZoom(), scale: 1, cx, cy, ox, oy, content }
    }
    const preview = (scale: number): void => {
      if (session === null) return
      // 見た目も範囲の外へは出さない（確定した時に戻って見えないように）
      session.scale = Math.min(ZOOM_MAX / session.z0, Math.max(ZOOM_MIN / session.z0, scale))
      if (raf !== 0) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        if (session !== null) session.content.style.transform = `scale(${session.scale})`
      })
    }
    const commit = (): void => {
      const s = session
      session = null
      if (raf !== 0) window.cancelAnimationFrame(raf)
      raf = 0
      if (s === null) return
      s.content.style.removeProperty('transform')
      s.content.style.removeProperty('transform-origin')
      s.content.style.removeProperty('will-change')
      const target = setZoom(snapZoom(s.z0 * s.scale))
      if (target === s.z0) return
      // 真ん中にあった内容（倍率を掛ける前の位置 × 倍率の比）を、指の真ん中の位置へ戻す
      const ratio = target / s.z0
      const r = s.content.getBoundingClientRect()
      const dx = r.left + s.ox * ratio - s.cx
      const dy = r.top + s.oy * ratio - s.cy
      el.scrollLeft += dx
      if (el.scrollHeight > el.clientHeight + 1) el.scrollTop += dy
      else window.scrollBy(0, dy)
    }

    // ── タッチ（iPhone） ──
    const distance = (t: TouchList): number => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const onTouchMove = (e: TouchEvent): void => {
      if (e.touches.length < 2 || session === null) return
      e.preventDefault() // ピンチの間は枠を動かさない（2本指の平行移動でスクロールさせない）
      preview(distance(e.touches) / dist0)
    }
    const detach = (): void => {
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
    }
    function onTouchEnd(e: TouchEvent): void {
      if (e.touches.length >= 2) return
      detach()
      commit()
    }
    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length !== 2 || session !== null) return
      dist0 = distance(e.touches) || 1
      begin((e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2)
      if (session === null) return
      // 指が2本の間だけ受ける（常時の touchmove は付けない）
      el.addEventListener('touchmove', onTouchMove, { passive: false })
      el.addEventListener('touchend', onTouchEnd)
      el.addEventListener('touchcancel', onTouchEnd)
    }

    // ── トラックパッド（Chrome・Edge は ctrl+wheel） ──
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return // 普通のスクロールには何もしない
      e.preventDefault() // ページ全体の拡大にしない
      if (session === null) begin(e.clientX, e.clientY)
      if (session === null) return
      preview(session.scale * Math.exp(-e.deltaY / 100))
      if (wheelTimer !== null) clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => {
        wheelTimer = null
        commit()
      }, WHEEL_COMMIT_MS)
    }

    // ── Safari の gesture 系（Mac のトラックパッド。iPhone ではページの拡大を止めるだけ） ──
    const onGestureStart = (e: Event): void => {
      e.preventDefault()
      if (hasTouch || session !== null) return
      const g = e as SafariGestureEvent
      begin(g.clientX, g.clientY)
    }
    const onGestureChange = (e: Event): void => {
      e.preventDefault()
      if (hasTouch || session === null) return
      preview((e as SafariGestureEvent).scale)
    }
    const onGestureEnd = (e: Event): void => {
      e.preventDefault()
      if (hasTouch) return
      commit()
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('gesturestart', onGestureStart)
    el.addEventListener('gesturechange', onGestureChange)
    el.addEventListener('gestureend', onGestureEnd)
    return () => {
      detach()
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('gesturestart', onGestureStart)
      el.removeEventListener('gesturechange', onGestureChange)
      el.removeEventListener('gestureend', onGestureEnd)
      if (wheelTimer !== null) clearTimeout(wheelTimer)
      if (raf !== 0) window.cancelAnimationFrame(raf)
      if (session !== null) {
        session.content.style.removeProperty('transform')
        session.content.style.removeProperty('transform-origin')
        session.content.style.removeProperty('will-change')
      }
    }
  }, [ref])
}

// ══════════════════════════════════════════════════════════════
// ZoomBar
// ══════════════════════════════════════════════════════════════

/**
 * 表示倍率の切替（100/125/150/200%）。枠の中のピンチでも 75〜200%（5% 刻み）に変えられる（2026-09-29）。
 * 選択中は 枠色＋太字＋「✓」の3点で示す（色だけに頼らない・SegmentPicker と同じ作法）。
 * 今の倍率がボタンの値でない時（ピンチで 135% にした等）は、どのボタンも選択中にせず、並びの後ろに今の倍率を
 * 「✓135%」の形で出す（読み上げは「現在の表示倍率 135%」）。ピンチで変わった値にも追従する（lib/zoom.ts の store）
 * ヘッダの1要素として並ぶため、幅を伸ばさない（flex-1 にしない）。
 */
/**
 * compact=true で「倍率」の文字を省く（2026-08-29）。
 * 一覧の操作バーを1行に収めるため。ボタン自体が「100%」と書いてあるので意味は伝わり、
 * 読み上げには role=group の aria-label「表示倍率」が残る。
 */
export function ZoomBar({ compact = false }: { compact?: boolean } = {}) {
  const zoom = useSyncExternalStore(subscribeZoom, getZoom, () => DEFAULT_ZOOM)

  useEffect(() => {
    applyZoom(zoom)
  }, [zoom])

  const pick = useCallback((z: number) => {
    setZoom(z)
  }, [])

  const preset = (ZOOM_STEPS as readonly number[]).includes(zoom)

  return (
    <div role="group" aria-label="表示倍率" className="flex items-center gap-gap">
      {compact ? null : (
        <span aria-hidden="true" className="text-sm text-ink2">
          倍率
        </span>
      )}
      {ZOOM_STEPS.map((z) => {
        const selected = z === zoom
        // 200% は行の高さが 44px になり、詰まった行でも指で押し分けられる（介護現場要件）。
        // 読み上げと押した時の意味が分かるよう、倍率だけでなく用途もラベルに入れる
        const label = z === 200 ? `${z}%（手袋でも押しやすい大きさ）` : `${z}%`
        return (
          <button
            key={z}
            type="button"
            aria-pressed={selected}
            aria-label={`表示倍率 ${label}`}
            title={z === 200 ? '行が高くなり、手袋でも押し分けやすくなります' : undefined}
            onClick={() => pick(z)}
            className={
              selected
                ? 'tabular min-h-tap min-w-tap rounded border border-primary bg-primary px-2 text-sm font-bold text-primary-ink'
                : 'tabular min-h-tap min-w-tap rounded border border-border bg-surface px-2 text-sm text-ink'
            }
          >
            <span aria-hidden="true" className={selected ? '' : 'invisible'}>
              ✓
            </span>
            {z}%
          </button>
        )
      })}
      {/* ピンチで変えたボタン以外の倍率（ボタンの値でない時だけ）。押す物ではないので枠線だけで示し、✓と太字を付ける */}
      <span role="status" aria-live="polite" className="contents">
        {preset ? null : (
          <span className="tabular inline-flex min-h-tap items-center rounded border-2 border-primary px-2 text-sm font-bold text-ink">
            <span className="sr-only">{`現在の表示倍率 ${zoom}%（ピンチで変えた倍率）`}</span>
            <span aria-hidden="true">✓{zoom}%</span>
          </span>
        )}
      </span>
    </div>
  )
}

/**
 * 表示倍率を1つの選択欄で選ぶ形（日報の表題行だけ・2026-10-31 本人裁定「文字 100% ▾」）。
 * 値・保存・ピンチの扱いは ZoomBar と同じ store（lib/zoom.ts）。バイタル一覧・食事一覧は ZoomBar の4ボタンのまま。
 * 選べる値は ZOOM_STEPS。ピンチでボタン以外の倍率（135% 等）になっている時は、その値も選択肢に足して選択中にする
 * （表示が今の倍率と食い違わないように）。高さ・幅は 44px 以上（OS の選択の一覧で選ぶ＝指で押し分けやすい）。
 * 選択肢の文字は「文字 125%」だけにそろえる（選択欄の幅はいちばん長い選択肢で決まるため、注記を足すと表題行が詰まる）
 */
export function ZoomSelect() {
  const zoom = useSyncExternalStore(subscribeZoom, getZoom, () => DEFAULT_ZOOM)

  useEffect(() => {
    applyZoom(zoom)
  }, [zoom])

  const steps: number[] = [...ZOOM_STEPS]
  if (!steps.includes(zoom)) steps.push(zoom)
  steps.sort((a, b) => a - b)

  return (
    <select
      value={zoom}
      onChange={(e) => setZoom(Number(e.target.value))}
      aria-label="文字の大きさ（表示倍率）"
      className="tabular min-h-tap min-w-tap shrink-0 rounded-md border border-border-strong bg-surface px-2 text-base text-ink"
    >
      {steps.map((z) => (
        <option key={z} value={z}>
          {`文字 ${z}%`}
        </option>
      ))}
    </select>
  )
}

// ══════════════════════════════════════════════════════════════
// SheetCell
// ══════════════════════════════════════════════════════════════

export type SheetAlign = 'left' | 'center' | 'right'

/**
 * セルの調子。
 * - plain: 既定（面の色＝--c-surface を自分で持つ）
 * - row: 背景を持たない。**行の色（NoteColor）を敷いた行の中で使う**
 *   （plain のままだと不透明な bg-surface が行の色を塗り潰し、幅の広い本文セルだけ
 *    白く抜ける。sheet-contracts.md §5 の行の色の再現が成立しないため）
 * - head: 見出し帯（薄灰＋太字）
 * - morning / noon / evening: スプシの朝＝赤系・昼＝緑系・夕＝黒（色は補助。区別は列見出しが持つ）
 * - muted: 補助・参考値
 * - low: 低摂取（淡い背景＋「▲」を自動併記）
 */
export type SheetTone = 'plain' | 'row' | 'head' | 'morning' | 'noon' | 'evening' | 'muted' | 'low'

const TONE_CLASS: Record<SheetTone, string> = {
  plain: 'bg-surface text-ink',
  row: 'text-ink',
  head: 'bg-surface2 text-ink2 font-bold',
  morning: 'bg-surface text-danger',
  noon: 'bg-surface text-ok',
  evening: 'bg-surface text-ink',
  muted: 'bg-surface text-ink3',
  low: 'bg-warn-bg text-warn font-bold',
}

// しきい値の見た目（ui.tsx の LevelCell と同じ体系。ui.tsx は変更禁止のため文字列だけ揃える）
const LEVEL_CLASS: Record<Exclude<Level, null>, string> = {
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

const ALIGN_CLASS: Record<SheetAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

/**
 * 縦の当たり判定の拡張は sheet.css の .sheet-hit に一本化する（拡張量＝--sheet-hit-pad）。
 * 拡張は **下方向だけ**（行高 22px ＋ 拡張 22px ＝ 44px）。上へ広げると、
 * ツリー順で前に来る行のヒットを奪って「見えている行を押すと1つ上の行が反応する」ため
 * （sheet.css 冒頭の裁定3）。下方向だけなら、後に来る位置指定要素が必ず上に描かれる＝
 * 次の行のセルが自分の箱で拡張を上書きするので、押した行がそのまま反応する。
 * そのため **実効 44px になるのは下に操作対象が無い場所**（表・ブロックの最終行など）で、
 * 行が縦に詰まっている部分は行高のまま（22px ピッチの全行に 44px を配ると必ず隣から奪う）。
 * 詰まっている部分の操作しやすさは ZoomBar（125/150%）と aria-label で担保する
 * （sheet-contracts §4「行が詰まっていて広げられない場合」の分岐）。
 */
const CELL_HIT = 'sheet-hit'

/** セルの窓（pad）へ渡す、編集中の値と操作 */
export interface SheetPadApi {
  /** 打ちかけの文字 */
  draft: string
  /** 編集を始めた時の文字 */
  base: string
  setDraft: (text: string) => void
  /** この文字で確定して編集を終える（変わっていなければ何も送らない）。refocus＝セルへフォーカスを戻す */
  finish: (text: string, refocus: boolean) => void
}

export interface SheetCellProps {
  /** 表示する文字列。null / '' は未入力 */
  value: string | null
  /**
   * 渡すと編集可能になる（省略＝読み取り専用。入力封鎖中は渡さない）。
   * 第2引数の base は「編集を始めた時にセルに出ていた文字」（欄ごとの基準＝構造規約 R-E）。
   * 編集中に背景の読み込みでセルの値が変わっても、比べる相手は編集を始めた時の値のまま。
   */
  onCommit?: (value: string, meta: { base: string }) => void
  align?: SheetAlign
  /** 列幅。sheet.css の変数を渡す（例: 'var(--w-room)'） */
  width?: string
  /** しきい値。渡すと LEVEL_MARK の記号と色を自動で併記する */
  level?: Level
  /**
   * しきい値の印の後ろに足す小さな印（A1 の平熱との差「平」など・画面だけ＝印刷では出さない）。
   * 読み上げは呼び出し側が ariaLabel に全文を入れる（ここは aria-hidden）
   */
  extraMark?: string | null
  tone?: SheetTone
  /** 未入力時に薄く出す見本文字（実名・記録本文を書かない） */
  placeholder?: string
  /** 複数行。長文は行が伸びる（clamp しない） */
  multiline?: boolean
  /** 読み上げ用の名前（列名＋対象など。title 属性は使わない） */
  ariaLabel: string
  /** 置き場所。既定は表のセル。表以外（ブロック内の行）では 'div' を渡す */
  as?: 'td' | 'div'
  /**
   * 日付グループの最後の列に true を渡す。右罫線を濃い色（--c-border-strong）にして
   * 日の切れ目を1本の線で示す（sheet.css の .sheet-group-end）。
   * 最初の列に左罫線を足す方式は、左隣のセルの右罫線と並んで 2px になるため使わない。
   */
  groupEnd?: boolean
  /**
   * 他の端末がこの欄を入力中（Presence・2026-09-23 追加）。渡すと枠（破線）と欄の角の「✎」を出し、
   * 入力要素の aria-describedby で「職員Bが入力中です」を読み上げる。表示だけで編集は妨げない
   */
  busy?: BusyText | null
  /**
   * 編集を始めた（画面が Presence へ「この欄に入った」を伝える）。戻り値の関数は編集を終えた時に呼ぶ
   * （入った時に配った欄そのものを取り消すため、終わりの側で欄を組み立て直さない）
   */
  onEditStart?: () => (() => void) | void
  /**
   * 確定しないまま編集が終わる時（セルが画面から外れる・編集できなくなる）に、打ちかけの文字を渡す（2026-09-29）。
   * 渡さない画面は従来どおり（打ちかけは確定しない）。値が編集を始めた時と同じなら呼ばない
   */
  onAbandon?: (value: string, meta: { base: string }) => void
  /**
   * 1行の入力欄で開くキーボードの種類（2026-11-17・本人指示）。数字の欄は 'numeric'、小数点が要る欄は 'decimal'。
   * 省略＝今までどおり（指定なし＝ふつうのキーボード）。multiline には効かない
   */
  inputMode?: 'numeric' | 'decimal' | 'none'
  /**
   * 編集中に入力欄のそばへ出す窓（2026-12-31 本人の指示・バイタルのテンキー）。1行の入力欄だけ。
   * 端末の画面キーボードと重なるので inputMode は 'none' にする（パソコンのキーボードは今までどおり打てる）
   */
  pad?: (api: SheetPadApi) => ReactNode
  /** 0 以外の新しい番号になったら編集を始める（窓の〔次へ〕で隣の欄を開く） */
  openSeq?: number
  /**
   * 本文の太字・斜体（**太字**・__斜体__・2026-12-08 本人指示）。渡すと、表示では印を太字・斜体に描き、
   * 編集中は〔太字〕〔斜体〕のボタンと ⌘/Ctrl+B・I で選んだ文字に印を付ける。multiline だけで効く
   */
  rich?: boolean
}

/**
 * スプシ風セル。
 * - セル自体がボタン（クリック / Enter・Space で編集開始）
 * - 編集中は input / textarea をその場に描画。Enter・Tab で確定、Esc で取消
 *   （multiline は Enter・return だけで改行し、確定はセルの外を押す・Tab・⌘/Ctrl+Enter。2026-12-08 本人指示。
 *    フォーカスが外れた時も確定＝入力を捨てない）
 * - 値が変わっていない時は onCommit を呼ばない（読み取り経路から書き込まない）
 */
export function SheetCell({
  value,
  onCommit,
  align = 'left',
  width,
  level = null,
  extraMark = null,
  tone = 'plain',
  placeholder,
  multiline = false,
  ariaLabel,
  as = 'td',
  groupEnd = false,
  busy = null,
  onEditStart,
  onAbandon,
  inputMode,
  pad,
  openSeq = 0,
  rich: richProp = false,
}: SheetCellProps) {
  const rich = richProp && multiline
  const text = value ?? ''
  const editable = typeof onCommit === 'function'
  const [editing, setEditing] = useState(false)
  const isEditing = editing && editable
  const [draft, setDraft] = useState('')
  const btnRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const areaRef = useRef<HTMLTextAreaElement | null>(null)
  const refocusRef = useRef(false)
  const skipBlurRef = useRef(false)
  /** 編集を始めた時にセルに出ていた文字（構造規約 R-E の基準） */
  const startRef = useRef('')
  /** 他の端末が入力中の時の読み上げ文の id（aria-describedby） */
  const busyId = useId()
  const editStartRef = useRef(onEditStart)
  editStartRef.current = onEditStart
  /** 打ちかけを渡す先と、いまの編集状態・打ちかけ（外れる時・編集できなくなる時に読む） */
  const abandonRef = useRef(onAbandon)
  abandonRef.current = onAbandon
  const editingRawRef = useRef(false)
  const draftRef = useRef('')

  /** textarea を内容の高さに合わせる（長文は行が伸びる） */
  const autoGrow = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [])
  /** 太字・斜体の印を付けた本文を入れる（高さも合わせ直す） */
  const setRichDraft = useCallback(
    (v: string) => {
      setDraft(v)
      window.requestAnimationFrame(autoGrow)
    },
    [autoGrow],
  )

  // 編集開始時にフォーカスし、カーソルは末尾へ置く（全選択にしない＝誤って全消しさせない）
  useLayoutEffect(() => {
    if (!isEditing) return
    const el = areaRef.current ?? inputRef.current
    if (!el) return
    el.focus()
    const n = el.value.length
    try {
      el.setSelectionRange(n, n)
    } catch {
      // 一部の入力型では選択範囲を扱えない。フォーカスだけで続行する
    }
    autoGrow()
  }, [isEditing, autoGrow])

  editingRawRef.current = editing
  draftRef.current = draft
  // 編集中に入力封鎖へ切り替わった（onCommit が外れた）場合は編集状態を残さない。
  // 打ちかけがあれば渡す（送信待ちに退避した行など、編集できなくなった行の打ちかけを捨てない）
  useEffect(() => {
    if (editable) return
    if (editingRawRef.current && !skipBlurRef.current && draftRef.current !== startRef.current) {
      abandonRef.current?.(draftRef.current, { base: startRef.current })
    }
    setEditing(false)
  }, [editable])

  // 編集中にセルが画面から外れる（行が置き換わる等）時も、打ちかけがあれば渡す
  useEffect(
    () => () => {
      if (editingRawRef.current && !skipBlurRef.current && draftRef.current !== startRef.current) {
        abandonRef.current?.(draftRef.current, { base: startRef.current })
      }
    },
    [],
  )

  // 編集の始まり・終わりを画面へ伝える（Presence）。編集中に消えた時も「終わった」を伝える
  useEffect(() => {
    if (!isEditing) return
    const end = editStartRef.current?.()
    return () => {
      if (typeof end === 'function') end()
    }
  }, [isEditing])

  // 確定・取消でセルへフォーカスを戻す（Tab で抜けた時は戻さない）
  useEffect(() => {
    if (isEditing) return
    if (!refocusRef.current) return
    refocusRef.current = false
    btnRef.current?.focus()
  }, [isEditing])

  const start = useCallback(() => {
    if (!editable) return
    skipBlurRef.current = false
    startRef.current = text
    setDraft(text)
    setEditing(true)
  }, [editable, text])

  // 窓の〔次へ〕で隣の欄から移ってきた時（番号が新しくなった時だけ）
  const startNow = useRef(start)
  startNow.current = start
  useEffect(() => {
    if (openSeq !== 0) startNow.current()
  }, [openSeq])

  const finish = useCallback(
    (commit: boolean, refocus: boolean, value: string = draft) => {
      skipBlurRef.current = true
      refocusRef.current = refocus
      setEditing(false)
      // 変わったかどうかは「編集を始めた時の文字」と比べる（構造規約 R-E）。
      // 以前はいまの表示（text）と比べていたため、編集中に背景の読み込みで値が変わると、
      // 何も打っていないのに古い値を確定したり、相手の新しい値を知らないまま上書きしたりした
      if (commit && value !== startRef.current) onCommit?.(value, { base: startRef.current })
    },
    [draft, onCommit],
  )

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        finish(false, true)
        return
      }
      // ⌘/Ctrl+B・I: 選んだ文字を太字・斜体にする（rich のセルだけ。かな漢字の変換中は効かせない）
      const rk = rich && !e.nativeEvent.isComposing ? richKeyKind(e) : null
      if (rk !== null && e.currentTarget instanceof HTMLTextAreaElement) {
        e.preventDefault()
        applyRich(e.currentTarget, rk, setRichDraft)
        return
      }
      if (e.key === 'Enter') {
        // 改行のセルは Enter・return だけで改行する（2026-12-08 本人指示）。確定は ⌘/Ctrl+Enter かセルの外へ出た時
        if (multiline && !(e.metaKey || e.ctrlKey)) return
        e.preventDefault()
        finish(true, true)
      }
      // Tab は既定動作のまま通す。確定は onBlur が受け持つ（フォーカス移動を妨げない）
    },
    [finish, multiline, rich, setRichDraft],
  )

  const onBlur = useCallback(() => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false
      return
    }
    finish(true, false)
  }, [finish])

  // 幅は列ごとに固定する（スプシと同じ＝内容で列が動かない）
  const wrapStyle: CSSProperties = width ? { width, minWidth: width, maxWidth: width } : {}
  const innerStyle: CSSProperties = {
    minHeight: multiline ? 'var(--sheet-row-h-note)' : 'var(--sheet-row-h)',
  }

  // 記号（色だけで意味を伝えない）。読み上げ用の語も同じ順で組み立てる
  const marks: string[] = []
  if (tone === 'low') marks.push('低摂取')
  if (level) marks.push(LEVEL_TEXT[level])
  const markWord = marks.length > 0 ? `（${marks.join('・')}）` : ''
  const label = text === '' ? `${ariaLabel}（未入力）` : `${ariaLabel}: ${rich ? plainText(text) : text}${markWord}`

  const look = level ? LEVEL_CLASS[level] : TONE_CLASS[tone]
  const flow = multiline ? 'whitespace-pre-wrap break-words' : 'truncate'

  /**
   * 読み取り専用で空のセルに補う名前。
   * div の入れ物（role を持たない＝role=generic）には aria-label が効かないため、
   * div 経路では文字（sr-only）として持たせる。td 経路は role=cell が名前付けを受けるので
   * 入れ物側の aria-label（wrapLabel）に載せる。
   */
  const srName = !editable && text === '' ? label : null

  const content =
    text === '' ? (
      placeholder ? (
        <>
          <span className="text-ink3">{placeholder}</span>
          {as === 'div' && srName ? <span className="sr-only">{srName}</span> : null}
        </>
      ) : (
        <span className="sr-only">{as === 'div' && srName ? srName : '未入力'}</span>
      )
    ) : (
      <>
        {/* 記号は sheet-mark（数字用フォント＝矢印が半角幅・0.85em）で描く。
            和文フォントのままだと全角幅になり、狭い列（脈 50px・体温 60px）で
            truncate に食われて「色だけ」の表示になるため（sheet.css .sheet-mark の実測根拠） */}
        {tone === 'low' ? (
          <span aria-hidden="true" className="sheet-mark">
            ▲
          </span>
        ) : null}
        {rich ? <RichText text={text} /> : text}
        {level ? (
          <span aria-hidden="true" className="sheet-mark">
            {LEVEL_MARK[level]}
          </span>
        ) : null}
        {extraMark ? (
          <span aria-hidden="true" className="sheet-mark sheet-extra-mark">
            {extraMark}
          </span>
        ) : null}
        {markWord ? <span className="sr-only">{markWord}</span> : null}
      </>
    )

  const inner = isEditing ? (
    multiline ? (
      <>
      <textarea
        ref={areaRef}
        value={draft}
        aria-label={ariaLabel}
        aria-describedby={busy ? busyId : undefined}
        rows={1}
        onChange={(e) => {
          setDraft(e.target.value)
          autoGrow()
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        style={innerStyle}
        className={`block w-full resize-none overflow-hidden bg-surface px-1 text-ink ${ALIGN_CLASS[align]}`}
      />
      {/* 〔太字〕〔斜体〕（rich のセルだけ）。押しても入力欄から焦点を外さない＝セルは閉じない */}
      {rich ? <RichTools areaRef={areaRef} onChange={setRichDraft} skipTab className="bg-surface px-1 py-1" /> : null}
      </>
    ) : (
      <>
      <input
        ref={inputRef}
        type="text"
        inputMode={inputMode}
        value={draft}
        aria-label={ariaLabel}
        aria-describedby={busy ? busyId : undefined}
        autoComplete="off"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        style={innerStyle}
        className={`block w-full bg-surface px-1 text-ink ${ALIGN_CLASS[align]}`}
      />
      {pad?.({ draft, base: startRef.current, setDraft, finish: (v, refocus) => finish(true, refocus, v) })}
      </>
    )
  ) : editable ? (
    <button
      ref={btnRef}
      type="button"
      aria-label={label}
      aria-describedby={busy ? busyId : undefined}
      onClick={start}
      style={innerStyle}
      className={`${CELL_HIT} block w-full px-1 ${ALIGN_CLASS[align]}`}
    >
      {/* truncate（overflow: hidden）はボタン自身に当てない。当てると .sheet-hit の
          当たり判定（::before）がボタンの外へはみ出した分ごと切り取られて広がらないため、
          内側の span に移して切り詰めだけを担当させる（見た目は同じ） */}
      <span className={`${flow} block`}>{content}</span>
    </button>
  ) : (
    <span style={innerStyle} className={`${flow} block w-full px-1 ${ALIGN_CLASS[align]}`}>
      {content}
    </span>
  )

  // 表の中（td）は sheet.css の .sheet-table が border-collapse: separate なので、
  // 罫線は右・下だけに引く（全周に引くと隣のセルの罫線と並んで 2px になる）。
  // 表の外（div の行）は**入れ物側（呼び出し元の Cell と Row）が罫線を持つ**ので、
  // ここでは引かない。引くと入れ物の罫線と 1px ずつ二重になり、
  // §1「罫線は 1px」の密度が崩れる（縦線が 2本・横線が 2px に見える）。
  const edge = as === 'td' ? 'border-b border-r border-border' : ''
  // relative: 入れ物を位置指定要素にして「後に来たセルが必ず上に描かれる」を保証する。
  // これで、1つ上の行のセルが下へ伸ばした当たり判定（.sheet-hit::before）が
  // このセル（読み取り専用の span でも）を覆えない＝行の取り違えが起きない
  const wrapClass = `${edge} ${groupEnd ? 'sheet-group-end' : ''} relative p-0 align-top ${look} ${busy ? BUSY_RING : ''}`
  // 読み取り専用で空のセルは、列見出しだけでは何の欄か分からないので名前を補う
  // （値がある時は付けない＝aria-label で本文を隠さない）。
  // div 経路は aria-label が無視されるため、上の srName を文字として出している
  const wrapLabel = as === 'td' && srName !== null ? srName : undefined

  // 他の端末が入力中の印（枠は wrapClass、「✎」は欄の中の角＝行の高さを変えない・欄の外へ出さない）
  const busyTag = busy ? <BusyMark busy={busy} id={busyId} corner={align === 'left' ? 'right' : 'left'} /> : null

  if (as === 'div') {
    return (
      <div style={wrapStyle} className={wrapClass} aria-label={wrapLabel}>
        {inner}
        {busyTag}
      </div>
    )
  }
  return (
    <td style={wrapStyle} className={wrapClass} aria-label={wrapLabel}>
      {inner}
      {busyTag}
    </td>
  )
}

// ══════════════════════════════════════════════════════════════
// ColorPicker
// ══════════════════════════════════════════════════════════════

/**
 * 行の色 → 淡色トークン（ダークモードでも読める色へトークン側で解決される）。
 * **この表が行の色の唯一の対応表**。行の背景（DailySheetPage）も見本（SWATCH_CLASS）も
 * ここに合わせる（割り当ては sheet.css の --sheet-c-* と同じ）。
 */
export const NOTE_COLOR_CLASS: Record<NoteColor, string> = {
  pink: 'bg-danger-bg',
  yellow: 'bg-warn-bg',
  blue: 'bg-info-bg',
  green: 'bg-ok-bg',
  orange: 'bg-accent-bg',
}

const SWATCH_CLASS: Record<NoteColor, string> = {
  pink: 'bg-danger-bg border-danger text-danger',
  yellow: 'bg-warn-bg border-warn text-warn',
  blue: 'bg-info-bg border-info text-info',
  green: 'bg-ok-bg border-ok text-ok',
  orange: 'bg-accent-bg border-accent text-accent',
}

/** 候補の並び。予定（ピンク）・全体連絡（黄）を先頭に置く（sheet-contracts.md §5） */
const COLOR_ORDER: NoteColor[] = ['pink', 'yellow', 'blue', 'green', 'orange']

/** 色だけに頼らないための1文字（NOTE_COLOR_LABEL の頭文字＝予/全/医/完/要） */
function colorMark(c: NoteColor): string {
  return NOTE_COLOR_LABEL[c].slice(0, 1)
}

export interface ColorPickerProps {
  value: NoteColor | null
  onChange: (value: NoteColor | null) => void
  /**
   * 自由に選んだ色（#rrggbb・0071・2026-12-08 本人指示）。ある時は value より優先して見本に出す。
   * onPickHex を渡した時だけ「自由な色」の候補と「その他の色」を出す（保存前の行など、送れない所では渡さない）
   */
  hex?: string | null
  onPickHex?: (hex: string) => void
  ariaLabel: string
  /**
   * 入力封鎖中（native_input_enabled=false）・送信待ちの行では true を渡す。
   * 押せなくする＝同じ行の他のセルが編集不可なのに色だけ変えられる状態を作らない。
   */
  disabled?: boolean
}

/**
 * 一覧の位置決めに使うおおよその大きさ（見た目の幅は w-max のまま。画面端の丸めにだけ使う）。
 * 高さは「5色＋色なし」の6行 × 44px ＋ 余白の実測見込み。
 */
const PICKER_W = 200
const PICKER_H = 280
/** 自由な色の候補を出す時の大きさ（6列×44px ＋ 余白・「その他の色」の行まで） */
const PICKER_W_FREE = 296
const PICKER_H_FREE = 640
/** セルと一覧のすき間（4px グリッド） */
const PICKER_GAP = 4

/** 一覧を出す位置（画面座標。開くたびにトリガの実測から作り直す） */
interface PickerPos {
  left: number
  top?: number
  bottom?: number
}

/**
 * 行の色を選ぶ小さなボタン（押すと NoteColor ＋「色なし」のボタン群が開く）。
 * 見た目は行の高さに収める（当たり判定の拡張は sheet.css の裁定に従う＝表の中では広げない）。
 * 色の意味は頭文字（予/全/医/完/要）と一覧の名前で必ず併記する。
 * 一覧は position: fixed で描く。SheetFrame（overflow: auto）の中に置かれるため、
 * absolute のままだと枠の外側にはみ出した分が切り取られて「押しても何も出ない」ように見える。
 */
export function ColorPicker({ value, onChange, ariaLabel, disabled = false, hex = null, onPickHex }: ColorPickerProps) {
  const [open, setOpen] = useState(false)
  const free = onPickHex !== undefined
  const hexNow = normalizeColorHex(hex)
  /** 「その他の色」で選びかけの色（〔この色にする〕を押すまで送らない） */
  const [custom, setCustom] = useState<string>(hexNow ?? '#ffe066')
  // 行の色が他の端末・別の選び方で変わったら、選びかけの色も今の色にそろえる（窓を閉じている間だけ）
  useEffect(() => {
    if (!open && hexNow !== null) setCustom(hexNow)
  }, [hexNow, open])
  const pw = free ? PICKER_W_FREE : PICKER_W
  const ph = free ? PICKER_H_FREE : PICKER_H
  const [pos, setPos] = useState<PickerPos | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }, [])

  // 開いている間に編集不可へ変わったら閉じる（封鎖中に開きっぱなしにしない）
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  /** トリガの現在位置から一覧の位置を出す（下に入りきらない時は上へ回す） */
  const place = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const maxLeft = Math.max(PICKER_GAP, window.innerWidth - pw - PICKER_GAP)
    const left = Math.min(Math.max(PICKER_GAP, r.left), maxLeft)
    // 下に入りきらない時は、上の方が広ければ上へ回す（窓の高さより大きい一覧は窓の中で縦にずらす＝下の maxHeight）
    const openUp = r.bottom + ph > window.innerHeight && r.top > window.innerHeight - r.bottom
    setPos(
      openUp
        ? { left, bottom: window.innerHeight - r.top + PICKER_GAP }
        : { left, top: r.bottom + PICKER_GAP },
    )
  }, [pw, ph])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    place()
  }, [open, place])

  // 位置が決まった（＝visibility: hidden が外れた）後で先頭項目へフォーカスする。
  // 位置決めと同じ描画で focus すると、まだ visibility: hidden の一覧に対して呼ぶことになり
  // ブラウザ仕様上フォーカスできず、キーボード・読み上げ利用者が一覧の中へ入れない。
  // 依存は「位置が決まったか」の真偽だけにする（pos そのものを見ると、
  // スクロール追従で作り直すたびに先頭へフォーカスが戻り、選択操作を奪ってしまう）。
  const positioned = pos !== null
  useEffect(() => {
    if (!open || !positioned) return
    listRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [open, positioned])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    // スクロール・画面回転でも閉じずに追従する（選びかけの操作を中断させない）
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, close, place])

  const currentName = hexNow !== null ? colorHexLabel(hexNow) : value ? NOTE_COLOR_LABEL[value] : '色なし'
  const listStyle: CSSProperties = pos
    ? {
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        bottom: pos.bottom,
        // 画面に入りきらない時は一覧の中を縦にずらす（iPhone の横向きなど）
        maxHeight: `calc(100vh - ${(pos.top ?? pos.bottom ?? 0) + PICKER_GAP * 2}px)`,
        overflowY: 'auto',
      }
    : // 位置が決まるまでは見せない（一瞬だけ左上に出るのを防ぐ）
      { position: 'fixed', left: 0, top: 0, visibility: 'hidden' }

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={
          disabled ? `${ariaLabel}: ${currentName}（今は変更できません）` : `${ariaLabel}: ${currentName}`
        }
        onClick={() => setOpen((v) => !v)}
        style={{ minHeight: 'var(--sheet-row-h)' }}
        className={`${CELL_HIT} flex w-tap items-center justify-center disabled:opacity-60`}
      >
        {hexNow !== null ? (
          // 自由な色は見本の四角だけ（文字の印は無い＝読み上げは aria-label が色の名前を言う）
          <span
            aria-hidden="true"
            style={{ backgroundColor: hexNow }}
            className="inline-block h-4 w-5 rounded-sm border border-border-strong"
          />
        ) : (
          <span
            aria-hidden="true"
            className={`inline-flex items-center justify-center rounded-sm border px-1 ${
              value ? SWATCH_CLASS[value] : 'border-border-strong bg-surface text-ink3'
            }`}
          >
            {value ? colorMark(value) : '—'}
          </span>
        )}
      </button>

      {open ? (
        <div
          ref={listRef}
          role="group"
          aria-label={ariaLabel}
          style={listStyle}
          className="cl-color-pop z-30 w-max rounded-md border border-border-strong bg-surface p-2"
        >
          {COLOR_ORDER.map((c) => {
            const selected = c === value && hexNow === null
            return (
              <button
                key={c}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onChange(c)
                  close(true)
                }}
                className="flex min-h-tap w-full items-center gap-gap rounded px-2 text-left text-base text-ink"
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex items-center justify-center rounded-sm border px-1 text-sm ${SWATCH_CLASS[c]}`}
                >
                  {colorMark(c)}
                </span>
                <span className="flex-1">{NOTE_COLOR_LABEL[c]}</span>
                <span aria-hidden="true" className={selected ? '' : 'invisible'}>
                  ✓
                </span>
              </button>
            )
          })}
          <button
            type="button"
            aria-pressed={value == null && hexNow === null}
            onClick={() => {
              onChange(null)
              close(true)
            }}
            className="flex min-h-tap w-full items-center gap-gap rounded px-2 text-left text-base text-ink"
          >
            <span
              aria-hidden="true"
              className="inline-flex items-center justify-center rounded-sm border border-border-strong bg-surface px-1 text-sm text-ink3"
            >
              —
            </span>
            <span className="flex-1">色なし</span>
            <span aria-hidden="true" className={value == null && hexNow === null ? '' : 'invisible'}>
              ✓
            </span>
          </button>
          {free ? (
            <div className="mt-2 border-t border-border pt-2">
              <p className="px-1 text-sm text-ink2">自由な色</p>
              <div className="mt-1 grid grid-cols-6">
                {COLOR_SWATCHES.map((h) => {
                  const selected = h === hexNow
                  return (
                    <button
                      key={h}
                      type="button"
                      aria-pressed={selected}
                      aria-label={colorHexLabel(h)}
                      title={colorHexLabel(h)}
                      onClick={() => {
                        onPickHex(h)
                        close(true)
                      }}
                      className="flex min-h-tap min-w-tap items-center justify-center rounded"
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: h }}
                        className={`flex h-8 w-8 items-center justify-center rounded-sm border text-sm ${
                          selected ? 'border-2 border-ink' : 'border-border-strong'
                        }`}
                      >
                        {selected ? <span style={{ color: INK_ON_LIGHT.ink }}>✓</span> : null}
                      </span>
                    </button>
                  )
                })}
              </div>
              {/* その他の色（ブラウザの色の窓で好きな色を選ぶ。〔この色にする〕を押すまで送らない＝選びかけで何度も保存しない） */}
              <div className="mt-2 flex items-center gap-gap px-1">
                <label className="flex min-h-tap flex-1 items-center gap-gap text-base text-ink">
                  <input
                    type="color"
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    className="h-9 w-11 shrink-0 cursor-pointer rounded border border-border-strong bg-surface p-0.5"
                  />
                  その他の色
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const h = normalizeColorHex(custom)
                    if (h === null) return
                    onPickHex(h)
                    close(true)
                  }}
                  className="min-h-tap shrink-0 rounded border border-border-strong px-2 text-base text-link"
                >
                  この色にする
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// CollapsibleBlock
// ══════════════════════════════════════════════════════════════

export interface CollapsibleBlockProps {
  title: string
  /**
   * 中身の件数。0 なら見出し1行に畳む（スペースを取らない）。
   * 「＋追加」で足した未保存の行も数に入れて渡す＝入力中のブロックが畳まれないようにする
   */
  count: number
  children: ReactNode
  /** 省略＝追加できない（入力封鎖中など） */
  onAdd?: () => void
  addLabel?: string
  defaultOpen?: boolean
}

/**
 * 0件のときは見出しだけの1行に畳むブロック。「＋追加」で行を増やす。
 * 見出し自体が開閉ボタン（aria-expanded）で、畳んだ状態でも件数が読める。
 * 件数が 0→1 に増えたら自動で開く（追加した行が隠れたままにならない）。
 */
export function CollapsibleBlock({
  title,
  count,
  children,
  onAdd,
  addLabel = '＋ 追加',
  defaultOpen,
}: CollapsibleBlockProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen ?? count > 0)
  const bodyId = useId()
  // 見出しをブロックの名前にする（複数のブロックが並ぶので section 単体では区別できない）
  const titleId = `${bodyId}-title`
  const prevCount = useRef(count)

  useEffect(() => {
    // 増えた時だけ開く。0 に戻っても畳まない（記入途中に閉じないため）
    if (prevCount.current === 0 && count > 0) setOpen(true)
    prevCount.current = count
  }, [count])

  return (
    // relative: 直前のブロックの最終行が下へ伸ばした当たり判定（.sheet-hit::before）が
    // このブロックの見出しボタンに掛からないようにする（後に来た位置指定要素が上に描かれる）
    <section aria-labelledby={titleId} className="relative mb-2 rounded-md border border-border bg-surface">
      <div className={`flex flex-wrap items-center gap-gap px-2 ${open ? 'border-b border-border' : ''}`}>
        <button
          type="button"
          id={titleId}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-tap flex-1 items-center gap-gap text-left"
        >
          <span aria-hidden="true" className="text-ink2">
            {open ? '▾' : '▸'}
          </span>
          <span className="text-base font-bold text-ink">{title}</span>
          <span className="tabular text-sm text-ink2">{count}件</span>
        </button>
        {onAdd ? (
          <button
            type="button"
            // 見た目は「＋追加」のまま、読み上げ名にはブロック名を入れる
            // （同じ名前のボタンが画面に8つ並ぶと、どの行を足すボタンか区別できないため）
            aria-label={`${title}に1行追加`}
            onClick={() => {
              setOpen(true)
              onAdd()
            }}
            className="min-h-tap shrink-0 rounded border border-primary px-3 text-sm font-bold text-primary"
          >
            {addLabel}
          </button>
        ) : null}
      </div>
      <div id={bodyId} hidden={!open} className="p-2">
        {/* 空状態は「件数0かつ中身も無い」時だけ。中身がある（＋追加した未保存の行など）なら必ず出す
            ＝入力途中の行を空メッセージで隠さない */}
        {count === 0 && Children.count(children) === 0 ? (
          <p className="text-base text-ink2">
            {onAdd
              ? 'まだ登録がありません。「＋ 追加」を押すと行を足せます。'
              : 'まだ登録がありません。'}
          </p>
        ) : (
          children
        )}
      </div>
    </section>
  )
}
