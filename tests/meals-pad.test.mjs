// 食事の窓（2026-12-30 本人の指示）: 主食・副食のどちらを押しても、主食・副食の 0〜10 が左右に並ぶ1つの窓が開く。
// 押すとすぐ保存して色が変わり、窓の外を押すと閉じる。施設だけ窓の中に〔完食〕（主食・副食とも 10）を置く
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const pad = read('../src/components/MealPad.tsx')
const pop = read('../src/components/CellPopover.tsx')
const sheet = read('../src/pages/MealsSheetPage.tsx')
const dc = read('../src/pages/DaycareLunchColumns.tsx')

describe('食事の窓', () => {
  it('主食・副食を左右2列に並べ、どちらも 10〜0 の11個と〔消す〕を出す。選んだ数字は色と aria-pressed で示す', () => {
    assert.match(pad, /PAD_AMOUNTS: readonly number\[\] = \[10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0\]/)
    assert.match(pad, /grid grid-cols-2/)
    assert.match(pad, /aria-pressed=\{value === n\}/)
    assert.match(pad, /\$\{value === n \? ON : OFF\}/)
  })
  it('施設とデイは同じ窓を使い、〔完食〕を窓に出すのは施設だけ', () => {
    assert.match(sheet, /<MealPad[\s\S]*?onFull=\{/)
    assert.match(dc, /<MealPad/)
    assert.doesNotMatch(dc, /onFull/)
  })
  it('施設の〔完食〕は主食・副食の両方に 10 を入れて閉じる。外出・入院・拒食の時は「食べた」に戻す', () => {
    assert.match(sheet, /\{ main_amount: AMOUNT_MAX, side_amount: AMOUNT_MAX, \.\.\.\(absentStatus \? \{ status: 'eaten' \} : \{\}\) \}[\s\S]{0,160}closeEdit\(true\)/)
    assert.match(sheet, /\{ \[f\]: n, \.\.\.\(absentStatus \? \{ status: 'eaten' \} : \{\}\) \}/)
  })
  it('数字を選んでも窓は閉じない。窓の外を押すと閉じる', () => {
    assert.match(sheet, /openAmount\(target, f, n\)\n\s*\}\}\n\s*onFull/)
    assert.match(pop, /window\.addEventListener\('pointerdown', onPointer, true\)/)
  })
  it('端末の画面キーボードは出さない（窓が隠れるため）。物理キーボードの入力欄は残す', () => {
    assert.match(sheet.slice(sheet.indexOf('function AmountInput(')), /inputMode="none"/)
  })
  it('施設は窓を開いている間、主食・副食の2マスをまとめて1つの枠で囲み、片方だけの枠は出さない（2026-12-31 本人の指示）', () => {
    assert.match(sheet, /\$\{editing \? ' cl-meal-open' : ''\}/)
    const css = read('../src/styles/sheet.css')
    assert.match(css, /\.cl-meal-open\.cl-meal-open\.cl-meal-open \{\s*outline: 3px solid var\(--c-focus\);/)
    assert.match(css, /\.cl-meal-open input:focus-visible \{\s*outline: none;\s*box-shadow: none;/)
  })
})
