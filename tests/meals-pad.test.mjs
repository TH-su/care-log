// 食事一覧: セルを押すと窓に 0〜10 の数字と〔完食〕が出る（2026-12-30 本人の指示）。完食ボタンは窓の中だけ・主食と副食の両方に 10
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/pages/MealsSheetPage.tsx', import.meta.url), 'utf8')
const pad = src.slice(src.indexOf('function MealPad('), src.indexOf('// ── 主食・副食の半セル'))
const row = src.slice(src.indexOf('const MealsRow = memo('), src.indexOf('// ── 画面本体'))

describe('食事一覧の窓（数字と完食）', () => {
  it('数字は 0〜10 の11段階で、窓の中に並べる', () => {
    assert.match(src, /const AMOUNTS = Array\.from\(\{ length: AMOUNT_MAX \+ 1 \}, \(_, n\) => n\)/)
    assert.match(pad, /\{AMOUNTS\.map\(\(n\) => \(/)
    assert.match(row, /<CellPopover[\s\S]*?<MealPad/)
  })
  it('〔完食〕は主食・副食の両方に 10 を入れて窓を閉じる。窓の外には置かない', () => {
    assert.match(pad, /onSave\(\{ main_amount: 10, side_amount: 10, \.\.\.eaten \}, null\)/)
    assert.equal(src.split('完食（主・副とも 10）').length, 2)
    assert.doesNotMatch(row, /完食/)
  })
  it('外出・入院・拒食の時は「食べた」に戻して送る（入れた数字が見えないままにしない）', () => {
    assert.match(pad, /const eaten: MealPatch = meal\.status == null \|\| meal\.status === 'eaten' \? \{\} : \{ status: 'eaten' \}/)
  })
  it('主食を選んで副食が空なら副食へ続け、それ以外は閉じる', () => {
    assert.match(pad, /n !== null && field === 'main_amount' && meal\.side_amount == null \? 'side_amount' : null/)
    assert.match(row, /if \(next\) openAmount\(target, next, eff\[next\]\)\s*else closeEdit\(true\)/)
  })
  it('端末の画面キーボードは出さない（窓が隠れるため）。物理キーボードの入力欄は残す', () => {
    assert.match(src.slice(src.indexOf('function AmountInput(')), /inputMode="none"/)
  })
})
