// 日報（申送）の表示する日の並び（2026-12-09 本人指示）の試験。
// 1. 表示単位は 10日・20日（1日は無くした）。前の版の '1' は既定の10日に戻す
// 2. 12/10 から › で 12/11 へ（並びを保ったまま続きの区切りを足す）
// 3. 下の端まで読んだら続きの区切りを足す（上限まで）・取得は10日区切りごと
// 実行: npm test。個人情報は置かない。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const W = await import('../src/lib/dailyWindow.ts')
const daily = readFileSync(new URL('../src/pages/DailySheetPage.tsx', import.meta.url), 'utf8')
const reads = readFileSync(new URL('../src/lib/cachedReads.ts', import.meta.url), 'utf8')

describe('表示単位', () => {
  it('10日・20日だけを読み、前の版の 1日・未知の値・読めない値は10日', () => {
    assert.equal(W.parseDailyUnit('10'), '10')
    assert.equal(W.parseDailyUnit('20'), '20')
    for (const v of ['1', '', 'x', null, undefined, '30']) assert.equal(W.parseDailyUnit(v), '10')
  })
  it('日付バーの選択肢は 10日・20日（1日は出さない）', () => {
    assert.equal((daily.match(/label: '20日'/g) ?? []).length, 2)
    assert.doesNotMatch(daily, /label: '1日'/)
    assert.doesNotMatch(daily, /unit === '1'/)
  })
})

describe('区切りと並び', () => {
  it('区切りは 1〜10 / 11〜20 / 21〜月末', () => {
    assert.deepEqual(W.dailyBlockDays('2026-12-09')[0], '2026-12-01')
    assert.equal(W.dailyBlockDays('2026-12-09').length, 10)
    assert.equal(W.dailyBlockDays('2026-12-25').length, 11)
    assert.equal(W.dailyBlockDays('2027-02-25').length, 8)
    assert.deepEqual(W.dailyBlockDays('x'), ['x'])
    assert.deepEqual(W.dailyBlockDays('2026-13-01'), ['2026-13-01'])
  })
  it('10日はその日の区切り・20日はその日の区切りと次の区切り（月をまたぐ）', () => {
    const ten = W.dailyWindowDays('2026-12-09', '10', 0)
    assert.equal(ten[0], '2026-12-01')
    assert.equal(ten.at(-1), '2026-12-10')
    const twenty = W.dailyWindowDays('2026-12-09', '20', 0)
    assert.equal(twenty.length, 20)
    assert.equal(twenty.at(-1), '2026-12-20')
    const over = W.dailyWindowDays('2026-12-25', '20', 0)
    assert.equal(over[0], '2026-12-21')
    assert.equal(over.at(-1), '2027-01-10')
    assert.equal(over.length, 21)
  })
  it('続きの区切りは上限（3区切り）まで・壊れた値はその日だけ', () => {
    assert.equal(W.dailyWindowDays('2026-12-09', '10', 1).at(-1), '2026-12-20')
    assert.equal(W.dailyWindowDays('2026-12-09', '10', 2).at(-1), '2026-12-31')
    assert.equal(W.dailyWindowDays('2026-12-09', '10', 9).at(-1), '2026-12-31')
    assert.equal(W.dailyWindowDays('2026-12-09', '20', 5).length, 31)
    assert.ok(W.dailyWindowDays('2026-12-25', '10', 5).length <= 33)
    assert.deepEqual(W.dailyWindowDays('bad', '20', 2), ['bad'])
    assert.equal(W.dailyExtRoom('10', 0), 2)
    assert.equal(W.dailyExtRoom('20', 0), 1)
    assert.equal(W.dailyExtRoom('20', 1), 0)
  })
  it('取得は10日区切りごとに分ける（1回の取得は今までの区切りまで）', () => {
    const days = W.dailyWindowDays('2026-12-25', '20', 1)
    const g = W.dailySplitBlocks(days)
    assert.deepEqual(g.map((x) => x[0]), ['2026-12-21', '2027-01-01', '2027-01-11'])
    assert.ok(g.every((x) => x.length <= 11))
    assert.deepEqual(g.flat(), days)
  })
})

describe('日付を移す', () => {
  const ten = W.dailyWindowDays('2026-12-09', '10', 0)
  it('12/10 から › の 12/11 は、並びを保ったまま次の区切りを下に足す（12/1〜12/10 は残る）', () => {
    assert.equal(W.dailyMoveKind(ten, '2026-12-11', '10', 0).kind, 'append')
    const after = W.dailyWindowDays('2026-12-09', '10', 1)
    for (const d of ten) assert.ok(after.includes(d))
    assert.ok(after.includes('2026-12-11'))
  })
  it('表示中の日へは並びを変えない・‹ で表示の前の日・離れた日は並べ直す', () => {
    assert.equal(W.dailyMoveKind(ten, '2026-12-05', '10', 0).kind, 'scroll')
    assert.equal(W.dailyMoveKind(ten, '2026-11-30', '10', 0).kind, 'rebuild')
    assert.equal(W.dailyMoveKind(ten, '2027-01-15', '10', 0).kind, 'rebuild')
    // 足せる区切りが尽きたら次の日でも並べ直す
    const full = W.dailyWindowDays('2026-12-09', '20', 1)
    assert.equal(W.dailyMoveKind(full, '2027-01-01', '20', 1).kind, 'rebuild')
  })
  it('画面は表示中・次の日への移動で並びを保ち、日を変える所は goDay の1か所', () => {
    assert.match(daily, /const move = dailyMoveKind\(visibleDays, next, unit, win\.ext\)/)
    assert.equal((daily.match(/setDay\(/g) ?? []).length, 1)
    assert.match(daily, /const visibleDays = useMemo\(\(\) => dailyWindowDays\(win\.base, unit, win\.ext\), \[win, unit\]\)/)
  })
  it('日を移した時の位置合わせは描く前に行う（並びの入れ替えで起きたスクロールで打ち切られない）', () => {
    assert.match(daily, /useLayoutEffect\(\(\) => \{\s+pendingScrollRef\.current = \{ day, until: Date\.now\(\) \+ 5000 \}\s+userScrolledRef\.current = false\s+scrollToDay\(day\)/)
  })
})

describe('続きの日', () => {
  it('下の端は IntersectionObserver だけで見張り（scroll・wheel・touchmove の受け手を足さない）、紙に出さない', () => {
    assert.match(daily, /new IntersectionObserver\(/)
    assert.doesNotMatch(daily, /addEventListener\('(wheel|touchmove)'/)
    assert.match(daily, /<div ref=\{moreRef\} className="flex justify-center py-4 print:hidden">/)
    assert.match(daily, /から先を表示/)
  })
  it('自動で足すのは利用者が自分でスクロールし、位置合わせ・取得の最中でない時だけ', () => {
    assert.match(daily, /if \(userScrolledRef\.current && !busy\) \{/)
    assert.match(daily, /loadingDaysRef\.current\.size > 0/)
  })
  it('取り置きの上限は表示の最大（33日）より多い', () => {
    const m = daily.match(/const MAX_CACHE_DAYS = (\d+)/)
    assert.ok(m && Number(m[1]) > 33)
  })
  it('まとめ取りは区切りごとに分ける・先読みは今日の区切りだけ', () => {
    assert.match(daily, /const groups = dailySplitBlocks\(days\)/)
    assert.match(reads, /const dDays = dailyBlockDays\(today\)/)
  })
})

describe('反証レビューの直し（2026-12-09）', () => {
  const hook = readFileSync(new URL('../src/hooks/useReadChecks.ts', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../src/components/DailyReadCheck.tsx', import.meta.url), 'utf8')
  it('確認欄は日ごとに読み終えたかで判定する（続きを足しても前からの日は押せるまま）', () => {
    assert.match(panel, /const shiftReady = state\.shiftLoadedDay\(day\)/)
    assert.match(panel, /const disabled = !state\.loadedDay\(day\) \|\| state\.missing \|\| state\.loadFailed/)
    assert.match(hook, /new Set\(loaded && loadedKey \? loadedKey\.split\(','\) : \[\]\)/)
  })
  it('取り置きを減らす時に表示中の日は捨てない', () => {
    assert.match(daily, /function trimDayCache<T>\(cache: Map<string, T>, visible: readonly string\[\]\): void \{/)
    assert.equal((daily.match(/trimDayCache\(/g) ?? []).length, 2) // まとめ取りの後・控えから移した後の2か所
    assert.doesNotMatch(daily, /const oldest = cache(Ref\.current)?\.keys\(\)\.next\(\)\.value/)
  })
  it('各日の枠はその日の区切りだけを待つ（20日表示で次の区切りの通信を待たない）', () => {
    assert.match(daily, /const chunk = visible\.includes\(dayIso\) \? visible\.filter\(\(d\) => dailyBlockDays\(d\)\[0\] === head\) : \[dayIso\]/)
  })
  it('紙に出すのは押して移った日の区切りから表示単位の分だけ', () => {
    assert.match(daily, /const printDays = useMemo\(\(\) => dailyWindowDays\(day, unit, 0\), \[day, unit\]\)/)
    assert.match(daily, /className=\{printDays\.includes\(d\) \? 'dsheet-day' : 'dsheet-day print:hidden'\}/)
  })
  it('利用者のスクロールとして数えるのは日報の枠だけ', () => {
    assert.match(daily, /if \(e\.target === sheetFrameRef\.current\) userScrolledRef\.current = true/)
  })
})
