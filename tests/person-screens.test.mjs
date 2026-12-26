// 「この方の画面：」の行き先と、入居者マスタの番号でカルテを開く道（2026-12-25 本人の指示）。名前・番号は架空
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

let P = null
try {
  P = await import('../src/lib/personScreens.ts')
} catch {
  P = null
}
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const person = (over = {}) => ({ id: 1, source_id: 'T-001', needs_review: false, name: '利用者01', ...over })

describe('この方の画面', { skip: P === null ? 'TypeScript を直接読めない環境' : false }, () => {
  it('番号だけを渡し、氏名は URL に載せない', () => {
    const links = P.personScreenLinks(person(), false)
    assert.deepEqual(links.map((l) => l.label), ['入居者マスタ', 'フェイスシート', '週間計画', '体重管理', '排泄ケア記録', '受診連絡', '事故報告書'])
    for (const l of links) {
      assert.match(l.href, /^\.\.\/(care-tools|haiben-record)\/[a-z-]+\.html\?(id|masterId|resident)=T-001$/)
    }
  })
  it('現場の端末では事務所向けの画面を出さない', () => {
    assert.deepEqual(P.personScreenLinks(person(), true).map((l) => l.label), ['フェイスシート', '体重管理', '排泄ケア記録'])
  })
  it('確認待ち・番号が無い・形が正しくない方は何も出さない', () => {
    for (const over of [{ needs_review: true }, { source_id: '' }, { source_id: 'a b' }, { source_id: '"><x' }, { source_id: 'x'.repeat(33) }]) {
      assert.deepEqual(P.personScreenLinks(person(over), false), [])
    }
    assert.deepEqual(P.personScreenLinks(null, false), [])
  })
  it('番号から開くのは、確認待ちでない方が1人だけの時', () => {
    const list = [person(), person({ id: 2, source_id: 'T-002', needs_review: true }), person({ id: 3, source_id: 'T-003' }), person({ id: 4, source_id: 'T-003' })]
    assert.equal(P.residentByMasterId(list, 'T-001').id, 1)
    assert.equal(P.residentByMasterId(list, 'T-002'), null)
    assert.equal(P.residentByMasterId(list, 'T-003'), null)
    assert.equal(P.residentByMasterId(list, '../x'), null)
  })
  it('配線: 帯は印刷しない・番号で開く道・メニューへ戻る', () => {
    assert.match(read('../src/components/PersonScreens.tsx'), /print:hidden/)
    const app = read('../src/App.tsx')
    assert.match(app, /path="\/karte\/m\/:masterId" element=\{<KarteByMasterPage \/>\}/)
    assert.match(app, /href=\{CARE_TOOLS_MENU_HREF\}/)
    assert.match(read('../src/pages/MorePage.tsx'), /href=\{CARE_TOOLS_MENU_HREF\}/)
  })

  it('カルテから、その方の今日の「デイ 1人の記録」へ行ける（2026-12-26 本人の指示・帯の先頭・押す所は 44px・印刷しない）', () => {
    const c = read('../src/components/PersonScreens.tsx')
    assert.match(c, /<Link\s+to=\{daycareTo\}\s+className="[^"]*min-h-tap[^"]*"\s*>\s*デイの記録\s*<\/Link>/)
    assert.match(c, /links\.length === 0 && daycareTo === undefined\) return null/)
    // 2026-12-26 本人の指示（固定し直し）: デイを使う方（直近 90 日に到着・休みの記録がある方）にだけ出す
    const karte = read('../src/pages/KartePage.tsx')
    assert.match(karte, /daycareTo=\{daycareUserId === resident\.id \? `\/record\/daycare\/person\/\$\{resident\.id\}` : undefined\}/)
    // 2026-12-26 本人の指示（固定し直し）: 今日の予定に入っている方にも出す（今日の日付も渡す）
    assert.match(karte, /fetchUsesDaycare\(residentId, addDays\(todayIso\(\), -DAYCARE_USER_LOOKBACK_DAYS\), todayIso\(\)\)/)
    // 別の方へ移る時は印を消し、遅れて届いた答えは捨てる・読めない時は出さない
    assert.match(karte, /setDaycareUserId\(null\)\s*fetchUsesDaycare/)
    assert.match(karte, /if \(alive && uses\) setDaycareUserId\(residentId\)/)
    const db = read('../src/lib/db.ts')
    const fn = db.slice(db.indexOf('export async function fetchUsesDaycare'), db.indexOf('export async function fetchDaycareAttendanceMonth'))
    // 1件あるかだけを読む（番号の列だけ・1行だけ・消した記録は数えない）
    assert.match(fn, /\.select\('id'\)/)
    assert.match(fn, /\.is\('deleted_at', null\)\s*\.limit\(1\)/)
    assert.match(fn, /if \(res\.error !== null\) throw/)
    // 今日の予定の写し（当日の追加を含む）も同時に読む。どちらかで分かれば出し、分からないまま片方でも読めなければ出さない
    assert.match(fn, /\.from\('daycare_days'\)\.select\('plan_rows,day_changes'\)\.eq\('day', todayIso\)\.limit\(1\)/)
    assert.match(fn, /Promise\.allSettled\(\[recorded\(\), plannedToday\(\)\]\)/)
    assert.match(fn, /if \(failed !== undefined\) throw/)
  })
})
