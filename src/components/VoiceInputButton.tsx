// 音声入力のボタン（マイクを押して話すと、確定した文が入力欄に入る・2026-11-28）。
//
// - どの入力画面でも使える独立した部品。入れ先の欄への入れ方は呼ぶ側が onText で決める
//   （申送の本文は NoteFormPage がカーソルの位置へ入れる）
// - iPad・Windows・Mac で同じ操作: 「音声入力」を押す → 話す → 「止める」を押す
// - 途中の文（まだ確定していない分）はボタンの下に見せるだけで、入力欄・下書きには入れない
// - 音声は保存しない（認識の道具 voiceEngine.ts を参照）。文字も端末・console に残さない
// - 旗（app_settings の voice_input_enabled）が入っていない・ブラウザが対応していない時はボタンを出さない
// - 画面が隠れた・入力できなくなった・画面を離れた時はマイクを必ず放す
// - 画面だけ（印刷には出さない）

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createWebSpeechEngine, iosStandalone, voiceErrorMessage, webSpeechSupported } from '../lib/voiceEngine'
import type { VoiceEngine, VoiceErrorKind, VoiceState } from '../lib/voiceEngine'
import { DEFAULT_VOICE_TERMS, mergeVoiceTerms, parseVoiceTerms, tidyDictation } from '../lib/voiceText'
import type { VoiceTerm } from '../lib/voiceText'
import { dropUndoTargets } from '../lib/undoKey'

export interface VoiceInputButtonProps {
  /** 整えた確定の文を受け取る（入力欄へ入れる） */
  onText(text: string): void
  /** 入力できない間（送信中・封鎖中）は押せず、聞いている途中なら止める */
  disabled?: boolean
  /** 読み上げ用の、入れ先の欄の名前（例「本文」） */
  targetLabel: string
  /** 旗と言い換え表を読む（本物の画面は db.ts の fetchVoiceInputSettings・見本は架空の値） */
  loadSettings(): Promise<{ enabled: boolean; terms: string | null }>
  /** 1画面に何個も置く時の短い表示（説明の長い1行は聞いている間だけ出す） */
  compact?: boolean
}

// 同時に聞くのは1つの欄だけ（別の欄の「音声入力」を押したら、聞いていた欄のマイクを放す）
let activeRelease: (() => void) | null = null

// 聞き取り中（止めた後に最後の文を待つ間を含む）の欄の数。画面はこの間「保存」を押させない
// （保存の後に届いた文が、保存されないまま欄から消えないように・反証レビュー 2026-11-29）
const liveSet = new Set<object>()
const liveSubs = new Set<() => void>()
function setLive(id: object, on: boolean) {
  const had = liveSet.has(id)
  if (on === had) return
  if (on) liveSet.add(id)
  else liveSet.delete(id)
  for (const f of liveSubs) f()
}
function subscribeLive(f: () => void) {
  liveSubs.add(f)
  return () => {
    liveSubs.delete(f)
  }
}
/** 保存の関数の頭で確かめる（描画を待たずに今の状態を返す） */
export function voiceActiveNow(): boolean {
  return liveSet.size > 0
}
/** 聞き取り中に保存を押した時の知らせ */
export const VOICE_LIVE_MSG = '音声入力の聞き取りが終わってから保存してください（「止める」を押し、文字が入るのを待ってから）。'
/** どこかの欄で音声入力が聞き取り中（または最後の文を待っている）か。保存のボタンを止めるのに使う */
export function useVoiceActive(): boolean {
  return useSyncExternalStore(subscribeLive, () => liveSet.size > 0, () => false)
}

export function VoiceInputButton({ onText, disabled = false, targetLabel, loadSettings, compact = false }: VoiceInputButtonProps) {
  const [ready, setReady] = useState<{ terms: VoiceTerm[]; local: boolean; standalone: boolean } | null>(null)
  const [state, setState] = useState<VoiceState>('idle')
  const [error, setError] = useState<VoiceErrorKind | undefined>(undefined)
  const [interim, setInterim] = useState('')
  const engineRef = useRef<VoiceEngine | null>(null)
  const liveId = useRef({}).current
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const termsRef = useRef<VoiceTerm[]>([])
  const loadRef = useRef(loadSettings)

  // 旗と言い換え表を読む（ブラウザが対応していない端末では読みにも行かない）
  useEffect(() => {
    if (!webSpeechSupported()) return
    let alive = true
    void (async () => {
      // 端末内の認識の問い合わせ（webSpeechLocalAvailable）は呼ばない（検証用の Chrome で画面ごと落ちたため・2026-11-28）
      const s = await loadRef.current()
      if (!alive || !s.enabled) return
      const terms = mergeVoiceTerms(DEFAULT_VOICE_TERMS, parseVoiceTerms(s.terms))
      termsRef.current = terms
      setReady({ terms, local: false, standalone: iosStandalone() })
    })()
    return () => {
      alive = false
    }
  }, [])

  const interimRef = useRef('')
  // 別の欄の「音声入力」が押された時: 聞き取り中の文をこの欄に入れてからマイクを放す（一言が消えないように）
  const handOver = useCallback(() => {
    const pending = interimRef.current
    interimRef.current = ''
    if (engineRef.current !== null && pending.trim() !== '') {
      const text = tidyDictation(pending, termsRef.current)
      if (text !== '') {
        dropUndoTargets() // 押す・打つを伴わずに文が変わるので、前の知らせを Command＋Z の対象から外す
        onTextRef.current(text)
      }
    }
    releaseRef.current()
  }, [])
  const release = useCallback(() => {
    engineRef.current?.abort()
    engineRef.current = null
    if (activeRelease === handOverRef.current) activeRelease = null
  }, [])
  const releaseRef = useRef(release)
  releaseRef.current = release
  const handOverRef = useRef(handOver)
  handOverRef.current = handOver

  // 画面を離れた時・画面が隠れた時（別のアプリ・タブ）はマイクを放す
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') release()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', release)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', release)
      release()
    }
  }, [release])

  // 入力できなくなったら止める（送信を押した等）
  useEffect(() => {
    if (disabled) handOver()
  }, [disabled, handOver])

  // 聞き取り中かどうかを画面へ知らせる（外れる時・画面を離れる時は必ず外す）
  useEffect(() => {
    setLive(liveId, state === 'starting' || state === 'listening' || state === 'stopping')
  }, [state, liveId])
  useEffect(() => () => setLive(liveId, false), [liveId])

  const start = useCallback(() => {
    if (ready === null || disabled) return
    setError(undefined)
    release()
    if (activeRelease !== null && activeRelease !== handOver) activeRelease()
    activeRelease = handOver
    const engine = createWebSpeechEngine(
      {
        onInterim: (t) => {
          interimRef.current = t
          setInterim(t)
        },
        onFinal: (t) => {
          interimRef.current = ''
          const text = tidyDictation(t, termsRef.current)
          if (text !== '') {
            dropUndoTargets() // 押す・打つを伴わずに文が変わるので、前の知らせを Command＋Z の対象から外す
            onTextRef.current(text)
          }
        },
        onState: (s, e) => {
          setState(s)
          if (s === 'error') {
            setError(e)
            engineRef.current = null
          }
          if (s === 'idle') engineRef.current = null
        },
      },
      { local: ready.local },
    )
    if (engine === null) {
      setState('error')
      setError('unsupported')
      return
    }
    engineRef.current = engine
    engine.start()
  }, [ready, disabled, release, handOver])

  const stop = useCallback(() => {
    engineRef.current?.stop()
  }, [])

  if (ready === null) return null
  // 短い表示（1画面に何個も並ぶ所）では、ホーム画面から開いた時の案内を欄ごとに繰り返さない
  if (ready.standalone && compact) return null
  if (ready.standalone)
    return (
      <p className="mt-2 text-sm text-ink2 print:hidden">
        音声入力は、ホーム画面のアイコンからではなく Safari でこの画面を開いた時に使えます。
      </p>
    )

  const on = state === 'starting' || state === 'listening'
  const stopping = state === 'stopping'
  return (
    <div className="mt-2 print:hidden">
      <div className="flex flex-wrap items-center gap-gap">
        <button
          type="button"
          onClick={on ? stop : start}
          disabled={stopping || (disabled && !on)}
          aria-pressed={on}
          aria-label={on ? `音声入力を止める（${targetLabel}）` : `音声入力で${targetLabel}に入れる`}
          className={
            on
              ? 'min-h-tap rounded border border-danger bg-danger-bg px-4 text-base font-bold text-danger'
              : 'min-h-tap rounded border border-primary bg-surface px-4 text-base font-bold text-primary disabled:border-border disabled:bg-surface2 disabled:text-ink3'
          }
        >
          <span aria-hidden="true" className="mr-1">
            {on ? '■' : stopping ? '…' : '🎤'}
          </span>
          {on ? '止める' : stopping ? '文字にしています' : '音声入力'}
        </button>
        <span className="text-sm text-ink2" aria-live="polite">
          {state === 'starting'
            ? 'マイクを準備しています…'
            : state === 'listening'
              ? '聞き取り中です。話し終えたら「止める」を押してください（聞いている間は保存できません）。'
              : stopping
                ? '最後の文を文字にしています…'
                : '押して話すと、カーソルの位置に文字が入ります。'}
        </span>
      </div>
      {on && interim !== '' && (
        <p className="mt-2 rounded border border-dashed border-border-strong bg-surface2 px-3 py-2 text-base text-ink2">
          <span className="sr-only">聞き取り中の文：</span>
          {interim}
        </p>
      )}
      {state === 'error' && (
        <p role="alert" className="mt-2 rounded border border-warn bg-warn-bg px-3 py-2 text-sm text-ink">
          {voiceErrorMessage(error)}
        </p>
      )}
      {(!compact || on) && (
      <p className="mt-1 text-sm text-ink2">
        {ready.local
          ? '音声はこの端末の中だけで文字にします。音声は保存しません。'
          : '音声はブラウザの会社の認識サービスで文字にします（アプリは音声を保存しません）。「句点」「読点」「改行」と話すと記号になります。'}
      </p>
      )}
    </div>
  )
}
