// 活動一括の画面で、消した応答が返る前に次の枠を押した時、遅れて出た知らせが Command＋Z の対象にならないこと
// （2027-01-01 2回目の反証レビュー）。実行: npm test
// 本物の src/pages/DaycareActivityBulkPage.tsx を本物の React で描く。src/lib/db.ts だけを通信しない偽物に替え、
// 取り消しの応答が返る時機を試験が決める。個人情報は扱わない（人・記録はすべて架空）。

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

const pad = (n) => String(n).padStart(2, '0')
const now = new Date()
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
const plan = (id) => ({
  sched_id: `s${id}`, event_id: `e${id}`, resident_id: id, match: 'mid', dup: false, external: false, hospitalized: false,
  start_time: '09:30', end_time: '15:30', bathing: false, bath_resident_id: id, plan_rev: 1, updated_at: null,
})
const activity = (id, rid) => ({ id, resident_id: rid, day: TODAY, label: '体操', participation: 'absent', note: null, recorded_by: 1, rev: 1 })

/** 取り消しの応答待ち（送った順。呼ぶと応答が返る） */
let waiting = []
const added = []
const off = () => () => {}
globalThis.__undoKeyDb = {
  getKindInputGate: async () => ({ value: true, observed: true }),
  fetchAllResidents: async () => [1, 2].map((id) => ({ id, name: `架空${id}号`, kana: `かくう${id}`, room: `${id}`, active: true })),
  fetchDaycareDay: async () => ({ id: 1, day: TODAY, plan_source: 'supabase', plan_rev: 1, plan_updated_at: null, plan_rows: [plan(1), plan(2)], opened_by: 1, created_at: null, rev: 1 }),
  fetchDaycareActivities: async () => globalThis.__undoKeyRows,
  fetchDaycareDayState: async () => ({ on: false, arrive: '09:30', changes: [], pending: [], check: null }),
  softDeleteDaycareActivity: (a) => new Promise((done) => waiting.push({ id: a.id, answer: () => done(true) })),
  insertDaycareActivity: async (p) => {
    added.push(p)
    return { kind: 'saved', row: { ...activity(900 + added.length, p.resident_id), participation: p.participation } }
  },
  isActivityMissingError: () => false,
  isContactMissingError: () => false,
  isQueuePersisted: () => true,
  isSelfWrite: () => true,
  kindBlockedMessage: () => '',
  pendingActivityOps: () => [],
  pendingDaycareNoteMarks: () => [],
  queuePending: () => 0,
  queueSubscribe: off,
  subscribeDaycareActivityChanges: off,
  subscribeDaycareChanges: off,
  subscribeChanges: off,
  subscribeMastersChanged: off,
  cachedMyRole: () => 'office',
  canWriteMasters: () => false,
  fetchMyRole: async () => 'office',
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
        const body = [...names].map((n) => `export const ${n} = globalThis.__undoKeyDb.${n} ?? ${/^(subscribe|join|watch)/.test(n) ? '(() => () => {})' : '(async () => [])'}`)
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
  const { MemoryRouter } = await import('react-router-dom')
  const { DaycareActivityBulkPage } = await import('../src/pages/DaycareActivityBulkPage.tsx')
  R = { h, flushSync, createRoot, MemoryRouter, DaycareActivityBulkPage }
} catch (e) {
  loadError = e
}

if (!R) registerLoadFailure('活動一括の遅れて出た知らせと Command＋Z', loadError, 'この Node は型の除去か解決フックを持たない（古い Node）', { hooks: true })
else {
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
  }
  let root = null
  async function open() {
    waiting = []
    added.length = 0
    globalThis.__undoKeyRows = [activity(11, 1), activity(12, 2)]
    const box = document.createElement('div')
    document.body.appendChild(box)
    root = R.createRoot(box)
    R.flushSync(() => root.render(R.h(R.MemoryRouter, null, R.h(R.DaycareActivityBulkPage, { staff: [{ id: 1, name: '架空職員', active: true }], actorId: 1 }))))
    await settle()
    return box
  }
  const cell = (box, who) => {
    const b = box.querySelectorAll('button').find((x) => (x.getAttribute('aria-label') ?? '').startsWith(`${who}さんの体操（`))
    assert.ok(b, `${who}の枠がある: ${box.textContent.slice(0, 300)}`)
    return b
  }
  /** 指・マウスで押した時と同じ順 */
  const tap = async (el) => {
    el.dispatchEvent(miniEvent('pointerdown'))
    el.dispatchEvent(miniEvent('click', { detail: 1 }))
    await settle()
  }
  const answer = async (id) => {
    waiting.find((w) => w.id === id).answer()
    await settle()
  }
  const cmdZ = async () => {
    document.activeElement.dispatchEvent(miniEvent('keydown', { key: 'z', metaKey: true }))
    await settle()
  }

  afterEach(() => {
    R.flushSync(() => root.unmount())
    document.body.textContent = ''
    document.activeElement = document.body
  })

  describe('活動一括: 消した応答と Command＋Z', () => {
    it('消して、そのまま応答が返れば、Command＋Z で消す前の度合いに戻る', async () => {
      const box = await open()
      await tap(cell(box, '架空1号'))
      await answer(11)
      assert.match(box.textContent, /架空1号さんの活動「体操」を取り消しました/)
      await cmdZ()
      assert.deepEqual(added.map((a) => [a.resident_id, a.participation]), [[1, 'absent']])
    })

    it('応答の前に次の方の枠を押していたら、遅れて出た前の方の知らせは Command＋Z で戻らない（ボタンでは戻る）', async () => {
      const box = await open()
      await tap(cell(box, '架空1号'))
      await tap(cell(box, '架空2号'))
      await answer(11)
      assert.match(box.textContent, /架空1号さんの活動「体操」を取り消しました/)
      await cmdZ()
      assert.deepEqual(added, [])
      await tap(box.querySelectorAll('button').find((b) => b.textContent === '元に戻す'))
      assert.deepEqual(added.map((a) => a.resident_id), [1])
    })
  })
}
