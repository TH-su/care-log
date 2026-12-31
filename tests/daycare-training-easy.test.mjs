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
    // 2026-12-31 代表者の決定「全員を選べる。5名ずつの組・組ごとの開始時刻」（固定し直し）: 窓に並べる方は 記録なし・在席・内容あり だけで決め、
    // 開始時刻・指導員・来所との前後は組ごとに決める（bulkGroupPlan）
    it('窓に並ぶのは 記録なし・在席・前回の内容あり の方。来所時刻を一緒に持つ', () => {
      const r = T.bulkDonePicks(base())
      assert.deepEqual(r.picks, [{ residentId: 1, program: '歩行・筋力', fromPrevious: true, arrivedAt: '09:30' }])
      assert.deepEqual(r.skipped, { recorded: [2], notArrived: [4], noProgram: [3, 5] })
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
    it('今日でない日は誰も対象にしない', () => {
      const r = T.bulkDonePicks(base({ today: '2027-01-01' }))
      assert.deepEqual(r.picks, [])
      assert.deepEqual(Object.values(r.skipped).flat(), [])
    })
    it('✔︎は初めは無し・人数の上限は無い（6人目も付く）・付いている方は外せる。実際に入れる方は窓の並びのまま', () => {
      let on = []
      for (const rid of [9, 3, 7, 1, 5, 8]) on = T.bulkDoneToggle(on, rid)
      assert.deepEqual(on, [9, 3, 7, 1, 5, 8])
      assert.deepEqual(T.bulkDoneToggle(on, 7), [9, 3, 1, 5, 8])
      const picks = [1, 2, 3, 4, 5, 6, 7].map((rid) => ({ residentId: rid, program: '歩行', fromPrevious: true, arrivedAt: '09:30' }))
      assert.deepEqual(T.bulkDoneChosen(picks, []), [], '初めは誰も入れない')
      assert.deepEqual(T.bulkDoneChosen(picks, [6, 2]).map((x) => x.residentId), [2, 6])
      assert.equal(T.bulkDoneChosen(picks, [1, 2, 3, 4, 5, 6, 7]).length, 7)
      assert.deepEqual(T.bulkDoneChosen(picks, [99]), [], '窓に並んでいない方は入れない')
    })
  })

  describe('まとめて〔完了〕の組（純ロジック・代表者の決定 2026-12-31「5名ずつの組・組ごとに20分ずらす・時刻は直せる」）', () => {
    const pk = (rid, arrivedAt = '09:30') => ({ residentId: rid, program: '歩行', fromPrevious: true, arrivedAt })
    const people = (n) => Array.from({ length: n }, (_, i) => pk(i + 1))
    const plan = (over = {}) => T.bulkGroupPlan({ chosen: people(12), base: '11:00', edited: {}, nowMin: 15 * 60, staffing: [st({ day: DAY, staff_id: 3 })], day: DAY, ...over })
    it('1組の人数は5（定数1か所）。選んだ方を並びの順に5名ずつの組に分ける', () => {
      assert.equal(T.TRAINING_BULK_GROUP_SIZE, 5)
      assert.deepEqual(plan().map((g) => g.members.map((m) => m.residentId)), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12]])
      assert.deepEqual(plan({ chosen: [] }), [])
      assert.equal(plan({ chosen: people(5) }).length, 1)
      assert.equal(plan({ chosen: people(25) }).length, 5)
    })
    // 2026-12-31（固定し直し・仮置き）: 初めの時刻は「最後の組が基準（窓を開いた時の時刻）に終わる」形で逆算する。
    // それまでは 1組目＝今−20分・以降＋20分で、3組目からが必ず今より先になり押せなかった
    it('初めの時刻: 最後の組＝基準−20分、その前は20分ずつ前。1組だけなら1回押しと同じ', () => {
      assert.equal(T.bulkBaseStart(11 * 60), '11:00')
      assert.deepEqual(plan().map((g) => g.start), ['10:00', '10:20', '10:40'])
      assert.deepEqual(plan({ chosen: people(25) }).map((g) => g.start), ['09:20', '09:40', '10:00', '10:20', '10:40'])
      assert.deepEqual(plan({ chosen: people(3) }).map((g) => g.start), [T.defaultStartTime(11 * 60)])
      assert.deepEqual(plan().map((g) => g.edited), [false, false, false])
      // 基準の時刻に押せば、どの組も今以前（今より先で止まらない）
      assert.ok(plan({ nowMin: 11 * 60, chosen: people(25).map((x) => ({ ...x, arrivedAt: '09:00' })) }).every((g) => g.error === null && g.instructor_id === 3))
      // 逆算した時刻が来所より前になる組は、今ある検査で止まる（来所 9:30・1組目 9:20）
      assert.deepEqual(plan({ nowMin: 11 * 60, chosen: people(25) }).map((g) => g.error?.kind ?? null), ['beforeArrival', null, null, null, null])
    })
    it('前の日へはまたがない: 0:00 で止め、来所より前なら今ある検査で止まる', () => {
      const r = plan({ base: '00:50', nowMin: 50, chosen: people(12).map((x) => ({ ...x, arrivedAt: '00:10' })) })
      assert.deepEqual(r.map((g) => g.start), ['00:00', '00:10', '00:30'])
      assert.deepEqual(r.map((g) => g.error?.kind ?? null), ['beforeArrival', null, null])
    })
    it('人が直した時刻は組の番号ごとに保つ。直していない組は、組の数が変わるたびに出し直す。1組目を直してもほかの組は動かない', () => {
      const edited = { 1: '13:05' }
      assert.deepEqual(plan({ edited }).map((g) => g.start), ['10:00', '13:05', '10:40'])
      // 1人外して組み直しても（12名→11名・2組目の顔ぶれが変わっても）2組目の時刻は残る
      const eleven = people(12).filter((x) => x.residentId !== 2)
      const re = plan({ edited, chosen: eleven })
      assert.deepEqual(re.map((g) => g.members.map((m) => m.residentId)), [[1, 3, 4, 5, 6], [7, 8, 9, 10, 11], [12]])
      assert.deepEqual(re.map((g) => [g.start, g.edited]), [['10:00', false], ['13:05', true], ['10:40', false]])
      // 組が減る（3組→2組）・増える（3組→4組）と、直していない組は出し直り、直した組は残る
      assert.deepEqual(plan({ edited, chosen: people(10) }).map((g) => g.start), ['10:20', '13:05'])
      assert.deepEqual(plan({ edited, chosen: people(16) }).map((g) => g.start), ['09:40', '13:05', '10:20', '10:40'])
      // 1組目だけ直す
      assert.deepEqual(plan({ edited: { 0: '09:40' } }).map((g) => g.start), ['09:40', '10:20', '10:40'])
    })
    // 反証レビュー（2026-12-31）の直し: 1組目も「直した時刻」として固定する（前は 2組目以降だけ → 組が増えると1組目が逆算で動き、同じ時刻の組ができた）
    it('〔後ろの組を20分ずつにそろえる〕: 1組目の今の時刻を固定し、2組目以降を20分ずつ。1組目が読めなければ変えない', () => {
      assert.deepEqual(T.bulkAlignAfterFirst('11:00', { 0: '09:40', 1: '13:05' }, 3), { 0: '09:40', 1: '10:00', 2: '10:20' })
      assert.deepEqual(T.bulkAlignAfterFirst('11:00', {}, 3), { 0: '10:00', 1: '10:20', 2: '10:40' })
      assert.deepEqual(T.bulkAlignAfterFirst('11:00', { 0: '', 1: '13:05' }, 3), { 0: '', 1: '13:05' })
    })
    it('そろえた後に組が増えたら、増えた組は前の組＋20分で続く（同じ時刻の組を作らない）', () => {
      const edited = T.bulkAlignAfterFirst('11:00', {}, 3)
      const more = plan({ edited, chosen: people(22), chain: true }).map((g) => g.start)
      assert.deepEqual(more, ['10:00', '10:20', '10:40', '11:00', '11:20'])
      assert.equal(new Set(more).size, more.length)
      // そろえていない時（chain なし）は今までどおり逆算（直した組だけ残る）
      assert.deepEqual(plan({ edited: { 1: '13:05' }, chosen: people(16) }).map((g) => g.start), ['09:40', '13:05', '10:20', '10:40'])
      // そろえた後に1つの組を自動に戻すと、その組も前の組＋20分
      assert.deepEqual(plan({ edited: { 0: '10:00', 2: '12:00' }, chain: true }).map((g) => g.start), ['10:00', '10:20', '12:00'])
      // もう一度そろえる（chain のまま）: 今の1組目から
      assert.deepEqual(T.bulkAlignAfterFirst('11:00', { 0: '09:00' }, 4, true), { 0: '09:00', 1: '09:20', 2: '09:40', 3: '10:00' })
    })
    it('組の数を超えた番号の直しは捨てる（組が減った後に増えた組へ、前の直しを付けない）', () => {
      assert.equal(T.bulkGroupCount(0), 0)
      assert.equal(T.bulkGroupCount(5), 1)
      assert.equal(T.bulkGroupCount(6), 2)
      assert.deepEqual(T.bulkPruneEdited({ 0: '09:00', 1: '13:05', 2: '14:00' }, 2), { 0: '09:00', 1: '13:05' })
      assert.deepEqual(T.bulkPruneEdited({ 2: '14:00' }, 2), {})
      // 誰も選んでいない時も、出している1組目の枠の直しだけは残す
      assert.deepEqual(T.bulkPruneEdited({ 0: '09:00', 1: '13:05' }, 0), { 0: '09:00' })
    })
    it('直した組の顔ぶれの指紋: 直した組だけを見る。顔ぶれが変わると確かめが要る・直していなければ要らない', () => {
      const ids = (n) => people(n).map((x) => x.residentId)
      // 直していない（全部が自動の時刻）→ 指紋は空・確かめない
      assert.equal(T.bulkEditedKey(ids(12), {}), '')
      assert.equal(T.bulkConfirmNeeded('', ''), false)
      assert.equal(T.bulkConfirmNeeded('', '1:6,7,8,9,10'), false)
      // 2組目を直した時
      const k = T.bulkEditedKey(ids(12), { 1: '13:05' })
      assert.equal(k, '1:6,7,8,9,10')
      assert.equal(T.bulkConfirmNeeded(k, k), false)
      // 1組目の方を1人外す → 2組目の顔ぶれがずれる → 確かめが要る
      const k2 = T.bulkEditedKey(ids(12).filter((x) => x !== 2), { 1: '13:05' })
      assert.equal(k2, '1:7,8,9,10,11')
      assert.equal(T.bulkConfirmNeeded(k2, k), true)
      // 確かめた後にまた変わる（別の端末の記録で一覧から消えた）→ もう一度
      const k3 = T.bulkEditedKey(ids(12).filter((x) => x !== 2 && x !== 9), { 1: '13:05' })
      assert.equal(T.bulkConfirmNeeded(k3, k2), true)
      // 直していない組（3組目）の顔ぶれだけが変わるのは確かめない
      assert.equal(T.bulkConfirmNeeded(T.bulkEditedKey(ids(11), { 1: '13:05' }), k), false)
      // 直した組が人数で無くなった時は指紋に入らない
      assert.equal(T.bulkEditedKey(ids(5), { 1: '13:05' }), '')
    })
    it('組の時刻の順が前後しているか（読める時刻だけ・同じ時刻は数えない）', () => {
      assert.equal(T.bulkTimesOutOfOrder([{ start: '10:00' }, { start: '10:20' }, { start: '10:40' }]), false)
      assert.equal(T.bulkTimesOutOfOrder([{ start: '10:00' }, { start: '13:05' }, { start: '10:40' }]), true)
      assert.equal(T.bulkTimesOutOfOrder([{ start: '10:00' }, { start: '' }, { start: '10:40' }]), false)
      assert.equal(T.bulkTimesOutOfOrder([{ start: '10:00' }, { start: '10:00' }]), false)
      assert.equal(T.bulkTimesOutOfOrder([]), false)
    })
    it('結果の組ごとの行: 実際に入った人数で数え、0名の組は出さない', () => {
      assert.equal(
        T.bulkResultGroupsText([
          { index: 0, start: '09:00', saved: 4 },
          { index: 1, start: '09:20', saved: 0 },
          { index: 2, start: '10:40', saved: 2 },
        ]),
        '1組目 9:00（4名）・3組目 10:40（2名）',
      )
      assert.equal(T.bulkResultGroupsText([{ index: 0, start: '09:00', saved: 0 }]), '')
    })
    it('時刻の検査: 空・形が違う（1人ずつの保存の検査と同じ文）・来所より前（その方を返す）・今より先。終わりが今より後になるのは止めない', () => {
      const one = T.trainingInputErrors({ result: 'done', started_at: '', minutes: '20', program: 'x', instructor_id: 1, assisted_by: null, cancel_reason: null, cancel_note: '', note: '' }).started_at
      assert.deepEqual(plan({ edited: { 0: '' } })[0].error, { kind: 'time', text: one })
      assert.equal(plan({ edited: { 0: '25:00' } })[0].error.kind, 'time')
      assert.deepEqual(plan({ edited: { 0: '10:00' }, chosen: [pk(1), pk(2, '10:30'), pk(3, '10:01')] })[0].error, { kind: 'beforeArrival', who: [2, 3] })
      assert.equal(plan({ edited: { 0: '10:00' }, chosen: [pk(1, '10:00')] })[0].error, null, '来所と同じ時刻は入れられる')
      assert.equal(plan({ chosen: [pk(1, null)] })[0].error, null, '来所時刻が分からない方は止めない')
      // 今 10:30: 1組目 10:00 は入る・2組目 10:20 は入る（終わり 10:40 が今より後でも止めない）・3組目 10:40 は今より先
      assert.deepEqual(plan({ nowMin: 10 * 60 + 30 }).map((g) => g.error?.kind ?? null), [null, null, 'future'])
      assert.equal(plan({ nowMin: 10 * 60 + 40 })[2].error, null, '今ちょうどは入れられる')
    })
    it('指導員は組の開始時刻の時間帯で1回押しと同じ決まり。決まらない組は入れない', () => {
      const split = [st({ day: DAY, staff_id: 3, from_time: '09:00', to_time: '10:30' }), st({ day: DAY, staff_id: 4, from_time: '10:30', to_time: '16:00' })]
      const r = plan({ staffing: split })
      assert.deepEqual(r.map((g) => g.instructor_id), [3, 3, 4])
      assert.deepEqual(r.map((g) => g.instructor_id), r.map((g) => T.instructorFor(split, DAY, g.start)))
      assert.deepEqual(plan({ staffing: [] }).map((g) => g.error?.kind), ['noInstructor', 'noInstructor', 'noInstructor'])
      assert.equal(plan({ staffing: [st({ day: DAY, staff_id: 3 }), st({ day: DAY, staff_id: 4 })] })[0].error.kind, 'noInstructor')
    })
    it('同じ指導員の時刻が組どうしで重なる時は、止めずに前の組の番号を返す（20分ちょうど後ろは重ならない）', () => {
      assert.deepEqual(plan().map((g) => g.overlaps), [[], [], []])
      const r = plan({ edited: { 1: '10:10', 2: '10:00' } })
      assert.deepEqual(r.map((g) => g.overlaps), [[], [0], [0, 1]])
      assert.ok(r.every((g) => g.error === null))
      // 指導員が違う組どうしは知らせない
      const split = [st({ day: DAY, staff_id: 3, from_time: '09:00', to_time: '10:05' }), st({ day: DAY, staff_id: 4, from_time: '10:05', to_time: '16:00' })]
      assert.deepEqual(plan({ staffing: split, edited: { 1: '10:10' } }).map((g) => g.overlaps), [[], [], []])
    })
  })

  describe('まとめて〔完了〕の結果（純ロジック）', () => {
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
    // 2026-12-31 組の形（固定し直し・意図は同じ）: 開始時刻と指導員だけ、その組のものに替える
    assert.match(bulk, /const input: TrainingInput = \{ \.\.\.freshInput\(rid, d, 'done', now\), program: pick\.program, started_at: g\.start, instructor_id: g\.instructor_id \}/)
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
    // 2026-12-31 組の形（固定し直し）: 押した時に組を作り直し、入れられない組が1つでもあれば送らない。送るのは組の順・組の中の順
    assert.match(bulk, /const groups = bulkPlan\(now\)\s*if \(groups\.length === 0 \|\| groups\.some\(\(g\) => g\.error !== null\) \|\| bulkAsk\) return/)
    assert.match(bulk, /for \(const g of groups\) \{\s*for \(const pick of g\.members\) \{/)
    assert.match(bulk, /else if \(r\.kind === 'taken'\) failed\.push\(\{ name, why: MSG_BULK_TAKEN \}\)/)
    assert.match(bulk, /\} catch \(e\) \{\s*failed\.push\(/)
    assert.match(bulk, /const text = bulkDoneSummary\(\{ saved: saved\.length, queued, failed \}\)/)
    assert.match(p, /useEffect\(\(\) => setBulk\(null\), \[day, today\]\)/)
    // 対象の選び方は純関数（1回押しと同じ材料）。入った方には1人ずつ〔元に戻す〕（今の undoSession）
    assert.match(p, /recorded: new Set\(targets\.filter\(\(rid\) => trainingFilled\(sessions, pending, rid, day\)\)\)/)
    assert.match(p, /if \(await undoSession\(row\)\) setBulk\(/)
    // ✔︎は読み上げで分かる形
    assert.match(p, /role="checkbox"\s+aria-checked=\{on\}/)
  })
  it('まとめて（代表者の決定 2026-12-31「全員を選べる・5名ずつの組・組ごとの開始時刻・時刻は直せる」）: 初めは✔︎なし・上限なし・在席の方だけ・離れたら打ち切る・結果は共通の知らせにも', () => {
    const bulk = p.slice(p.indexOf('const runBulk = async'), p.indexOf('const undoBulkRow = async'))
    // 初めは誰にも✔︎を付けない。1組目の時刻は開いた時に1度だけ決める（描くたびに時計から作り直さない）
    assert.match(p, /setBulk\(\{ day, on: \[\], program: null, base: bulkBaseStart\(nowMinutes\(\)\), edited: \{\}, confirmedKey: '' \}\)/)
    assert.equal((p.match(/bulkBaseStart\(/g) ?? []).length, 1)
    assert.doesNotMatch(p, /\boff: /)
    assert.match(p, /const bulkOn = bulkShown === null \|\| bulk === null \? \[\] : bulkDoneChosen\(bulkShown\.picks, bulk\.on\)/)
    assert.match(p, /on: bulkDoneToggle\(ids, x\.residentId\)/)
    assert.match(p, /bulkGroupPlan\(\{ chosen: bulkOn, base: bulk\.base, edited: bulk\.edited, nowMin: now, staffing, day: bulk\.day, chain: bulk\.chain === true \}\)/)
    // 入れられない組がある・0名の時は押せない
    // 反証レビュー（2026-12-31）の直し: 直した組の顔ぶれが変わったら、〔確かめました〕まで押せない
    assert.match(p, /disabled=\{!canWrite \|\| busy \|\| bulkOn\.length === 0 \|\| bulkBlocked \|\| bulkAsk\} onClick=\{\(\) => void runBulk\(\)\}/)
    assert.match(p, /const bulkAsk = bulk !== null && bulk\.result === undefined && bulkConfirmNeeded\(bulkKey, bulk\.confirmedKey\)/)
    assert.match(p, /const MSG_BULK_MEMBERS = '組の顔ぶれが変わりました。直した時刻がその組の方に合っているか確かめてください'/)
    assert.match(p, /\{ \.\.\.cur, confirmedKey: bulkKey \}\)\)\} className=\{btn\}>\s*確かめました/)
    // 直した組には文字つきの印と〔自動に戻す〕
    assert.match(p, /\{g\.edited \? \([\s\S]{0,300}直した時刻[\s\S]{0,300}onClick=\{\(\) => resetGroupTime\(g\.index\)\}[\s\S]{0,120}自動に戻す/)
    // 組の数を超えた直しは捨てる
    assert.match(p, /edited: bulkPruneEdited\(cur\.edited, bulkCount\)/)
    // 重なり・順の前後は止めずに知らせる（⚠・完了のボタンの近くにも）
    assert.match(p, /時間が重なる組が \{bulkOverlapN\} 組あります。/)
    assert.match(p, /組の時刻の順が前後しています。/)
    assert.match(p, /時刻を直すか、窓を閉じて配置を入れてください（閉じると、選んだ内容は消えます）。/)
    assert.match(p, /`選んだ \$\{bulkOn\.length\}名を完了にする`/)
    // 上限の文は消した・表の上のボタンは「まとめて完了」
    assert.doesNotMatch(p, /名まで|MSG_BULK_MAX|TRAINING_BULK_MAX|aria-disabled=\{capped/)
    assert.match(p, /\{bulkBase\.picks\.length > 0 \? 'まとめて完了' : 'まとめて完了（内容を選ぶ）'\}/)
    // 〔全員を選ぶ〕〔選択を外す〕・組ごとの時刻の入力（読み上げの名前つき）・人が直した時刻は組の番号で持つ
    assert.match(p, /on: bulkShown\.picks\.map\(\(x\) => x\.residentId\) \}\)\)\} className=\{btn\}>\s*全員を選ぶ/)
    // 〔選択を外す〕は直した時刻も全部捨てる（反証レビュー 2026-12-31）
    assert.match(p, /\{ \.\.\.cur, on: \[\], edited: \{\}, chain: undefined, confirmedKey: '' \}\)\)\} className=\{btn\}>\s*選択を外す/)
    assert.match(p, /type="time"\s+value=\{g\.start\}\s+disabled=\{busy\}\s+onChange=\{\(e\) => setGroupTime\(g\.index, e\.target\.value\)\}\s+aria-label=\{`\$\{g\.index \+ 1\}組目の開始時刻`\}/)
    assert.match(p, /setEdited\(\(cur\) => \(\{ \.\.\.cur\.edited, \[index\]: value \}\)\)/)
    assert.match(p, /setEdited\(\(cur\) => bulkAlignAfterFirst\(cur\.base, cur\.edited, bulkGroups\.length, cur\.chain === true\), true\)/)
    // 文は反証レビュー（2026-12-31）で替えた（「今」は窓を開いた時刻のこと）
    assert.match(p, /初めの時刻は、この窓を開いた時刻に最後の組が終わる形で入れています/)
    assert.match(p, /と時間が重なっています（同じ指導員）。/)
    // 結果に組ごとの開始時刻
    // 結果の組ごとの行は実際に入った人数（0名の組は出さない）
    assert.match(p, /入った組と開始時刻: \{bulk\.result\.groups\}/)
    assert.match(bulk, /bulkResultGroupsText\(groups\.map\(\(g\) => \(\{ index: g\.index, start: g\.start, saved: savedIn\.get\(g\.index\) \?\? 0 \}\)\)\)/)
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
