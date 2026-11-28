// 文章の欄（textarea）の下に置く音声入力（2026-11-29 代表者「推奨どおり、デイの連絡帳にも音声入力を付けて」）。
//
// VoiceInputButton（マイクと認識）に、「欄のどこへ入れるか」を足した部品。事故報告・デイの連絡帳で同じ物を使う。
// - 欄は id で探す（欄の書き方を変えずに足せる）
// - カーソルの位置へ入れる。一度も触っていない欄（既存の文を開いた直後など）は末尾に足す
// - 前に入れた文がまだ描画されていない間に次の文が来ても、前の文を消さない
// - 手で直したら、前に音声で入れた控えを捨てる（消した文が次の音声で戻らないように）
// - 欄の字数の上限（maxLength）を超える分は入れない（入る分だけ入れる）
// - 欄へフォーカスは移さない（iPad でキーボードを開かない）
// 音声・文字は保存しない（VoiceInputButton と voiceEngine.ts を参照）。

import { useCallback, useEffect, useRef } from 'react'
import { VoiceInputButton } from './VoiceInputButton'
import { insertDictation } from '../lib/voiceText'

/** 前に入れた文を「まだ描画されていない」と見なす長さ。過ぎたら控えを使わない（他の端末の直しで値が戻った時に、消された文を戻さない） */
export const VOICE_PENDING_MS = 2000

export type VoiceSettingsLoader = () => Promise<{ enabled: boolean; terms: string | null }>

/** 1画面で何個置いても、旗と言い換え表は1回だけ読む読み手を作る（画面の useMemo で1つ作る） */
export function onceVoiceLoader(load: VoiceSettingsLoader): VoiceSettingsLoader {
  let p: ReturnType<VoiceSettingsLoader> | null = null
  return () => (p ??= load())
}

export interface VoiceInsertButtonProps {
  /** 入れ先の textarea の id */
  targetId: string
  /** 欄の今の値 */
  value: string
  /** 欄の値を変える（手で打った時と同じ道で渡す） */
  onChange(next: string): void
  /** 読み上げ用の、入れ先の欄の名前 */
  targetLabel: string
  disabled?: boolean
  loadSettings: VoiceSettingsLoader
  /** 欄の上限（textarea の maxLength と同じ数え方＝UTF-16 の数） */
  maxLength?: number
  compact?: boolean
}

export function VoiceInsertButton({ targetId, value, onChange, targetLabel, disabled = false, loadSettings, maxLength, compact = true }: VoiceInsertButtonProps) {
  const nowRef = useRef(value)
  nowRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const maxRef = useRef(maxLength)
  maxRef.current = maxLength
  const lastRef = useRef<{ base: string; body: string; caret: number; at: number } | null>(null)
  const placedRef = useRef(false)

  // 欄を手で触った・打ったことを知る（欄の書き方は変えない）
  useEffect(() => {
    const el = document.getElementById(targetId)
    if (!(el instanceof HTMLTextAreaElement)) return
    const onFocus = () => {
      placedRef.current = true
    }
    const onInput = () => {
      lastRef.current = null
    }
    el.addEventListener('focus', onFocus)
    el.addEventListener('input', onInput)
    return () => {
      el.removeEventListener('focus', onFocus)
      el.removeEventListener('input', onInput)
    }
  }, [targetId])

  const insert = useCallback(
    (text: string) => {
      const found = document.getElementById(targetId)
      const el = found instanceof HTMLTextAreaElement ? found : null
      const pending = lastRef.current
      let cur: string
      let s: number
      let e: number
      if (pending !== null && nowRef.current === pending.base && pending.base !== pending.body && Date.now() - pending.at < VOICE_PENDING_MS) {
        cur = pending.body
        s = pending.caret
        e = pending.caret
      } else {
        cur = nowRef.current
        const live = el !== null && el.value === cur && placedRef.current
        s = live ? el.selectionStart : cur.length
        e = live ? el.selectionEnd : cur.length
      }
      let add = text
      const max = maxRef.current
      if (max !== undefined) {
        const room = max - (cur.length - (Math.max(s, e) - Math.min(s, e)))
        if (room <= 0) return
        if (add.length > room) {
          // 2つで1字の文字（絵文字など）を割らないよう、字の単位で入る分だけ取る
          let cut = ''
          for (const ch of add) {
            if (cut.length + ch.length > room) break
            cut += ch
          }
          add = cut
          if (add === '') return
        }
      }
      const next = insertDictation(cur, s, e, add)
      if (max !== undefined && next.body.length > max) return
      lastRef.current = { base: nowRef.current, body: next.body, caret: next.caret, at: Date.now() }
      onChangeRef.current(next.body)
      requestAnimationFrame(() => {
        const t = document.getElementById(targetId)
        if (t instanceof HTMLTextAreaElement && t.value === next.body) {
          try {
            t.setSelectionRange(next.caret, next.caret)
          } catch {
            // 位置を置けなくても文は入っている
          }
        }
      })
    },
    [targetId],
  )

  return <VoiceInputButton onText={insert} disabled={disabled} targetLabel={targetLabel} loadSettings={loadSettings} compact={compact} />
}
