// メニューの「デイ」の札「未n」（2026-12-31・バイタルが未入力の人数）。
// 実行: npm test（node --experimental-strip-types --test "tests/**/*.test.mjs"）
//
// 1. 純ロジック（src/lib/daycareNavBadge.ts・daycareProgress.ts の countedVitalBlank）: 到着した方（在席・帰宅）だけ・数える回の5欄・
//    〔未測定〕の印は入力済み・送信待ちの値も入力済み・取り消した測定の行・読む時間帯・札の字と読み上げ
// 2. 静的検査: 表の画面（バイタル・食事）と札が同じ純関数で数える・読み取りは遅らせて少なく・購読を足さない・端末に残さない・最初の部品に db.ts を巻き込まない
// 個人情報は置かない（利用者は数値IDだけ）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const code = (p) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

const B = { ...(await import('../src/lib/daycareNavBadge.ts')), ...(await import('../src/lib/daycareNavCount.ts')) }
const P = await import('../src/lib/daycareProgress.ts')

const DAY = '2026-12-31'
const att = (id, rid, p = {}) => ({ id, resident_id: rid, absent: false, arrived_at: '09:30:00', left_at: null, ...p })
const vital = (rid, seq, p = {}) => ({ id: rid * 10 + seq, resident_id: rid, client_key: `dc:${DAY}:${rid}:${seq}`, temp: 36.5, sys_bp: 120, dia_bp: 70, pulse: 70, spo2: 97, ...p })
const mark = (rid, seq, field) => ({ id: 1, resident_id: rid, day: DAY, seq, field, rev: 1 })
const count = (p) => B.navVitalBlankPeople({ day: DAY, arrived: [], live: [], keys: [], unmeasured: [], pendingOf: () => null, ...p })
const keysOf = (live) => live.map((v) => v.client_key)

describe('到着した方（arrivedResidentIds）', () => {
  it('在席・帰宅の方だけ。来所前（行なし・到着の時刻なし）と休みは入れない', () => {
    const rows = [att(1, 1), att(2, 2, { left_at: '15:30:00' }), att(3, 3, { absent: true, arrived_at: null }), att(4, 4, { arrived_at: null })]
    assert.deepEqual(B.arrivedResidentIds(rows), [1, 2])
  })
  it('同じ方の行が複数ある時は新しい行（id の大きい方）で決める（一覧と同じ）', () => {
    assert.deepEqual(B.arrivedResidentIds([att(1, 1), att(5, 1, { absent: true, arrived_at: null })]), [])
    assert.deepEqual(B.arrivedResidentIds([att(5, 1), att(1, 1, { absent: true, arrived_at: null })]), [1])
  })
})

describe('バイタルが未入力の人数（navVitalBlankPeople）', () => {
  it('測定の行が無い方・5欄のどれかが空の方を1人ずつ数える（欄の数ではなく人数）', () => {
    const live = [vital(1, 1), vital(2, 1, { temp: null, spo2: null })]
    assert.equal(count({ arrived: [1, 2, 3], live, keys: keysOf(live) }), 2)
    assert.equal(count({ arrived: [1], live, keys: keysOf(live) }), 0)
  })
  it('到着していない方の空の欄は数えない（arrived に無い方は見ない）', () => {
    assert.equal(count({ arrived: [], live: [], keys: [] }), 0)
  })
  it('〔未測定〕の印のある欄は入力済み。5欄とも印なら数えない・印が一部なら数える', () => {
    const all = ['temp', 'sys_bp', 'dia_bp', 'pulse', 'spo2'].map((f) => mark(1, 1, f))
    assert.equal(count({ arrived: [1], unmeasured: all }), 0)
    assert.equal(count({ arrived: [1], unmeasured: all.slice(0, 4) }), 1)
    const live = [vital(2, 1, { temp: null })]
    assert.equal(count({ arrived: [2], live, keys: keysOf(live), unmeasured: [mark(2, 1, 'temp')] }), 0)
  })
  it('数えるのは最初の回だけ（再測定の回の空の欄は数えない）', () => {
    const live = [vital(1, 1), vital(1, 2, { temp: null, sys_bp: null })]
    assert.equal(count({ arrived: [1], live, keys: keysOf(live) }), 0)
  })
  it('この端末の送信待ちの値も入力済み（圏外で入れた直後に数が減る）', () => {
    const key = `dc:${DAY}:1:1`
    const pendingOf = (k) => (k === key ? { values: { temp: 36.5, sys_bp: 120, dia_bp: 70, pulse: 70, spo2: 97 } } : null)
    assert.equal(count({ arrived: [1], pendingOf }), 0)
    assert.equal(count({ arrived: [1], pendingOf: (k) => (k === key ? { values: { temp: 36.5 } } : null) }), 1)
  })
  it('取り消した測定の行の回に残った印は数えに使わない（そのキーには値を入れられない＝表の画面と同じ）', () => {
    const all = ['temp', 'sys_bp', 'dia_bp', 'pulse', 'spo2'].map((f) => mark(1, 1, f))
    // 1回目は取り消した行（keys にだけある）。行に出るのは次の回（2回目）の空の行＝5欄とも空
    assert.equal(count({ arrived: [1], live: [], keys: [`dc:${DAY}:1:1`], unmeasured: all }), 1)
  })
})

describe('表の画面と同じ数え方（countedVitalBlank）', () => {
  it('数える回＝測定の行のある一番小さい回。空の欄の数は 0〜5', () => {
    const slots = [{ seq: 1, v: { temp: 36.5 } }, { seq: 2, v: {} }]
    const r = P.countedVitalBlank(slots, (s) => true, (s, f) => s.v[f] ?? null, [], 1, DAY)
    assert.deepEqual(r, { seq: 1, blank: 4 })
  })
  it('行が1つも無い時は seq=null・5欄とも空', () => {
    assert.deepEqual(P.countedVitalBlank([], () => false, () => null, [], 1, DAY), { seq: null, blank: 5 })
  })
  it('測定の行が無く印だけがある時は、印の回を数える', () => {
    const slots = [{ seq: 1 }, { seq: 2 }]
    const r = P.countedVitalBlank(slots, () => false, () => null, [mark(1, 2, 'temp')], 1, DAY)
    assert.deepEqual(r, { seq: 2, blank: 4 })
  })
})

describe('読む時間帯・札の字・読み上げ', () => {
  it('7:00〜19:00 だけ読む（仮置き）', () => {
    assert.equal(B.navBadgeHours(6 * 60 + 59), false)
    assert.equal(B.navBadgeHours(7 * 60), true)
    assert.equal(B.navBadgeHours(18 * 60 + 59), true)
    assert.equal(B.navBadgeHours(19 * 60), false)
    assert.equal(B.navBadgeHours(NaN), false)
  })
  it('0人・読めない（null）は札を出さない。字は「未n」', () => {
    assert.equal(B.navBadgeText(0), null)
    assert.equal(B.navBadgeText(null), null)
    assert.equal(B.navBadgeText(-1), null)
    assert.equal(B.navBadgeText(3), '未3')
    assert.equal(B.navBadgeText(120), '未99+')
  })
  it('読み上げは「デイ（バイタルが未入力 3人）」。札が無い時は名前だけ', () => {
    assert.equal(B.navBadgeLabel('デイ', 3), 'デイ（バイタルが未入力 3人）')
    assert.equal(B.navBadgeLabel('デイ', 0), 'デイ')
    assert.equal(B.navBadgeLabel('デイ', null), 'デイ')
  })
  it('読み取りは起動から遅らせ（新しい版の確かめ 10 秒より後）、間隔は5分', () => {
    assert.ok(B.NAV_BADGE_FIRST_MS > 10_000)
    assert.equal(B.NAV_BADGE_EVERY_MS, 5 * 60_000)
    assert.ok(B.NAV_BADGE_MIN_GAP_MS >= 60_000)
  })
})

describe('静的検査', () => {
  const page = code('../src/pages/DaycareVitalsMealsPage.tsx')
  const hook = code('../src/hooks/useDaycareNavBadge.ts')
  const lib = code('../src/lib/daycareNavBadge.ts')
  const cnt = code('../src/lib/daycareNavCount.ts')
  const app = code('../src/App.tsx')
  it('表の画面と札は同じ純関数（countedVitalBlank）で数える。表の画面に数え方を別に持たない', () => {
    assert.match(page, /countedVitalBlank\(/)
    assert.doesNotMatch(page, /daycareCountSeq|vitalBlankFields\(/)
    assert.match(cnt, /countedVitalBlank\(/)
    assert.match(cnt, /fourArrived\(/)
  })
  it('札の読み取りは到着が先（0人ならそこで終わり）・測定は1本・変更の購読（Realtime）を足さない', () => {
    assert.match(hook, /fetchDaycareAttendance\(/)
    assert.match(hook, /arrived\.length === 0/)
    assert.match(hook, /fetchDaycareVitalsForBadge\(/)
    assert.doesNotMatch(hook, /subscribeChanges|subscribeDaycareChanges|\.channel\(/)
    assert.match(hook, /subscribeLocalWrites\(/)
    assert.match(hook, /visibilityState !== 'visible'/)
    assert.match(hook, /navBadgeHours|inHours/)
  })
  it('端末に何も残さない・console に出さない・最初の部品に db.ts を巻き込まない（型だけ）', () => {
    for (const s of [hook, lib, cnt]) assert.doesNotMatch(s, /localStorage|sessionStorage|indexedDB|console\./)
    assert.doesNotMatch(hook, /from '\.\.\/lib\/db'/)
    assert.match(hook, /typeof import\('\.\.\/lib\/db'\)/)
  })
  // 2026-12-31 速さの実測（最初の部品が 45 kB 増えていた）による決まり: 数え方（デイの部品を引き込む）は、札を初めて読む時にだけ読み込む
  it('最初に読み込む部品にデイの数え方を巻き込まない（札の文・時刻の決まりは import を持たない・数え方は読む時に import()）', () => {
    assert.doesNotMatch(lib, /^import /m)
    assert.doesNotMatch(hook, /^import \{[^}]*\} from '\.\.\/lib\/(daycareNavCount|daycare|daycareProgress|daycareFour)'/m)
    assert.match(hook, /if \(calc === null\) calc = await import\('\.\.\/lib\/daycareNavCount'\)/)
    assert.doesNotMatch(app, /daycareNavCount|daycareProgress/)
  })
  it('未測定の印を付けた・外した時も、この端末の書込として知らせる（札がすぐ変わる）', () => {
    const db = code('../src/lib/db.ts')
    assert.equal((db.match(/notifyLocalWrite\('daycare_vital_unmeasured'/g) ?? []).length, 2)
  })
  it('札は黒い地に白い字・絵の右上・印刷に出さない・読み上げはリンクが持つ（札は読ませない）', () => {
    assert.match(app, /cl-nav-badge[^"]*bg-ink[^"]*text-surface[^"]*print:hidden/)
    assert.match(app, /aria-label=\{navLabelOf\(item\)\}/)
    assert.match(app, /useDaycareNavBadge\(db, staffReady && !outdated\)/)
  })
})

// 2026-12-31 幅320px・文字200% の実測による直し（下のタブだけ）: 名前が「…」に欠けない・札が隣のタブの絵に掛からない
describe('下のタブ: 文字を大きくした端末でも名前が欠けない・札が隣に掛からない（2026-12-31）', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  it('名前と札の字の大きさの上限を、タブの幅（画面の幅÷6）に4文字が入る大きさにする（下のタブだけ・ふつうの大きさでは今までどおり）', () => {
    assert.match(css, /\.cl-nav-tabs \.cl-nav-label \{\s*font-size: min\(var\(--fs-2xs\), calc\(100vw \/ 24\.6\)\);\s*\}/)
    assert.match(css, /\.cl-nav-tabs \.cl-nav-badge \{\s*font-size: min\(var\(--fs-xs\), calc\(100vw \/ 24\.6\)\);\s*\}/)
    // 幅 320px でふつうの文字（13px）は上限に掛からない＝見た目は変わらない
    assert.ok(320 / 24.6 >= 13)
    // 4文字（バイタル）がタブの幅に入る: 字の大きさ×4 ≦ 幅÷6
    for (const w of [320, 375, 390, 430]) assert.ok((w / 24.6) * 4 <= w / 6)
    assert.equal((app.match(/className="cl-nav-tabs grid grid-cols-6"/g) ?? []).length, 1, '下のタブだけ')
    assert.equal((app.match(/cl-nav-label/g) ?? []).length, 2, '名前の印は下のタブの1か所（と注記）')
  })
  it('札の横の位置と余白は px（文字を大きくしても右へ逃げない）', () => {
    assert.match(css, /\.cl-nav-badge \{\s*left: calc\(var\(--tap-gap\) \* 2\);\s*padding-inline: calc\(var\(--tap-gap\) \/ 2\);\s*\}/)
    assert.doesNotMatch(app, /cl-nav-badge[^"]*left-full/)
  })
})

// 2026-12-31 反証レビューによる直し: 書込の後の読み直しの下限・圏外と時間外で札を消す・表と同じ方を数える
describe('読み直しの下限・札を消す時・表と同じ方（2026-12-31 反証レビュー）', () => {
  const hook = readFileSync(new URL('../src/hooks/useDaycareNavBadge.ts', import.meta.url), 'utf8')
  it('書込の後の読み直し: 前の読み取りから15秒が過ぎていれば 0.8 秒後・過ぎていなければ15秒たった時', () => {
    assert.equal(B.NAV_BADGE_WRITE_MIN_GAP_MS, 15_000)
    assert.equal(B.navBadgeWriteWait(100_000, 0), B.NAV_BADGE_WRITE_DELAY_MS)
    assert.equal(B.navBadgeWriteWait(100_000, 80_000), B.NAV_BADGE_WRITE_DELAY_MS)
    assert.equal(B.navBadgeWriteWait(100_000, 99_000), 14_000)
    assert.equal(B.navBadgeWriteWait(100_000, 85_500), B.NAV_BADGE_WRITE_DELAY_MS)
    assert.equal(B.navBadgeWriteWait(NaN, 5), B.NAV_BADGE_WRITE_DELAY_MS)
  })
  it('待っている読み直しがあれば足さない（入力のたびに先へ延ばさない・読み続けない）', () => {
    assert.match(hook, /recount\(\)\s*if \(writeTimer !== null\) return\s*writeTimer = window\.setTimeout\(\(\) => \{\s*writeTimer = null\s*void read\(\)\s*\}, navBadgeWriteWait\(Date\.now\(\), lastAt\)\)/)
  })
  it('圏外・時間外・日が替わった時は札を消す（古い数を出し続けない）。時間の確かめは通信しない', () => {
    assert.match(hook, /if \(navigator\.onLine === false\) \{\s*clear\(\)\s*return\s*\}/)
    assert.match(hook, /const onOffline = \(\) => clear\(\)/)
    assert.match(hook, /window\.addEventListener\('offline', onOffline\)/)
    assert.match(hook, /window\.removeEventListener\('offline', onOffline\)/)
    assert.match(hook, /const clock = window\.setInterval\(\(\) => \{\s*const now = nowDay\(\)\s*if \(!now\.inHours \|\| \(snap !== null && snap\.day !== now\.day\)\) clear\(\)\s*\}, NAV_BADGE_CLOCK_MS\)/)
    assert.match(hook, /window\.clearInterval\(clock\)/)
  })
  it('札が数える方は、表がバイタルを数える方（盤面の並べる方のうち到着した方）と同じ: 入院中の予定の方・予定外・名簿に居ない方も、到着していれば両方で数え、到着していなければ両方で数えない', async () => {
    const D = await import('../src/lib/daycare.ts')
    const F4 = await import('../src/lib/daycareFour.ts')
    const plan = (rid, p = {}) => ({ sched_id: 's' + rid, event_id: 'e' + rid, resident_id: rid, match: 'mid', dup: false, external: false, hospitalized: false, start_time: '09:30', end_time: '15:30', bathing: false, bath_resident_id: null, plan_rev: 1, updated_at: null, ...p })
    const a = (id, rid, p = {}) => ({ id, resident_id: rid, day: DAY, arrived_at: '09:30:00', left_at: null, absent: false, absent_reason: null, note: null, recorded_by: 1, rev: 1, ...p })
    const attendance = [
      a(1, 1), // 予定の方・在席
      a(2, 2, { left_at: '15:00:00' }), // 帰宅
      a(3, 3, { absent: true, arrived_at: null }), // 休み
      a(4, 5), // 入院中の予定の方が来た
      a(5, 90), // 予定外・名簿に居ない方が来た
      a(6, 7, { absent: true, arrived_at: null }),
      a(7, 7), // 休み→来た（新しい行で決める）
    ]
    const board = D.buildDaycareBoard({
      planRows: [plan(1), plan(2), plan(3), plan(4), plan(5, { hospitalized: true }), plan(6, { hospitalized: true }), plan(7)],
      source: 'kv',
      residents: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, name: '架空' + id, kana: 'かくう' + id })),
      attendance,
    })
    const table = D.daycareBulkRows(board.rows).filter((r) => F4.fourArrived(r.state)).map((r) => r.residentId).sort((x, y) => x - y)
    assert.deepEqual(table, [1, 2, 5, 7, 90])
    assert.deepEqual(B.arrivedResidentIds(attendance), table)
  })
})
