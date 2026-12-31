// 食事一括（/record/meals）の〔完食〕（2026-12-31）: 1回押すと、いま選んでいる食事の主食・副食とも 10 で保存する。
// 言葉・押した印・送る値・判定はデイの昼食の〔完食〕と同じ（同じ純関数を使い、判定を二重に持たない）。
// 施設の食事一覧（/sheet/meals）は、マスを押して開く窓の中の〔完食〕（tests/meals-pad.test.mjs）のまま
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const grid = read('../src/pages/MealsGridPage.tsx')
const person = read('../src/lib/daycarePerson.ts')
const btn = grid.slice(grid.indexOf('trailing={'), grid.indexOf('label="副食"'))

describe('食事一括の〔完食〕', () => {
  it('判定と送る値はデイの昼食と同じ純関数を使う（この画面に別の判定を書かない）', () => {
    assert.match(grid, /import \{ isLunchFull, lunchFullPatch \} from '\.\.\/lib\/daycarePerson'/)
    assert.match(grid, /const full = isLunchFull\(\{ main_amount: main, side_amount: side, status \}\)/)
    assert.match(grid, /saveMeal\(residentId, lunchFullPatch\(status\) as MealPatch, slotRef\.current, false, \{ main_amount: main, side_amount: side, status \}\)/)
    assert.doesNotMatch(grid, /main_amount: 10/)
    // 純関数の決まり: 主食・副食とも 10。外出・入院・拒食は「食べた」に戻す
    assert.match(person, /const patch = \{ main_amount: 10, side_amount: 10 \}\n\s*return status === null \|\| status === undefined \|\| status === 'eaten' \? patch : \{ \.\.\.patch, status: 'eaten' \}/)
  })
  it('保存は数字・状態と同じ1本の道（saveMeal）だけを通す（新しい保存の処理を足さない）', () => {
    assert.equal(grid.match(/saveMealEdits\(/g).length, 2)
    assert.match(grid, /onFull=\{onFull\}/)
  })
  it('主食の数字の並びの後ろに1つだけ置く。言葉は「完食」・押した印・44px 以上・紙には出さない', () => {
    assert.equal(grid.match(/trailing=\{/g).length, 1)
    assert.match(btn, /aria-pressed=\{full\}/)
    assert.match(btn, /aria-label=\{`完食（主食・副食とも10）：\$\{resident\.name\}さん`\}/)
    assert.match(btn, /onClick=\{\(\) => onFull\(resident\.id, main, side, status\)\}/)
    assert.match(btn, /min-h-tap min-w-tap whitespace-nowrap/)
    assert.match(btn, /print:hidden/)
    assert.match(btn, />\s*完食\s*<\/button>/)
    // 数字の並びと同じ折り返しの中に置く（行を増やさない）
    assert.match(grid, /\{trailing\}\n\s*<\/div>\n\s*<\/div>\n\s*\)\n\}/)
  })
})
