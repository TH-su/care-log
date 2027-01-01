// Command＋Z（Windows は Ctrl＋Z）で、出ている知らせの「元に戻す」を押せること（2027-01-01 本人指示）。
// 実行: npm test
// 本物の src/components/ui.tsx（useToast・useToastHost・ModalShell）を本物の React で描き、キーを押した結果だけを見る
// （戻す関数が何回呼ばれたか・知らせが消えたか・ブラウザの文字の取り消しを止めていないか）。DOM は tests/mini-dom.mjs。
// 個人情報は扱わない（文はすべて架空）。

import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerLoadFailure } from './ts-load.mjs'
import { installMiniDom, miniEvent } from './mini-dom.mjs'

// react-dom の本番の版を使う（開発の版は DOM をもっと広く使うため）。この試験のプロセスだけに効く
process.env.NODE_ENV = 'production'
const document = installMiniDom()

let R = null
let loadError = null
try {
  const { registerHooks } = await import('node:module')
  const { default: ts } = await import('typescript')
  registerHooks({
    resolve(specifier, context, next) {
      if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
        for (const ext of ['.ts', '.tsx']) {
          try {
            return next(specifier + ext, context)
          } catch {
            // 次の拡張子を試す
          }
        }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (!url.endsWith('.tsx')) return next(url, context)
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: 'ESNext', target: 'ES2022', jsx: 'react-jsx' },
      }).outputText
      return { format: 'module', source, shortCircuit: true }
    },
  })
  const { default: React } = await import('react')
  const { flushSync } = await import('react-dom')
  const { createRoot } = await import('react-dom/client')
  const ui = await import('../src/components/ui.tsx')
  const { CellPopover } = await import('../src/components/CellPopover.tsx')
  const { VoiceInputButton } = await import('../src/components/VoiceInputButton.tsx')
  const undoKey = await import('../src/lib/undoKey.ts')
  R = { CellPopover, VoiceInputButton, seq: () => undoKey.undoActionSeq(), h: React.createElement, React, flushSync, createRoot, ...ui }
} catch (e) {
  loadError = e
}

if (!R) registerLoadFailure('Command＋Z で「元に戻す」', loadError, 'この Node は型の除去か解決フックを持たない（古い Node）', { hooks: true })
else {
  const { h, flushSync, createRoot } = R
  const roots = new Set()

  /** 描き直しと effect が終わるまで待つ（時計は差し替えていても setImmediate は本物） */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  }

  /** 画面を1つ描く。戻り値の show で知らせを出す。hook で useToast / useToastHost を選ぶ */
  async function mount({ hook = R.useToast, extra = null, drawToast = true } = {}) {
    const box = document.createElement('div')
    document.body.appendChild(box)
    const root = createRoot(box)
    const api = { show: null }
    function Screen({ draw, children }) {
      const { toast, show } = hook()
      api.show = show
      return h('div', null, h('p', null, '本文'), children, draw ? toast : null)
    }
    const draw = (d, children) => flushSync(() => root.render(h(Screen, { draw: d }, children)))
    draw(drawToast, extra)
    const entry = {
      unmount() {
        if (!roots.delete(entry)) return
        flushSync(() => root.unmount())
        document.body.removeChild(box)
      },
    }
    roots.add(entry)
    await settle()
    return {
      box,
      unmount: entry.unmount,
      redraw: async (d, children = extra) => {
        draw(d, children)
        await settle()
      },
      show: async (msg, undo, opts) => {
        api.show(msg, undo, opts)
        await settle()
      },
      text: () => box.textContent,
      button: (label) => box.querySelectorAll('button').find((b) => b.textContent === label || b.getAttribute('aria-label') === label) ?? null,
    }
  }

  /** キーを押す（戻り値は押したイベント） */
  function press(props = {}, target = document.activeElement) {
    const ev = miniEvent('keydown', { key: 'z', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, repeat: false, ...props })
    target.dispatchEvent(ev)
    return ev
  }
  const cmdZ = (target) => press({ metaKey: true }, target)

  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
  afterEach(() => {
    for (const r of [...roots]) r.unmount()
    mock.timers.reset()
    document.activeElement = document.body
  })

  for (const [name, hook] of [
    ['useToast', R.useToast],
    ['useToastHost', R.useToastHost],
  ]) {
    describe(`Command＋Z で「元に戻す」（${name}）`, () => {
      for (const [label, props] of [
        ['Command＋Z', { metaKey: true }],
        ['Ctrl＋Z', { ctrlKey: true }],
        ['CapsLock の大文字 Z', { metaKey: true, key: 'Z' }],
      ]) {
        it(`${label}: 戻す関数が1回だけ呼ばれ、知らせが消える`, async () => {
          const undo = mock.fn()
          const s = await mount({ hook })
          await s.show('記録しました', undo)
          assert.match(s.text(), /記録しました/)
          const ev = press(props)
          await settle()
          assert.equal(undo.mock.callCount(), 1)
          assert.equal(ev.defaultPrevented, true)
          assert.doesNotMatch(s.text(), /記録しました/)
          press(props)
          assert.equal(undo.mock.callCount(), 1)
        })
      }

      it('描き直しを待たずに続けて2回押しても1回だけ', async () => {
        const undo = mock.fn()
        const s = await mount({ hook })
        await s.show('記録しました', undo)
        cmdZ()
        cmdZ()
        await settle()
        assert.equal(undo.mock.callCount(), 1)
      })

      it('ボタンは今までどおり1回で戻り、その後のキーは働かない', async () => {
        const undo = mock.fn()
        const s = await mount({ hook })
        await s.show('記録しました', undo)
        s.button('元に戻す').click()
        await settle()
        assert.equal(undo.mock.callCount(), 1)
        assert.doesNotMatch(s.text(), /記録しました/)
        assert.equal(cmdZ().defaultPrevented, false)
        assert.equal(undo.mock.callCount(), 1)
      })

      it('8秒たって消えた後は働かない（消える直前までは出ている）', async () => {
        const undo = mock.fn()
        const s = await mount({ hook })
        await s.show('記録しました', undo)
        mock.timers.tick(7999)
        await settle()
        assert.match(s.text(), /記録しました/)
        mock.timers.tick(1)
        await settle()
        assert.doesNotMatch(s.text(), /記録しました/)
        assert.equal(cmdZ().defaultPrevented, false)
        assert.equal(undo.mock.callCount(), 0)
      })

      it('✕で閉じた後・画面を離れた後は働かない', async () => {
        const undo = mock.fn()
        const s = await mount({ hook })
        await s.show('記録しました', undo)
        s.button('通知を閉じる').click()
        await settle()
        assert.equal(cmdZ().defaultPrevented, false)
        await s.show('もう1件', undo)
        s.unmount()
        await settle()
        assert.equal(cmdZ().defaultPrevented, false)
        assert.equal(undo.mock.callCount(), 0)
      })
    })
  }

  describe('Command＋Z が働かない時', () => {
    for (const [label, make] of [
      ['INPUT', () => h('input', { id: 'f', type: 'text' })],
      ['TEXTAREA', () => h('textarea', { id: 'f' })],
      ['SELECT', () => h('select', { id: 'f' })],
      ['contentEditable の中', () => h('div', { contentEditable: 'true', suppressContentEditableWarning: true }, h('b', { id: 'f' }, '文'))],
    ]) {
      it(`${label} で押した時は、ブラウザの文字の取り消しに任せる`, async () => {
        const undo = mock.fn()
        const s = await mount({ extra: make() })
        await s.show('記録しました', undo)
        const field = s.box.querySelector('[id="f"]')
        // 押した場所が欄の時と、フォーカスだけが欄にある時の両方
        assert.equal(cmdZ(field).defaultPrevented, false)
        field.focus()
        assert.equal(cmdZ(document.body).defaultPrevented, false)
        await settle()
        assert.equal(undo.mock.callCount(), 0)
        assert.match(s.text(), /記録しました/)
        // 欄の外へ出れば働く
        document.activeElement = document.body
        cmdZ()
        assert.equal(undo.mock.callCount(), 1)
      })
    }

    for (const [label, props] of [
      ['Shift＋Command＋Z', { metaKey: true, shiftKey: true }],
      ['Alt＋Command＋Z', { metaKey: true, altKey: true }],
      ['変換中', { metaKey: true, isComposing: true }],
      ['押しっぱなしの繰り返し', { metaKey: true, repeat: true }],
      ['Z だけ', {}],
      ['Command＋X', { metaKey: true, key: 'x' }],
      ['ほかの部品が先に受けたキー', { metaKey: true, defaultPrevented: true }],
      ['key の無いイベント', { metaKey: true, key: undefined }],
    ]) {
      it(label, async () => {
        const undo = mock.fn()
        const s = await mount()
        await s.show('記録しました', undo)
        const before = props.defaultPrevented ?? false
        assert.equal(press(props).defaultPrevented, before)
        await settle()
        assert.equal(undo.mock.callCount(), 0)
        assert.match(s.text(), /記録しました/)
      })
    }

    it('窓（ModalShell）が開いている間。閉じれば働く', async () => {
      const undo = mock.fn()
      const modal = (open) => h(R.ModalShell, { open, label: '窓', onClose() {} }, h('p', null, '窓の中'))
      const s = await mount({ extra: modal(true) })
      await s.show('記録しました', undo)
      assert.match(s.text(), /窓の中/)
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
      await s.redraw(true, modal(false))
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })

    it('開いている dialog がある間。閉じた dialog は妨げない', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('dialog', { open: true }) })
      await s.show('記録しました', undo)
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
      await s.redraw(true, h('dialog', { open: false }))
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })

    it('「元に戻す」の無い知らせだけの時', async () => {
      const s = await mount()
      await s.show('保存しました')
      assert.equal(cmdZ().defaultPrevented, false)
      await settle()
      assert.match(s.text(), /保存しました/)
    })

    it('知らせを画面に描いていない時（見えない物は戻さない）。描けば働く', async () => {
      const undo = mock.fn()
      const s = await mount({ drawToast: false })
      await s.show('記録しました', undo)
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
      await s.redraw(true)
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })
  })

  describe('知らせが2つ以上の時', () => {
    it('後に出た1つだけを戻し、もう1回押すと残りの1つを戻す', async () => {
      const first = mock.fn()
      const second = mock.fn()
      // 描いた順と出した順を逆にする（描いた順で選んでいないことを見る）
      const b = await mount()
      const a = await mount({ hook: R.useToastHost })
      await a.show('先の知らせ', first)
      await b.show('後の知らせ', second)
      cmdZ()
      await settle()
      assert.deepEqual([first.mock.callCount(), second.mock.callCount()], [0, 1])
      assert.match(a.text(), /先の知らせ/)
      assert.doesNotMatch(b.text(), /後の知らせ/)
      cmdZ()
      await settle()
      assert.deepEqual([first.mock.callCount(), second.mock.callCount()], [1, 1])
      assert.equal(cmdZ().defaultPrevented, false)
    })

    it('後の画面を離れたら、残っている方を戻す', async () => {
      const first = mock.fn()
      const second = mock.fn()
      const a = await mount()
      const b = await mount()
      await a.show('先の知らせ', first)
      await b.show('後の知らせ', second)
      b.unmount()
      await settle()
      cmdZ()
      assert.deepEqual([first.mock.callCount(), second.mock.callCount()], [1, 0])
    })

    it('同じ画面で知らせが置き換わったら、新しい方だけを戻す', async () => {
      const old = mock.fn()
      const next = mock.fn()
      const s = await mount()
      await s.show('前の知らせ', old)
      await s.show('新しい知らせ', next)
      cmdZ()
      await settle()
      cmdZ()
      assert.deepEqual([old.mock.callCount(), next.mock.callCount()], [0, 1])
      // 「元に戻す」の無い知らせに置き換わった時は、前の分も戻さない
      await s.show('前の知らせ', old)
      await s.show('保存しました')
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(old.mock.callCount(), 0)
    })

    it('キーの受け手は document に1つだけで、全部の画面を離れたら残らない', async () => {
      const base = document.listenerCount('keydown')
      const a = await mount()
      const b = await mount({ hook: R.useToastHost })
      await a.show('先の知らせ', () => {})
      await b.show('後の知らせ', () => {})
      assert.equal(document.listenerCount('keydown'), base + 1)
      a.unmount()
      b.unmount()
      await settle()
      assert.equal(document.listenerCount('keydown'), base)
      assert.equal(base, 0)
    })
  })

  describe('知らせの後に別の操作をしたら働かない（直前の操作でない記録を戻さない・反証レビュー 2027-01-01）', () => {
    const fire = (type, target, props = {}) => target.dispatchEvent(miniEvent(type, props))
    for (const [label, act] of [
      ['別の場所を押した', (s) => fire('pointerdown', s.box.querySelector('[id="other"]'))],
      ['別のキーを打った', () => press({ key: '5' })],
      ['欄に文字が入った', (s) => fire('input', s.box.querySelector('[id="f"]'))],
      ['変換を始めた', (s) => fire('compositionstart', s.box.querySelector('[id="f"]'))],
      ['Command＋Shift＋Z を押した', () => press({ metaKey: true, shiftKey: true })],
    ]) {
      it(`${label}: キーは働かず、知らせとボタンは今までどおり`, async () => {
        const undo = mock.fn()
        const s = await mount({ extra: h('div', null, h('button', { id: 'other', type: 'button' }, '別'), h('input', { id: 'f', type: 'text' })) })
        await s.show('記録しました', undo)
        act(s)
        assert.equal(cmdZ().defaultPrevented, false)
        await settle()
        assert.equal(undo.mock.callCount(), 0)
        assert.match(s.text(), /記録しました/)
        s.button('元に戻す').click()
        await settle()
        assert.equal(undo.mock.callCount(), 1)
        // 次に出た知らせでは、また働く
        await s.show('もう1件', undo)
        cmdZ()
        assert.equal(undo.mock.callCount(), 2)
      })
    }

    it('別の操作で、出ている2つとも外れる', async () => {
      const first = mock.fn()
      const second = mock.fn()
      const a = await mount()
      const b = await mount()
      await a.show('先の知らせ', first)
      await b.show('後の知らせ', second)
      fire('pointerdown', document.body)
      cmdZ()
      cmdZ()
      assert.deepEqual([first.mock.callCount(), second.mock.callCount()], [0, 0])
    })

    it('知らせのボタンの上で押しただけでは外れない', async () => {
      const undo = mock.fn()
      const s = await mount()
      await s.show('記録しました', undo)
      fire('pointerdown', s.button('元に戻す'))
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })

    for (const key of ['Meta', 'Control', 'Shift', 'Alt', 'CapsLock']) {
      it(`修飾キーだけ（${key}）では外れず、続く Z で戻る`, async () => {
        const undo = mock.fn()
        const s = await mount()
        await s.show('記録しました', undo)
        press({ key })
        cmdZ()
        assert.equal(undo.mock.callCount(), 1)
      })
    }

    it('知らせを出した操作の続きで届く、チェックの input では外れない', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('input', { id: 'f', type: 'checkbox' }) })
      const box = s.box.querySelector('[id="f"]')
      box.type = 'checkbox'
      await s.show('記録しました', undo)
      fire('input', box)
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })

    it('テンキー（data-undo-block）が出ている間は、ボタンにフォーカスがあっても働かない', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('section', { 'data-undo-block': '' }, h('button', { id: 'key5', type: 'button' }, '5')) })
      await s.show('記録しました', undo)
      s.box.querySelector('[id="key5"]').focus()
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
      const page = readFileSync(new URL('../src/pages/DaycareVitalsMealsPage.tsx', import.meta.url), 'utf8')
      assert.match(page, /aria-label="テンキー"[^>]*>\s*(?:\{\/\*[^\n]*\*\/\}\s*)?<div data-undo-block=""/)
    })

    it('小窓（CellPopover）が開いている間は働かない', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('div', null, h(R.CellPopover, { label: '小窓', onClose() {} }, h('button', { type: 'button' }, '選ぶ'))) })
      await s.show('記録しました', undo)
      s.button('選ぶ').focus()
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
      document.activeElement = document.body
      await s.redraw(true, null)
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })

    it('聞き取り中の音声の文が欄に入ったら外れる（ボタンを押さずに文が変わる道）', async () => {
      let rec = null
      window.SpeechRecognition = class {
        constructor() {
          rec = this
        }
        start() {
          this.onstart?.()
        }
        stop() {}
        abort() {}
      }
      try {
        const undo = mock.fn()
        const got = []
        const s = await mount({
          extra: h(R.VoiceInputButton, { onText: (t) => got.push(t), targetLabel: '本文', loadSettings: async () => ({ enabled: true, terms: null }) }),
        })
        s.button('音声入力で本文に入れる').click()
        await settle()
        await s.show('記録しました', undo)
        rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: '話した文' }], { isFinal: true })] })
        await settle()
        assert.equal(got.length, 1)
        cmdZ()
        assert.equal(undo.mock.callCount(), 0)
      } finally {
        delete window.SpeechRecognition
      }
    })

    it('戻すキーの受け手は、全部の知らせが対象から外れたら残らない。操作を数える受け手は window に1組だけで、増えも減りもしない', async () => {
      const types = ['pointerdown', 'keydown', 'input', 'compositionstart', 'click']
      const watching = () => types.map((t) => window.listenerCount(t))
      const undoKeys = () => document.listenerCount('keydown')
      assert.deepEqual([undoKeys(), ...watching()], [0, 1, 1, 1, 1, 1]) // ここまでの試験の分も残っていない
      const s = await mount()
      await s.show('記録しました', () => {})
      assert.deepEqual([undoKeys(), ...watching()], [1, 1, 1, 1, 1, 1])
      fire('pointerdown', document.body)
      assert.deepEqual([undoKeys(), ...watching()], [0, 1, 1, 1, 1, 1])
      await s.show('もう1件', () => {})
      s.unmount()
      assert.deepEqual([undoKeys(), ...watching()], [0, 1, 1, 1, 1, 1])
    })

    it('読み上げソフトなどの click だけの操作でも外れる', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('button', { id: 'other', type: 'button' }, '別') })
      await s.show('記録しました', undo)
      s.box.querySelector('[id="other"]').click()
      assert.equal(cmdZ().defaultPrevented, false)
      assert.equal(undo.mock.callCount(), 0)
    })
  })

  describe('応答が遅れて、次の操作の後に出た知らせ（since・2回目の反証レビュー 2027-01-01）', () => {
    const down = (el) => el.dispatchEvent(miniEvent('pointerdown'))
    const tap = (el) => {
      down(el)
      el.dispatchEvent(miniEvent('click', { detail: 1 }))
    }
    /** A を押すと番号を取り、answer() で知らせが出る画面 */
    async function screen() {
      const undo = mock.fn()
      let since = null
      const a = h('button', { id: 'a', type: 'button', onClick: () => (since = R.seq()) }, 'A')
      const s = await mount({ extra: h('div', null, a, h('button', { id: 'b', type: 'button' }, 'B'), h('input', { id: 'f', type: 'text' })) })
      const el = (id) => s.box.querySelector(`[id="${id}"]`)
      return { s, undo, el, answer: () => s.show('Aを記録しました', undo, { since }) }
    }

    for (const [label, other] of [
      ['B を押した', ({ el }) => tap(el('b'))],
      ['B を click だけで押した', ({ el }) => el('b').click()],
      ['別のキーを打った', () => press({ key: '5' })],
      ['欄に文字が入った', ({ el }) => el('f').dispatchEvent(miniEvent('input'))],
      ['変換を始めた', ({ el }) => el('f').dispatchEvent(miniEvent('compositionstart'))],
    ]) {
      it(`A を押す → ${label} → A の知らせが出る: キーでは戻らず、ボタンは効く`, async () => {
        const x = await screen()
        tap(x.el('a'))
        other(x)
        await x.answer()
        assert.match(x.s.text(), /Aを記録しました/)
        assert.equal(cmdZ().defaultPrevented, false)
        assert.equal(x.undo.mock.callCount(), 0)
        x.s.button('元に戻す').click()
        await settle()
        assert.equal(x.undo.mock.callCount(), 1)
      })
    }

    for (const [label, act] of [
      ['押す', (x) => tap(x.el('a'))],
      ['click だけ', (x) => x.el('a').click()],
    ]) {
      it(`A を${label} → すぐ応答: 今までどおりキーで戻る`, async () => {
        const x = await screen()
        act(x)
        press({ key: 'Meta' }) // 修飾キーの先押しは別の操作に数えない
        await x.answer()
        cmdZ()
        assert.equal(x.undo.mock.callCount(), 1)
      })
    }

    for (const [label, id, calls] of [
      ['何も無い所を押して確定した（続く click も同じ1回）: キーで戻る', 'blank', 1],
      ['別のボタンを押して確定した（そのボタンの操作が続く）: キーでは戻らない', 'b', 0],
    ]) {
      it(`欄の外の押し始めで保存が走る画面で、${label}`, async () => {
        const undo = mock.fn()
        let since = null
        // 欄の確定（blur）は、次に押した所の押し始めの直後に起きる
        const s = await mount({ extra: h('div', { role: 'region', tabIndex: -1, onPointerDown: () => (since = R.seq()) }, h('span', { id: 'blank' }, '空き'), h('button', { id: 'b', type: 'button' }, h('span', { id: 'b-in' }, 'B'))) })
        tap(s.box.querySelector(`[id="${id === 'b' ? 'b-in' : id}"]`))
        await s.show('Aを記録しました', undo, { since })
        cmdZ()
        assert.equal(undo.mock.callCount(), calls)
      })
    }

    it('前の知らせを Command＋Z で戻しても、応答を待っている次の知らせは外れない', async () => {
      const x = await screen()
      const first = mock.fn()
      const other = await mount()
      tap(x.el('a'))
      await other.show('先の知らせ', first)
      cmdZ()
      assert.equal(first.mock.callCount(), 1)
      await x.answer()
      cmdZ()
      assert.equal(x.undo.mock.callCount(), 1)
    })

    it('since を渡さない呼び出しは、今までどおり出た時から対象になる', async () => {
      const undo = mock.fn()
      const s = await mount({ extra: h('button', { id: 'b', type: 'button' }, 'B') })
      tap(s.box.querySelector('[id="b"]'))
      await s.show('記録しました', undo)
      cmdZ()
      assert.equal(undo.mock.callCount(), 1)
    })
  })

  it('戻す関数がすぐ次の知らせを出しても、その知らせは残る（ボタンと同じ）', async () => {
    const s = await mount()
    let show = null
    await s.show('記録しました', () => show('元に戻しました'))
    show = s.show
    cmdZ()
    await settle()
    assert.match(s.text(), /元に戻しました/)
  })
}
