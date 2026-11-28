// 音声入力の「認識の道具」の差し替え口と、ブラウザ内蔵の音声認識（Web Speech API）の道具。
//
// - 画面の部品（VoiceInputButton）はこの差し替え口だけを使う。将来、別の認識サービス（有料の高精度のもの）に
//   替える時は、同じ形（start・stop・途中の文・確定した文・状態）の道具を足して選ぶだけにする
// - 音声は保存しない: このファイルはマイクの音を自分で受け取らない（録音・Blob・getUserMedia を使わない）。
//   ブラウザの音声認識に渡すだけで、受け取るのは文字だけ。文字も端末・console に残さない
// - ブラウザ内蔵の認識は、端末内で処理できる時（Chrome の processLocally）はそれを使い、できない時は
//   ブラウザの会社（Apple・Google・Microsoft）の認識サーバーを通る（2026-11-28 調べ・仮置き）

/** 道具の状態（画面の表示に使う） */
/** stopping = 止めるを押した後、話していた最中の分が確定して届くのを待っている間（その間は保存させない） */
export type VoiceState = 'idle' | 'starting' | 'listening' | 'stopping' | 'error'

/** 止まった理由（職員に分かる言葉で出す） */
export type VoiceErrorKind = 'denied' | 'unsupported' | 'network' | 'audio' | 'other'

export interface VoiceHandlers {
  /** まだ確定していない途中の文（画面に見せるだけで本文には入れない） */
  onInterim(text: string): void
  /** 確定した文（本文へ入れる） */
  onFinal(text: string): void
  onState(state: VoiceState, error?: VoiceErrorKind): void
}

export interface VoiceEngine {
  /** 端末内だけで認識しているか（画面の案内に使う） */
  readonly local: boolean
  start(): void
  stop(): void
  /** すぐ止めて捨てる（画面を離れる時） */
  abort(): void
}

// ── ブラウザ内蔵の音声認識 ─────────────────────────────────────────────

/* 型は標準の lib にまだ無いので、使う分だけを書く */
interface SrAlt {
  transcript: string
}
interface SrResult {
  readonly isFinal: boolean
  readonly length: number
  [i: number]: SrAlt
}
interface SrEvent {
  readonly resultIndex: number
  readonly results: { readonly length: number; [i: number]: SrResult }
}
interface SrErrorEvent {
  readonly error: string
}
interface SrInstance {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  processLocally?: boolean
  onresult: ((e: SrEvent) => void) | null
  onerror: ((e: SrErrorEvent) => void) | null
  onend: (() => void) | null
  onstart: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
interface SrCtor {
  new (): SrInstance
  available?: (opt: { langs: string[]; processLocally: boolean }) => Promise<string>
}

function srCtor(): SrCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: SrCtor; webkitSpeechRecognition?: SrCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/**
 * iPad・iPhone の「ホーム画面に追加」した形で開いているか。
 * この形では Safari の音声認識が使えないと WebKit の担当者が答えている（2021・その後の変更の告知なし・2026-11-28 調べ）
 */
export function iosStandalone(): boolean {
  if (typeof navigator === 'undefined') return false
  return (navigator as unknown as { standalone?: boolean }).standalone === true
}

/** この端末のブラウザで音声入力が使えるか（ボタンを出すかどうか） */
export function webSpeechSupported(): boolean {
  return srCtor() !== null
}

/**
 * 端末内だけで日本語を認識できるか（Chrome 139 以降の processLocally。分からない・できない時は false）。
 * 注意（2026-11-28 実測）: 検証用の Chromium 156 では、この問い合わせで画面ごと落ちた（JS では捕まえられない）。
 * 本物の Chrome で落ちないと確かめるまで、画面からは呼ばない（VoiceInputButton は local: false 固定）
 */
export async function webSpeechLocalAvailable(): Promise<boolean> {
  const C = srCtor()
  if (C === null || typeof C.available !== 'function') return false
  try {
    const r = await C.available({ langs: ['ja-JP'], processLocally: true })
    return r === 'available'
  } catch {
    return false
  }
}

/** 認識が自分で止まった時に続けて聞き直す上限（短い間に何度も止まる時は諦める） */
const RESTART_MAX_IN_WINDOW = 5
/** 止めるを押してから、最後の確定と終わりの知らせを待つ長さ（来なければ受け口を外して終える） */
const STOP_WAIT_MS = 3000
const RESTART_WINDOW_MS = 10_000

/** 止まった理由の言葉 → 種類 */
export function classifySpeechError(code: string): VoiceErrorKind | null {
  switch (code) {
    case 'no-speech':
    case 'aborted':
      return null // 話さなかった・こちらで止めた＝続けてよい
    case 'not-allowed':
    case 'service-not-allowed':
      return 'denied'
    case 'language-not-supported':
      return 'unsupported'
    case 'network':
      return 'network'
    case 'audio-capture':
      return 'audio'
    default:
      return 'other'
  }
}

export function createWebSpeechEngine(h: VoiceHandlers, opt: { local: boolean }): VoiceEngine | null {
  const C = srCtor()
  if (C === null) return null
  let rec: SrInstance | null = null
  let wanted = false
  let restarts: number[] = []
  let stopTimer: ReturnType<typeof setTimeout> | null = null
  /** 受け口を外して止める（遅れて届く知らせを捨てる） */
  const quiet = () => {
    const r = rec
    rec = null
    if (r) {
      r.onresult = null
      r.onerror = null
      r.onend = null
      r.onstart = null
      try {
        r.abort()
      } catch {
        // すでに止まっている
      }
    }
    h.onInterim('')
  }

  const make = (): SrInstance => {
    const r = new C()
    r.lang = 'ja-JP'
    r.continuous = true
    r.interimResults = true
    r.maxAlternatives = 1
    if (opt.local && 'processLocally' in r) r.processLocally = true
    r.onstart = () => {
      if (wanted) h.onState('listening')
    }
    r.onresult = (e) => {
      // 1回の知らせに確定が2つ以上あっても、つないで1回だけ渡す（入れる側の手間と取りこぼしを減らす）
      let interim = ''
      let fin = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]
        const t = res && res.length > 0 ? res[0].transcript : ''
        if (!t) continue
        if (res.isFinal) fin += t
        else interim += t
      }
      if (fin !== '') h.onFinal(fin)
      h.onInterim(interim)
    }
    r.onerror = (e) => {
      const kind = classifySpeechError(e.error)
      if (kind === null) return
      wanted = false
      if (stopTimer !== null) clearTimeout(stopTimer)
      stopTimer = null
      h.onInterim('')
      h.onState('error', kind)
    }
    r.onend = () => {
      h.onInterim('')
      if (!wanted) {
        rec = null
        if (stopTimer !== null) {
          clearTimeout(stopTimer)
          stopTimer = null
          h.onState('idle')
        }
        return
      }
      // iPad の Safari などは話の切れ目で自分から止まる。止めるボタンを押すまでは聞き直す
      const now = Date.now()
      restarts = restarts.filter((t) => now - t < RESTART_WINDOW_MS)
      if (restarts.length >= RESTART_MAX_IN_WINDOW) {
        wanted = false
        rec = null
        h.onState('error', 'other')
        return
      }
      restarts.push(now)
      try {
        r.start()
      } catch {
        wanted = false
        rec = null
        h.onState('idle')
      }
    }
    return r
  }

  return {
    local: opt.local,
    start() {
      if (wanted) return
      wanted = true
      restarts = []
      h.onState('starting')
      try {
        rec = make()
        rec.start()
      } catch {
        wanted = false
        rec = null
        h.onState('error', 'other')
      }
    },
    stop() {
      wanted = false
      if (rec === null) {
        h.onState('idle')
        return
      }
      // 止めると、話している最中の分が確定した文として届いてから終わる（onend で idle）。
      // 届くまでは stopping（画面は保存させない）。終わりの知らせが来ない端末のために、待つのは STOP_WAIT_MS まで
      h.onState('stopping')
      if (stopTimer !== null) clearTimeout(stopTimer)
      stopTimer = setTimeout(() => {
        stopTimer = null
        quiet()
        h.onState('idle')
      }, STOP_WAIT_MS)
      try {
        rec.stop()
      } catch {
        // すでに止まっている
        if (stopTimer !== null) clearTimeout(stopTimer)
        stopTimer = null
        quiet()
        h.onState('idle')
      }
    },
    abort() {
      wanted = false
      if (stopTimer !== null) clearTimeout(stopTimer)
      stopTimer = null
      quiet()
      h.onState('idle')
    },
  }
}

/** 止まった理由を職員に分かる言葉にする */
export function voiceErrorMessage(kind: VoiceErrorKind | undefined): string {
  switch (kind) {
    case 'denied':
      return 'マイクが使えません。この画面でマイクを「許可」してください（iPad は「設定」→「Safari」→「マイク」、パソコンはアドレス欄の左の印から）。'
    case 'unsupported':
      return 'この端末のブラウザでは日本語の音声入力が使えません。キーボードで入力してください。'
    case 'network':
      return 'インターネットにつながらないため音声入力が止まりました。つながってからもう一度押してください。'
    case 'audio':
      return 'マイクが見つかりません。マイクがつながっているか確かめてください。'
    default:
      return '音声入力が止まりました。もう一度マイクを押してください。'
  }
}
