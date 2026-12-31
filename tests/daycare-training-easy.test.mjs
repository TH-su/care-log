// デイ 機能訓練を始めやすくする（2026-12-31 代表者の決定 案A）: 配置を前回から写す・複数の方をまとめて〔完了〕の回帰テスト。
// 実行: npm test（node --experimental-strip-types --test "tests/**/*.test.mjs"）
//
// 1. 純ロジック（src/lib/daycareTraining.ts）: 写す元の日の選び方（その日より前・14日まで・1件以上あるいちばん近い日）・
//    今は居ない職員を写さない・まとめての対象の選び方（今日・記録なし・到着・前回の内容か選んだ内容・寄せていない・指導員が1人）・結果の文
// 2. 静的検査: 画面は保存の処理を写さない（送り口は1つずつ）・二重押しの止め・日が変わったら閉じる・読み取りは配置が0件の時だけ
// 個人情報は置かない（利用者・職員は数値IDだけ・内容は試験用の架空の文）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerLoadFailure } from './ts-load.mjs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const code = (p) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

let T = null
let loadError = null
try {
  T = await import('../src/lib/daycareTraining.ts')
} catch (e) {
  loadError = e
}

const DAY = '2026-12-31'
let seq = 0
const st = (over = {}) => ({ id: ++seq, day: '2026-12-30', staff_id: 3, role: 'trainer', from_time: null, to_time: null, note: null, rev: 1, ...over })
const ses = (over = {}) => ({
  id: ++seq,
  resident_id: 1,
  day: '2026-12-29',
  started_at: '10:00',
  duration_min: 20,
  program: '歩行',
  result: 'done',
  cancel_reason: null,
  cancel_note: null,
  instructor_id: 3,
  assisted_by: null,
  note: null,
  recorded_by: 1,
  rev: 1,
  ...over,
})
const att = (rid, arrived = '09:30') => ({ resident_id: rid, day: DAY, arrived_at: arrived, absent: false })

if (T === null) {
  registerLoadFailure('機能訓練を始めやすくする（案A）の試験', loadError, 'この Node では TypeScript を直接読み込めません（Node 22.18 以降で実行してください）')
} else {
  describe('配置を前回から写す（純ロジック）', () => {
    it('写す元は、その日より前で配置が1件以上あるいちばん近い日（当日・先の日は見ない）', () => {
      const rows = [st({ day: '2026-12-28', staff_id: 1 }), st({ day: '2026-12-30', staff_id: 2 }), st({ day: DAY, staff_id: 9 }), st({ day: '2027-01-01', staff_id: 8 })]
      const src = T.staffingCopySource(rows, DAY)
      assert.equal(src.day, '2026-12-30')
      assert.deepEqual(src.items, [{ staff_id: 2, role: 'trainer', from_time: null, to_time: null }])
    })
    it('さかのぼるのは14日まで（14日前は入る・15日前は入らない）。無ければ null', () => {
      assert.equal(T.STAFFING_COPY_BACK_DAYS, 14)
      assert.equal(T.staffingCopySource([st({ day: '2026-12-17' })], DAY)?.day, '2026-12-17')
      assert.equal(T.staffingCopySource([st({ day: '2026-12-16' })], DAY), null)
      assert.equal(T.staffingCopySource([], DAY), null)
      // 月・年をまたぐ
      assert.equal(T.staffingCopySource([st({ day: '2026-12-25' })], '2027-01-05')?.day, '2026-12-25')
      assert.equal(T.staffingCopySource([st({ day: '2026-12-21' })], '2027-01-05'), null)
    })
    it('並びは機能訓練指導員→看護職員・入れた順。時間帯も写す。同じ職員・役割・開始の時刻は1件にまとめる', () => {
      const rows = [
        st({ id: 30, role: 'nurse', staff_id: 5 }),
        st({ id: 20, staff_id: 4, from_time: '13:00', to_time: '15:00' }),
        st({ id: 10, staff_id: 3, from_time: '09:00', to_time: '12:00' }),
        st({ id: 40, staff_id: 3, from_time: '09:00', to_time: '11:00' }),
      ]
      assert.deepEqual(T.staffingCopySource(rows, DAY).items, [
        { staff_id: 3, role: 'trainer', from_time: '09:00', to_time: '12:00' },
        { staff_id: 4, role: 'trainer', from_time: '13:00', to_time: '15:00' },
        { staff_id: 5, role: 'nurse', from_time: null, to_time: null },
      ])
    })
    it('今は居ない職員は写さない分に分ける', () => {
      const items = [
        { staff_id: 3, role: 'trainer', from_time: null, to_time: null },
        { staff_id: 7, role: 'nurse', from_time: null, to_time: null },
      ]
      const plan = T.staffingCopyPlan(items, new Set([3]))
      assert.deepEqual(plan.copy.map((x) => x.staff_id), [3])
      assert.deepEqual(plan.skip.map((x) => x.staff_id), [7])
    })
  })

  describe('まとめて〔完了〕（純ロジック）', () => {
    const base = (over = {}) => ({
      targets: [1, 2, 3, 4, 5],
      day: DAY,
      today: DAY,
      recorded: new Set([2]),
      arrived: new Set([1, 2, 3, 5]),
      recent: [ses({ resident_id: 1, program: '歩行・筋力' }), ses({ resident_id: 2 }), ses({ resident_id: 4 })],
      attendance: [att(1), att(2), att(3), att(5)],
      staffing: [st({ day: DAY, staff_id: 3 })],
      nowMin: 11 * 60,
      program: null,
      ...over,
    })
    it('対象は 記録なし・到着・前回の内容あり・指導員が1人 の方だけ。内容・開始時刻・指導員は1回押しの〔完了〕と同じ', () => {
      const r = T.bulkDonePicks(base())
      assert.deepEqual(r.picks, [{ residentId: 1, program: '歩行・筋力', fromPrevious: true, started_at: '10:40', instructor_id: 3 }])
      assert.deepEqual(r.skipped, { recorded: [2], notArrived: [4], noProgram: [3, 5], floored: [], noInstructor: [] })
      assert.equal(r.picks[0].started_at, T.defaultStartTime(11 * 60, T.TRAINING_DEFAULT_MIN, '09:30'))
    })
    it('内容を選ぶと、前回の無い方もその内容で入る（前回がある方は前回のまま）。並びは対象者の並びのまま', () => {
      const r = T.bulkDonePicks(base({ program: ' 立ち上がり ' }))
      assert.deepEqual(
        r.picks.map((x) => [x.residentId, x.program, x.fromPrevious]),
        [
          [1, '歩行・筋力', true],
          [3, '立ち上がり', false],
          [5, '立ち上がり', false],
        ],
      )
      assert.deepEqual(r.skipped.noProgram, [])
    })
    it('前回が中止だけの方は、前回なしの扱い', () => {
      const r = T.bulkDonePicks(base({ recent: [ses({ resident_id: 1, result: 'cancelled', duration_min: null })] }))
      assert.deepEqual(r.picks, [])
      assert.deepEqual(r.skipped.noProgram, [1, 3, 5])
    })
    it('来所から間もなく開始時刻を寄せる方は入れない（1回押しでも小窓になるため）', () => {
      const r = T.bulkDonePicks(base({ attendance: [att(1, '10:50'), att(3), att(5)] }))
      assert.deepEqual(r.picks, [])
      assert.deepEqual(r.skipped.floored, [1])
    })
    it('指導員が決まらない（0人・その時間帯に2人）時は誰も入れない。時間帯で1人に決まれば入る', () => {
      assert.deepEqual(T.bulkDonePicks(base({ staffing: [] })).skipped.noInstructor, [1])
      assert.deepEqual(T.bulkDonePicks(base({ staffing: [st({ day: DAY, staff_id: 3 }), st({ day: DAY, staff_id: 4 })] })).picks, [])
      const split = [st({ day: DAY, staff_id: 3, from_time: '09:00', to_time: '12:00' }), st({ day: DAY, staff_id: 4, from_time: '12:00', to_time: '16:00' })]
      assert.equal(T.bulkDonePicks(base({ staffing: split })).picks[0].instructor_id, 3)
      assert.equal(T.bulkDonePicks(base({ staffing: split, nowMin: 14 * 60 })).picks[0].instructor_id, 4)
      // 看護職員の配置は指導員に数えない
      assert.deepEqual(T.bulkDonePicks(base({ staffing: [st({ day: DAY, role: 'nurse' })] })).picks, [])
    })
    it('今日でない日は誰も対象にしない', () => {
      const r = T.bulkDonePicks(base({ today: '2027-01-01' }))
      assert.deepEqual(r.picks, [])
      assert.deepEqual(Object.values(r.skipped).flat(), [])
    })
    it('✔︎は初めは無し・1回5名まで: 6人目は付かない（そのまま返す）・付いている方は外せる。実際に入れる方も上限まで・対象の並びのまま', () => {
      assert.equal(T.TRAINING_BULK_MAX, 5)
      let on = []
      for (const rid of [9, 3, 7, 1, 5]) on = T.bulkDoneToggle(on, rid)
      assert.deepEqual(on, [9, 3, 7, 1, 5])
      assert.deepEqual(T.bulkDoneToggle(on, 8), [9, 3, 7, 1, 5], '6人目は付かない')
      assert.deepEqual(T.bulkDoneToggle(on, 7), [9, 3, 1, 5], '付いている方は外せる')
      assert.deepEqual(T.bulkDoneToggle(T.bulkDoneToggle(on, 7), 8), [9, 3, 1, 5, 8])
      const picks = [1, 2, 3, 4, 5, 6, 7].map((rid) => ({ residentId: rid, program: '歩行', fromPrevious: true, started_at: '10:40', instructor_id: 3 }))
      assert.deepEqual(T.bulkDoneChosen(picks, []), [], '初めは誰も入れない')
      assert.deepEqual(T.bulkDoneChosen(picks, [6, 2]).map((x) => x.residentId), [2, 6])
      assert.deepEqual(T.bulkDoneChosen(picks, [1, 2, 3, 4, 5, 6, 7]).map((x) => x.residentId), [1, 2, 3, 4, 5], '6人目を渡しても入れない')
      assert.deepEqual(T.bulkDoneChosen(picks, [99]), [], '対象でない方は入れない')
    })
    it('結果の文: 入った数・送信待ち・入らなかった方と理由を、あるものだけ出す（全部入ったように言わない）', () => {
      assert.equal(T.bulkDoneSummary({ saved: 3, queued: 0, failed: [] }), '3名を完了にしました。')
      assert.equal(
        T.bulkDoneSummary({ saved: 2, queued: 0, failed: [{ name: '架空一郎', why: '先に別の端末で記録されていました' }] }),
        '2名を完了にしました。1名は入りませんでした（架空一郎さん: 先に別の端末で記録されていました）。',
      )
      assert.match(T.bulkDoneSummary({ saved: 0, queued: 2, failed: [] }), /^2名は電波が届かないため、この端末に保存しました/)
      assert.doesNotMatch(T.bulkDoneSummary({ saved: 0, queued: 0, failed: [{ name: '架空一郎', why: 'x' }] }), /完了にしました/)
      assert.equal(T.bulkDoneSummary({ saved: 0, queued: 0, failed: [] }), '完了にした方はいません。')
    })
  })
}

describe('静的検査（案A の規律）', () => {
  const p = code('../src/pages/DaycareTrainingPage.tsx')
  it('保存の処理を写さない: 実施記録・配置の追加は、それぞれ1つの送り口からだけ送る', () => {
    assert.equal((p.match(/insertTrainingSession\(/g) ?? []).length, 1)
    assert.equal((p.match(/insertStaffing\(/g) ?? []).length, 1)
    assert.match(p, /const sendNew = \(rid: number, d: string, input: TrainingInput\) =>\s*insertTrainingSession\(\{ resident_id: rid, day: d, recorded_by: actorId, \.\.\.trainingPayload\(input\) \}\)/)
    // 1回押し・小窓（saveNew）と、まとめて（runBulk）が同じ送り口。まとめては1回押しと同じ入力（freshInput）で送る
    const saveNew = p.slice(p.indexOf('const saveNew = async'), p.indexOf('const saveEditor = async'))
    assert.match(saveNew, /const r = await sendNew\(rid, d, input\)/)
    const bulk = p.slice(p.indexOf('const runBulk = async'), p.indexOf('const undoBulkRow = async'))
    assert.match(bulk, /const input: TrainingInput = \{ \.\.\.freshInput\(rid, d, 'done', now\), program: pick\.program \}/)
    assert.match(bulk, /const r = await sendNew\(rid, d, input\)/)
    // 〔配置に入れる〕と〔写す〕も同じ送り口
    const add = p.slice(p.indexOf('const addStaffing = async'), p.indexOf('const removeStaffing = async'))
    assert.match(add, /const r = await sendStaffing\(d, \{/)
    const copy = p.slice(p.indexOf('const runCopy = async'), p.indexOf('const arrivedSet = '))
    assert.match(copy, /const r = await sendStaffing\(d, x\)/)
  })
  it('写す: 権限・過去の日・記録者の守りは今の追加と同じ（precheck）・配置が入っていたら写さない・二重押しで2本走らせない', () => {
    const copy = p.slice(p.indexOf('const runCopy = async'), p.indexOf('const arrivedSet = '))
    assert.match(copy, /if \(ask === null \|\| copyPlan === null \|\| runningRef\.current\) return/)
    assert.match(copy, /const why = precheck\(\)/)
    assert.match(copy, /if \(staffingShown\.length > 0\) \{\s*setCopyAsk\(null\)/)
    assert.match(copy, /failed\.push\(/)
    assert.match(p, /const why = precheck\(\)\s*if \(why !== null\) \{\s*setStaffMsg\(\{ day, msg: \{ tone: 'warn', text: why \} \}\)\s*return\s*\}\s*setCopyAsk\(/)
    // ボタンは、その日の配置が送信待ちも含めて0件で、写す元を読めた時だけ
    assert.match(p, /const copyFrom = staffingEmpty && staffingShown\.length === 0 && copySrc !== null && copySrc\.key === copyKey \? copySrc\.src : null/)
    // 読み取りは配置が0件の時だけ・1か所
    assert.equal((p.match(/fetchStaffingBefore\(/g) ?? []).length, 1)
    assert.match(p, /useEffect\(\(\) => \{\s*if \(!staffingEmpty\) return\s*let alive = true\s*fetchStaffingBefore\(day\)/)
    // 今は居ない職員は写さない
    // （反証レビューの直しで固定し直し・意図は同じ）職員の一覧を読めた時だけ分ける
    assert.match(p, /const copyPlan = copyAsk === null \|\| !staffLoaded \? null : staffingCopyPlan\(copyAsk\.items, activeStaffIds\)/)
  })
  it('まとめて: 押した時刻は1回だけ取る・窓の表示と変わった方は入れない・失敗しても続ける・日が変わったら閉じる・二重押しで2本走らせない', () => {
    const bulk = p.slice(p.indexOf('const runBulk = async'), p.indexOf('const undoBulkRow = async'))
    assert.match(bulk, /if \(ask === null \|\| ask\.result !== undefined \|\| runningRef\.current\) return/)
    assert.match(bulk, /if \(why !== null \|\| d !== dayRef\.current \|\| d !== todayIso\(\)\) \{/)
    assert.equal((bulk.match(/nowMinutes\(\)/g) ?? []).length, 1)
    assert.match(bulk, /pick\.program !== was\.program \|\| pick\.instructor_id !== was\.instructor_id/)
    assert.match(bulk, /else if \(r\.kind === 'taken'\) failed\.push\(\{ name, why: MSG_BULK_TAKEN \}\)/)
    assert.match(bulk, /\} catch \(e\) \{\s*failed\.push\(/)
    assert.match(bulk, /const text = bulkDoneSummary\(\{ saved: saved\.length, queued, failed \}\)/)
    assert.match(p, /useEffect\(\(\) => setBulk\(null\), \[day, today\]\)/)
    // 対象の選び方は純関数（1回押しと同じ材料）。入った方には1人ずつ〔元に戻す〕（今の undoSession）
    assert.match(p, /recorded: new Set\(targets\.filter\(\(rid\) => trainingFilled\(sessions, pending, rid, day\)\)\)/)
    assert.match(p, /if \(await undoSession\(row\)\) setBulk\(/)
    // ✔︎は読み上げで分かる形
    assert.match(p, /role="checkbox"\s+aria-checked=\{on\}\s+aria-disabled=\{capped \? true : undefined\}\s+aria-describedby=\{capped \? 'tr-bulk-max' : undefined\}/)
  })
  it('まとめて（代表者の決定 2026-12-31「1回5名まで・初めは✔︎なし」）: 選んだ方だけ・上限は純関数で守る・在席の方だけ・離れたら打ち切る・結果は共通の知らせにも', () => {
    const bulk = p.slice(p.indexOf('const runBulk = async'), p.indexOf('const undoBulkRow = async'))
    // 初めは誰にも✔︎を付けない（外す方式＝off は持たない）
    assert.match(p, /setBulk\(\{ day, on: \[\], program: null \}\)/)
    assert.doesNotMatch(p, /\boff: /)
    assert.match(p, /const bulkOn = bulkShown === null \|\| bulk === null \? \[\] : bulkDoneChosen\(bulkShown\.picks, bulk\.on\)/)
    assert.match(p, /on: bulkDoneToggle\(ids, x\.residentId\)/)
    assert.match(bulk, /const shown = bulkOn\.map\(\(x\) => x\.residentId\)\s*if \(shown\.length === 0\) return/)
    assert.match(p, /disabled=\{!canWrite \|\| busy \|\| bulkOn\.length === 0\} onClick=\{\(\) => void runBulk\(\)\}/)
    assert.match(p, /`選んだ \$\{bulkOn\.length\}名を完了にする`/)
    // 表の上のボタンは人数を言い切らない
    assert.match(p, /`まとめて完了（\$\{TRAINING_BULK_MAX\}名まで）`/)
    assert.doesNotMatch(p, /まとめて完了（\$\{bulkBase\.picks\.length\}名）/)
    // 帰宅済みの方は出さない
    assert.match(p, /const arrivedSet = new Set\(\(board\?\.rows \?\? \[\]\)\.filter\(\(r\) => r\.state === 'present'\)\.map\(\(r\) => r\.residentId\)\)/)
    // 画面を離れたら残りを送らない
    assert.match(bulk, /if \(goneRef\.current\) \{\s*failed\.push\(\{ name, why: MSG_BULK_LEFT \}\)\s*continue/)
    assert.ok(bulk.indexOf('goneRef.current') < bulk.indexOf('await sendNew('))
    // 結果は共通の知らせにも・入らなかった方がいる知らせは日を変えても残す
    assert.match(bulk, /show\(text\)/)
    assert.match(bulk, /\.\.\.\(ok \? \{\} : \{ keep: true as const \}\)/)
    assert.match(p, /setBulkMsg\(\(cur\) => \(cur !== null && cur\.keep === true \? cur : null\)\)/)
    assert.match(p, /bulkMsg !== null && \(bulkMsg\.day === day \|\| bulkMsg\.keep === true\)/)
    // 結果の窓には、実際に入った開始時刻を出す
    assert.match(p, /`開始 \$\{row\.started_at\.replace\(\/\^0\(\\d\)\/, '\$1'\)\}・\$\{row\.duration_min \?\? '—'\}分 \$\{row\.program\}`/)
  })
  it('写す（反証レビューの直し）: 職員の一覧を読める前は決めつけない・押せない。先に入っていた分は「既に入っていました」と分けて数える', () => {
    assert.match(p, /const staffLoaded = Array\.isArray\(staff\)\s*const copyPlan = copyAsk === null \|\| !staffLoaded \? null : staffingCopyPlan\(copyAsk\.items, activeStaffIds\)/)
    assert.match(p, /\{MSG_STAFF_LOADING\}/)
    const copy = p.slice(p.indexOf('const runCopy = async'), p.indexOf('const arrivedSet = '))
    assert.match(copy, /else if \(r\.kind === 'taken'\) taken \+= 1\s*else saved \+= 1/)
    assert.match(copy, /taken > 0 \? `\$\{taken\}件は既に入っていました。` : ''/)
  })
  it('1人分だけの窓（embed）: 配置が無くて指導員が決まらない時に、同じ〔前回の配置を写す〕と同じ確かめの窓を出す', () => {
    const block = p.slice(p.indexOf('const rid = embed.residentId'), p.lastIndexOf('{header}'))
    assert.match(block, /\{fresh !== null && fresh\.instructor_id === null && copyButton !== null \? \(/)
    assert.match(block, /\{copyDialog\}/)
    assert.doesNotMatch(block, /runBulk|openBulk/)
  })
})
