// デイ 段1b（2026-12-23・本人指示）: デイ利用表の当日の変更を一覧に重ねる・「確かめること」の判定・帰りの抜け・出欠の確かめ。
// 実行: npm test
//
// 1. 重ね方（src/lib/daycareChanges.ts・buildDaycareBoard）: 休み・追加・時間の変更・2件の予定・照合できない方・元の行を書き換えない
// 2. 判定の表（src/lib/daycareTodo.ts）: 承認後の予定 × 今の状態 × 自動の記録か × 時刻 で、1人に1つだけ
// 3. 帰りの抜け（予定の時刻で入れられる方・先に確かめる方・1人ずつの方）
// 4. db.ts（偽の Supabase・通信しない）: 関数が無い DB・旗が切・形が崩れた一覧・圏外・出欠を確かめた印・到着の自動の印を外す
// 個人情報は置かない（数値IDだけ）。

import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { registerLoadFailure } from './ts-load.mjs'
import { BATH_CHANGES, serverGivesBath } from './daycare-bath-table.mjs'
import { PAST_DAY_CASES, TRAINING_PATCHES, TRAINING_REFUSED, TRAINING_ROWS } from './daycare-past-day-table.mjs'

let CH = null
let DC = null
let TD = null
let PR = null
let CT = null
let DB = null
let SO = null
let loadError = null
try {
  const { registerHooks } = await import('node:module')
  if (typeof registerHooks !== 'function') throw new Error('no registerHooks')
  registerHooks({
    resolve(specifier, context, next) {
      if (/^\.{1,2}\//.test(specifier) && !/\.[a-zA-Z0-9]+$/.test(specifier)) {
        try {
          return next(`${specifier}.ts`, context)
        } catch {
          // .ts が無いものは元の指定へ戻す
        }
      }
      return next(specifier, context)
    },
  })
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
    removeItem: (k) => void store.delete(k),
  }
  CH = await import('../src/lib/daycareChanges.ts')
  DC = await import('../src/lib/daycare.ts')
  TD = await import('../src/lib/daycareTodo.ts')
  PR = await import('../src/lib/daycareProgress.ts')
  CT = await import('../src/lib/daycareContact.ts')
  SO = await import('../src/lib/stoppedOps.ts')
  DB = await import('../src/lib/db.ts?daycaretodo')
} catch (e) {
  loadError = e
  TD = null
}

const D = '2026-12-23'
const plan = (id, over = {}) => ({
  sched_id: `s${id}`,
  event_id: `e${id}`,
  resident_id: id,
  match: 'mid',
  dup: false,
  external: false,
  hospitalized: false,
  start_time: '09:00',
  end_time: '16:00',
  bathing: true,
  bath_resident_id: id,
  plan_rev: 1,
  updated_at: null,
  ...over,
})
const change = (id, kind, over = {}) => ({
  sched_id: `s${id}`,
  resident_id: id,
  match: 'mid',
  dup: false,
  hospitalized: false,
  kind,
  start_time: kind === 'absent' ? null : '10:30',
  end_time: kind === 'absent' ? null : '15:00',
  bathing: false,
  moved: kind !== 'absent',
  away: false,
  ...over,
})
const att = (id, over = {}) => ({
  id: 100 + id,
  resident_id: id,
  day: D,
  arrived_at: null,
  left_at: null,
  absent: false,
  absent_reason: null,
  note: null,
  recorded_by: null,
  rev: 1,
  arrived_auto: false,
  left_auto: false,
  ...over,
})
const autoArrived = (id, over = {}) => att(id, { arrived_at: '09:00', arrived_auto: true, ...over })
const autoRest = (id, over = {}) => att(id, { absent: true, absent_reason: 'later', ...over })
const people = [1, 2, 3, 4].map((id) => ({ id, name: `見本${id}`, kana: `みほん${id}` }))
const boardOf = (planRows, attendance, changes, over = {}) =>
  DC.buildDaycareBoard({ planRows, source: planRows.length > 0 ? 'kv' : 'none', residents: people, attendance, changes, ...over })
const rowOf = (planRows, attendance, changes) => boardOf(planRows, attendance, changes).rows.find((r) => r.residentId === 1)

if (TD === null) registerLoadFailure('デイ 段1b', loadError)
else {
  describe('段1b 未送信に残った出欠の直し（設定の「送れていない記録」）', () => {
    const op = (payload, over = {}) => ({ table: 'daycare_attendance', kind: 'update', state: 'conflict', payload: { ...payload, edited_by: 1 }, ...over })
    const row = (over = {}) => ({ id: 1, rev: 3, resident_id: 2, day: D, arrived_at: '09:00', left_at: null, absent: false, absent_reason: null, deleted_at: null, ...over })
    const rest = row({ arrived_at: null, absent: true, absent_reason: 'later' })
    const gone = { ...rest, deleted_at: '2026-12-23T05:00:00Z' }
    const lines = (o, r) => SO.stoppedOpLines(o, (id) => `利用者${id}`, r).map((l) => `${l.label}：${l.value}`)
    it('ほかの端末で取り消された・休みに変わった時は、押しても直せないボタンを出さず、何になったかを出す（反証5回目 中3）', () => {
      const keep = op({ absent: true })
      assert.equal(SO.stoppedOpCannotFix(keep, gone), true)
      assert.ok(lines(keep, gone).includes('状態：取り消されています'))
      const unleave = op({ left_at: null })
      assert.equal(SO.stoppedOpCannotFix(unleave, rest), true)
      assert.ok(lines(unleave, rest).includes('状態：休みになっています'))
    })
    it('休みではなくなった方に、休みの印だけ・理由だけの修正は送れない（データベースの制約・見直し6回目 中2）', () => {
      const here = row({ arrived_at: '10:35' })
      for (const o of [op({ absent: true }), op({ absent_reason: 'condition' })]) {
        for (const r of [here, row({ arrived_at: null })]) {
          assert.equal(SO.stoppedOpCannotFix(o, r), true)
          assert.ok(lines(o, r).includes('状態：休みではなくなっています'))
        }
        assert.equal(SO.stoppedOpCannotFix(o, rest), false, '休みのままなら、この端末の内容で直せる')
      }
      // 休みに変わった方へ時刻は書けない
      assert.equal(SO.stoppedOpCannotFix(op({ left_at: '15:30' }), rest), true)
      assert.ok(lines(op({ left_at: '15:30' }), rest).includes('状態：休みになっています'))
      // 到着の無い帰宅・帰宅のある方の到着の取り消し・到着より前の帰宅も断られる（いまの到着と帰宅を両方出す）
      const cut = [
        [op({ left_at: '15:30' }), row({ arrived_at: null }), '状態：到着 なし・帰宅 なし'],
        [op({ arrived_at: null }), row({ arrived_at: '09:00:00', left_at: '15:30:00' }), '状態：到着 9:00・帰宅 15:30'],
        [op({ left_at: '15:30' }), row({ arrived_at: '16:00:00' }), '状態：到着 16:00・帰宅 なし'],
      ]
      for (const [o, r, want] of cut) {
        assert.equal(SO.stoppedOpCannotFix(o, r), true)
        assert.ok(lines(o, r).includes(want), `${want} ← ${lines(o, r).join(' / ')}`)
      }
      // 備考だけの修正は、休みでも来ている方でも直せる
      assert.equal(SO.stoppedOpCannotFix(op({ note: '見本' }), rest), false)
      assert.equal(SO.stoppedOpCannotFix(op({ note: '見本' }), here), false)
    })
    it('直せる時（時刻が違うだけ・休みの付け外し）と、取り消し・くらべる前は、今までどおり', () => {
      assert.equal(SO.stoppedOpCannotFix(op({ left_at: '15:30' }), row({ left_at: '15:00' })), false)
      assert.equal(SO.stoppedOpCannotFix(op({ absent: false, absent_reason: null, arrived_at: '10:00', left_at: null }), rest), false)
      assert.equal(SO.stoppedOpCannotFix(op({ absent: true, absent_reason: 'later', arrived_at: null, left_at: null }), row()), false)
      assert.equal(SO.stoppedOpCannotFix(op({ deleted_at: '2026-12-23T05:00:00Z' }), gone), false)
      assert.equal(SO.stoppedOpCannotFix(op({ absent: true }, { kind: 'insert' }), gone), false)
      assert.equal(SO.stoppedOpCannotFix(op({ absent: true }), undefined), false)
      assert.equal(lines(op({ left_at: '15:30' }), row({ left_at: '15:00' })).some((l) => l.startsWith('状態')), false)
    })
    // 2026-12-24（本人指示「押しても断られるボタンの直し」）: 前は出欠だけを見ていて、ほかの記録では「直せる」としていた。書き換えはどの表でも
    // 取り消されていない行にしか当たらない（db.ts の sendQueuedUpdate）ので、何度押しても「さらに他の端末で変わりました」と出て終わらなかった
    it('ほかの端末で取り消された記録の修正は、どの表でも直せない。取り消しどうしが重なった時は、外すだけでよいので数えない', () => {
      for (const [table, payload] of [
        ['bath_records', { result: 'full' }],
        ['med_admin', { status: 'taken' }],
        ['fluid_intake', { amount_ml: 200 }],
        ['daycare_training_sessions', { note: '見本' }],
        ['daycare_home_visits', { life_status: '見本' }],
      ]) {
        const live = { ...TRAINING_ROWS.done, id: 1, rev: 3, resident_id: 2, day: D, deleted_at: null }
        assert.equal(SO.stoppedOpCannotFix(op(payload, { table }), { ...live, deleted_at: '2026-12-23T05:00:00Z' }), true, table)
        assert.equal(SO.stoppedOpCannotFix(op(payload, { table }), live), false, `${table}: 取り消されていなければ直せる`)
        const del = op({ deleted_at: '2026-12-23T05:00:00Z' }, { table })
        assert.equal(SO.stoppedOpCannotFix(del, { ...live, deleted_at: '2026-12-23T04:00:00Z' }), false, `${table}: 取り消しどうし`)
      }
      // 次にする事は、デイの記録ならデイの画面、ほかは記録の画面で確かめる
      assert.match(SO.stoppedOpStuckText({ table: 'daycare_training_sessions' }, 'cannotFix'), /^この端末の内容では直せません。デイの画面で/)
      assert.match(SO.stoppedOpStuckText({ table: 'fluid_intake' }, 'cannotFix'), /^この端末の内容では直せません。記録の画面で/)
    })
    it('機能訓練の時間だけ・理由だけの修正が、ほかの端末の中止・実施と重なって必ず断られるのは、サーバーと同じ組み合わせだけ', () => {
      for (const [rk, r] of Object.entries(TRAINING_ROWS)) {
        for (const [pk, patch] of Object.entries(TRAINING_PATCHES)) {
          const o = op(patch, { table: 'daycare_training_sessions' })
          const now = { ...r, id: 1, rev: 3, resident_id: 2, day: D, deleted_at: null }
          assert.equal(SO.stoppedOpCannotFix(o, now), TRAINING_REFUSED.includes(`${rk}/${pk}`), `${rk}/${pk}`)
        }
      }
      // 何に変わったために直せないのかを出す（時間だけの修正では、いまの結果が欄に並ばない）
      const t = (patch, r) => lines(op(patch, { table: 'daycare_training_sessions' }), { ...r, resident_id: 2, day: D, deleted_at: null })
      assert.ok(t({ duration_min: 30 }, TRAINING_ROWS.cancel).includes('状態：中止になっています（理由：体調不良）'), t({ duration_min: 30 }, TRAINING_ROWS.cancel).join(' / '))
      assert.ok(t({ cancel_reason: 'time' }, TRAINING_ROWS.done).includes('状態：中止ではなくなっています'))
    })
  })
  describe('現場のログインで、過去の日の書き込みが止まった時（設定の「送れていない記録」・2026-12-24 本人指示）', () => {
    const YDAY = '2026-12-22'
    const name = (id) => `利用者${id}`
    const staff = (id) => `職員${id}`
    /** 表の1件を、止まった送信待ちと「いまの行」にする（時刻は、サーバーが返す秒つきの形） */
    const made = (c, state) => {
      const day = c.day < 0 ? YDAY : D
      const who = c.table === 'daycare_staffing' ? {} : { resident_id: 1 }
      if (c.before === null) return { op: { table: c.table, kind: 'insert', state, errCode: '42501', payload: { ...who, day, ...c.send, recorded_by: 1, client_key: 'k' } }, row: null }
      const sec = Object.fromEntries(Object.entries(c.before).map(([k, v]) => [k, typeof v === 'string' && /^\d\d:\d\d$/.test(v) ? `${v}:00` : v]))
      return { op: { table: c.table, kind: 'update', state, errCode: '42501', payload: { ...c.send, edited_by: 1 } }, row: { id: 1, rev: 3, ...who, day, ...sec, deleted_at: null } }
    }
    it('ボタンを出さないのは、サーバーが必ず断る形だけ（サーバーの試験と同じ表）。事務所・管理者・役割が分からない時は、どれも出す', () => {
      for (const c of PAST_DAY_CASES) {
        for (const state of ['rejected', 'conflict']) {
          const { op, row } = made(c, state)
          assert.equal(SO.stoppedOpStuck(op, row, D, 'field'), c.refused ? 'pastDay' : null, `${c.table} ${c.name}（${state}）`)
          for (const role of ['office', 'admin', null, undefined]) assert.equal(SO.stoppedOpStuck(op, row, D, role), null, `${c.table} ${c.name}（${role}）`)
        }
      }
    })
    it('必ず断られると言い切れない間は、ボタンを隠さない（くらべる前・行が無い修正・日付が読めない・先の記録とぶつかった追加のくらべる前）', () => {
      const leave = made(PAST_DAY_CASES.find((c) => c.name === '前の日の帰宅を入れる'), 'rejected')
      assert.equal(SO.stoppedOpStuck(leave.op, leave.row, D, 'field'), 'pastDay')
      assert.equal(SO.stoppedOpStuck(leave.op, undefined, D, 'field'), null)
      assert.equal(SO.stoppedOpStuck(leave.op, null, D, 'field'), null)
      for (const day of [undefined, null, '', '12/22']) assert.equal(SO.stoppedOpStuck(leave.op, { ...leave.row, day }, D, 'field'), null, String(day))
      const add = made(PAST_DAY_CASES.find((c) => c.name === '前の日の到着を追加'), 'conflict')
      assert.equal(SO.stoppedOpStuck(add.op, undefined, D, 'field'), null)
      // 先の記録と時刻が同じなら、その行の書き換えは通る。違えば断られる
      const same = { id: 1, rev: 3, resident_id: 1, day: YDAY, arrived_at: '09:30:00', left_at: null, absent: false, absent_reason: null, note: null }
      assert.equal(SO.stoppedOpStuck(add.op, same, D, 'field'), null)
      assert.equal(SO.stoppedOpStuck(add.op, { ...same, arrived_at: '09:00:00' }, D, 'field'), 'pastDay')
    })
    it('受け付けられずに止まった修正は、先に〔いまの記録とくらべる〕（どなたの何日か分からないまま送り直させない）。事務所・ほかの表・ほかの理由は、今までどおり', () => {
      const f = (over) => ({ table: 'daycare_attendance', kind: 'update', state: 'rejected', errCode: '42501', payload: { left_at: '15:30', edited_by: 1 }, ...over })
      assert.equal(SO.stoppedOpLookFirst(f({}), D, 'field'), true)
      assert.equal(SO.stoppedOpLookFirst(f({ table: 'daycare_training_sessions', payload: { note: '見本' } }), D, 'field'), true)
      for (const role of ['office', 'admin', null, undefined]) assert.equal(SO.stoppedOpLookFirst(f({}), D, role), false, String(role))
      assert.equal(SO.stoppedOpLookFirst(f({ errCode: '23514' }), D, 'field'), false)
      assert.equal(SO.stoppedOpLookFirst(f({ errCode: null }), D, 'field'), true, '前の版が残した分（理由の控えが無い）も、送って断られる前にくらべる')
      assert.equal(SO.stoppedOpLookFirst(f({ table: 'bath_records', payload: { result: 'full' } }), D, 'field'), false)
      assert.equal(SO.stoppedOpLookFirst(f({ state: 'conflict' }), D, 'field'), false, '競合は、前からくらべてから送る')
      // 追加は中身に日付があるので、断られる形の時だけ
      const add = (payload) => f({ kind: 'insert', payload })
      assert.equal(SO.stoppedOpLookFirst(add({ resident_id: 1, day: YDAY, arrived_at: '09:30', left_at: null, absent: false }), D, 'field'), true)
      assert.equal(SO.stoppedOpLookFirst(add({ resident_id: 1, day: D, arrived_at: '09:30', left_at: null, absent: false }), D, 'field'), false)
      assert.equal(SO.stoppedOpLookFirst(add({ resident_id: 1, day: YDAY, arrived_at: null, left_at: null, absent: true, absent_reason: 'later' }), D, 'field'), false)
    })
    it('言う順番: 取り消された・休みに変わった記録 → 事務所でなら直せる過去の日 → いまの時刻とぶつかる分。取り消しがもう済んでいる時は、外すだけ', () => {
      const cut = { table: 'daycare_attendance', kind: 'update', state: 'conflict', payload: { arrived_at: null, edited_by: 1 } }
      const left = { id: 1, rev: 4, resident_id: 1, day: YDAY, arrived_at: '09:30:00', left_at: '15:30:00', absent: false, absent_reason: null, deleted_at: null }
      // 到着の取り消しの間に帰宅が入った分: 先に帰宅を取り消せば送れる。過去の日の帰宅を取り消せるのは事務所だけなので、現場には事務所を案内する
      assert.equal(SO.stoppedOpStuck(cut, left, D, 'field'), 'pastDay')
      for (const role of ['office', 'admin', null, undefined]) assert.equal(SO.stoppedOpStuck(cut, left, D, role), 'leaveFirst', String(role))
      assert.equal(SO.stoppedOpStuck(cut, { ...left, day: D }, D, 'field'), 'leaveFirst', '当日は、現場でも帰宅を取り消せる')
      // 帰宅を取り消した後にくらべ直すと、送れる（案内が行き止まりにならない）
      for (const role of ['field', 'office', null]) assert.equal(SO.stoppedOpStuck(cut, { ...left, day: D, left_at: null }, D, role), null)
      // 同じ「帰宅には到着が要る」でも、帰宅を入れようとした分は、帰宅を取り消しても送れない
      const leave = { ...cut, payload: { left_at: '15:30', edited_by: 1 } }
      assert.equal(SO.stoppedOpStuck(leave, { ...left, day: D, arrived_at: null, left_at: null }, D, 'office'), 'cannotFix')
      // 取り消された・休みに変わった記録は、中身がもう当てはまらないかもしれない。過去の日でも、先に今の記録を確かめてもらう
      const gone = { ...left, deleted_at: '2026-12-23T05:00:00Z' }
      const rest = { ...left, absent: true, absent_reason: 'later', arrived_at: null, left_at: null }
      for (const row of [gone, rest]) {
        for (const role of ['office', 'admin', null]) assert.equal(SO.stoppedOpStuck(leave, row, D, role), 'cannotFix')
        // 現場のログインでは、過去の日の記録をそこで直せない（事務所に伝える文にする）。当日は現場でも直せる
        assert.equal(SO.stoppedOpStuck(leave, row, D, 'field'), 'cannotFixPast')
        assert.equal(SO.stoppedOpStuck(leave, { ...row, day: D }, D, 'field'), 'cannotFix')
      }
      const minutes = { table: 'daycare_training_sessions', kind: 'update', state: 'conflict', payload: { duration_min: 30 } }
      assert.equal(SO.stoppedOpStuck(minutes, gone, D, 'field'), 'cannotFixPast')
      // 日付で断らない表は、過去の日でも現場でそこで直せる
      assert.equal(SO.stoppedOpStuck({ table: 'bath_records', kind: 'update', state: 'conflict', payload: { note: 'x' } }, { id: 1, bath_on: YDAY, deleted_at: 'x' }, D, 'field'), 'cannotFix')
      for (const table of ['daycare_attendance', 'daycare_training_sessions', 'daycare_staffing']) {
        assert.equal(SO.stoppedOpStuck({ table, kind: 'update', state: 'conflict', payload: { deleted_at: 'x' } }, gone, D, 'field'), null, table)
      }
    })
    it('出す文: 何が・どこでなら直せるか・次にする事。職員の画面に「自動」とは書かない（代表者の指示 2026-10-01）', () => {
      const t = (table) => SO.stoppedOpStuckText({ table }, 'pastDay')
      assert.equal(
        t('daycare_attendance'),
        '過去の日の到着・帰宅の時刻は、事務所のログインで直せます（現場の端末は当日だけ）。お名前・日付と「この端末の中身」を事務所に伝え、直してもらってから取り下げてください。',
      )
      assert.match(t('daycare_training_sessions'), /^過去の日の機能訓練の記録は、事務所のログインで直せます/)
      assert.match(t('daycare_staffing'), /^過去の日の機能訓練の配置は、事務所のログインで直せます/)
      for (const table of ['daycare_attendance', 'daycare_training_sessions', 'daycare_staffing', 'fluid_intake']) {
        for (const why of ['pastDay', 'leaveFirst', 'cannotFix', 'cannotFixPast']) assert.doesNotMatch(SO.stoppedOpStuckText({ table }, why), /自動/)
      }
      // 書いてあるとおりにしても、記録がなくならない: 取り下げる前に「直す」が必ず入る
      assert.equal(
        SO.stoppedOpStuckText({ table: 'daycare_attendance' }, 'leaveFirst'),
        '帰宅の時刻が入っているので、到着だけは取り消せません。今の記録が正しければ、取り下げてください。来ていない時は、デイのその方の画面の〔時刻を直す〕で帰宅を取り消し、ここに戻ってもう一度くらべると送れます。',
      )
      assert.equal(
        SO.stoppedOpStuckText({ table: 'daycare_attendance' }, 'cannotFix'),
        'この端末の内容では直せません。デイの画面で今の記録を確かめ、違っていればそこで直してから、取り下げてください。',
      )
      assert.equal(
        SO.stoppedOpStuckText({ table: 'daycare_attendance' }, 'cannotFixPast'),
        'この端末の内容では直せません。デイの画面で今の記録を確かめ、違っていれば事務所に伝え、直してもらってから、取り下げてください（過去の日は、事務所のログインで直せます）。',
      )
    })
    it('案内に書いた〔時刻を直す〕〔帰宅を取り消す〕は、その名前のボタンがその方の画面にあり、止まった記録がある方でも押せる', () => {
      const person = readFileSync(new URL('../src/pages/DaycarePersonPage.tsx', import.meta.url), 'utf8')
      const ops = readFileSync(new URL('../src/components/DaycareAttendanceOps.tsx', import.meta.url), 'utf8')
      assert.match(person, /ops\.openTime\(row, 'fix'\)[\s\S]{0,160}時刻を直す/)
      assert.match(ops, /timeFor\.mode === 'fix' && timeFor\.row\.attendance\?\.left_at[\s\S]{0,420}帰宅を取り消す/)
      const db = readFileSync(new URL('../src/lib/db.ts', import.meta.url), 'utf8')
      assert.match(db, /export function hasPendingDaycareAttendance\([\s\S]{0,200}q\.blocked !== undefined\) continue/, '止まった分は「送信待ち」に数えない')
    })
    it('事務所に伝えるための「どなたの・何日の」が、くらべた後に必ず出る（配置の取り消しは、職員と役割も）', () => {
      for (const c of PAST_DAY_CASES.filter((x) => x.refused)) {
        const { op, row } = made(c, 'rejected')
        const shown = SO.stoppedOpLines(op, name, row ?? undefined, staff).map((l) => `${l.label}：${l.value}`)
        assert.ok(shown.includes('日付：12/22'), `${c.name}: ${shown.join(' / ')}`)
        assert.ok(shown.includes(c.table === 'daycare_staffing' ? '職員：職員1' : '対象：利用者1'), `${c.name}: ${shown.join(' / ')}`)
      }
      const off = made(PAST_DAY_CASES.find((c) => c.name === '前の日の配置を取り消す'), 'rejected')
      const now = SO.stoppedOpLines(off.op, name, off.row, staff).map((l) => `${l.label}：${l.value}`)
      assert.deepEqual(now, ['日付：12/22', '職員：職員1', '役割：機能訓練指導員', 'から：9:00', 'まで：12:00'])
    })
  })
  describe('段1b 重ね方', () => {
    it('休み: 行は残し、記録が無い間は休みと同じに扱う（一括の画面・未到着の数・連絡帳の既定から外す）', () => {
      const b = boardOf([plan(1), plan(2)], [], [change(1, 'absent')])
      assert.equal(b.rows.length, 2)
      assert.equal(DC.isRestApproved(b.rows[0]), true)
      assert.deepEqual([b.counts.planned, b.counts.waiting, b.counts.absent], [2, 1, 1])
      assert.deepEqual(DC.daycareBulkRows(b.rows).map((r) => r.residentId), [2])
      assert.deepEqual([...CT.defaultPicked(b.rows)], [2])
      assert.equal(PR.daycareStateTone(b.rows[0]).word, '休みの予定')
      assert.equal(PR.daycareCameShort(b.rows[0]).word, '休み')
    })
    it('休みの承認があっても、来た記録がある方は一括の画面に出す（記録が正）', () => {
      const b = boardOf([plan(1)], [att(1, { arrived_at: '09:10', recorded_by: 5 })], [change(1, 'absent')])
      assert.equal(DC.isRestApproved(b.rows[0]), false)
      assert.deepEqual(DC.daycareBulkRows(b.rows).map((r) => r.residentId), [1])
      assert.equal(b.counts.absent, 0)
    })
    it('時間の変更: 予定は変更後の1件（同じ曜日に2件ある方も1件）。入浴の予定と2件の印は残す', () => {
      const r = rowOf([plan(1, { bathing: false }), plan(1, { event_id: 'x', start_time: '13:00', end_time: '16:00' })], [], [change(1, 'time')])
      assert.deepEqual(r.plans, [{ start: '10:30', end: '15:00', bathing: true }])
      assert.equal(r.bathingPlanned, true)
      const d = rowOf([plan(1, { dup: true })], [], [change(1, 'time', { dup: true })])
      assert.equal(d.dup, true)
      assert.equal(d.change, null, '同じ方の記録が2つある時は、誰の変更か決めない')
      assert.equal(PR.daycareStateTone(rowOf([plan(1)], [], [change(1, 'time')])).word, '変更 10:30〜')
    })
    it('追加: 予定の行が無い方だけ足す。写しに既にある方を2件にしない。12:30 の自動の入浴の相手にはしない', () => {
      const b = boardOf([plan(2)], [], [change(1, 'extra', { bathing: true })])
      const r = b.rows.find((x) => x.residentId === 1)
      assert.deepEqual([r.planned, r.extra, r.bathingPlanned, r.autoBath], [true, false, true, false])
      assert.equal(PR.daycareStateTone(r).word, '追加 10:30〜')
      const twice = boardOf([plan(1, { start_time: '10:30', end_time: '15:00' })], [], [change(1, 'extra')])
      assert.equal(twice.rows[0].plans.length, 1)
    })
    it('追加だけの日（曜日の予定が0件）も一覧に出す。照合できない方は人数だけ', () => {
      const b = boardOf([], [], [change(1, 'extra'), change(9, 'extra', { resident_id: null, match: 'mismatch' })])
      assert.equal(b.source, 'kv')
      assert.deepEqual(b.rows.map((r) => r.residentId), [1])
      assert.equal(b.unconfirmed, 1)
      assert.equal(boardOf([], [], []).source, 'none')
    })
    it('12:30 より後に来る方は、12:30 の自動の入浴の相手にしない（移行 0077 と同じ）。入浴の予定は残す', () => {
      const late = rowOf([plan(1)], [], [change(1, 'time', { start_time: '13:30' })])
      assert.deepEqual([late.autoBath, late.bathingPlanned], [false, true])
      assert.equal(rowOf([plan(1)], [], [change(1, 'time', { start_time: '12:30' })]).autoBath, true)
      assert.equal(rowOf([plan(1)], [], []).autoBath, true)
      // 承認済みの休みの方にも 12:30 の自動は入らない（0075）＝〔休みにする〕の直後の〔元に戻す〕で「全身浴」を作らない（反証2回目 中2）
      const rest = rowOf([plan(1)], [], [change(1, 'absent')])
      assert.deepEqual([rest.autoBath, rest.bathingPlanned], [false, true])
    })
    it('〔休み〕→〔元に戻す〕の後の入浴は、サーバーの決まり（tests/daycare-bath-table.mjs）より多く「済」を作らない（全部の組み合わせ・反証5回目 重1）', () => {
      const ops = readFileSync(new URL('../src/components/DaycareAttendanceOps.tsx', import.meta.url), 'utf8')
      const src = ops.slice(ops.indexOf('const undoRest = '), ops.indexOf('const onReasonPick = '))
      // 下の undone は undoRest の決め方と同じ（順番も）
      assert.match(src, /noAutoBath\(row\.change, back\)\s*\? await softDeleteBath\([^\n]*\n\s*: bath\.inserted === true && !beforeAutoBath\s*\? await softDeleteBath\([^\n]*\n\s*: await updateBath\(bath\.record, \{ result: back,/)
      const undone = (row, had, closed, now) => {
        const back = had ?? (closed ? 'visit' : 'full')
        if (DC.noAutoBath(row.change, back)) return null
        if (had === null && !(row.autoBath === true && now < '12:30')) return null
        return back
      }
      /** 押す前の出欠。at1230＝12:30 の時の形（分からない物は、あり得る形を全部） */
      const before = {
        行なし: { a: [], at1230: ['none'] },
        自動の到着: { a: [autoArrived(1)], at1230: ['auto'] },
        '人が 9:05 に入れた': { a: [att(1, { arrived_at: '09:05', recorded_by: 5 })], at1230: ['person'] },
        '自動の到着を人が確かめた（12:30 より前か後か分からない）': { a: [att(1, { arrived_at: '09:00', arrived_auto: false, edited: true })], at1230: ['auto', 'person'] },
        '人が 14:10 に入れた': { a: [att(1, { arrived_at: '14:10', recorded_by: 5 })], at1230: ['none'] },
        '印の列が返らない（書き込みの直後）': { a: [att(1, { arrived_at: '09:00', left_at: '13:10', arrived_auto: undefined })], at1230: ['auto', 'person'] },
      }
      let n = 0
      const less = new Set()
      for (const [ck, c] of Object.entries(BATH_CHANGES)) {
        const plans = [plan(1, c?.plan === 'unread' ? { start_time: 'あとで' } : {})]
        const changes = c === null ? [] : [change(1, { absent: 'absent', time: 'time', extra: 'extra' }[c.k], c.k === 'absent' ? {} : { start_time: c.s, end_time: c.e })]
        for (const [bk, b] of Object.entries(before)) {
          for (const closed of [false, true]) {
            for (const had of [null, closed ? 'visit' : 'full']) {
              for (const now of ['10:00', '14:20']) {
                const got = undone(rowOf(plans, b.a, changes), had, closed, now)
                const may = b.at1230.map((x) => serverGivesBath(ck, x, closed))
                const at = `${ck} / ${bk} / ${closed ? '休業日' : '営業日'} / 押す前の入浴 ${had ?? 'なし'} / ${now}`
                n += 1
                if (got !== null) assert.ok(may.every((x) => x), `入れるはずの無い「済」: ${at}`)
                // 押す前に入っていた自動の入浴を「未」にするのは、変更のある方だけ（見えるので、職員が入れ直せる）
                if (got === null && had !== null && may.some((x) => x)) less.add(`${ck}/${closed ? '休業日' : '営業日'}`)
              }
            }
          }
        }
      }
      assert.equal(n, 7 * 6 * 2 * 2 * 2)
      assert.deepEqual([...less].sort(), ['absent/休業日', 'absent/営業日', 'extraLate/営業日', 'late/営業日'])
    })
    it('どなたの変更か決められない方・変更を読めない時は、12:30 より前の〔元に戻す〕で「済」を作らない（全部の変更・見直し6回目 中1）', () => {
      const ops = readFileSync(new URL('../src/components/DaycareAttendanceOps.tsx', import.meta.url), 'utf8')
      const src = ops.slice(ops.indexOf('const undoRest = '), ops.indexOf('const onReasonPick = '))
      // 下の undone は undoRest の決め方と同じ（12:30 より前・押す前に入浴の行が無かった時）
      assert.match(src, /bath\.inserted === true && autoBathUnknown\(row, \{ on: o\.todoOn === true, unread: o\.changesUnread === true \}\)\s*\? await softDeleteBath\([^\n]*\n\s*: noAutoBath\(row\.change, back\)/)
      const undone = (row, s, closed) => {
        const back = closed ? 'visit' : 'full'
        if (DC.autoBathUnknown(row, s)) return null
        if (DC.noAutoBath(row.change, back)) return null
        return row.autoBath === true ? back : null
      }
      const ON = { on: true, unread: false }
      const OFF = { on: false, unread: false }
      const UNREAD = { on: true, unread: true }
      let n = 0
      for (const [ck, c] of Object.entries(BATH_CHANGES)) {
        const over = c?.plan === 'unread' ? { start_time: 'あとで' } : {}
        const kind = c === null ? null : { absent: 'absent', time: 'time', extra: 'extra' }[c.k]
        const ch = (o = {}) => (c === null ? [] : [change(1, kind, { ...(c.k === 'absent' ? {} : { start_time: c.s, end_time: c.e }), ...o })])
        const rows = {
          記録が2つ: rowOf([plan(1, { ...over, dup: true }), plan(1, { sched_id: 's1b', event_id: 'e1b', dup: true })], [], ch({ dup: true })),
          氏名の食い違い: boardOf([plan(1, { ...over, resident_id: null, match: 'mismatch' })], [], ch({ resident_id: null, match: 'mismatch' }), { extraIds: [1] }).rows.find((r) => r.residentId === 1),
          変更を読めない: boardOf([plan(1, over)], [], null).rows.find((r) => r.residentId === 1),
        }
        for (const [k, row] of Object.entries(rows)) {
          const s = k === '変更を読めない' ? UNREAD : ON
          for (const closed of [false, true]) {
            n += 1
            assert.equal(undone(row, s, closed), null, `${ck} / ${k} / ${closed ? '休業日' : '営業日'}`)
            // 旗が切の時は今までどおり（サーバーも変更を見ない。承認済みの休みだけは 0075 で見るが、切の間は画面へ変更が届かない）
            assert.equal(undone(row, OFF, closed), closed ? 'visit' : 'full', `旗が切: ${ck} / ${k}`)
          }
        }
      }
      assert.equal(n, 7 * 3 * 2)
      // 照合できて記録が1つの方は、旗が入でも今までどおり戻す
      assert.equal(undone(rowOf([plan(1)], [], []), ON, false), 'full')
    })
    it('同じ番号の記録が2つある時に、別の方の変更を重ねない・追加の方を落とさない', () => {
      const b = boardOf([plan(2, { sched_id: 's1' })], [], [change(1, 'extra'), change(1, 'time')])
      assert.deepEqual(b.rows.map((r) => [r.residentId, r.plans[0].start]).sort(), [[1, '10:30'], [2, '09:00']])
    })
    it('変更が無い・分からない（null）時は、今までと同じ一覧。元の行は書き換えない', () => {
      const rows = [plan(1), plan(2)]
      const before = JSON.stringify(rows)
      const strip = (b) => JSON.stringify(b)
      assert.equal(strip(boardOf(rows, [], null)), strip(boardOf(rows, [], [])))
      boardOf(rows, [], [change(1, 'time')])
      boardOf(rows, [], [change(1, 'time')])
      assert.equal(JSON.stringify(rows), before)
    })
  })

  describe('段1b 確かめること（1人に1つ）', () => {
    const ctx = (over = {}) => ({ pastDay: false, nowHm: '10:00', arrive: '09:00', bathOf: () => null, recordsOf: () => 'some', ...over })
    const kindOf = (attendance, changes, over) => {
      const t = TD.daycareTodoOf(rowOf([plan(1)], attendance, changes), ctx(over))
      return t === null ? null : [t.kind, t.actions.join('/')]
    }
    it('承認済みの休み × 今の状態', () => {
      const ab = [change(1, 'absent')]
      assert.deepEqual(kindOf([autoArrived(1)], ab), ['absentPresent', 'rest/here'])
      assert.deepEqual(kindOf([autoArrived(1, { left_at: '16:00', left_auto: true })], ab), ['absentPresent', 'rest/here'])
      assert.deepEqual(kindOf([autoArrived(1, { left_at: '16:00', left_auto: false, edited: true })], ab), ['absentPresent', 'rest/here'], '帰りを人が入れた後に承認が届いても、到着は誰も確かめていない')
      assert.equal(kindOf([att(1, { arrived_at: '09:00', arrived_auto: false, edited: true })], ab), null, '〔来ています〕を押した方')
      assert.equal(kindOf([att(1, { arrived_at: '09:10', recorded_by: 5 })], ab), null, '人が押した到着は、来た事が分かっている')
      assert.equal(kindOf([autoRest(1)], ab), null, '自動の休みが入っていれば済んでいる')
      assert.equal(kindOf([], ab, { nowHm: '09:09' }), null, '自動が入るのを待つ')
      assert.deepEqual(kindOf([], ab, { nowHm: '09:10' }), ['absentMissing', 'rest/came'])
      assert.deepEqual(kindOf([att(1)], ab), ['absentMissing', 'rest/came'], '到着を消した空の行も記録なし')
      assert.deepEqual(kindOf([], ab, { pastDay: true, nowHm: '08:00' }), ['absentMissing', 'rest/came'])
      assert.equal(kindOf([], [change(1, 'absent', { away: true })]), null, '入院中・外泊中の方は出さない')
    })
    it('追加・時間の変更 × 今の状態', () => {
      const tm = [change(1, 'time')]
      assert.deepEqual(kindOf([autoRest(1)], tm), ['restButComing', 'unrest/keepRest'], '来る時刻の前は、到着を入れさせない')
      assert.deepEqual(kindOf([autoRest(1)], tm, { nowHm: '10:30' }), ['restButComing', 'arriveAt/came/keepRest'], '来なかった方のために、休みのままも選べる')
      assert.equal(kindOf([autoRest(1, { recorded_by: 5 })], tm), null, '職員が押した休みは残す')
      assert.equal(kindOf([autoRest(1, { edited: true })], tm, { nowHm: '11:00' }), null, '自動の到着を職員が〔休み〕にした行・〔休みのままにする〕を押した行も残す')
      assert.deepEqual(kindOf([autoArrived(1)], tm), ['arriveTime', 'unarrive/keepTime'], '来る時刻の前は、10:30 の到着を入れさせない（来なかった時に来所と帰りが残る）')
      assert.deepEqual(kindOf([autoArrived(1)], tm, { nowHm: '10:30' }), ['arriveTime', 'arriveAt/keepTime'])
      assert.deepEqual(kindOf([autoArrived(1, { left_at: '16:00', edited: true })], tm, { nowHm: '16:10' }), ['arriveTime', 'arriveAt/keepTime'], '帰りを入れた後に承認が届いた時も')
      assert.deepEqual(kindOf([autoArrived(1)], tm, { pastDay: true, nowHm: '08:00' }), ['arriveTime', 'arriveAt/keepTime'])
      assert.equal(kindOf([autoArrived(1, { arrived_at: '10:30' })], tm), null)
      assert.equal(kindOf([autoArrived(1)], [change(1, 'time', { moved: false, start_time: '09:00' })]), null, '帰る時刻だけの変更は、帰る前は出さない')
      assert.equal(kindOf([], tm, { nowHm: '11:30' }), null)
      assert.deepEqual(kindOf([], tm, { nowHm: '11:31' }), ['noArrival', 'arriveAt/rest'])
      assert.equal(kindOf([], [change(1, 'extra', { away: true })], { nowHm: '14:00' }), null)
    })
    it('帰る時刻の変更が、前の予定の時刻で帰りを入れた後に届いた時（人がその方の時刻を直した帰りには出さない）', () => {
      const early = [change(1, 'time', { moved: false, start_time: '09:00', end_time: '14:00' })]
      const at = { nowHm: '16:10' }
      const left = (o) => autoArrived(1, { arrived_auto: false, left_at: '16:00', left_auto: true, ...o })
      assert.deepEqual(kindOf([left()], early, at), ['leaveTime', 'leaveAt/keepLeave'])
      // 反証2回目 重1: 15:00 の帰りを入れた後、15:10 に「17:00 まで」が承認 → まだ来ていない 17:00 の帰りは入れさせない（取り消すだけ）
      const longer = [change(1, 'time', { moved: false, start_time: '09:00', end_time: '17:00' })]
      assert.deepEqual(kindOf([left()], longer, at), ['leaveTime', 'unleave/keepLeave'])
      assert.deepEqual(kindOf([left()], longer, { nowHm: '17:00' }), ['leaveTime', 'leaveAt/keepLeave'])
      assert.deepEqual(kindOf([left()], longer, { nowHm: '09:00', pastDay: true }), ['leaveTime', 'leaveAt/keepLeave'])
      assert.equal(kindOf([left({ left_auto: false })], early, at), null, '〔16:00 のままにする〕・帰宅を1人ずつ押した方')
      assert.equal(kindOf([left({ left_at: '14:00' })], early, at), null)
      assert.equal(kindOf([left({ arrived_at: '14:30' })], early, at), null, '到着より前の時刻は勧めない')
      const t = TD.daycareTodoOf(rowOf([plan(1)], [left()], early), ctx(at))
      assert.deepEqual([t.start, t.end], ['09:00', '14:00'])
    })
    it('前の予定の帰りまで入った後に、もっと後から来る変更が承認された時: 先に帰りを取り消す（到着だけは直せない・反証3回目 中3）', () => {
      const late = [change(1, 'time', { start_time: '14:00', end_time: '17:00' })]
      const gone = (o) => autoArrived(1, { left_at: '12:00', left_auto: true, ...o })
      assert.deepEqual(kindOf([gone()], late, { nowHm: '12:35' }), ['leaveTime', 'unleave/keepLeave'])
      assert.deepEqual(kindOf([gone()], late, { nowHm: '14:05' }), ['arriveTime', 'unleave/keepTime'])
      assert.deepEqual(kindOf([gone()], late, { nowHm: '17:05' }), ['arriveTime', 'unleave/keepTime'])
      assert.deepEqual(kindOf([gone({ left_auto: false })], late, { nowHm: '14:05' }), ['arriveTime', 'unleave/keepTime'])
      assert.deepEqual(kindOf([gone({ left_at: null, left_auto: false })], late, { nowHm: '14:05' }), ['arriveTime', 'arriveAt/keepTime'], '取り消した後')
    })
    it('12:30 より後に来る方に、来る前の 12:30 の入浴が入ったまま: 予定に戻すまで出す（人が入れた入浴・12:30 までに来た方には出さない）', () => {
      const late = [change(1, 'time', { start_time: '14:00', end_time: '17:00' })]
      const bath = (o) => ({ nowHm: '12:40', bathOf: () => ({ result: 'full', cancel_reason: null, auto: true, ...o }) })
      assert.deepEqual(kindOf([], late, bath()), ['bathEarly', 'bathBack'], '到着を取り消した後・まだ来ていない')
      assert.deepEqual(kindOf([att(1, { arrived_at: '14:00', edited: true })], late, { ...bath(), nowHm: '14:10' }), ['bathEarly', 'bathBack'])
      assert.equal(kindOf([att(1, { arrived_at: '09:00', edited: true })], late, { ...bath(), nowHm: '14:10' }), null, '〔9:00 のままにする〕の方')
      assert.equal(kindOf([], late, bath({ auto: false })), null)
      assert.equal(kindOf([], late, bath({ result: 'cancel', cancel_reason: 'refuse' })), null)
      assert.equal(kindOf([], [change(1, 'time', { start_time: '12:30' })], bath()), null)
      assert.equal(kindOf([], [], bath()), null, '変更の無い方は今までどおり')
      assert.equal(kindOf([], late, bath({ result: 'visit' })), null, '休業日の訪問の入浴')
      assert.deepEqual(kindOf([], [change(1, 'extra', { start_time: '13:30' })], bath()), ['bathEarly', 'bathBack'], '追加で 12:30 より後に来る方')
    })
    it('変更の無い方は、到着が無くても出さない（今までの「未到着」のまま）', () => {
      assert.equal(kindOf([], [], { nowHm: '15:00' }), null)
      assert.equal(kindOf([], [], { pastDay: true }), null)
    })
    it('来所だけの方: 13時から・自動の到着のままの方だけ・読めない項目がある時は出さない', () => {
      const none = { recordsOf: () => 'none' }
      assert.equal(kindOf([autoArrived(1)], [], { ...none, nowHm: '12:59' }), null)
      assert.deepEqual(kindOf([autoArrived(1)], [], { ...none, nowHm: '13:00' }), ['onlyArrival', 'rest/here'])
      assert.deepEqual(kindOf([autoArrived(1)], [], { ...none, pastDay: true }), ['onlyArrival', 'rest/here'])
      assert.equal(kindOf([autoArrived(1)], [], { recordsOf: () => 'unknown', nowHm: '14:00' }), null)
      assert.equal(kindOf([att(1, { arrived_at: '09:05', recorded_by: 5 })], [], { ...none, nowHm: '14:00' }), null)
      assert.deepEqual(kindOf([autoArrived(1, { left_at: '16:00' })], [], { ...none, nowHm: '17:00' }), ['onlyArrival', 'rest/here'], '帰りをまとめて入れた後も出す')
    })
    it('来所だけの方が半分より多い時は、まだ記録を入れ始めていないだけとみて出さない（ほかの種類は出す）', () => {
      const b = boardOf([plan(1), plan(2), plan(3), plan(4)], [1, 2, 3, 4].map((i) => autoArrived(i)), [change(4, 'absent')])
      const kinds = (n) => TD.daycareTodos(b.rows, ctx({ nowHm: '14:00', recordsOf: (id) => (id <= n ? 'none' : 'some') })).map((t) => t.kind)
      assert.deepEqual(kinds(3), ['absentPresent'])
      assert.deepEqual(kinds(2), ['absentPresent', 'onlyArrival', 'onlyArrival'])
    })
    it('「来所だけ」をまとめて出さない日でも、その方に残っている入浴の直しは出す（反証4回目 中3）', () => {
      const late = [change(4, 'time', { start_time: '14:00', end_time: '17:00' })]
      const at = (i) => autoArrived(i, i === 4 ? { arrived_at: '14:00' } : {})
      const b = boardOf([plan(1), plan(2), plan(3), plan(4)], [1, 2, 3, 4].map(at), late)
      const bathOf = (id) => (id === 4 ? { result: 'full', cancel_reason: null, auto: true } : null)
      const kinds = (n) => TD.daycareTodos(b.rows, ctx({ nowHm: '14:10', bathOf, recordsOf: (id) => (id > 4 - n ? 'none' : 'some') })).map((t) => [t.residentId, t.kind])
      assert.deepEqual(kinds(3), [[4, 'bathEarly']], '記録なしが半分より多い日')
      assert.deepEqual(kinds(1), [[4, 'onlyArrival']], 'ふだんは「来所だけ」が先')
      const c2 = ctx({ nowHm: '14:10', bathOf: () => ({ result: 'cancel', cancel_reason: 'absent' }), recordsOf: () => 'none' })
      assert.deepEqual(TD.daycareTodos(b.rows, c2).map((t) => t.kind), ['bathCancelled', 'bathCancelled', 'bathCancelled', 'bathCancelled'])
    })
    it('来ているのに入浴が「入浴していない（欠席）」。出欠の直しがある方は、そちらを先に出す', () => {
      const bath = { bathOf: () => ({ result: 'cancel', cancel_reason: 'absent' }) }
      assert.deepEqual(kindOf([att(1, { arrived_at: '10:00', recorded_by: 5 })], [], bath), ['bathCancelled', 'bathBack'])
      assert.deepEqual(kindOf([autoArrived(1)], [change(1, 'absent')], bath), ['absentPresent', 'rest/here'])
      assert.equal(kindOf([autoRest(1)], [change(1, 'absent')], bath), null)
      assert.equal(kindOf([att(1, { arrived_at: '10:00', recorded_by: 5 })], [], { bathOf: () => ({ result: 'cancel', cancel_reason: 'refusal' }) }), null)
    })
    it('並びは急ぐ順。同じ種類は一覧の並び', () => {
      const b = boardOf([plan(1), plan(2), plan(3)], [autoArrived(1), autoArrived(2), autoArrived(3)], [change(2, 'absent'), change(3, 'absent')])
      const t = TD.daycareTodos(b.rows, ctx({ nowHm: '14:00', recordsOf: (id) => (id === 1 ? 'none' : 'some') }))
      assert.deepEqual(t.map((x) => [x.residentId, x.kind]), [[2, 'absentPresent'], [3, 'absentPresent'], [1, 'onlyArrival']])
    })
  })

  describe('段1b 帰りの抜け', () => {
    const leave = (attendance, changes, over = {}, plans = [plan(1), plan(2), plan(3)]) => {
      const c = { pastDay: false, nowHm: '16:00', arrive: '09:00', bathOf: () => null, recordsOf: () => 'some', ...over }
      const b = boardOf(plans, attendance, changes)
      return TD.daycareLeavePlan(b.rows, TD.daycareTodos(b.rows, c), c)
    }
    it('予定の終わりを過ぎた在席の方だけ。変更後の終わりの時刻で入れる', () => {
      const a = [autoArrived(1), autoArrived(2, { left_at: '15:50' }), autoRest(3)]
      assert.deepEqual(leave(a, []), { due: [{ residentId: 1, end: '16:00' }], hold: [], manual: [], noRecord: [] })
      assert.deepEqual(leave(a, [], { nowHm: '15:59' }).due, [])
      assert.deepEqual(leave([autoArrived(1, { arrived_at: '10:30' })], [change(1, 'time')], { nowHm: '15:00' }).due, [{ residentId: 1, end: '15:00' }])
      assert.equal(leave([autoArrived(1)], [], { pastDay: true, nowHm: '08:00' }).due.length, 1)
    })
    it('出欠を先に確かめる方と、予定の時刻では入れられない方を分ける', () => {
      assert.deepEqual(leave([autoArrived(1)], [change(1, 'absent')]).hold, [1])
      assert.deepEqual(leave([autoArrived(1), autoArrived(2)], [], { recordsOf: (id) => (id === 1 ? 'none' : 'some') }), { due: [{ residentId: 2, end: '16:00' }], hold: [1], manual: [], noRecord: [] })
      assert.deepEqual(leave([att(1, { arrived_at: '16:30', recorded_by: 5 })], [], { nowHm: '17:00' }).manual, [1])
      assert.deepEqual(leave([autoArrived(1)], [], {}, [plan(1, { end_time: null }), plan(2)]).manual, [1])
      assert.deepEqual(leave([autoArrived(1)], [], { nowHm: '15:00' }, [plan(1, { end_time: null }), plan(2)]).manual, [], 'その日のいちばん遅い終わりまで待つ')
      assert.deepEqual(leave([autoArrived(1)], [], {}, [plan(1, { dup: true })]).manual, [1])
    })
    it('来所だけの知らせを出さない日（記録の無い方が半分より多い）は、入れる前の窓に名前を出す。人が確かめた到着の方は出さない', () => {
      const a = [autoArrived(1), autoArrived(2), att(3, { arrived_at: '09:05', recorded_by: 5 })]
      const p = leave(a, [], { recordsOf: () => 'none' })
      assert.deepEqual([p.due.length, p.hold, p.noRecord], [3, [], [1, 2]])
      assert.deepEqual(leave(a, []).noRecord, [])
    })
  })

  describe('段1b 出欠の確かめ・時刻の足し算', () => {
    it('今日は自動の到着の10分後から・過ぎた日はその日の変更の控えがある日・まだ誰も押していない時だけ', () => {
      const on = { on: true, arrive: '09:00', changes: [], pending: [], check: null }
      const c = { pastDay: false, nowHm: '09:10', arrive: '09:00' }
      assert.equal(TD.attendanceCheckNeeded(on, c), true)
      assert.equal(TD.attendanceCheckNeeded(on, { ...c, nowHm: '09:09' }), false)
      assert.equal(TD.attendanceCheckNeeded(on, { ...c, pastDay: true }), true, '翌日に、誰も確かめていなかったと分かる')
      assert.equal(TD.attendanceCheckNeeded({ ...on, changes: null }, { ...c, pastDay: true }), false, '使い始める前の日は数えない')
      assert.equal(TD.attendanceCheckNeeded({ ...on, check: { at: 'x', by: 1 } }, c), false)
      assert.equal(TD.attendanceCheckNeeded(CH.DAYCARE_STATE_OFF, c), false)
    })
    it('日をまたがない', () => {
      assert.equal(TD.addMinutesHm('09:55', 10), '10:05')
      assert.equal(TD.addMinutesHm('23:55', 60), '23:59')
    })
  })

  describe('段1b db.ts', () => {
    /** rpc と daycare_attendance の更新だけの偽物。answer は rpc の答え・sent は送った中身 */
    const fake = (answer) => {
      const log = { rpc: [], sent: [] }
      const row = { id: 7, resident_id: 1, day: D, arrived_at: '09:00', left_at: null, absent: false, absent_reason: null, note: null, recorded_by: null, rev: 2 }
      const chain = (res) => {
        const b = { then: (f, g) => Promise.resolve(res()).then(f, g) }
        for (const k of ['select', 'eq', 'is', 'in', 'limit', 'order', 'maybeSingle', 'single']) b[k] = () => b
        b.update = (p) => {
          log.sent.push(p)
          return b
        }
        return b
      }
      return {
        log,
        client: {
          auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
          from: (t) => chain(() => (t === 'app_settings' ? { data: { value: 'true' }, error: null, status: 200 } : { data: { ...row, rev: 3 }, error: null, status: 200 })),
          rpc: async (fn, args) => {
            log.rpc.push([fn, args])
            return answer(fn, args)
          },
        },
      }
    }
    const ok = (data) => ({ data, error: null, status: 200 })
    it('関数が無い DB・旗が切の時は、今までどおり（何も重ねない）', async () => {
      DB.__testHooks.setClient(fake(() => ({ data: null, error: { code: 'PGRST202', message: 'not found' }, status: 404 })).client)
      assert.deepEqual(await DB.fetchDaycareDayState(D), CH.DAYCARE_STATE_OFF)
      DB.__testHooks.setClient(fake(() => ok({ ok: true, on: false })).client)
      assert.deepEqual(await DB.fetchDaycareDayState(D), CH.DAYCARE_STATE_OFF)
    })
    it('旗が入: 形をそろえて返す。1件でも読めない形があれば、その一覧は「分からない」（null）', async () => {
      const c = { sched_id: 's1', resident_id: 1, match: 'mid', dup: false, hospitalized: false, kind: 'time', start_time: '10:30', end_time: '15:00', bathing: true, moved: true, away: false }
      const s = fake(() => ok({ ok: true, on: true, arrive: '09:00', changes: [{ ...c, base_n: 1 }], pending: [{ sched_id: 's2', resident_id: null, kind: 'absent' }], check: { at: '2026-12-23T00:12:00Z', by: 4 } }))
      DB.__testHooks.setClient(s.client)
      const st = await DB.fetchDaycareDayState(D)
      assert.deepEqual(st.changes, [c])
      assert.deepEqual(st.pending, [{ sched_id: 's2', resident_id: null, kind: 'absent', start_time: null, end_time: null }])
      assert.deepEqual(st.check, { at: '2026-12-23T00:12:00Z', by: 4 })
      assert.deepEqual(s.log.rpc, [['daycare_day_state', { p_day: D }]])
      DB.__testHooks.setClient(fake(() => ok({ ok: true, on: true, arrive: null, changes: [c, { sched_id: 's3', kind: '?' }], pending: null, check: null })).client)
      const broken = await DB.fetchDaycareDayState(D)
      assert.deepEqual([broken.changes, broken.pending, broken.check, broken.arrive], [null, null, null, '09:00'])
    })
    it('通信できない時は例外（画面は前に読めた内容を残して知らせる）', async () => {
      DB.__testHooks.setClient(fake(() => ({ data: null, error: { message: 'offline' }, status: 0 })).client)
      await assert.rejects(() => DB.fetchDaycareDayState(D))
      await assert.rejects(() => DB.checkDaycareAttendance(D, 4), /電波が届かない/)
    })
    it('出欠を確かめた印: 押した人を送り、サーバーに残った人と時刻を返す（2人目には最初の人が返る）', async () => {
      const s = fake(() => ok({ ok: true, at: '2026-12-23T00:12:00Z', by: 3 }))
      DB.__testHooks.setClient(s.client)
      assert.deepEqual(await DB.checkDaycareAttendance(D, 4), { at: '2026-12-23T00:12:00Z', by: 3 })
      assert.deepEqual(s.log.rpc.at(-1), ['daycare_attendance_check', { p_day: D, p_staff: 4 }])
    })
    it('〔休みのままにする〕: 直した職員だけを送る。〔帰りのままにする〕: 帰りの印だけを外す。まとめて入れた帰りは印つき', async () => {
      const s = fake(() => ok(null))
      DB.__testHooks.setClient(s.client)
      await DB.keepDaycareRest(autoRest(1, { id: 7, rev: 2 }), { editedBy: 4 })
      assert.deepEqual(s.log.sent.at(-1), { absent: true, edited_by: 4 })
      await assert.rejects(() => DB.keepDaycareRest(autoArrived(1), { editedBy: 4 }))
      await DB.updateDaycareAttendance(autoArrived(1, { id: 7, rev: 2, left_at: '16:00', left_auto: true }), { left_auto: false }, { editedBy: 4 })
      assert.deepEqual(s.log.sent.at(-1), { left_at: '16:00', left_auto: false, edited_by: 4 }, '確かめた時刻も同じ値で送る（反証3回目 重2）')
      await DB.updateDaycareAttendance(autoArrived(1, { id: 7, rev: 2 }), { left_at: '16:00', left_auto: true }, { editedBy: 4 })
      assert.deepEqual(s.log.sent.at(-1), { left_at: '16:00', left_auto: true, edited_by: 4 })
    })
    it('取り消してよい到着は、定時の処理が入れたままの物だけ', async () => {
      const s = fake(() => ok(null))
      DB.__testHooks.setClient(s.client)
      assert.equal(await DB.softDeleteDaycareAttendance(autoArrived(1, { id: 7, rev: 2 }), { editedBy: 4 }), true)
      assert.equal(typeof s.log.sent.at(-1).deleted_at, 'string')
      const n = s.log.sent.length
      for (const o of [{ arrived_auto: false }, { recorded_by: 5 }, { left_at: '15:00' }]) {
        await assert.rejects(() => DB.softDeleteDaycareAttendance(autoArrived(1, { id: 7, rev: 2, ...o }), { editedBy: 4 }))
      }
      assert.equal(s.log.sent.length, n)
    })
    it('〔来ています〕〔9:00 のままにする〕: 到着の自動の印を外す（確かめた時刻も同じ値で送る）。もう外れている行には何も送らない', async () => {
      const s = fake(() => ok(null))
      DB.__testHooks.setClient(s.client)
      const cur = autoArrived(1, { id: 7, rev: 2 })
      await DB.updateDaycareAttendance(cur, { arrived_auto: false }, { editedBy: 4 })
      assert.equal(s.log.sent.length, 1)
      assert.equal(s.log.sent[0].arrived_auto, false)
      assert.equal(s.log.sent[0].arrived_at, cur.arrived_at, '印だけだと、他の端末の直しを「届いた」と取り違える（反証3回目 重2）')
      await DB.updateDaycareAttendance({ ...cur, arrived_auto: false }, { arrived_auto: false }, { editedBy: 4 })
      assert.equal(s.log.sent.length, 1)
    })
  })

  describe('画面の文', () => {
    it('「確かめること」と帰りの窓に「自動」の文字を出さない（代表者の指示 2026-10-01・時刻と状態だけを出す）', () => {
      const src = readFileSync(new URL('../src/components/DaycareTodoPanel.tsx', import.meta.url), 'utf8')
      const words = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((l) => !/^\s*\/\//.test(l))
        .join('\n')
      assert.ok(words.length > 2000)
      assert.doesNotMatch(words, /自動/)
    })
  })
}
