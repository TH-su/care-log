// 移行 0076（デイの今日の画面が、当日の変更・承認待ちを読む口と、出欠を確かめた印）の契約。素の Postgres で tests/daycare-state-pg.mjs が流す。
//
// ・画面が読む口 public.daycare_day_state は呼んだ人の権限で読む（security invoker）。氏名・理由の文・申し出た人は返さない
// ・当てる条件はデイ利用表（care-tools の dcr-day-calc.js の dayView）と同じ
// ・照合は daycare_plan と同じ答え（DS2 が2つを並べて比べる）
// ・各件は1つのトランザクションの中で動き、最後に必ず rollback する（表に何も残さない）
// 個人情報は置かない（利用者は架空の「見本」姓・職員は 職員01 と数値IDだけ）。

import { readFileSync } from 'node:fs'
import { dowOf, schedRes } from './daycare-contract.mjs'

const TENANT = '00000000-0000-0000-0000-0000000000aa'
/** 日本時間の今日から n 日ずらした日 */
export const dayFromToday = (n) => new Date(Date.now() + 9 * 3600e3 + n * 86400e3).toISOString().slice(0, 10)
const TODAY = dayFromToday(0)
const YESTERDAY = dayFromToday(-1)
const TOMORROW = dayFromToday(1)

export const STATE_SEED_SQL = [
  `insert into staff (id, name) overriding system value values (1, '職員01'), (2, '職員02') on conflict (id) do nothing`,
  `insert into residents (id, source_id, name, active) overriding system value values
     (1, 'M001', '見本 甲一', true),
     (2, 'M002', '見本 戊五', true),
     (3, 'M003', '見本 乙二', true),
     (4, 'M004', '見本 己六', true),
     (5, 'M005', '見本 丙三', true),
     (6, 'M006', '見本 庚七', true),
     (9, 'M009', '見本 退所', false),
     (10, 'M010', '見本 辛八', true),
     (11, 'M011', '見本 丁四', true)
   on conflict (id) do nothing`,
]

const dcr = (d, k, s = null, e = null, b = false) => ({ d, k, s, e, b, rq: '00000000-0000-0000-0000-0000000000ff' })

/** その日の曜日に予定がある方・無い方を混ぜた週間計画。map は { 記録の番号: dcrDay } */
function scheduleFor(day, map = {}) {
  const w = dowOf(day)
  const other = (w + 3) % 7
  const list = [
    schedRes('s1', { masterId: 'M001', name: '見本 甲一' }, [{ dow: w, start: '9:30', end: '15:30', bathing: true }]),
    schedRes('s2', { masterId: 'M002', name: '見本 戊五' }, [{ dow: w, start: '9:00', end: '12:00' }]),
    // 利用者No の無い記録を氏名で1人に絞れる
    schedRes('s3', { masterId: null, name: '見本　乙二' }, [{ dow: w, start: '10:00', end: '16:00' }]),
    // 同じ日に2件
    schedRes('s4', { masterId: 'M004', name: '見本 己六' }, [
      { dow: w, start: '13:30', end: '15:30' },
      { dow: w, start: '9:30', end: '12:00' },
    ]),
    // その曜日の予定が無い（別の曜日だけ）
    schedRes('s5', { masterId: 'M005', name: '見本 丙三' }, [{ dow: other, start: '9:30', end: '15:30' }]),
    // 週間計画で入院中
    schedRes('s6', { masterId: 'M006', name: '見本 庚七', hospitalized: true }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s9', { masterId: 'M009', name: '見本 退所' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s10', { masterId: null, name: '見本 外部', external: true }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s11', { masterId: 'M010', name: '見本 違う' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s12a', { masterId: 'M011', name: '見本 丁四' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s12b', { masterId: 'M011', name: '見本 丁四' }, [{ dow: w, start: '9:30', end: '15:30' }]),
  ]
  return list.map((r) => (r.id in map ? { ...r, dcrDay: map[r.id] } : r))
}

async function putSchedule(h, residents, rev = 7) {
  await h.pg(
    `insert into public.kv_entries (tenant_id, key, data, rev, updated_at) values ($1, 'care_schedule_v2', $2::jsonb, $3, now())
     on conflict (tenant_id, key) do update set data = excluded.data, rev = excluded.rev, updated_at = excluded.updated_at`,
    [TENANT, JSON.stringify({ residents }), rev],
  )
}

async function flag(h, v) {
  await h.pg(
    `insert into public.app_settings (key, value) values ('daycare_day_todo_enabled', $1)
     on conflict (tenant_id, key) do update set value = excluded.value`,
    [v],
  )
}

/** 承認待ちの口（care-backend 統合 0180）の真似。body は関数の中身 */
async function stubReqList(h, body) {
  await h.pg(`create or replace function public.dcr_day_req_list(p_from date, p_to date) returns jsonb
    language plpgsql stable security definer set search_path = '' as $$ begin ${body} end $$`)
  await h.pg(`grant execute on function public.dcr_day_req_list(date, date) to authenticated`)
}

const state = (h, day, opts = { appRole: 'field' }) =>
  h.as(opts, async (q) => (await q(`select public.daycare_day_state($1::date) as r`, [day]))[0].r)

const check = (h, day, staff, opts = { appRole: 'field' }) =>
  h.as(opts, async (q) => (await q(`select public.daycare_attendance_check($1::date, $2) as r`, [day, staff]))[0].r)

const brief = (r) => (r.changes ?? []).map((c) => [c.sched_id, c.resident_id, c.kind, c.start_time, c.end_time, c.bathing, c.base_n, c.base_start])

export const STATE_CASES = [
  {
    id: 'DS1',
    name: '1人分の記録からその日の変更を1件取り出す（同じ日の最初の正しい1件・崩れた物は飛ばす・時刻は2桁にそろえる）',
    async run(h) {
      const one = async (v) => (await h.pg(`select private.daycare_day_change($1::jsonb, $2::date) as r`, [JSON.stringify(v), TODAY]))[0].r
      return [
        await one({ dcrDay: [dcr(TODAY, 'absent')] }),
        await one({ dcrDay: [dcr(TODAY, 'time', '9:05', '15:00')] }),
        await one({ dcrDay: [dcr(TODAY, 'extra', '10:00', '15:00', true)] }),
        await one({ dcrDay: [dcr(TODAY, 'time', '10:00', '15:00', true)] }), // 時間の変更の入浴は見ない（デイ利用表と同じ）
        await one({ dcrDay: [dcr(TODAY, 'time', '15:00', '10:00'), dcr(TODAY, 'absent')] }), // 開始＞終了は正しくない
        await one({ dcrDay: [dcr(TODAY, 'extra', '25:00', '26:00')] }),
        await one({ dcrDay: [dcr(TODAY, 'unknown'), 'x', null] }),
        await one({ dcrDay: [dcr(TOMORROW, 'absent')] }),
        await one({ dcrDay: 'x' }),
        await one({}),
      ]
    },
    expect: [
      { k: 'absent' },
      { k: 'time', s: '09:05', e: '15:00', b: false },
      { k: 'extra', s: '10:00', e: '15:00', b: true },
      { k: 'time', s: '10:00', e: '15:00', b: false },
      { k: 'absent' },
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    id: 'DS2',
    name: '名簿との照合の答えが daycare_plan と同じ（在籍でない・外部・氏名違い・重なり・氏名だけの方）',
    async run(h) {
      await putSchedule(h, scheduleFor(TODAY))
      return h.as({ appRole: 'field' }, async (q) => {
        const a = await q(`select distinct sched_id, resident_id::int as r, match, dup, external, hospitalized from public.daycare_plan($1::date) order by sched_id`, [TODAY])
        const b = await q(
          `select sched_id, resident_id::int as r, match, dup, external, hospitalized from private.daycare_sched_people($1::uuid)
            where sched_id <> 's5' order by sched_id`,
          [TENANT],
        )
        // 予定が2件ある方（s4）の重なりは、日の予定だけが見る（変更の側は base_n で分かる）
        const strip = (rows) => rows.map((x) => (x.sched_id === 's4' ? { ...x, dup: null } : x))
        return { same: JSON.stringify(strip(a)) === JSON.stringify(strip(b)), n: b.length }
      })
    },
    expect: { same: true, n: 10 },
  },
  {
    id: 'DS3',
    name: '旗が切の時は on=false だけを返す（既定は切）',
    async run(h) {
      await putSchedule(h, scheduleFor(TODAY, { s1: [dcr(TODAY, 'absent')] }))
      const byDefault = await state(h, TODAY)
      await flag(h, 'true')
      const on = await state(h, TODAY)
      return { byDefault, on: on.on }
    },
    expect: { byDefault: { ok: true, on: false }, on: true },
  },
  {
    id: 'DS4',
    name: '承認済みの変更: 予定のある曜日の休み・時間の変更と、予定の無い曜日の追加だけを当てる（デイ利用表と同じ）',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(
        h,
        scheduleFor(TODAY, {
          s1: [dcr(TODAY, 'absent')],
          s2: [dcr(TODAY, 'time', '10:15', '12:00')],
          s3: [dcr(TODAY, 'extra', '10:00', '15:00')], // 予定のある曜日の追加は当てない
          s4: [dcr(TODAY, 'absent')],
          s5: [dcr(TODAY, 'extra', '9:30', '15:30', true)],
          s6: [dcr(TOMORROW, 'absent')], // 別の日
          s10: [dcr(TODAY, 'absent')],
        }),
      )
      const r = await state(h, TODAY)
      return { brief: brief(r), keys: Object.keys(r.changes[0]).sort().join(',') }
    },
    expect: {
      brief: [
        ['s1', 1, 'absent', null, null, false, 1, '09:30'],
        ['s10', null, 'absent', null, null, false, 1, '09:30'],
        ['s2', 2, 'time', '10:15', '12:00', false, 1, '09:00'],
        ['s4', 4, 'absent', null, null, false, 2, '09:30'],
        ['s5', 5, 'extra', '09:30', '15:30', true, 0, null],
      ],
      keys: 'away,base_end,base_n,base_start,bathing,dup,end_time,hospitalized,kind,match,moved,resident_id,sched_id,start_time',
    },
  },
  {
    id: 'DS5',
    name: '予定の無い曜日の休み・時間の変更は当てない／週間計画を読めない時は null（変更が無い＝空と分ける）',
    async run(h) {
      await flag(h, 'true')
      const none = await state(h, TODAY)
      await putSchedule(h, scheduleFor(TODAY, { s5: [dcr(TODAY, 'absent')] }))
      const absentOff = await state(h, TODAY)
      await putSchedule(h, scheduleFor(TODAY, { s5: [dcr(TODAY, 'time', '10:00', '15:00')] }))
      const timeOff = await state(h, TODAY)
      await h.pg(`update public.kv_entries set data = '{"residents":"x"}'::jsonb where key = 'care_schedule_v2'`)
      const broken = await state(h, TODAY)
      return [none.changes, absentOff.changes, timeOff.changes, broken.changes]
    },
    expect: [null, [], [], null],
  },
  {
    id: 'DS6',
    name: '承認待ちは今ある口から読み、理由の文・申し出た人は返さない／口が無い・断られた・失敗した時は null／今日より前は空',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(h, scheduleFor(TODAY))
      const missing = (await state(h, TODAY)).pending
      await stubReqList(
        h,
        `return jsonb_build_object('ok', true, 'rows', jsonb_build_array(
           jsonb_build_object('res', 's1', 'kind', 'absent', 's', null, 'e', null, 'b', false, 'status', 'pending', 'note', '秘密の理由', 'req_who', '申し出た人'),
           jsonb_build_object('res', 's5', 'kind', 'extra', 's', '10:00', 'e', '15:00', 'b', true, 'status', 'pending', 'note', '', 'req_who', ''),
           jsonb_build_object('res', 's2', 'kind', 'absent', 's', null, 'e', null, 'b', false, 'status', 'approved', 'note', '', 'req_who', ''),
           jsonb_build_object('res', 'zz', 'kind', 'absent', 's', null, 'e', null, 'b', false, 'status', 'pending', 'note', '', 'req_who', '')));`,
      )
      const full = await state(h, TODAY)
      const past = (await state(h, YESTERDAY)).pending
      await stubReqList(h, `raise exception 'not allowed' using errcode = '42501';`)
      const refused = await state(h, TODAY)
      await stubReqList(h, `return jsonb_build_object('ok', false, 'error', 'badinput');`)
      const notOk = (await state(h, TODAY)).pending
      return {
        missing,
        pending: full.pending,
        leak: /秘密|申し出た人|見本/.test(JSON.stringify(full)),
        past,
        refused: [refused.pending, refused.ok, refused.changes],
        notOk,
      }
    },
    expect: {
      missing: null,
      pending: [
        { sched_id: 's1', resident_id: 1, match: 'mid', kind: 'absent', start_time: null, end_time: null, bathing: false },
        { sched_id: 's5', resident_id: 5, match: 'mid', kind: 'extra', start_time: '10:00', end_time: '15:00', bathing: true },
        { sched_id: 'zz', resident_id: null, match: null, kind: 'absent', start_time: null, end_time: null, bathing: false },
      ],
      leak: false,
      past: [],
      refused: [null, true, []],
      notOk: null,
    },
  },
  {
    id: 'DS7',
    name: '出欠を確かめた印: 今日は現場でも残せる（写しが無ければ開所してから）・2人目が押しても最初の1人を残す',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(h, scheduleFor(TODAY))
      const before = (await state(h, TODAY)).check
      const a = await check(h, TODAY, 1)
      const opened = await h.pg(`select plan_source, attendance_checked_by::int as by from public.daycare_days where day = $1::date`, [TODAY])
      const b = await check(h, TODAY, 2)
      const after = (await state(h, TODAY)).check
      return { before, a: [a.ok, a.by, typeof a.at], opened, b: [b.by, b.at === a.at], after: [after.by, after.at === a.at] }
    },
    expect: { before: null, a: [true, 1, 'string'], opened: [{ plan_source: 'kv', by: 1 }], b: [1, true], after: [1, true] },
  },
  {
    id: 'DS8',
    name: '過ぎた日の印は事務所・管理者だけ／写しの無い過ぎた日・先の日・名簿に無い職員・許可の無い人・ログイン前は断る',
    async run(h) {
      await flag(h, 'true')
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'kv', '[]'::jsonb, 1)`, [YESTERDAY])
      const err = (r) => r.error ?? 'ok'
      return [
        err(await check(h, YESTERDAY, 1)),
        err(await check(h, YESTERDAY, 1, { appRole: 'office' })),
        err(await check(h, YESTERDAY, 1, { appRole: 'admin' })),
        err(await check(h, dayFromToday(-2), 1, { appRole: 'office' })),
        err(await check(h, TOMORROW, 1, { appRole: 'office' })),
        err(await check(h, TODAY, 999)),
        err(await check(h, TODAY, null)),
        err(await check(h, TODAY, 1, { appRole: 'field', member: false })),
        err(await check(h, TODAY, 1, { role: 'anon' })),
        err(await state(h, TODAY, { role: 'anon' })),
      ]
    },
    expect: ['42501', 'ok', 'ok', '22023', '22023', '22023', '22023', '42501', '42501', '42501'],
  },
  {
    id: 'DS9',
    name: '過ぎた日は、その日の写しに控えた変更を返す（週間計画の側が後から変わっても変わらない）・控えの無い過ぎた日は null・今日は週間計画を読む',
    async run(h) {
      await flag(h, 'true')
      const kept = JSON.stringify([{ sched_id: 's1', resident_id: 1, kind: 'absent' }])
      await h.pg(
        `insert into public.daycare_days (day, plan_source, plan_rows, opened_by, day_changes) values ($1::date, 'kv', '[]'::jsonb, 1, $3::jsonb), ($2::date, 'kv', '[]'::jsonb, 1, $3::jsonb)`,
        [YESTERDAY, TODAY, kept],
      )
      await putSchedule(h, scheduleFor(TODAY))
      return [(await state(h, YESTERDAY)).changes, (await state(h, TODAY)).changes, (await state(h, dayFromToday(-2))).changes]
    },
    expect: [[{ sched_id: 's1', resident_id: 1, kind: 'absent' }], [], null],
  },
  {
    id: 'DS10',
    name: '来る時刻がいつもの始まりと違うか（moved）と、入院中・外泊中（away）を返す。自動の到着の時刻は設定・無ければ 09:00',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(
        h,
        scheduleFor(TODAY, {
          s1: [dcr(TODAY, 'time', '9:30', '12:00')], // 早く帰るだけ（始まりは同じ）
          s2: [dcr(TODAY, 'time', '13:00', '15:00')],
          s3: [dcr(TODAY, 'absent')],
          s4: [dcr(TODAY, 'absent')],
          s5: [dcr(TODAY, 'extra', '9:30', '15:30')],
          s6: [dcr(TODAY, 'absent')],
        }),
      )
      await h.pg(`insert into public.outings (resident_id, kind, start_on, end_on) values (3, 'overnight', $1::date - 1, $1::date + 1), (4, 'overnight', $1::date - 5, $1::date - 1)`, [TODAY])
      const a = await state(h, TODAY)
      await h.pg(`insert into public.app_settings (key, value) values ('auto_daycare_arrive_time', '9:15')`)
      const b = await state(h, TODAY)
      return { rows: a.changes.map((c) => [c.sched_id, c.moved, c.away, c.base_end]), arrive: [a.arrive, b.arrive] }
    },
    expect: {
      rows: [
        ['s1', false, false, '15:30'],
        ['s2', true, false, '12:00'],
        ['s3', false, true, '16:00'],
        ['s4', false, false, '15:30'],
        ['s5', true, false, null],
        ['s6', false, true, '15:30'],
      ],
      arrive: ['09:00', '09:15'],
    },
  },
  {
    id: 'DS11',
    name: 'デイ利用表が読む口: その日に休みの記録がある方の記録の番号だけ（理由・氏名は返さない・取り消した行は数えない・旗が切なら空・ログイン前は断る）',
    async run(h) {
      await putSchedule(h, scheduleFor(TODAY))
      await h.pg(
        `insert into public.daycare_attendance (resident_id, day, absent, absent_reason, arrived_at, recorded_by, deleted_at) values
           (1, $1::date, true, 'condition', null, 1, null), (2, $1::date, false, null, '09:00', 1, null), (3, $1::date, true, 'wish', null, 1, null), (5, $1::date, true, 'wish', null, 1, now())`,
        [TODAY],
      )
      const list = (opts) => h.as(opts, async (q) => (await q(`select public.daycare_rest_list($1::date) as r`, [TODAY]))[0].r)
      const off = await list({ appRole: 'field' })
      await flag(h, 'true')
      return [off, await list({ appRole: 'field' }), (await list({ role: 'anon' })).error]
    },
    expect: [{ ok: true, on: false, rows: [] }, { ok: true, on: true, rows: ['s1', 's3'] }, '42501'],
  },
  {
    id: 'DS12',
    name: '外出中（away）は、その方の来る時刻で見る（休みの方はふだんの到着の時刻の設定）＝朝だけ外出して 13:00 に来る方を外出中と言わない',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(
        h,
        scheduleFor(TODAY, {
          s1: [dcr(TODAY, 'absent')],
          s2: [dcr(TODAY, 'time', '13:00', '15:00')],
          s3: [dcr(TODAY, 'time', '10:30', '15:00')],
          s5: [dcr(TODAY, 'extra', '10:00', '15:00')],
        }),
      )
      await h.pg(
        `insert into public.outings (resident_id, kind, start_on, end_on, start_at, end_at) values
           (1, 'outing', $1::date, $1::date, '08:30', '09:30'), (2, 'outing', $1::date, $1::date, '08:30', '11:00'),
           (3, 'outing', $1::date, $1::date, '10:00', '11:00'), (5, 'outing', $1::date, $1::date, '08:00', '09:30')`,
        [TODAY],
      )
      const away = async () => (await state(h, TODAY)).changes.map((c) => [c.sched_id, c.away])
      const nine = await away()
      await h.pg(`insert into public.app_settings (key, value) values ('auto_daycare_arrive_time', '9:45')`)
      return { nine, late: await away() }
    },
    expect: {
      nine: [['s1', true], ['s2', false], ['s3', true], ['s5', false]],
      late: [['s1', false], ['s2', false], ['s3', true], ['s5', false]],
    },
  },
  {
    id: 'DS13',
    name: '名簿が空の週間計画は「変更なし」でなく「分からない」（null）と返す（daycare_plan の「読めない」と同じ）',
    async run(h) {
      await flag(h, 'true')
      await putSchedule(h, [])
      const empty = (await state(h, TODAY)).changes
      await putSchedule(h, scheduleFor(TODAY), 8)
      return [empty, (await state(h, TODAY)).changes]
    },
    expect: [null, []],
  },
  {
    id: 'DS14',
    name: '戻す SQL は、0077 が入ったままなら何も変えずに止まる（0077 の関数がここで外す関数を呼ぶため、自動の到着と入浴が両方止まる）',
    async run(h) {
      const sql = readFileSync(new URL('../supabase/rollback/0076_back.sql', import.meta.url), 'utf8')
      const guard = sql.slice(sql.indexOf('create or replace function pg_temp.'), sql.indexOf('drop function if exists public.'))
      const go = async () => {
        await h.pg('savepoint back')
        try {
          await h.pg(guard)
          return 'ok'
        } catch (e) {
          await h.pg('rollback to savepoint back')
          return /先に supabase\/rollback\/0077_back\.sql/.test(e.message) ? '止まる' : e.message
        }
      }
      await h.pg(`drop function if exists private.daycare_auto_people(jsonb, text[], jsonb, time)`)
      const only76 = await go()
      await h.pg(`create function private.daycare_auto_people(a jsonb, b text[], c jsonb, d time) returns int language sql as 'select 1'`)
      return [only76, await go()]
    },
    expect: ['ok', '止まる'],
  },
  {
    id: 'DS15',
    name: '〔来ています〕〔〇時のままにする〕の書き換え（同じ時刻と印 false）: 今日の現場・過ぎた日の事務所とも断られず印だけが外れる・反対の側の印と時刻は変わらない',
    async run(h) {
      const put = async (id, day) =>
        h.pg(
          `insert into public.daycare_attendance (resident_id, day, absent, arrived_at, left_at, arrived_auto, left_auto, client_key)
           values ($1::bigint, $2::date, false, '09:00', '16:00', true, true, 'auto:dcatt:ds15:' || $1::bigint || ':' || $2::date)`,
          [id, day],
        )
      await put(1, TODAY)
      await put(2, TODAY)
      await put(1, YESTERDAY)
      const keep = (opts, id, day, set) =>
        h.as(opts, (q) =>
          q(
            `update public.daycare_attendance set ${set}, edited_by = 1 where resident_id = $1 and day = $2::date
             returning to_char(arrived_at, 'HH24:MI') as a, to_char(left_at, 'HH24:MI') as l, arrived_auto as aa, left_auto as la, rev::int as rev`,
            [id, day],
          ),
        )
      const arrive = `arrived_at = '09:00', arrived_auto = false`
      const leave = `left_at = '16:00', left_auto = false`
      const pick = (r) => r.error ?? r.map((x) => [x.a, x.l, x.aa, x.la, x.rev])
      return [
        pick(await keep({ appRole: 'field' }, 1, TODAY, arrive)),
        pick(await keep({ appRole: 'field' }, 2, TODAY, leave)),
        pick(await keep({ appRole: 'office' }, 1, YESTERDAY, arrive)),
        pick(await keep({ appRole: 'office' }, 1, YESTERDAY, leave)),
      ]
    },
    expect: [
      [['09:00', '16:00', false, true, 2]],
      [['09:00', '16:00', true, false, 2]],
      [['09:00', '16:00', false, true, 2]],
      [['09:00', '16:00', false, false, 3]],
    ],
  },
]

/** 項目の並びをそろえる（jsonb は項目の並びを保たない） */
const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v

/** 期待との違いを文で返す（空なら合格） */
export function checkStateCase(c, observed) {
  const a = JSON.stringify(canon(observed))
  const b = JSON.stringify(canon(c.expect))
  return a === b ? [] : [`期待 ${b}`, `実際 ${a}`]
}
