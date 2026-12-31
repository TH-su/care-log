// 施設のバイタルの欄を押した時に、テンキーの窓が欄のそばに出ることの見張り（2026-12-31 本人の指示）。
// それまでの「数字のキーボードで開く」（2026-11-17）は、窓と重なるので置き換えた。実行: npm test。個人情報は置かない。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const sheet = read('../src/components/sheet.tsx')
const list = read('../src/pages/VitalsSheetPage.tsx')
const bulk = read('../src/pages/VitalsGridPage.tsx')
const pad = read('../src/components/VitalPad.tsx')
const pop = read('../src/components/CellPopover.tsx')

describe('施設のバイタルのテンキーの窓', () => {
  it('一覧の欄は窓を出し、端末の画面キーボードは出さない（パソコンのキーボードの入力欄は残す）', () => {
    assert.match(sheet, /<input\s+ref=\{inputRef\}\s+type="text"\s+inputMode=\{inputMode\}/)
    assert.match(list, /inputMode="none"[\s\S]{0,200}pad=\{\(api\) => \(\s*<VitalCellPad/)
  })
  it('一括の画面は下に固定せず、一覧と同じテンキーを窓に出す', () => {
    assert.doesNotMatch(bulk, /fixed inset-x-0 bottom/)
    assert.match(bulk, /<CellPopover[\s\S]{0,900}<VitalPadHead[\s\S]{0,500}<VitalPad field=\{sel\.field\} onKey=\{onKey\} compact>/)
  })
  it('窓の外を押すと、入れた値を確定して閉じる', () => {
    assert.match(pop, /window\.addEventListener\('pointerdown', onPointer, true\)/)
    assert.match(pad, /onClose=\{\(\) => api\.finish\(api\.draft, false\)\}/)
    assert.match(bulk, /<CellPopover[\s\S]{0,200}onClose=\{\(\) => closeKeypad\(edit\)\}/)
  })
  it('Tab は窓のボタンで止まらず隣の欄へ進む', () => {
    assert.match(pad, /<VitalPad field=\{field\} onKey=\{press\} compact skipTab>\s*<VitalPadSide skipTab/)
  })
})
