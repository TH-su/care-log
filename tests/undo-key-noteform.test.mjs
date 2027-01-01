// 申し送りの登録の画面で、登録した後に次の文を書き始めてから Command＋Z を押しても、登録済みの申し送りが消えないこと
// （2027-01-01 反証レビュー）。実行: npm test
// 本物の src/pages/NoteFormPage.tsx を本物の React で描く。src/lib/db.ts だけを通信しない偽物に替える。
// 個人情報は扱わない（人・文はすべて架空）。

import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerLoadFailure } from './ts-load.mjs'
import { installMiniDom, miniEvent } from './mini-dom.mjs'

process.env.NODE_ENV = 'production'
const document = installMiniDom()
const store = new Map()
globalThis.localStorage = window.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
}
window.setInterval = (...a) => globalThis.setInterval(...a)
window.clearInterval = (id) => globalThis.clearInterval(id)

/** db.ts の偽物が呼ぶ関数（名前 → 関数）。書いていない名前は空の一覧を返す */
const calls = { insert: [], remove: [] }
globalThis.__undoKeyDb = {
  getNativeInputGate: async () => ({ value: true, observed: true }),
  fetchStaff: async () => [{ id: 1, name: '架空一号', active: true }],
  subscribeMastersChanged: () => () => {},
  joinNotePresence: () => ({ update() {}, stop() {} }),
  isQueuePersisted: () => true,
  isNoteRpcMissing: () => false,
  noteDeleted: () => true,
  fetchVoiceInputSettings: async () => ({ enabled: false, terms: null }),
  insertNote: async (p) => {
    calls.insert.push(p)
    return { ...p, id: 900 + calls.insert.length, rev: 1 }
  },
  deleteNote: async (ref) => {
    calls.remove.push(ref.id)
    return {}
  },
}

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
      const src = () => readFileSync(new URL(url), 'utf8')
      if (url.endsWith('/src/lib/db.ts')) {
        const names = new Set([...src().matchAll(/^export (?:async )?(?:function|const|let) (\w+)/gm)].map((m) => m[1]))
        const body = [...names].map((n) => `export const ${n} = globalThis.__undoKeyDb.${n} ?? (async () => [])`)
        return { format: 'module', source: `${body.join('\n')}\nexport class DbError extends Error {}\n`, shortCircuit: true }
      }
      if (!url.endsWith('.tsx')) return next(url, context)
      const source = ts.transpileModule(src(), { compilerOptions: { module: 'ESNext', target: 'ES2022', jsx: 'react-jsx' } }).outputText
      return { format: 'module', source, shortCircuit: true }
    },
  })
  const { createElement: h } = (await import('react')).default
  const { flushSync } = (await import('react-dom')).default
  const { createRoot } = (await import('react-dom/client')).default
  const { NoteFormPage } = await import('../src/pages/NoteFormPage.tsx')
  R = { h, flushSync, createRoot, NoteFormPage }
} catch (e) {
  loadError = e
}

if (!R) registerLoadFailure('申し送りの登録の後の Command＋Z', loadError, 'この Node は型の除去か解決フックを持たない（古い Node）', { hooks: true })
else {
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
  }
  let root = null

  /** 画面を開き、書きかけ（夜勤・全体あて・記入者なし）を登録して「登録しました」を出す */
  async function openAndSubmit(submit = (form) => form.dispatchEvent(miniEvent('submit'))) {
    calls.insert.length = 0
    calls.remove.length = 0
    store.clear()
    store.set('cl_draftNote', JSON.stringify({ v: 1, savedAt: Date.now(), shift: 'night', targetPicked: true, residentId: null, body: '登録する架空の文' }))
    const box = document.createElement('div')
    document.body.appendChild(box)
    root = R.createRoot(box)
    R.flushSync(() => root.render(R.h(R.NoteFormPage)))
    await settle()
    // 「書きかけを復元しました」の窓を閉じて続ける
    tap(box.querySelectorAll('button').find((b) => b.textContent === 'キャンセル'))
    await settle()
    submit(box.querySelector('form'))
    await settle()
    assert.equal(calls.insert.length, 1, '登録が1回送られる')
    assert.match(box.textContent, /登録しました/)
    return box
  }
  const body = (box) => box.querySelector('textarea').value
  const cmdZ = () => document.activeElement.dispatchEvent(miniEvent('keydown', { key: 'z', metaKey: true }))
  /** 人が押した時と同じ順（pointerdown → click） */
  const tap = (el) => {
    el.dispatchEvent(miniEvent('pointerdown'))
    el.click()
  }

  afterEach(() => {
    R.flushSync(() => root.unmount())
    document.body.textContent = ''
    document.activeElement = document.body
  })

  describe('申し送りの登録の後の Command＋Z', () => {
    it('登録の直後なら、取り消して入力をフォームに戻す', async () => {
      const box = await openAndSubmit()
      cmdZ()
      await settle()
      assert.deepEqual(calls.remove, [901])
      assert.equal(body(box), '登録する架空の文')
    })

    it('登録のボタンを click だけで押しても（読み上げソフトなど）、その click で外れず、直後なら取り消せる', async () => {
      const box = await openAndSubmit((form) => {
        const b = form.querySelectorAll('button').find((x) => x.textContent === '登録する')
        // ブラウザと同じく、送信のボタンの click の後に submit が起きる
        b.click()
        form.dispatchEvent(miniEvent('submit'))
      })
      cmdZ()
      await settle()
      assert.deepEqual(calls.remove, [901])
      assert.equal(body(box), '登録する架空の文')
    })

    it('登録の後に定型句を押したら、登録済みの申し送りを消さず、書きかけも残す', async () => {
      const box = await openAndSubmit()
      const before = body(box)
      const legend = box.querySelectorAll('legend').find((l) => /の定型句$/.test(l.textContent))
      // 「＿」の無い文（本文欄へフォーカスが移らない＝欄の守りが効かない）を選ぶ
      const phrase = legend.parentNode.querySelectorAll('button').find((b) => !/＿|書き足す/.test(b.textContent))
      tap(phrase)
      await settle()
      const written = body(box)
      assert.notEqual(written, before)
      assert.notEqual(document.activeElement.nodeName, 'TEXTAREA')
      cmdZ()
      await settle()
      assert.deepEqual(calls.remove, [])
      assert.equal(body(box), written)
      // ボタンは今までどおり効く
      tap(box.querySelectorAll('button').find((b) => b.textContent === '元に戻す'))
      await settle()
      assert.deepEqual(calls.remove, [901])
    })
  })
}
