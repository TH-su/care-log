// メニューへ渡す要注意の人数の控え（src/lib/menuAlertCount.ts）
import test from 'node:test'
import assert from 'node:assert/strict'
import { MENU_ALERT_KEY, menuAlertText, writeMenuAlertCount } from '../src/lib/menuAlertCount.ts'

const C = { day: '2026-12-25', nowMin: 9 * 60 + 5, count: 3, danger: 1 }
function withStore(init, fn) {
  const m = new Map(Object.entries(init))
  globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
  try { fn() } finally { delete globalThis.localStorage }
  return m
}

test('人数・危険・日付・時刻だけを残す', () => {
  assert.equal(menuAlertText(C), '{"v":1,"at":"2026-12-25","hm":"9:05","n":3,"d":1}')
  assert.equal(withStore({}, () => writeMenuAlertCount(C)).get(MENU_ALERT_KEY), menuAlertText(C))
})
test('現場の端末では書かない', () => {
  assert.equal(withStore({ su_device_role: 'field' }, () => writeMenuAlertCount(C)).has(MENU_ALERT_KEY), false)
})
test('保存できない端末でも例外を出さない', () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error('full') } }
  try { assert.doesNotThrow(() => writeMenuAlertCount(C)) } finally { delete globalThis.localStorage }
})
