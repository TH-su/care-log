// バイタルのテンキー（2026-12-31 本人の指示「数字：ボタンを6：4に」「ケアログのバイタルの画面でも使えるように」）。
// デイのバイタル・食事（画面の下に固定）と、施設のバイタル一覧・バイタル一括（押した欄のそばの窓＝CellPopover）で同じ物を使う。
// ここは見た目とキーの読み替えだけ。保存・範囲の確かめは各画面が持つ

import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { DAYCARE_VITAL_LABEL, DAYCARE_VITAL_UNIT, keypadAppend, keypadComplete, vitalRangeError } from '../lib/daycare'
import type { DaycareVitalField } from '../lib/daycare'
import { normalizeVitalInput } from '../lib/format'
import { CellPopover, POPOVER_W_WIDE } from './CellPopover'
import type { SheetPadApi } from './sheet'

/** 数字3列（1 2 3 が上） */
const VITAL_PAD_KEYS: readonly (readonly [string, string])[] = [
  ['1', '1'], ['2', '2'], ['3', '3'],
  ['4', '4'], ['5', '5'], ['6', '6'],
  ['7', '7'], ['8', '8'], ['9', '9'],
  ['.', '.'], ['0', '0'], ['back', '⌫'],
]

/**
 * 1キーを押した後の文字と、桁がそろったか。fresh＝欄に入ってまだ打っていない（数字を押すと今の値を置き換える・⌫は今の値の末尾を消す）
 */
export function vitalPadPress(field: DaycareVitalField, text: string, fresh: boolean, key: string): { text: string; done: boolean } {
  if (key === 'back') return { text: text.slice(0, -1), done: false }
  const cur = fresh ? '' : text
  const next = keypadAppend(field, cur, key)
  if (next === cur) return { text, done: false }
  return { text: next, done: keypadComplete(field, next) }
}

export interface VitalPadProps {
  field: DaycareVitalField
  /** '0'〜'9'・'.'・'back' */
  onKey: (key: string) => void
  /** 窓の中で使う時の少し低いキー（56px）。既定は 64px */
  compact?: boolean
  /** Tab で止まらない（表の入力欄から Tab で隣の欄へ進めるように） */
  skipTab?: boolean
  /** 右の列のボタン */
  children: ReactNode
}

/** 左に数字・右にボタン。幅は 6：4（どの画面幅でも同じ割合） */
export function VitalPad({ field, onKey, compact = false, skipTab = false, children }: VitalPadProps) {
  return (
    <div className="flex gap-gap">
      <div className="grid min-w-0 flex-[6_1_0%] grid-cols-3 gap-gap">
        {VITAL_PAD_KEYS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            tabIndex={skipTab ? -1 : undefined}
            onClick={() => onKey(k)}
            aria-label={k === 'back' ? '1文字消す' : k === '.' ? '小数点' : undefined}
            disabled={k === '.' && field !== 'temp'}
            className={`${compact ? 'min-h-14' : 'min-h-16'} min-w-0 rounded border border-border-strong bg-surface2 font-num text-xl font-bold text-ink disabled:text-ink3`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-[4_1_0%] flex-col gap-gap">{children}</div>
    </div>
  )
}

/** 施設の2画面の右の列（次へ・未測定・閉じる）。施設には「測らなかった」の印が無いので、未測定＝空のまま次へ */
export function VitalPadSide({ onNext, onSkip, onClose, skipTab = false }: { onNext: () => void; onSkip: () => void; onClose: () => void; skipTab?: boolean }) {
  const tab = skipTab ? -1 : undefined
  return (
    <>
      <button type="button" tabIndex={tab} onClick={onNext} aria-label="確定して次へ" className="min-h-16 flex-1 rounded border border-primary bg-primary px-2 text-xl font-bold text-primary-ink">
        次へ
      </button>
      <button type="button" tabIndex={tab} onClick={onSkip} aria-label="未測定（空のまま次へ）" className="min-h-14 rounded border border-border-strong bg-surface2 px-2 text-base text-ink">
        未測定
      </button>
      <button type="button" tabIndex={tab} onClick={onClose} aria-label="保存して閉じる" className="min-h-14 rounded border border-border-strong bg-surface px-2 text-base text-ink">
        閉じる
      </button>
    </>
  )
}

/** 窓の見出し（窓が欄に重なる端末でも取り違えないよう、どなたの・いつの・どの欄かを出す） */
export function VitalPadHead({ who, sub, field, text, error }: { who: string; sub: string; field: DaycareVitalField; text: string; error: string | null }) {
  return (
    <div className="mb-2">
      <p className="truncate text-base font-bold text-ink">{who}</p>
      <div className="flex items-baseline justify-between gap-gap">
        <p className="min-w-0 text-base text-ink">
          {sub} <span className="font-bold">{DAYCARE_VITAL_LABEL[field]}</span>
        </p>
        <p className="shrink-0 whitespace-nowrap font-num text-2xl font-bold text-ink" aria-live="polite">
          {text === '' ? '—' : text}
          <span className="ml-1 text-base font-normal text-ink2">{DAYCARE_VITAL_UNIT[field]}</span>
        </p>
      </div>
      {error !== null ? (
        <p role="alert" className="mt-1 whitespace-normal rounded border border-danger bg-danger-bg p-2 text-sm text-ink">
          <span aria-hidden="true">▲ </span>
          {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * 1人1日の5つの欄をまとめた範囲（窓の置き場所の基準）。欄を移っても窓が動かない＝押す所がずれない。
 * index はその欄の並び順（0〜4）
 */
export function vitalGroupRect(cell: HTMLElement, index: number, count: number): DOMRect {
  const td = cell.closest('td')
  const cells = td?.parentElement?.children
  if (!td || !cells) return cell.getBoundingClientRect()
  const at = Array.prototype.indexOf.call(cells, td) as number
  const a = (cells[at - index] ?? td).getBoundingClientRect()
  const b = (cells[at - index + count - 1] ?? td).getBoundingClientRect()
  return new DOMRect(a.left, a.top, b.right - a.left, a.height)
}

/** 読めない・範囲外の理由（空・範囲内は null） */
function padError(field: DaycareVitalField, text: string): string | null {
  if (text.trim() === '') return null
  const v = normalizeVitalInput(text, field)
  return v === null ? `${DAYCARE_VITAL_LABEL[field]}を読み取れませんでした。入れ直してください。` : vitalRangeError(field, v)
}

export interface VitalCellPadProps {
  field: DaycareVitalField
  /** 1日の中の欄の並び順と数 */
  index: number
  count: number
  who: string
  sub: string
  api: SheetPadApi
  /** 次の欄を開く（最後の欄は null＝閉じる） */
  onNext: (() => void) | null
}

/** 施設のバイタル一覧（表）の欄を押した時の窓。桁がそろうと保存して右の欄へ進む。窓の外を押すと保存して閉じる */
export function VitalCellPad({ field, index, count, who, sub, api, onNext }: VitalCellPadProps) {
  const [error, setError] = useState<string | null>(null)
  /** 次の数字で打ち直しにする（欄に入った直後・範囲外で止めた後） */
  const restart = useRef(true)

  const go = (text: string) => {
    const why = padError(field, text)
    if (why !== null) {
      restart.current = true
      setError(why)
      return
    }
    // 記録済みの値を空にする時は確認の窓が出るので、次の欄を開かずに閉じる
    const clears = text.trim() === '' && api.base !== ''
    if (onNext === null || clears) {
      api.finish(text, true)
      return
    }
    api.finish(text, false)
    onNext()
  }
  const press = (key: string) => {
    // 物理キーボードで打ちかけた文字がある時は、その続きに足す
    const fresh = restart.current && (error !== null || api.draft === api.base)
    const r = vitalPadPress(field, api.draft, fresh, key)
    if (r.text === api.draft && !r.done) return
    restart.current = false
    setError(null)
    api.setDraft(r.text)
    if (r.done) go(r.text)
  }

  return (
    <CellPopover
      label={`${who} ${sub} バイタルの入力`}
      onClose={() => api.finish(api.draft, false)}
      width={POPOVER_W_WIDE}
      closeButton={false}
      rectOf={(cell) => vitalGroupRect(cell, index, count)}
    >
      <VitalPadHead who={who} sub={sub} field={field} text={api.draft} error={error} />
      <VitalPad field={field} onKey={press} compact skipTab>
        <VitalPadSide skipTab onNext={() => go(api.draft)} onSkip={() => go('')} onClose={() => api.finish(api.draft, true)} />
      </VitalPad>
    </CellPopover>
  )
}
