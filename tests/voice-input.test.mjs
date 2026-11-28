// 音声入力（src/lib/voiceText.ts・src/lib/voiceEngine.ts）の純ロジック回帰テスト（2026-11-28）。
// 実行: npm test
//
// 本物の音声認識はヘッドレスでは動かないので、ブラウザの SpeechRecognition を偽物に差し替えて確かめる。
// 個人情報は置かない（文の例は汎用の短い文だけ）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { registerLoadFailure } from './ts-load.mjs'

let VT = null
let VE = null
let loadError = null
try {
  VT = await import('../src/lib/voiceText.ts')
  VE = await import('../src/lib/voiceEngine.ts')
} catch (e) {
  VT = null
  loadError = e
}

if (VT === null) {
  registerLoadFailure('音声入力の検証', loadError, 'この Node では TypeScript を直接読み込めないため、音声入力の検証をスキップしました（Node 22.18 以降で実行してください）。')
} else {
  const { tidyDictation, insertDictation, parseVoiceTerms, mergeVoiceTerms, applyVoiceTerms, DEFAULT_VOICE_TERMS, VOICE_TERMS_MAX } = VT

  describe('tidyDictation（確定した文を整える）', () => {
    it('日本語の間の空白を詰める', () => {
      assert.equal(tidyDictation('昼食 は 全量 摂取', []), '昼食は全量摂取')
    })
    it('英数字の間の空白は残す', () => {
      assert.equal(tidyDictation('SpO2 95', []), 'SpO2 95')
    })
    it('話した句点・読点・改行を記号にする', () => {
      assert.equal(tidyDictation('夜間良眠 句点 朝食 読点 全量', []), '夜間良眠。朝食、全量')
      assert.equal(tidyDictation('一行目 改行 二行目', []), '一行目\n二行目')
    })
    it('「まる」「てん」は普段の言葉なので記号にしない', () => {
      assert.equal(tidyDictation('まるごと点検', []), 'まるごと点検')
    })
    it('既定の言い換え表を当てる', () => {
      assert.equal(tidyDictation('エスピーオーツー 95', DEFAULT_VOICE_TERMS), 'SpO2 95')
      assert.equal(tidyDictation('体変換を実施', DEFAULT_VOICE_TERMS), '体位変換を実施')
    })
    it('置き換えた後の文字を二度置き換えない', () => {
      const terms = [{ from: 'あ', to: 'いあ' }, { from: 'い', to: 'う' }]
      assert.equal(applyVoiceTerms('あ', terms), 'いあ')
    })
    it('長い語を先に当てる', () => {
      const terms = [{ from: '変換', to: 'X' }, { from: '体変換', to: '体位変換' }]
      assert.equal(applyVoiceTerms('体変換', terms), '体位変換')
    })
    it('既定の表に、ひらがなの短い読み（ほかの言葉の中に紛れる語）を入れない', () => {
      for (const t of DEFAULT_VOICE_TERMS) {
        assert.ok(!/^[぀-ゟ]{1,4}$/.test(t.from), `紛れやすい: ${t.from}`)
        assert.ok(!/(様|さん)$/.test(t.to))
      }
    })
  })

  describe('parseVoiceTerms（施設の言い換え表）', () => {
    it('1行に「認識の語=記録の語」を読み、崩れた行を飛ばす', () => {
      const r = parseVoiceTerms('あいう=アイウ\n=空\n片側だけ=\n等号なし\n a = b ')
      assert.deepEqual(r, [{ from: 'あいう', to: 'アイウ' }, { from: 'a', to: 'b' }])
    })
    it('同じ語は後の行が勝つ', () => {
      assert.deepEqual(parseVoiceTerms('x=1\nx=2'), [{ from: 'x', to: '2' }])
    })
    it('空・文字でない値は空の表', () => {
      assert.deepEqual(parseVoiceTerms(null), [])
      assert.deepEqual(parseVoiceTerms(''), [])
    })
    it('上限を超えた分は捨てる', () => {
      const lines = Array.from({ length: VOICE_TERMS_MAX + 20 }, (_, i) => `w${i}=v${i}`).join('\n')
      assert.equal(parseVoiceTerms(lines).length, VOICE_TERMS_MAX)
    })
    it('施設の表が既定の表に勝つ', () => {
      const m = mergeVoiceTerms([{ from: 'a', to: '1' }], [{ from: 'a', to: '2' }])
      assert.deepEqual(m, [{ from: 'a', to: '2' }])
    })
  })

  describe('checkVoiceTerms（設定画面で読めない行と理由を出す）', () => {
    const { checkVoiceTerms } = VT
    it('読めない行に行の番号と理由を付け、読める行だけを表にする', () => {
      const r = checkVoiceTerms('体変換=体位変換\n\n等号なし\n=右だけ\n左だけ=\n同じ=同じ\nあ=い=う')
      assert.deepEqual(r.terms, [{ from: '体変換', to: '体位変換' }])
      assert.deepEqual(r.problems.map((p) => p.line), [3, 4, 5, 6, 7])
      assert.match(r.problems[0].reason, /「=」がありません/)
    })
    it('全角の「＝」でも読む', () => {
      assert.deepEqual(checkVoiceTerms('えすぴーおー＝SpO2').terms, [{ from: 'えすぴーおー', to: 'SpO2' }])
    })
    it('同じ語は後の行を使い、前の行に理由を付ける', () => {
      const r = checkVoiceTerms('x=1\nx=2')
      assert.deepEqual(r.terms, [{ from: 'x', to: '2' }])
      assert.deepEqual(r.problems, [{ line: 1, reason: '同じ語が 2 行目にもあります（後の行を使います）' }])
    })
    it('空の表は問題なし', () => {
      assert.deepEqual(checkVoiceTerms(''), { terms: [], problems: [] })
    })
  })

  describe('設定画面の言い換え表（VoiceTermsEditor）の守り', () => {
    it('現場のログインでは直せない・読めない行があれば保存できない・離れる前に確かめる', async () => {
      const { readFile } = await import('node:fs/promises')
      const src = await readFile(new URL('../src/components/VoiceTermsEditor.tsx', import.meta.url), 'utf8')
      assert.match(src, /const canEdit = canEditTargets\(role\)/)
      assert.match(src, /readOnly=\{!canEdit\}/)
      assert.match(src, /\{canEdit && \(/)
      assert.match(src, /disabled=\{busy \|\| !dirty \|\| checked\.problems\.length > 0 \|\| tooLong\}/)
      assert.match(src, /registerUnsaved\(\(\) => dirtyRef\.current\)/)
      const set = await readFile(new URL('../src/pages/SettingsPage.tsx', import.meta.url), 'utf8')
      assert.match(set, /<VoiceTermsEditor \/>/)
    })
    it('保存は読んだ時の更新時刻と同じ時だけ書く（ほかの端末の保存を上書きしない）', async () => {
      const { readFile } = await import('node:fs/promises')
      const db = await readFile(new URL('../src/lib/db.ts', import.meta.url), 'utf8')
      const body = db.slice(db.indexOf('export async function saveVoiceTerms'), db.indexOf('const VOICE_TERMS_CONFLICT'))
      // app_settings へは直接書かない（F40）。voice_terms だけを書く関数を呼ぶ
      assert.match(body, /sb\.rpc\('voice_terms_save', \{ p_value: value, p_prev: prevUpdatedAt \}\)/)
      assert.doesNotMatch(body, /from\('app_settings'\)/)
      assert.match(body, /if \(r === null \|\| r\.result !== 'ok'\) throw new DbError\('server', VOICE_TERMS_CONFLICT\)/)
      const mig = await readFile(new URL('../supabase/migrations/0068_voice_terms_save.sql', import.meta.url), 'utf8')
      assert.match(mig, /if not coalesce\(private\.office_writable\(\), false\) then/)
      assert.match(mig, /and s\.key = 'voice_terms'\s+and s\.updated_at = p_prev/)
      assert.match(mig, /where s\.tenant_id = v_tenant/)
      assert.match(mig, /revoke all on function public\.voice_terms_save\(text, timestamptz\) from public, anon;/)
      assert.doesNotMatch(mig, /grant (insert|update)[^;]*app_settings/)
      const back = await readFile(new URL('../supabase/rollback/0068_back.sql', import.meta.url), 'utf8')
      assert.match(back, /drop function if exists public\.voice_terms_save\(text, timestamptz\);/)
    })
  })

  describe('insertDictation（カーソルの位置へ入れる）', () => {
    it('カーソルの位置へ入れ、カーソルを後ろへ', () => {
      assert.deepEqual(insertDictation('前後', 1, 1, '中'), { body: '前中後', caret: 2 })
    })
    it('選んだ範囲は置き換える', () => {
      assert.deepEqual(insertDictation('あXい', 1, 2, 'う'), { body: 'あうい', caret: 2 })
    })
    it('位置がおかしい時は末尾へ', () => {
      assert.deepEqual(insertDictation('あ', 99, 99, 'い'), { body: 'あい', caret: 2 })
      assert.deepEqual(insertDictation('あ', NaN, NaN, 'い'), { body: 'あい', caret: 2 })
    })
    it('空の文は何も変えない', () => {
      assert.deepEqual(insertDictation('あ', 0, 0, ''), { body: 'あ', caret: 0 })
    })
  })

  describe('ブラウザ内蔵の音声認識の道具（偽物の SpeechRecognition）', () => {
    const { createWebSpeechEngine, classifySpeechError, webSpeechSupported } = VE

    function install() {
      const made = []
      class FakeSR {
        constructor() {
          this.started = 0
          made.push(this)
        }
        start() {
          this.started++
          queueMicrotask(() => this.onstart?.())
        }
        stop() {
          queueMicrotask(() => this.onend?.())
        }
        abort() {
          this.aborted = true
        }
      }
      globalThis.window = { webkitSpeechRecognition: FakeSR }
      return made
    }
    const uninstall = () => {
      delete globalThis.window
    }
    const result = (finals, interim = '') => {
      const results = finals.map((t) => Object.assign([{ transcript: t }], { isFinal: true }))
      if (interim) results.push(Object.assign([{ transcript: interim }], { isFinal: false }))
      return { resultIndex: 0, results }
    }

    it('対応していないブラウザでは道具を作らない', () => {
      uninstall()
      assert.equal(webSpeechSupported(), false)
      assert.equal(createWebSpeechEngine({ onInterim() {}, onFinal() {}, onState() {} }, { local: false }), null)
    })

    it('日本語・連続・途中の文つきで始め、確定した文と途中の文を分けて渡す', async () => {
      const made = install()
      const finals = []
      const interims = []
      const states = []
      const eng = createWebSpeechEngine(
        { onInterim: (t) => interims.push(t), onFinal: (t) => finals.push(t), onState: (s) => states.push(s) },
        { local: false },
      )
      eng.start()
      await Promise.resolve()
      const r = made[0]
      assert.equal(r.lang, 'ja-JP')
      assert.equal(r.continuous, true)
      assert.equal(r.interimResults, true)
      r.onresult(result(['夜間良眠'], 'あさ'))
      assert.deepEqual(finals, ['夜間良眠'])
      assert.equal(interims.at(-1), 'あさ')
      assert.deepEqual(states.slice(0, 2), ['starting', 'listening'])
      eng.stop()
      uninstall()
    })

    it('1回の知らせに確定が2つあっても、つないで1回だけ渡す（前の文を消さない）', () => {
      const made = install()
      const finals = []
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal: (t) => finals.push(t), onState() {} }, { local: false })
      eng.start()
      made[0].onresult(result(['朝食全量。', '水分200ml。'], 'あと'))
      assert.deepEqual(finals, ['朝食全量。水分200ml。'])
      eng.abort()
      uninstall()
    })

    it('申送の本文へ入れる側は、描画の前に続けて届いた確定を前の文の後ろへ入れる（古い本文から作り直さない）', async () => {
      const { readFile } = await import('node:fs/promises')
      const src = await readFile(new URL('../src/pages/NoteFormPage.tsx', import.meta.url), 'utf8')
      assert.match(src, /formBodyNow\.current === pending\.base && pending\.base !== pending\.body && Date\.now\(\) - pending\.at < VOICE_PENDING_MS/)
      assert.match(src, /voiceLast\.current = \{ base: formBodyNow\.current, body: next\.body, caret: next\.caret, at: Date\.now\(\) \}/)
    })

    it('ホーム画面に追加した形（iPad の standalone）を見分ける', () => {
      const { iosStandalone } = VE
      const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
      Object.defineProperty(globalThis, 'navigator', { value: { standalone: true }, configurable: true })
      assert.equal(iosStandalone(), true)
      Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
      assert.equal(iosStandalone(), false)
      if (had) Object.defineProperty(globalThis, 'navigator', had)
    })

    it('画面の部品は、端末内の認識の問い合わせ（検証用の Chrome で画面ごと落ちた）を呼ばない', async () => {
      const { readFile } = await import('node:fs/promises')
      const src = (await readFile(new URL('../src/components/VoiceInputButton.tsx', import.meta.url), 'utf8')).replace(/\/\/.*$/gm, '')
      assert.ok(!src.includes('webSpeechLocalAvailable'))
      assert.ok(!src.includes('.available('))
    })

    it('止めるボタンまでは、自分で止まっても聞き直す。止めた後は聞き直さない', async () => {
      const made = install()
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal() {}, onState() {} }, { local: false })
      eng.start()
      made[0].onend()
      assert.equal(made[0].started, 2)
      eng.stop()
      await new Promise((r) => setTimeout(r, 0))
      assert.equal(made[0].started, 2)
      uninstall()
    })

    it('止めた後は、最後の確定と終わりの知らせが届くまで stopping（その間に届いた確定は渡す）', async () => {
      const made = install()
      const states = []
      const finals = []
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal: (t) => finals.push(t), onState: (st) => states.push(st) }, { local: false })
      eng.start()
      await Promise.resolve()
      made[0].stop = () => {}
      eng.stop()
      assert.equal(states.at(-1), 'stopping')
      made[0].onresult(result(['最後の一言'], ''))
      assert.deepEqual(finals, ['最後の一言'])
      made[0].onend()
      assert.equal(states.at(-1), 'idle')
      assert.equal(made[0].started, 1)
      uninstall()
    })

    it('止めた後に終わりの知らせが来ない端末でも、待つのは決まった長さまで（受け口を外して idle）', async () => {
      const { readFile } = await import('node:fs/promises')
      const src = await readFile(new URL('../src/lib/voiceEngine.ts', import.meta.url), 'utf8')
      assert.match(src, /const STOP_WAIT_MS = 3000/)
      assert.match(src, /stopTimer = setTimeout\(\(\) => \{\s*stopTimer = null\s*quiet\(\)\s*h\.onState\('idle'\)/)
    })

    it('短い間に何度も止まる時は諦めて知らせる', () => {
      const made = install()
      const states = []
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal() {}, onState: (s) => states.push(s) }, { local: false })
      eng.start()
      for (let i = 0; i < 10; i++) made[0].onend()
      assert.equal(states.at(-1), 'error')
      uninstall()
    })

    it('マイクを断られたら止めて理由を渡す。話さなかっただけなら続ける', () => {
      const made = install()
      const errs = []
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal() {}, onState: (s, e) => s === 'error' && errs.push(e) }, { local: false })
      eng.start()
      made[0].onerror({ error: 'no-speech' })
      assert.deepEqual(errs, [])
      made[0].onerror({ error: 'not-allowed' })
      assert.deepEqual(errs, ['denied'])
      assert.equal(classifySpeechError('network'), 'network')
      uninstall()
    })

    it('端末内で認識できる時だけ processLocally を付ける', () => {
      const made = install()
      made.length = 0
      globalThis.window.webkitSpeechRecognition.prototype.processLocally = false
      const eng = createWebSpeechEngine({ onInterim() {}, onFinal() {}, onState() {} }, { local: true })
      eng.start()
      assert.equal(made[0].processLocally, true)
      eng.abort()
      assert.equal(made[0].aborted, true)
      uninstall()
    })

    it('この道具のファイルは録音しない（getUserMedia・MediaRecorder・Blob・localStorage・console を使わない）', async () => {
      const { readFile } = await import('node:fs/promises')
      for (const f of ['src/lib/voiceEngine.ts', 'src/lib/voiceText.ts', 'src/components/VoiceInputButton.tsx']) {
        const src = await readFile(new URL(`../${f}`, import.meta.url), 'utf8')
        const code = src.replace(/\/\/.*$/gm, '')
        for (const bad of ['getUserMedia', 'MediaRecorder', 'new Blob', 'localStorage', 'sessionStorage', 'console.']) {
          assert.ok(!code.includes(bad), `${f} に ${bad}`)
        }
      }
    })
  })
}
