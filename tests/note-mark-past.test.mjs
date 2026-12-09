// 2026-12-09 本人指示: 指示・決定事項と事務連絡の窓の〔過去分〕から、検索画面をその印を選び全期間にした状態で開く。
// 架空の値だけ（個人情報なし）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { markFromSearch, pastSearchPath } from '../src/lib/decision.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('過去分の行き先（pastSearchPath・markFromSearch）', () => {
  it('印ごとに検索画面の URL を作り、検索画面が同じ印に読み戻す', () => {
    assert.equal(pastSearchPath('decision'), '/search?mark=decision')
    assert.equal(pastSearchPath('office_notice'), '/search?mark=office_notice')
    for (const m of ['decision', 'office_notice']) {
      assert.equal(markFromSearch(pastSearchPath(m).slice('/search'.length)), m)
    }
  })
  it('知らない値・空・無しは無視する（null）', () => {
    for (const s of ['', '?', '?mark=', '?mark=deleted', '?mark=DECISION', '?other=decision', '?mark=<b>']) {
      assert.equal(markFromSearch(s), null, s)
    }
  })
})

describe('画面の結線', () => {
  const page = read('src/pages/DailySheetPage.tsx')
  const board = read('src/components/DecisionBoard.tsx')
  const search = read('src/pages/SearchPage.tsx')
  it('窓の見出しの帯に〔過去分〕を〔最新にする〕の前に置く（onPast がある時だけ）', () => {
    assert.match(board, /\{onPast \? \([\s\S]*?onClick=\{onPast\}[\s\S]*?過去分\s*<\/button>\s*\) : null\}\s*<button[\s\S]*?最新にする/)
  })
  it('日報は窓を閉じて、それぞれの印の検索画面へ移る', () => {
    assert.match(page, /onPast=\{\(\) => \{\s*setDecisionOpen\(false\)\s*navigate\(pastSearchPath\('decision'\)\)/)
    assert.match(page, /onPast=\{\(\) => \{\s*setOfficeOpen\(false\)\s*navigate\(pastSearchPath\('office_notice'\)\)/)
  })
  it('検索画面は URL の印を選び、期間を全期間にして開く（印が無ければ今までどおり3か月）', () => {
    assert.match(search, /const \[initialMark\] = useState\(\(\) => markFromSearch\(location\.search\)\)/)
    assert.match(search, /useState<PeriodKey>\(initialMark \? 'all' : DEFAULT_PERIOD\)/)
    assert.match(search, /useState<NoteMark\[\]>\(initialMark \? \[initialMark\] : \[\]\)/)
  })
})
