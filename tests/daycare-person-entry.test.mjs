// デイ1人の画面の入力の直し（2026-12-31 本人の指示）: 食事量は左が10・おやつの欄なし・バイタルの入力・〔一覧に移動〕・活動のボタンを上に固定
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const person = read('../src/pages/DaycarePersonPage.tsx')
const input = read('../src/components/DaycareVitalsInput.tsx')
const list = read('../src/pages/DaycareVitalsMealsPage.tsx')
const act = read('../src/components/DaycareActivitySection.tsx')
const R = await import('../src/lib/daycareRoutes.ts')
const M = await import('../src/lib/daycareDayMemo.ts')

describe('一覧に移動（その方の欄を選んで開く）', () => {
  it('道: 今日は ?rid= だけ・過去の日は ?day= と一緒・先の日は方を渡さない（一覧が今日を開くため）', () => {
    assert.equal(R.vitalsMealsPathFor(12, '2026-12-31', '2026-12-31'), '/record/daycare/vitals-meals?rid=12')
    assert.equal(R.vitalsMealsPathFor(12, '2026-12-30', '2026-12-31'), '/record/daycare/vitals-meals?day=2026-12-30&rid=12')
    assert.equal(R.vitalsMealsPathFor(12, '2027-01-01', '2026-12-31'), '/record/daycare/vitals-meals')
  })
  it('?rid= は正の整数だけ読む', () => {
    assert.equal(R.readVitalsMealsRid('12'), 12)
    for (const x of [null, '', '0', '-1', '1.5', 'a', '012', '1'.repeat(20)]) assert.equal(R.readVitalsMealsRid(x), null, String(x))
  })
  it('一覧: 表がそろった後に1回だけ最初の空の欄を開き、?rid= を外す', () => {
    assert.match(list, /if \(ridWanted === null \|\| !tableReady \|\| gate === null \|\| tableBox === null\) return/)
    assert.match(list, /openCell\(slot, DC_BULK_VITAL_ORDER\.find\([^\n]*\?\? 'sys_bp'\)\s*\}\s*goDay\(day\)/)
  })
})

describe('1人の画面', () => {
  it('食事量は10から0へ・おやつの欄は無い', () => {
    assert.match(person, /const MEAL_AMOUNTS_DESC = \[\.\.\.DAYCARE_MEAL_AMOUNTS\]\.reverse\(\)/)
    assert.match(person, /\{MEAL_AMOUNTS_DESC\.map\(\(n\) => \(/)
    assert.doesNotMatch(person, /h-snack|targetOf\('snack'\)/)
  })
  it('バイタルの入力は、一覧と同じ方だけ・人と日ごとに作り直す', () => {
    assert.match(person, /const vitalsWritable = canWrite && data\.vitalsOk && row !== undefined && daycareBulkRows\(\[row\]\)\.length > 0/)
    assert.match(person, /<DaycareVitalsInput\s+key=\{`\$\{residentId\}:\$\{data\.day\}`\}/)
  })
  it('活動のボタンは記録の一覧より上・✓ でボタンの幅を変えない', () => {
    assert.ok(act.indexOf('DAYCARE_ACTIVITY_CHIPS.map(') < act.indexOf('この日の活動の記録はまだありません'))
    assert.match(act, /className="absolute right-0\.5 top-0 text-xs leading-tight">\s*✓/)
  })
})

describe('バイタルの入力の部品', () => {
  it('保存は saveVitalEdits（表と同じ種類・キー）・範囲と上下逆を保存の前に見る・氏名や値を端末やコンソールに残さない', () => {
    assert.match(input, /routine: false, clientKey: slot\.key, residentId, day, kind: 'observation'/)
    assert.match(input, /vitalRangeError\(f, v\)/)
    assert.match(input, /bpPairError\(sys, v\)/)
    assert.doesNotMatch(input.replace(/^\s*\/\/.*$/gm, ''), /localStorage|sessionStorage|console\./)
  })
  it('保存は1つずつ・閉じる時は打ちかけを送る・止まった値があれば離れる前に確かめる', () => {
    assert.match(input, /chain\.current = chain\.current\.then\(/)
    assert.match(input, /flushRef\.current\(\)\s*alive\.current = false/)
    assert.match(input, /registerUnsaved\(/)
  })
})

describe('控え', () => {
  it('memoWithVital: 同じ行・同じ回を置き換える・違う日は元のまま', () => {
    const m = { day: '2026-12-31', vitals: [{ id: 1, client_key: 'dc:2026-12-31:12:1', pulse: 70 }, { id: 2, client_key: 'dc:2026-12-31:13:1', pulse: 80 }] }
    const v = { id: 1, client_key: 'dc:2026-12-31:12:1', measured_on: '2026-12-31', pulse: 72 }
    assert.deepEqual(M.memoWithVital(m, v).vitals.map((x) => [x.id, x.pulse]), [[2, 80], [1, 72]])
    assert.equal(M.memoWithVital(m, { ...v, measured_on: '2026-12-30' }), m)
  })
})
