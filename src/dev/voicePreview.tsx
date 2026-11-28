// 音声入力のボタンの開発用の見本（voice-preview.html から開く。npx vite で開いて見るだけ・公開物に入らない）。
// ・db.ts・supabase を import しない（旗は「入」とみなす架空の値）
// ・?state=listening で聞き取り中の見た目、?state=error でマイクを断られた見た目を見る（偽物の認識の道具）
// ・?mode=dark で暗い配色を見る

import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../index.css'
import '../styles/sheet.css'
import { VoiceInputButton } from '../components/VoiceInputButton'
import { insertDictation } from '../lib/voiceText'

const q = new URLSearchParams(location.search)
if (q.get('mode') === 'dark') document.documentElement.dataset.mode = 'dark'
const want = q.get('state')

// 偽物の認識の道具（押すと聞き取り中になり、途中の文を出す／マイクを断られる）
class FakeSR {
  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 1
  onresult: ((e: unknown) => void) | null = null
  onerror: ((e: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  onstart: (() => void) | null = null
  start() {
    setTimeout(() => {
      if (want === 'error') {
        this.onerror?.({ error: 'not-allowed' })
        return
      }
      this.onstart?.()
      const fin = Object.assign([{ transcript: '昼食 は 全量 摂取 句点' }], { isFinal: true })
      const fin2 = Object.assign([{ transcript: 'エスピーオーツー 97 句点' }], { isFinal: true })
      const mid = Object.assign([{ transcript: '水分は二百' }], { isFinal: false })
      this.onresult?.({ resultIndex: 0, results: [fin, fin2, mid] })
    }, 50)
  }
  stop() {
    setTimeout(() => this.onend?.(), 0)
  }
  abort() {}
}
;(window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeSR
;(window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = FakeSR

function Preview() {
  const [body, setBody] = useState('夜間良眠。')
  return (
    <main className="mx-auto max-w-2xl p-4">
      <label htmlFor="b" className="text-base font-bold text-ink">本文</label>
      <textarea id="b" value={body} onChange={(e) => setBody(e.target.value)} rows={6}
        className="mt-1 w-full rounded-md border border-border bg-surface p-3 text-lg text-ink" />
      <p className="mt-1 text-sm text-ink2">引き継ぎたい事実と、次に必要な対応を書きます。</p>
      <VoiceInputButton
        targetLabel="本文"
        loadSettings={async () => ({ enabled: true, terms: null })}
        onText={(t) => setBody((b) => insertDictation(b, b.length, b.length, t).body)}
      />
      <label htmlFor="c" className="mt-6 block text-sm text-ink2">発生時の対応（事故報告の短い表示）</label>
      <textarea id="c" rows={3} className="mt-1 w-full rounded border border-border bg-surface px-3 py-2 text-base text-ink" />
      <VoiceInputButton
        targetLabel="発生時の対応"
        compact
        loadSettings={async () => ({ enabled: true, terms: null })}
        onText={() => {}}
      />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Preview />
  </StrictMode>,
)
