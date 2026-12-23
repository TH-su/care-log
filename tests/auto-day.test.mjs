// 開いたまま日付をまたいだシートを今日へ進める判定（2026-12-23）。架空の日付だけを使う
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const src = read('../src/lib/autoDay.ts').replace(/^import .*$/gm, '')
const js = ts.transpileModule(src, { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText
const { autoDayAction, AUTO_DAY_IDLE_MS } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
const base = { shown: '2000-01-01', autoDay: '2000-01-01', today: '2000-01-02', quiet: true, online: true, idleMs: AUTO_DAY_IDLE_MS }

test('昨日のまま・触っていない・入力が残っていない時だけ進める', () => {
  assert.equal(autoDayAction(base), 'switch')
})
test('同じ日・人が選んだ過去の日・未来の日は動かさない', () => {
  assert.equal(autoDayAction({ ...base, today: '2000-01-01' }), 'none')
  assert.equal(autoDayAction({ ...base, shown: '1999-12-20' }), 'none')
  assert.equal(autoDayAction({ ...base, shown: '2000-01-05', autoDay: '2000-01-05' }), 'none')
})
test('入力が残る・電波が無い・触った直後は動かさない', () => {
  assert.equal(autoDayAction({ ...base, quiet: false }), 'none')
  assert.equal(autoDayAction({ ...base, online: false }), 'none')
  assert.equal(autoDayAction({ ...base, idleMs: AUTO_DAY_IDLE_MS - 1 }), 'none')
})
test('文字を打つ欄に焦点がある間は動かさない（セルの打ちかけは画面の控えに出ない）', () => {
  assert.match(src, /quiet: !isTyping\(\) && cur\.isQuiet\(\)/)
  assert.match(src, /INPUT\|TEXTAREA\|SELECT/)
})
test('帯は手が止まってから出し、しまえる（打っている最中に表を下げない）', () => {
  assert.match(src, /want && Date\.now\(\) - touchedRef\.current < HELD_IDLE_MS\) \{\s*retry = setTimeout\(check, 1_000\)/)
  assert.match(src, /keptRef\.current !== `\$\{cur\.shown\}\|\$\{today\}`/)
  assert.match(read('../src/components/AutoDayNotice.tsx'), /onClick=\{state\.keep\}/)
})
test('画面が部品を使っている（外すとこの試験が落ちる）', () => {
  for (const p of ['VitalsSheetPage', 'MealsSheetPage', 'OutingFormPage']) {
    assert.match(read(`../src/pages/${p}.tsx`), /\n {2}const autoDay = useAutoDay\(/)
    assert.match(read(`../src/pages/${p}.tsx`), /<AutoDayNotice\b/)
  }
  for (const p of ['DailySheetPage', 'NoteFormPage', 'OutingFormPage']) assert.match(read(`../src/pages/${p}.tsx`), /\n {2}useRetryWhenOnline\(/)
  assert.match(read('../src/pages/OutingFormPage.tsx'), /registerUnsaved\(\(\) => dirtyRef\.current\)/)
})
