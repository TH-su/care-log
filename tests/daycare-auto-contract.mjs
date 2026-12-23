// 移行 0047（デイ 今日の画面の改善 1回目: 自動の到着・帰宅・休みの理由「後で」）と 0048（その反証1回の直し: 取り戻しは60分まで・
// 自動にしない方の判定を到着・帰宅で同じに・入院は今の週間計画でも見る）・0049（確認の反証 軽1: 自動の帰宅で edited_by を空に）の契約。素の Postgres で tests/daycare-auto-pg.mjs が流す。
// 0075（デイ利用表で承認済みの休みの方に、来所と入浴を自動で入れない）の契約は AU17〜AU28。
// 0077（承認済みの追加・時間の変更の方の到着を、その予定の時刻で入れる・その日の変更を控える）の契約は AU29〜AU34。
// 決定文書（【AI取締役】の 20261023_今日の画面の改善_決定_v1.md）の 3「1回目」と 4「守ること」を、DB の層で確かめる。
//
// ・定時の処理は時刻を引数で受ける本体（private.daycare_auto_attendance_at）を、時刻をずらして呼ぶ（cron は動かさない）。
//   日付は未来の固定日（D・2030 年）にする。行の書き換えの時刻（updated_at＝実際の今）が予定の終了の時刻より前になるので、
//   「予定の終了の後に人が書き換えた行には帰宅を入れない」の決まりを、updated_at を明示して確かめられる
// ・過去の日の守り（0042・0043）の確かめだけは、実際の過去の日（PAST）を使う
// ・各件は1つのトランザクションの中で動き、最後に必ず rollback する（表に何も残さない）
//
// 個人情報は置かない（利用者は架空の「見本」姓・職員は 職員01 と数値IDだけ）。

import { BATH_ARRIVALS, BATH_CHANGES, serverGivesBath } from './daycare-bath-table.mjs'
import { dowOf, schedRes } from './daycare-contract.mjs'

const TENANT = '00000000-0000-0000-0000-0000000000aa'
/** 自動の試験の日（未来の固定日・休業日 12-31〜01-03 に当たらない） */
export const D = '2030-03-06'
/** 過去の日の守りの試験の日（実際の過去） */
export const PAST = '2026-10-01'

/** 準備: 職員2人・利用者12人（架空）。9 は在籍でない。12 は予定の無い方 */
export const AUTO_SEED_SQL = [
  `insert into staff (id, name) overriding system value values (1, '職員01'), (2, '職員02') on conflict (id) do nothing`,
  `insert into residents (id, source_id, name, active) overriding system value values
     (1, 'M001', '見本 一郎', true),
     (2, 'M002', '見本 花子', true),
     (3, 'M003', '見本 次郎', true),
     (4, 'M004', '見本 和子', true),
     (5, 'M005', '見本 三郎', true),
     (6, 'M006', '見本 春子', true),
     (7, 'M007', '見本 夏子', true),
     (8, 'M008', '見本 秋子', true),
     (9, 'M009', '見本 退所', false),
     (10, 'M010', '見本 冬子', true),
     (11, 'M011', '見本 四郎', true),
     (12, 'M012', '見本 五郎', true)
   on conflict (id) do nothing`,
]

/** その日の曜日の週間計画（1人1記録。events の dow は D の曜日） */
function scheduleFor(day) {
  const w = dowOf(day)
  return [
    schedRes('s1', { masterId: 'M001', name: '見本 一郎' }, [{ dow: w, start: '9:30', end: '15:30', bathing: true }]),
    schedRes('s2', { masterId: 'M002', name: '見本 花子' }, [{ dow: w, start: '9:00', end: '12:00' }]),
    // 利用者No の無い記録を氏名で1人に絞れる（match=name）
    schedRes('s3', { masterId: null, name: '見本　次郎' }, [{ dow: w, start: '10:00', end: '16:00' }]),
    // 同じ方に予定が2件（午前・午後）＝データの誤りとして自動にしない（代表者の回答 A2）
    schedRes('s4', { masterId: 'M004', name: '見本 和子' }, [
      { dow: w, start: '9:30', end: '12:00' },
      { dow: w, start: '13:30', end: '15:30' },
    ]),
    // 開始の時刻を読めない
    schedRes('s5', { masterId: 'M005', name: '見本 三郎' }, [{ dow: w, start: 'あとで', end: '15:30' }]),
    // 週間計画の写しで入院中
    schedRes('s6', { masterId: 'M006', name: '見本 春子', hospitalized: true }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 入居者マスタの写しで入院中（下の master_residents）
    schedRes('s7', { masterId: 'M007', name: '見本 夏子' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 外泊の期間中（下の outings）
    schedRes('s8', { masterId: 'M008', name: '見本 秋子' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 在籍でない（名簿の在籍者に居ない＝absent_roster）
    schedRes('s9', { masterId: 'M009', name: '見本 退所' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 外部利用者
    schedRes('s10', { masterId: null, name: '見本 外部', external: true }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 利用者No は合うが氏名が違う（mismatch）
    schedRes('s11', { masterId: 'M010', name: '見本 違う' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    // 同じ利用者No の記録が2つ（dup）
    schedRes('s12a', { masterId: 'M011', name: '見本 四郎' }, [{ dow: w, start: '9:30', end: '15:30' }]),
    schedRes('s12b', { masterId: 'M011', name: '見本 四郎' }, [{ dow: w, start: '9:30', end: '15:30' }]),
  ]
}

async function putSchedule(h, residents, rev = 7) {
  await h.pg(
    `insert into public.kv_entries (tenant_id, key, data, rev, updated_at) values ($1, 'care_schedule_v2', $2::jsonb, $3, '2030-03-01T00:00:00Z')
     on conflict (tenant_id, key) do update set data = excluded.data, rev = excluded.rev, updated_at = excluded.updated_at`,
    [TENANT, JSON.stringify({ residents }), rev],
  )
}

/** 試験の前提をそろえる: 週間計画・入院（マスタの写し）・外泊・旗 */
async function prepare(h, day = D, opts = {}) {
  await putSchedule(h, scheduleFor(day))
  await h.pg(`insert into public.master_residents (tenant_id, source_id, hospitalized) values ($1, 'M007', true) on conflict do nothing`, [TENANT])
  await h.pg(
    `insert into public.outings (resident_id, kind, start_on, end_on) values (8, 'overnight', ($1::date - 1), ($1::date + 1))`,
    [day],
  )
  await flags(h, opts.auto ?? 'true', opts.daycare ?? 'true', opts.leave ?? 'true')
  if (opts.bath !== undefined) await flagBath(h, opts.bath)
}

/** 入浴の入力の旗（0075: 休みの方の入浴の「中止（休み）」と 12:30 の自動の入浴が見る） */
async function flagBath(h, v) {
  await h.pg(
    `insert into public.app_settings (key, value) values ('input_enabled_bath', $1)
     on conflict (tenant_id, key) do update set value = excluded.value`,
    [v],
  )
}

/** 週間計画の記録に「当日の変更」（dcrDay・デイ利用表の承認が書く）を足す。map は { 記録の番号: dcrDay の値 } */
function withDcr(residents, map) {
  return residents.map((r) => (r.id in map ? { ...r, dcrDay: map[r.id] } : r))
}

/** 職員の開所の形で、その日の予定の写しを作る */
async function openDay(h, day = D) {
  const all = await h.pg(`select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) as j from private.daycare_auto_plan($1::date, $2::uuid) p`, [day, TENANT])
  await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'kv', $2::jsonb, 1)`, [day, JSON.stringify(all[0].j)])
}

/** 12:30 の自動の入浴の本体を、その日で呼ぶ（入れた件数） */
async function bathTick(h, day = D) {
  return (await h.pg(`select private.care_auto_bath_on($1::date) as n`, [day]))[0].n
}

/** その日の入浴（生きている行・利用者の順）を [利用者, 区分, 中止の理由, 自動の印, 記録者] にする */
async function baths(h, day = D) {
  const rows = await h.pg(
    `select resident_id::int as r, result, cancel_reason as why, auto, recorded_by::int as by
       from public.bath_records where bath_on = $1::date and deleted_at is null order by resident_id`,
    [day],
  )
  return rows.map((x) => [x.r, x.result, x.why, x.auto, x.by])
}

/** 当日の変更を見る旗（0077・既定は切） */
async function flagTodo(h, v) {
  await h.pg(
    `insert into public.app_settings (key, value) values ('daycare_day_todo_enabled', $1)
     on conflict (tenant_id, key) do update set value = excluded.value`,
    [v],
  )
}

/** 曜日の予定が別の日だけの方（利用者 12）と、その日の追加 */
const plusRes = (day, dcr) => [{ ...schedRes('s12', { masterId: 'M012', name: '見本 五郎' }, [{ dow: (dowOf(day) + 3) % 7, start: '9:30', end: '15:30' }]), dcrDay: [dcr] }]

/** 旗（0073: 自動の帰宅は auto_enabled_daycare_leave。試験は既定で入れて帰宅の決まりも確かめる。切の時は AU16） */
async function flags(h, auto, daycare, leave = 'true') {
  await h.pg(
    `insert into public.app_settings (key, value) values ('auto_enabled_daycare_attendance', $1), ('input_enabled_daycare', $2), ('auto_enabled_daycare_leave', $3)
     on conflict (tenant_id, key) do update set value = excluded.value`,
    [auto, daycare, leave],
  )
}

/** 定時の処理を、その日のその時刻（日本時間 'HH:MM'）で呼ぶ */
async function tick(h, hm, day = D) {
  return (await h.pg(`select private.daycare_auto_attendance_at(($1 || ' ' || $2 || ':00+09')::timestamptz) as r`, [day, hm]))[0].r
}

/** その日の到着・帰宅（生きている行・利用者の順）を [利用者, 到着, 帰宅, 到着は自動, 帰宅は自動, 休み] にする */
async function att(h, day = D) {
  const rows = await h.pg(
    `select resident_id::int as r, to_char(arrived_at, 'HH24:MI') as a, to_char(left_at, 'HH24:MI') as l,
            arrived_auto as aa, left_auto as la, absent as ab, absent_reason as why
       from public.daycare_attendance where day = $1::date and deleted_at is null order by resident_id`,
    [day],
  )
  return rows.map((x) => [x.r, x.a, x.l, x.aa, x.la, x.ab, x.why])
}

/** updated_at を明示した書き換え（トリガを通さない＝人がその時刻に書き換えた形を作る） */
async function rawUpdate(h, sql, params) {
  await h.pg(`set local session_replication_role = replica`)
  try {
    await h.pg(sql, params)
  } finally {
    await h.pg(`set local session_replication_role = origin`)
  }
}

const code = (r) => (Array.isArray(r) ? 'ok' : r.error)

/**
 * h.pg(text, params?)        … postgres（超ユーザー）で流す。行の配列を返す
 * h.as(opts, fn)             … opts.role（既定 authenticated）・opts.member（既定 true）・opts.appRole（private.my_role()）に
 *                              切り替えて fn(q) を流す。q(text, params?) は行の配列を返す。例外は { error: SQLSTATE } で返す
 */
export const AUTO_CASES = [
  // ── 旗・値・ジョブ ──
  {
    id: 'AU0',
    name: '旗 auto_enabled_daycare_attendance は false で入る・ジョブは5分ごとに1件・本体と入口はアプリから呼べない',
    async run(h) {
      const flag = (await h.pg(`select value from public.app_settings where key = 'auto_enabled_daycare_attendance'`))[0]?.value ?? null
      const job = await h.pg(`select schedule, command from cron.job where jobname = 'care_auto_daycare_attendance'`)
      const calls = {}
      for (const [k, sql] of [
        ['entry', `select private.daycare_auto_attendance()`],
        ['body', `select private.daycare_auto_attendance_at(now())`],
        ['plan', `select * from private.daycare_auto_plan('${D}'::date, '${TENANT}'::uuid)`],
        ['hm', `select private.daycare_auto_hm('9:30')`],
      ]) {
        calls[k] = code(await h.as({}, (q) => q(sql)))
      }
      return { flag, job, calls }
    },
    expect: {
      flag: 'false',
      job: [{ schedule: '*/5 * * * *', command: 'select private.daycare_auto_attendance()' }],
      calls: { entry: '42501', body: '42501', plan: '42501', hm: '42501' },
    },
  },
  {
    id: 'AU1',
    name: '旗が false の間・デイの入力が封鎖の間は何も書かない（写しも作らない）',
    async run(h) {
      await prepare(h, D, { auto: 'false' })
      const off = await tick(h, '10:00')
      await flags(h, 'true', 'false')
      const blocked = await tick(h, '10:00')
      const rows = (await att(h)).length
      const snaps = (await h.pg(`select count(*)::int as n from public.daycare_days where day = $1::date`, [D]))[0].n
      return { off: off.skipped, blocked: blocked.skipped, rows, snaps }
    },
    expect: { off: 'flag', blocked: 'flag', rows: 0, snaps: 0 },
  },
  {
    id: 'AU2',
    name: '時刻をずらして流す: 9:00 に到着（0073・開始の時刻を読めない予定も）・終了の時刻で帰宅。予定が2件の方・照合できない予定・入院・外泊・在籍でない方は入れない。もう一度流しても増えない',
    async run(h) {
      await prepare(h)
      const out = {}
      out.early = await tick(h, '08:59')
      out.snapEarly = (await h.pg(`select count(*)::int as n from public.daycare_days where day = $1::date`, [D]))[0].n
      out.t0900 = await tick(h, '09:00')
      out.t0931 = await tick(h, '09:31')
      out.t1005 = await tick(h, '10:05')
      out.t1201 = await tick(h, '12:01')
      out.t1531 = await tick(h, '15:31')
      out.t1601 = await tick(h, '16:01')
      out.again = await tick(h, '16:01')
      out.rows = await att(h)
      const snap = (await h.pg(`select plan_source, opened_by, jsonb_array_length(plan_rows) as n from public.daycare_days where day = $1::date`, [D]))[0]
      out.snap = snap
      out.auto = (await h.pg(`select count(*)::int as n from public.daycare_attendance where day = $1::date and recorded_by is null and client_key like 'auto:dcatt:%'`, [D]))[0].n
      out.twoEvents = (await h.pg(`select count(*)::int as n from public.daycare_attendance where day = $1::date and resident_id = 4`, [D]))[0].n
      return out
    },
    expect: {
      early: { day: D, arrived: 0, left: 0, snapshot: false, skipped: 'early' },
      snapEarly: 0,
      // 0073: 9:00 に 1・2・3・5（開始の時刻を読めない予定）の4人へ到着。帰宅は各自の予定の終了の時刻
      t0900: { day: D, arrived: 4, left: 0, snapshot: true, skipped: null },
      t0931: { day: D, arrived: 0, left: 0, snapshot: false, skipped: null },
      t1005: { day: D, arrived: 0, left: 0, snapshot: false, skipped: null },
      t1201: { day: D, arrived: 0, left: 1, snapshot: false, skipped: null },
      t1531: { day: D, arrived: 0, left: 2, snapshot: false, skipped: null },
      t1601: { day: D, arrived: 0, left: 1, snapshot: false, skipped: null },
      again: { day: D, arrived: 0, left: 0, snapshot: false, skipped: null },
      rows: [
        [1, '09:00', '15:30', true, true, false, null],
        [2, '09:00', '12:00', true, true, false, null],
        [3, '09:00', '16:00', true, true, false, null],
        [5, '09:00', '15:30', true, true, false, null],
      ],
      snap: { plan_source: 'kv', opened_by: null, n: 14 },
      auto: 4,
      twoEvents: 0,
    },
  },
  {
    id: 'AU3',
    name: 'その日の生きている行がもうある方には到着を入れない（休み・手で押した到着）。取り消し済みの行は数えない（〔元に戻す〕で行が無い形に戻した方には入れる）。手で押した到着にも帰宅は入る',
    async run(h) {
      await prepare(h)
      const ins = (sql, p) => h.as({}, (q) => q(sql, p))
      const r = {}
      r.absent = code(await ins(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (1, $1::date, true, 'later', 1, 'c-au3-1') returning id`, [D]))
      r.manual = code(await ins(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (2, $1::date, '08:50', 1, 'c-au3-2') returning id`, [D]))
      r.deleted = code(await ins(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (3, $1::date, '09:10', 1, 'c-au3-3') returning id`, [D]))
      await h.pg(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where client_key = 'c-au3-3'`)
      r.t0931 = await tick(h, '09:31')
      r.t1005 = await tick(h, '10:05')
      r.t1201 = await tick(h, '12:01')
      r.rows = await att(h)
      r.del3 = (await h.pg(`select count(*)::int as n from public.daycare_attendance where day = $1::date and resident_id = 3`, [D]))[0].n
      return r
    },
    expect: {
      absent: 'ok',
      manual: 'ok',
      deleted: 'ok',
      // 0073: 9:31（9:00 から60分の枠の中）に、休みの 1・手で押した 2 を除き、取り消した行だけの 3 と 5 に 9:00 で入れる
      t0931: { day: D, arrived: 2, left: 0, snapshot: true, skipped: null },
      t1005: { day: D, arrived: 0, left: 0, snapshot: false, skipped: null },
      t1201: { day: D, arrived: 0, left: 1, snapshot: false, skipped: null },
      rows: [
        [1, null, null, false, false, true, 'later'],
        [2, '08:50', '12:00', false, true, false, null],
        [3, '09:00', null, true, false, false, null],
        [5, '09:00', null, true, false, false, null],
      ],
      del3: 2,
    },
  },
  {
    id: 'AU4',
    name: '予定の終了の後に人が書き換えた行には帰宅を入れない（帰宅の取り消しの後に作り直さない）。終了の前の書き換えなら入れる',
    async run(h) {
      await prepare(h)
      // 0073: 到着は 9:00（60分の枠の中で流す）
      await tick(h, '09:05')
      // 1: 帰宅が入った後、15:40 に人が帰宅を取り消した
      await tick(h, '15:31')
      await rawUpdate(h, `update public.daycare_attendance set left_at = null, left_auto = false, updated_at = $2::timestamptz, edited_by = 1 where day = $1::date and resident_id = 1`, [D, `${D} 15:40:00+09`])
      // 3: 終了（16:00）の前の 15:00 に人が備考を書いた
      await rawUpdate(h, `update public.daycare_attendance set note = '見本の備考', updated_at = $2::timestamptz, edited_by = 1 where day = $1::date and resident_id = 3`, [D, `${D} 15:00:00+09`])
      const later = await tick(h, '16:05')
      return { later, rows: (await att(h)).filter((x) => x[0] === 1 || x[0] === 3) }
    },
    expect: {
      later: { day: D, arrived: 0, left: 1, snapshot: false, skipped: null },
      rows: [
        [1, '09:00', null, true, false, false, null],
        [3, '09:00', '16:00', true, true, false, null],
      ],
    },
  },
  {
    id: 'AU5',
    name: '取り戻すのは60分まで（反証 中3）: 旗を日中に開けた・止まっていた後でも、到着（9:00・0073）・終了から60分を過ぎた分は入れない（写しも作らない）。60分以内なら遅れて入れる',
    async run(h) {
      await prepare(h)
      const late = await tick(h, '16:30')
      const rowsLate = (await att(h)).length
      const snapLate = (await h.pg(`select count(*)::int as n from public.daycare_days where day = $1::date`, [D]))[0].n
      // 0073: 到着は 9:00。10:20（80分後）に初めて流れても入れない。9:50（50分後）に初めて流れたら入れる
      const r1020 = await tick(h, '10:20')
      const r = await tick(h, '09:50')
      return { late: late.skipped, rowsLate, snapLate, r1020: r1020.skipped, r, rows: (await att(h)).map((x) => x[0]) }
    },
    expect: {
      late: 'early',
      rowsLate: 0,
      snapLate: 0,
      r1020: 'early',
      r: { day: D, arrived: 4, left: 0, snapshot: true, skipped: null },
      rows: [1, 2, 3, 5],
    },
  },
  {
    id: 'AU6',
    name: '写しがある日は写しだけを見る（職員の開所の後に変わった週間計画は見ない）。予定なしの写しは何もしない。読めなかった写しは1回置き換える',
    async run(h) {
      await prepare(h)
      // 職員の開所で 1 の方だけの写しができた（その後に週間計画が変わった形）
      const only1 = await h.pg(`select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) as j from private.daycare_auto_plan($1::date, $2::uuid) p where p.resident_id = 1`, [D, TENANT])
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'kv', $2::jsonb, 1)`, [D, JSON.stringify(only1[0].j)])
      const kv = await tick(h, '09:05')
      const kvRows = (await att(h)).map((x) => x[0])
      // 予定なしの写し（別の日）
      const D2 = '2030-03-13'
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'none', '[]'::jsonb, 1)`, [D2])
      const none = await tick(h, '10:05', D2)
      // 読めなかった写し（別の日）→ いまの週間計画で置き換えて記録する（外泊は D の前後だけなので、8 の方も入る。予定が2件の 4 は入れない。
      // 0073: 到着は 9:00 なので、開始の時刻を読めない 5 も入る＝1・2・3・5・8）
      const D3 = '2030-03-20'
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'unknown', '[]'::jsonb, 1)`, [D3])
      const unk = await tick(h, '09:05', D3)
      const unkSnap = (await h.pg(`select plan_source, opened_by from public.daycare_days where day = $1::date`, [D3]))[0]
      return { kv: kv.arrived, kvRows, none: none.skipped, unk: unk.arrived, unkSnap }
    },
    expect: { kv: 1, kvRows: [1], none: 'noplan', unk: 5, unkSnap: { plan_source: 'kv', opened_by: '1' } },
  },
  {
    id: 'AU7',
    name: 'デイの休業日（daycare_closed_dates）は何もしない。週間計画が読めない日・予定の無い日は写しを作らない',
    async run(h) {
      await prepare(h)
      await h.pg(`update public.app_settings set value = $1 where key = 'daycare_closed_dates'`, [`12-31,01-01,${D}`])
      const closed = await tick(h, '10:05')
      await h.pg(`update public.app_settings set value = '12-31,01-01,01-02,01-03' where key = 'daycare_closed_dates'`)
      // 予定の無い曜日（翌日）
      const D1 = '2030-03-07'
      const noplan = await tick(h, '10:05', D1)
      // 週間計画が読めない（写しを消す）
      await h.pg(`delete from public.kv_entries where key = 'care_schedule_v2'`)
      const unread = await tick(h, '10:05')
      const snaps = (await h.pg(`select count(*)::int as n from public.daycare_days`))[0].n
      return { closed: closed.skipped, noplan: noplan.skipped, unread: unread.skipped, snaps, rows: (await att(h)).length }
    },
    expect: { closed: 'closed', noplan: 'noplan', unread: 'unread', snaps: 0, rows: 0 },
  },
  {
    id: 'AU8',
    name: '印を外すトリガ: 時刻を直す・休みにすると外れる。取り消しだけでは外さない。帰宅だけ直すと帰宅の印だけ外れる。〔元に戻す〕は時刻と一緒に印を戻せる',
    async run(h) {
      await prepare(h)
      // この件だけ 4 の方の予定を1件にする（取り消しで印を外さないことを、自動の行で確かめるため）
      await putSchedule(h, scheduleFor(D).map((r) => (r.id === 's4' ? schedRes('s4', { masterId: 'M004', name: '見本 和子' }, [{ dow: dowOf(D), start: '9:30', end: '15:30' }]) : r)))
      for (const t of ['09:01', '09:31', '10:01', '12:01', '15:31', '16:01']) await tick(h, t)
      const up = (sql) => h.as({}, (q) => q(sql, [D]))
      const r = {}
      r.fixArrive = code(await up(`update public.daycare_attendance set arrived_at = '09:45', edited_by = 1 where day = $1::date and resident_id = 1 returning id`))
      r.fixLeave = code(await up(`update public.daycare_attendance set left_at = '14:50', edited_by = 1 where day = $1::date and resident_id = 2 returning id`))
      r.absent = code(await up(`update public.daycare_attendance set absent = true, absent_reason = 'later', arrived_at = null, left_at = null, edited_by = 1 where day = $1::date and resident_id = 3 returning id`))
      r.undo = code(await up(`update public.daycare_attendance set absent = false, absent_reason = null, arrived_at = '10:00', left_at = '16:00', arrived_auto = true, left_auto = true, edited_by = 1 where day = $1::date and resident_id = 3 returning id`))
      r.del = code(await up(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 4 returning id`))
      r.noTimeMark = code(await h.as({}, (q) => q(`insert into public.daycare_attendance (resident_id, day, arrived_auto, left_auto, client_key) values (12, $1::date, true, true, 'c-au8-12') returning id`, [D])))
      r.rows = await att(h)
      r.del4 = (await h.pg(`select arrived_auto, left_auto from public.daycare_attendance where day = $1::date and resident_id = 4`, [D]))[0]
      return r
    },
    expect: {
      fixArrive: 'ok',
      fixLeave: 'ok',
      absent: 'ok',
      undo: 'ok',
      del: 'ok',
      noTimeMark: 'ok',
      rows: [
        [1, '09:45', '15:30', false, true, false, null],
        [2, '09:00', '14:50', true, false, false, null],
        [3, '10:00', '16:00', true, true, false, null],
        [5, '09:00', '15:30', true, true, false, null],
        [12, null, null, false, false, false, null],
      ],
      del4: { arrived_auto: true, left_auto: true },
    },
  },
  {
    id: 'AU9',
    name: '休みの理由に later（後で）が入る・既存の5つも入る・ほかの値は 23514・後での休みも時刻を持たない',
    async run(h) {
      const out = {}
      let i = 0
      for (const v of ['condition', 'hospital', 'wish', 'family', 'other', 'later', 'xyz']) {
        i += 1
        const r = await h.as({}, (q) =>
          q(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, client_key) values (1, $1::date, true, $2, $3) returning id`, [
            `2030-04-${String(i).padStart(2, '0')}`,
            v,
            `c-au9-${i}`,
          ]),
        )
        out[v] = code(r)
      }
      out.laterWithTime = code(
        await h.as({}, (q) => q(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, arrived_at, client_key) values (2, $1::date, true, 'later', '09:30', 'c-au9-t') returning id`, [D])),
      )
      return out
    },
    expect: { condition: 'ok', hospital: 'ok', wish: 'ok', family: 'ok', other: 'ok', later: 'ok', xyz: '23514', laterWithTime: '23514' },
  },
  {
    id: 'AU10',
    name: '休みとの順番: 自動の到着が先に入った方に端末が休みを追加すると 23505（1人1日1件）。行を休みに直すと時刻と印が消える。休みが先なら自動は入れない',
    async run(h) {
      await prepare(h)
      // 3 の方は 9:00 の到着の前に休み → 9:31（60分の枠の中）に流しても入れない（確認の反証 軽4: 枠の中の時刻で確かめる・0073 で順番を前へ）
      const first = code(await h.as({}, (q) => q(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (3, $1::date, true, 'later', 1, 'c-au10-3') returning id`, [D])))
      const t3 = await tick(h, '09:31')
      const dup = code(await h.as({}, (q) => q(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (1, $1::date, true, 'later', 1, 'c-au10-1') returning id`, [D])))
      const fix = code(await h.as({}, (q) => q(`update public.daycare_attendance set absent = true, absent_reason = 'later', arrived_at = null, left_at = null, edited_by = 1 where day = $1::date and resident_id = 1 returning id`, [D])))
      const t = await tick(h, '12:01')
      return { dup, fix, first, t3: t3.arrived, t, rows: (await att(h)).filter((x) => x[0] === 1 || x[0] === 3) }
    },
    expect: {
      dup: '23505',
      fix: 'ok',
      first: 'ok',
      // 9:31 に入れたのは 1・2・5 の3人（休みの 3 には入れない）
      t3: 3,
      t: { day: D, arrived: 0, left: 1, snapshot: false, skipped: null },
      rows: [
        [1, null, null, false, false, true, 'later'],
        [3, null, null, false, false, true, 'later'],
      ],
    },
  },
  {
    id: 'AU11',
    name: '過去の日の守り（0042・0043）: 定時の処理（役割なし）は書ける。自動の到着の時刻を現場が過去の日に直すと 42501、事務所は直せて印が外れる',
    async run(h) {
      await prepare(h, PAST)
      const t = await tick(h, '09:05', PAST)
      const field = code(await h.as({ appRole: 'field' }, (q) => q(`update public.daycare_attendance set arrived_at = '09:40', edited_by = 1 where day = $1::date and resident_id = 1 returning id`, [PAST])))
      const fieldAbsent = code(
        await h.as({ appRole: 'field' }, (q) =>
          q(`update public.daycare_attendance set absent = true, absent_reason = 'later', arrived_at = null, left_at = null, edited_by = 1 where day = $1::date and resident_id = 3 returning id`, [PAST]),
        ),
      )
      const office = code(await h.as({ appRole: 'office' }, (q) => q(`update public.daycare_attendance set arrived_at = '09:40', edited_by = 1 where day = $1::date and resident_id = 1 returning id`, [PAST])))
      const rows = (await att(h, PAST)).filter((x) => x[0] === 1 || x[0] === 3)
      return { arrived: t.arrived, field, fieldAbsent, office, rows }
    },
    expect: {
      arrived: 4,
      field: '42501',
      fieldAbsent: '42501',
      office: 'ok',
      rows: [
        [1, '09:40', null, false, false, false, null],
        [3, '09:00', null, true, false, false, null],
      ],
    },
  },
  {
    id: 'AU14',
    name: '自動にしない方は到着・帰宅とも同じ判定（反証 軽5・軽6）: 到着の後に外出した方には帰宅を入れない。写しの後に今の週間計画で入院にした方には到着を入れない',
    async run(h) {
      await prepare(h)
      // 0073: 到着は 9:00 なので、写しを先に作っておく（この時は誰も入院ではない＝職員の開所の形）
      const all = await h.pg(`select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) as j from private.daycare_auto_plan($1::date, $2::uuid) p`, [D, TENANT])
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'kv', $2::jsonb, 1)`, [D, JSON.stringify(all[0].j)])
      // その後に今の週間計画で 1 の方を入院にする（入居者マスタの写しはまだ）
      await putSchedule(h, scheduleFor(D).map((r) => (r.id === 's1' ? { ...r, hospitalized: true } : r)))
      const t0931 = await tick(h, '09:31')
      // 3 の方は到着の後、13:00 に受診で外出（帰着未定）
      await h.pg(`insert into public.outings (resident_id, kind, start_on, start_at) values (3, 'outing', $1::date, '13:00')`, [D])
      const t1601 = await tick(h, '16:01')
      return { t0931: t0931.arrived, t1601: t1601.left, rows: (await att(h)).map((x) => [x[0], x[1], x[2]]) }
    },
    expect: {
      // 入院にした 1 を除く 2・3・5 に到着。16:01 の帰宅は 5（15:30）だけ（外出した 3 には入れない・2 の 12:00 は60分を過ぎた）
      t0931: 3,
      t1601: 1,
      rows: [
        [2, '09:00', null],
        [3, '09:00', null],
        [5, '09:00', '15:30'],
      ],
    },
  },
  {
    id: 'AU15',
    name: '0049: 自動の帰宅は edited_by（最後に書き換えた職員）を空にする（人の直しの後でも。端末が乗せ替えてよいかを見分ける＝確認の反証 軽1）',
    async run(h) {
      await prepare(h)
      await tick(h, '09:31')
      // 人が到着の時刻を直した（edited_by あり・帰宅の印は無いまま）
      await h.as({}, (q) => q(`update public.daycare_attendance set arrived_at = '09:40', edited_by = 2 where day = $1::date and resident_id = 1 returning id`, [D]))
      const before = (await h.pg(`select edited_by from public.daycare_attendance where day = $1::date and resident_id = 1`, [D]))[0].edited_by
      await tick(h, '15:31')
      const after = (await h.pg(`select to_char(left_at, 'HH24:MI') as l, left_auto, edited_by from public.daycare_attendance where day = $1::date and resident_id = 1`, [D]))[0]
      return { before, after }
    },
    expect: { before: '2', after: { l: '15:30', left_auto: true, edited_by: null } },
  },
  {
    id: 'AU16',
    name: '0073: 自動の帰宅は旗 auto_enabled_daycare_leave が入の時だけ（切・行が無い時は到着だけ入れて帰宅は入れない）',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      const a = await tick(h, '09:05')
      const off = await tick(h, '15:31')
      await h.pg(`delete from public.app_settings where key = 'auto_enabled_daycare_leave'`)
      const missing = await tick(h, '16:01')
      return { arrived: a.arrived, off: off.left, missing: missing.left, rows: (await att(h)).map((x) => [x[0], x[1], x[2]]) }
    },
    expect: {
      arrived: 4,
      off: 0,
      missing: 0,
      rows: [
        [1, '09:00', null],
        [2, '09:00', null],
        [3, '09:00', null],
        [5, '09:00', null],
      ],
    },
  },
  // ── 0075: デイ利用表で承認済みの休み（週間計画の dcrDay）の方（本人指示 2026-12-23） ──
  {
    id: 'AU17',
    name: '0075: 9:00 の前に承認した休み（写しはまだ無い）→ 到着を入れず、休み（理由は後で）の行を1つ入れる。入浴の予定がある方は入浴も「中止（休み）」にする（手の〔休み〕と同じ形）。別の日の休み・形の崩れた記録は効かない',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await putSchedule(
        h,
        withDcr(scheduleFor(D), {
          s1: [{ d: D, k: 'absent', rq: 'q1' }],
          s2: [{ d: '2030-03-13', k: 'absent', rq: 'q2' }],
          s3: [{ d: D, k: 'absent', rq: 'q3' }], // 氏名で照合した方（利用者No が無い）
          s5: 'こわれた値',
        }),
      )
      const early = await tick(h, '08:59')
      const rowsEarly = (await att(h)).length
      const t0900 = await tick(h, '09:00')
      const t0905 = await tick(h, '09:05')
      const t1531 = await tick(h, '15:31')
      const made = await bathTick(h)
      const off = await h.pg(
        `select resident_id::int as r, note, recorded_by, edited_by, client_key
           from public.daycare_attendance where day = $1::date and absent and deleted_at is null order by 1`,
        [D],
      )
      return { early: early.skipped, rowsEarly, t0900, t0905: t0905.arrived, t1531: t1531.left, made, rows: await att(h), off, bath: await baths(h) }
    },
    expect: {
      early: 'early',
      rowsEarly: 0,
      t0900: { day: D, arrived: 2, left: 0, snapshot: true, skipped: null },
      t0905: 0,
      // 帰宅は 5（15:30）だけ。休みの 1（15:30）には入れない
      t1531: 1,
      // 12:30 の全身浴は、休みの 1 に入れない（ほかに入浴の予定の方は居ない）
      made: 0,
      rows: [
        [1, null, null, false, false, true, 'later'],
        [2, '09:00', null, true, false, false, null],
        [3, null, null, false, false, true, 'later'],
        [5, '09:00', '15:30', true, true, false, null],
      ],
      off: [
        { r: 1, note: null, recorded_by: null, edited_by: null, client_key: `auto:dcabs:${D}:1` },
        { r: 3, note: null, recorded_by: null, edited_by: null, client_key: `auto:dcabs:${D}:3` },
      ],
      bath: [[1, 'cancel', 'absent', false, null]],
    },
  },
  {
    id: 'AU18',
    name: '0075: 職員の開所（写し）の後・9:00 の前に承認した休み → 写しは変えずに、9:00 に休みを入れる。全員が休みの日も同じ',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await openDay(h)
      const snap = async () => (await h.pg(`select md5(plan_rows::text) as m, rev from public.daycare_days where day = $1::date`, [D]))[0]
      const before = await snap()
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent', rq: 'q1' }] }), 8)
      const one = await tick(h, '09:00')
      const rowsOne = await att(h)
      const after = await snap()
      // 全員が休みの日（別の日・写しなし）
      const D2 = '2030-03-13'
      const all = Object.fromEntries(['s1', 's2', 's3', 's5', 's8'].map((s) => [s, [{ d: D2, k: 'absent' }]]))
      await putSchedule(h, withDcr(scheduleFor(D2), all), 9)
      const none = await tick(h, '09:00', D2)
      return { one, rowsOne, same: before.m === after.m && before.rev === after.rev, none, rowsNone: (await att(h, D2)).map((x) => [x[0], x[5]]) }
    },
    expect: {
      one: { day: D, arrived: 3, left: 0, snapshot: false, skipped: null },
      rowsOne: [
        [1, null, null, false, false, true, 'later'],
        [2, '09:00', null, true, false, false, null],
        [3, '09:00', null, true, false, false, null],
        [5, '09:00', null, true, false, false, null],
      ],
      same: true,
      none: { day: '2030-03-13', arrived: 0, left: 0, snapshot: true, skipped: null },
      rowsNone: [
        [1, true],
        [2, true],
        [3, true],
        [5, true],
        [8, true],
      ],
    },
  },
  {
    id: 'AU19',
    name: '0075: 9:00 の後に承認した休み → 入った到着は動かさない（職員が〔休み〕を押す）。自動の到着のままの方には帰宅も全身浴も入れない。人が到着を入れた方は来ている方として今までどおり',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      const base = scheduleFor(D).map((r) => (r.id === 's5' ? { ...r, events: r.events.map((e) => ({ ...e, bathing: true })) } : r))
      await putSchedule(h, base)
      const t0900 = await tick(h, '09:00')
      // 5 の方は人が到着の時刻を直した（自動の印が外れる＝来ている）
      await h.as({}, (q) => q(`update public.daycare_attendance set arrived_at = '09:20', edited_by = 1 where day = $1::date and resident_id = 5 returning id`, [D]))
      await putSchedule(h, withDcr(base, { s1: [{ d: D, k: 'absent' }], s5: [{ d: D, k: 'absent' }] }), 8)
      const t0905 = await tick(h, '09:05')
      const made = await bathTick(h)
      const t1531 = await tick(h, '15:31')
      return {
        t0900: t0900.arrived,
        t0905: t0905.arrived,
        made,
        t1531: t1531.left,
        rows: (await att(h)).filter((x) => x[0] === 1 || x[0] === 5),
        bath: await baths(h),
      }
    },
    expect: {
      t0900: 4,
      t0905: 0,
      made: 1,
      t1531: 1,
      rows: [
        [1, '09:00', null, true, false, false, null],
        [5, '09:20', '15:30', false, true, false, null],
      ],
      bath: [[5, 'full', null, true, null]],
    },
  },
  {
    id: 'AU20',
    name: '0075: 職員が休みを取り消した後は、休みも到着も入れ直さない（人の操作が勝つ）。来た方は到着を入れられる',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }], s2: [{ d: D, k: 'absent' }] }))
      await tick(h, '09:00')
      const rest = (await att(h)).filter((x) => x[0] <= 2).map((x) => [x[0], x[5]])
      const del = code(await h.as({}, (q) => q(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 1 returning id`, [D])))
      const came = code(
        await h.as({}, (q) =>
          q(`update public.daycare_attendance set absent = false, absent_reason = null, arrived_at = '09:10', edited_by = 1 where day = $1::date and resident_id = 2 returning id`, [D]),
        ),
      )
      const again = await tick(h, '09:15')
      const live1 = (await att(h)).filter((x) => x[0] === 1).length
      // 取り消した後に、職員が到着を新しく入れる
      const press = code(
        await h.as({}, (q) => q(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (1, $1::date, '09:20', 1, 'c-au20-1') returning id`, [D])),
      )
      await tick(h, '09:25')
      const n = (await h.pg(`select count(*)::int as n from public.daycare_attendance where day = $1::date and resident_id = 1`, [D]))[0].n
      return { rest, del, came, again: again.arrived, live1, press, rows: (await att(h)).filter((x) => x[0] <= 2), n }
    },
    expect: {
      rest: [
        [1, true],
        [2, true],
      ],
      del: 'ok',
      came: 'ok',
      again: 0,
      live1: 0,
      press: 'ok',
      rows: [
        [1, '09:20', null, false, false, false, null],
        [2, '09:10', null, false, false, false, null],
      ],
      n: 2,
    },
  },
  {
    id: 'AU21',
    name: '0075: 人が先に入れた行（到着・別の理由の休み）は動かさない。入浴の記録がもうある方には「中止（休み）」を足さない。時間の変更に替わった方は今までどおり到着を入れる',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      const base = scheduleFor(D)
        .filter((r) => ['s1', 's2', 's5', 's8'].includes(r.id))
        .map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, bathing: true })) }))
      await putSchedule(
        h,
        withDcr(base, {
          s1: [{ d: D, k: 'absent' }],
          s2: [{ d: D, k: 'absent' }],
          s5: [{ d: D, k: 'time', s: '13:00', e: '15:30' }],
          s8: [{ d: D, k: 'absent' }],
        }),
      )
      await h.pg(`delete from public.outings where resident_id = 8`)
      const by = (sql) => h.as({}, (q) => q(sql, [D]))
      const put = []
      put.push(code(await by(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (1, $1::date, '08:50', 1, 'c-au21-1') returning id`)))
      put.push(code(await by(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (2, $1::date, true, 'wish', 1, 'c-au21-2') returning id`)))
      put.push(code(await by(`insert into public.bath_records (resident_id, bath_on, result, cancel_reason, recorded_by, client_key) values (8, $1::date, 'cancel', 'condition', 1, 'c-au21-8') returning id`)))
      const t = await tick(h, '09:00')
      const made = await bathTick(h)
      return { put, arrived: t.arrived, made, rows: await att(h), bath: await baths(h) }
    },
    expect: {
      put: ['ok', 'ok', 'ok'],
      arrived: 1,
      // 12:30: 来ている 1・時間の変更の 5 に全身浴。人が休みにした 2（入浴の行は人の操作が作る）・記録のある 8 には入れない
      made: 2,
      rows: [
        [1, '08:50', null, false, false, false, null],
        [2, null, null, false, false, true, 'wish'],
        [5, '09:00', null, true, false, false, null],
        [8, null, null, false, false, true, 'later'],
      ],
      bath: [
        [1, 'full', null, true, null],
        [5, 'full', null, true, null],
        [8, 'cancel', 'condition', false, 1],
      ],
    },
  },
  {
    id: 'AU22',
    name: '0075: その日が休みかの読み方（デイ利用表の changeOf と同じ＝同じ日の最初の正しい1件・形の崩れた値は休みにしない・例外を出さない）・アプリから呼べない',
    async run(h) {
      const A = { d: D, k: 'absent' }
      const out = {}
      for (const [k, v] of [
        ['absent', [A]],
        ['none', []],
        ['otherDay', [{ d: '2030-03-07', k: 'absent' }]],
        ['extra', [{ d: D, k: 'extra', s: '9:30', e: '15:30', b: true }]],
        ['timeFirst', [{ d: D, k: 'time', s: '10:00', e: '15:30' }, A]],
        ['badTimeFirst', [{ d: D, k: 'time', s: '15:30', e: '10:00' }, A]],
        ['noTimeFirst', [{ d: D, k: 'extra' }, A]],
        ['time25', [{ d: D, k: 'time', s: '25:00', e: '26:00' }, A]],
        ['unknownFirst', [{ d: D, k: 'zzz' }, null, 3, 'x', [], A]],
        ['string', 'absent'],
        ['object', { d: D, k: 'absent' }],
        ['number', 5],
        ['nullValue', null],
      ]) {
        out[k] = (await h.pg(`select private.daycare_day_absent($1::jsonb, $2::date) as v`, [JSON.stringify({ id: 's1', dcrDay: v }), D]))[0].v
      }
      out.noKey = (await h.pg(`select private.daycare_day_absent('{"id":"s1"}'::jsonb, $1::date) as v`, [D]))[0].v
      out.scalar = (await h.pg(`select private.daycare_day_absent('"x"'::jsonb, $1::date) as v`, [D]))[0].v
      out.sqlNull = (await h.pg(`select private.daycare_day_absent(null, $1::date) as v`, [D]))[0].v
      out.dayNull = (await h.pg(`select private.daycare_day_absent($1::jsonb, null) as v`, [JSON.stringify({ dcrDay: [A] })]))[0].v
      out.call = code(await h.as({}, (q) => q(`select private.daycare_day_absent('{}'::jsonb, '${D}'::date)`)))
      return out
    },
    expect: {
      absent: true,
      none: false,
      otherDay: false,
      extra: false,
      timeFirst: false,
      badTimeFirst: true,
      noTimeFirst: true,
      time25: true,
      unknownFirst: true,
      string: false,
      object: false,
      number: false,
      nullValue: false,
      noKey: false,
      scalar: false,
      sqlNull: false,
      dayNull: false,
      call: '42501',
    },
  },
  {
    id: 'AU23',
    name: '0075: 休みの行を入れないのは到着と同じ方（予定2件・照合できない・入院・外泊・在籍でない・外部・同じ利用者No が2つ）。記録の番号が無い・2人で同じ時は、休みと決めない',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      const ids = ['s4', 's6', 's7', 's8', 's9', 's10', 's11', 's12a', 's12b']
      const off = [{ d: D, k: 'absent' }]
      // 1 の方は記録の番号が無い・2 と 3 の方は同じ番号（データの誤り）
      const broken = withDcr(scheduleFor(D), Object.fromEntries(ids.map((s) => [s, off]))).map((r) => {
        if (r.id === 's1') return { ...r, id: '', dcrDay: off }
        if (r.id === 's2') return { ...r, dcrDay: off }
        if (r.id === 's3') return { ...r, id: 's2' }
        return r
      })
      await putSchedule(h, broken)
      const t = await tick(h, '09:00')
      const bath = await baths(h)
      // 12:30 は利用者No で引くので、番号の無い記録（1 の方・入浴の予定あり）の休みも見分けて入れない
      const made = await bathTick(h)
      return { t, rows: (await att(h)).map((x) => [x[0], x[5]]), bath, made }
    },
    expect: {
      t: { day: D, arrived: 4, left: 0, snapshot: true, skipped: null },
      rows: [
        [1, false],
        [2, false],
        [3, false],
        [5, false],
      ],
      bath: [],
      made: 0,
    },
  },
  {
    id: 'AU24',
    name: '0075: 入浴の入力が封鎖の間は、休みの行だけ入れて入浴は書かない。入浴の書き込みで誤りが起きても、到着と休みは入る。自動の旗が切の間は休みも入れない',
    async run(h) {
      await prepare(h, D, { bath: 'false', auto: 'false' })
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }] }))
      const off = await tick(h, '09:00')
      const rowsOff = (await att(h)).length
      await flags(h, 'true', 'true')
      const t = await tick(h, '09:00')
      const rows = (await att(h)).map((x) => [x[0], x[5]])
      const bathBlocked = await baths(h)
      // 入浴の表の書き込みが誤りになる形（別の日）
      const D2 = '2030-03-13'
      await flagBath(h, 'true')
      await putSchedule(h, withDcr(scheduleFor(D2), { s1: [{ d: D2, k: 'absent' }] }), 8)
      await h.pg(`create function pg_temp.fail_bath() returns trigger language plpgsql as 'begin raise exception ''test_fail_bath''; end'`)
      await h.pg(`create trigger zz_fail_bath before insert on public.bath_records for each row execute function pg_temp.fail_bath()`)
      const t2 = await tick(h, '09:00', D2)
      return { off: off.skipped, rowsOff, t: t.arrived, rows, bathBlocked, t2: t2.arrived, rows2: (await att(h, D2)).map((x) => [x[0], x[5]]), bath2: await baths(h, D2) }
    },
    expect: {
      off: 'flag',
      rowsOff: 0,
      t: 3,
      rows: [
        [1, true],
        [2, false],
        [3, false],
        [5, false],
      ],
      bathBlocked: [],
      t2: 4,
      rows2: [
        [1, true],
        [2, false],
        [3, false],
        [5, false],
        [8, false],
      ],
      bath2: [],
    },
  },
  {
    id: 'AU25',
    name: '0075: 12:30 の入浴は、出欠が休みの方・承認済みの休みの方に入れない（自動の到着が切の施設でも・休業日の訪問の入浴でも）。取り消した休みは数えない。ほかの方は今までどおり',
    async run(h) {
      await prepare(h, D, { auto: 'false', bath: 'true' })
      const base = scheduleFor(D)
        .filter((r) => ['s1', 's2', 's4', 's5', 's8'].includes(r.id))
        .map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, bathing: true })) }))
      await putSchedule(h, withDcr(base, { s1: [{ d: D, k: 'absent' }], s4: [{ d: '2030-03-07', k: 'absent' }] }))
      // 2 は人が休みにした（入浴の行は通信の失敗などで無い）・5 は取り消した休み
      await h.pg(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, client_key) values (2, $1::date, true, 'condition', 'c-au25-2')`, [D])
      await h.pg(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, client_key, deleted_at) values (5, $1::date, true, 'condition', 'c-au25-5', now())`, [D])
      const made = await bathTick(h)
      const bath = await baths(h)
      // 休業日（別の日）: 訪問の入浴も、休みの方には入れない
      const D2 = '2030-03-13'
      await h.pg(`update public.app_settings set value = $1 where key = 'daycare_closed_dates'`, [D2])
      await putSchedule(h, withDcr(base, { s1: [{ d: D2, k: 'absent' }] }), 8)
      const made2 = await bathTick(h, D2)
      return { made, bath: bath.map((x) => x.slice(0, 2)), made2, bath2: (await baths(h, D2)).map((x) => x.slice(0, 2)) }
    },
    expect: {
      made: 3,
      bath: [
        [4, 'full'],
        [5, 'full'],
        [8, 'full'],
      ],
      made2: 4,
      bath2: [
        [2, 'visit'],
        [4, 'visit'],
        [5, 'visit'],
        [8, 'visit'],
      ],
    },
  },
  {
    id: 'AU26',
    name: '0075: 9:00 の前に職員が〔休み〕→〔元に戻す〕をした承認済みの休みの方（人が到着を取り消した方も）には、休みも到着も入れない＝職員が選ぶ。承認の無い方は今までどおり到着を入れる',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }], s2: [{ d: D, k: 'absent' }] }))
      const by = async (sql) => code(await h.as({}, (q) => q(sql, [D])))
      const put = [
        // 1 の方: 画面の〔休み〕（出欠と入浴の2行）→〔元に戻す〕（出欠は取り消し・入浴は人の記録の全身浴）
        await by(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (1, $1::date, true, 'later', 1, 'c-au26-1') returning id`),
        await by(`insert into public.bath_records (resident_id, bath_on, result, cancel_reason, recorded_by, client_key) values (1, $1::date, 'cancel', 'absent', 1, 'c-au26-b1') returning id`),
        await by(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 1 returning id`),
        await by(`update public.bath_records set result = 'full', cancel_reason = null where bath_on = $1::date and resident_id = 1 returning id`),
        // 2 の方: 到着を押して取り消した／5 の方（承認の休みは無い）: 休みを押して取り消した
        await by(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (2, $1::date, '08:50', 1, 'c-au26-2') returning id`),
        await by(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 2 returning id`),
        await by(`insert into public.daycare_attendance (resident_id, day, absent, absent_reason, recorded_by, client_key) values (5, $1::date, true, 'later', 1, 'c-au26-5') returning id`),
        await by(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 5 returning id`),
      ]
      const t = await tick(h, '09:00')
      await tick(h, '09:05')
      const made = await bathTick(h)
      return { put: put.filter((x) => x !== 'ok'), arrived: t.arrived, made, rows: (await att(h)).map((x) => [x[0], x[1], x[5]]), bath: await baths(h) }
    },
    expect: {
      put: [],
      arrived: 2,
      made: 0,
      rows: [
        [3, '09:00', false],
        [5, '09:00', false],
      ],
      bath: [[1, 'full', null, false, 1]],
    },
  },
  {
    id: 'AU27',
    name: '0075: 9:00 に休みを入れた後で「時間の変更」に替わっても、休みと入浴の中止は動かさない（職員が直す）。職員が来所に直しても、入浴は自動で「入浴した」に戻さない',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }] }))
      await tick(h, '09:00')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'time', s: '13:00', e: '15:30' }] }), 8)
      await tick(h, '09:35')
      const kept = (await att(h)).filter((x) => x[0] === 1)
      const fix = code(
        await h.as({}, (q) =>
          q(`update public.daycare_attendance set absent = false, absent_reason = null, arrived_at = '12:10', edited_by = 1 where day = $1::date and resident_id = 1 returning id`, [D]),
        ),
      )
      const made = await bathTick(h)
      return { kept, fix, made, row: (await att(h)).filter((x) => x[0] === 1), bath: await baths(h) }
    },
    expect: {
      kept: [[1, null, null, false, false, true, 'later']],
      fix: 'ok',
      made: 0,
      row: [[1, '12:10', null, false, false, false, null]],
      bath: [[1, 'cancel', 'absent', false, null]],
    },
  },
  {
    id: 'AU28',
    name: '0075: 同じ利用者No の記録が2つある時（データの誤り）、休みの印が入浴の予定の無い側だけにあっても 12:30 の入浴を入れない。外部利用者の記録の休みは、同じ利用者No の在籍の方に効かない',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      const two = (off, ext = false) =>
        withDcr(
          scheduleFor(D)
            .filter((r) => r.id === 's12a' || r.id === 's12b')
            .map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, bathing: r.id === 's12a' })), ...(ext && r.id === 's12b' ? { external: true } : {}) })),
          off ? { s12b: [{ d: D, k: 'absent' }, { d: '2030-03-13', k: 'absent' }] } : {},
        )
      await putSchedule(h, two(true))
      const off = await bathTick(h)
      await putSchedule(h, two(false), 8)
      const on = await bathTick(h)
      await putSchedule(h, two(true, true), 9)
      return { off, on, ext: await bathTick(h, '2030-03-13') }
    },
    expect: { off: 0, on: 1, ext: 1 },
  },
  // ── 0077: 承認済みの「追加」「時間の変更」の方（段1b・本人指示 2026-12-23） ──
  {
    id: 'AU29',
    name: '0077: 来る時刻の変わった方は、その時刻に入れる（始まりが同じ＝早く帰るだけの方は 9:00・帰宅は変更後の時刻）。旗が切なら今までどおり 9:00',
    async run(h) {
      const go = async (day, on) => {
        await flagTodo(h, on)
        await putSchedule(h, withDcr(scheduleFor(day), { s1: [{ d: day, k: 'time', s: '10:30', e: '15:00' }], s2: [{ d: day, k: 'time', s: '9:00', e: '11:00' }] }))
        const out = []
        for (const hm of ['09:00', '10:25', '10:30', '10:35', '11:00', '15:00']) out.push((await tick(h, hm, day)).arrived)
        return { out, rows: (await att(h, day)).filter((x) => x[0] <= 2).map((x) => x.slice(0, 5)) }
      }
      await prepare(h)
      return { on: await go(D, 'true'), off: await go('2030-03-13', 'false') }
    },
    expect: {
      on: { out: [3, 0, 1, 0, 0, 0], rows: [[1, '10:30', '15:00', true, true], [2, '09:00', '11:00', true, true]] },
      // 別の週は外泊（利用者 8）が終わっているので、到着は1人多い
      off: { out: [5, 0, 0, 0, 0, 0], rows: [[1, '09:00', null, true, false], [2, '09:00', null, true, false]] },
    },
  },
  {
    id: 'AU30',
    name: '0077: いつもより早い 8:00 の方はその時刻に写しを作って入れる。写しの後に承認した 13:00 の方も 13:00 に入れる。60分を過ぎてから承認した方は入れない',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      const early = { s1: [{ d: D, k: 'time', s: '8:00', e: '12:00' }] }
      const late = { ...early, s2: [{ d: D, k: 'time', s: '13:00', e: '16:00' }] }
      await putSchedule(h, withDcr(scheduleFor(D), early))
      const t0755 = (await tick(h, '07:55')).skipped
      const t0800 = await tick(h, '08:00')
      await putSchedule(h, withDcr(scheduleFor(D), late), 8)
      const t0900 = (await tick(h, '09:00')).arrived
      await putSchedule(h, [...withDcr(scheduleFor(D), late), ...plusRes(D, { d: D, k: 'extra', s: '10:30', e: '15:00' })], 9)
      const t1140 = (await tick(h, '11:40')).arrived
      const t1300 = (await tick(h, '13:00')).arrived
      return { t0755, t0800, t0900, t1140, t1300, rows: (await att(h)).map((x) => x.slice(0, 2)) }
    },
    expect: {
      t0755: 'early',
      t0800: { day: D, arrived: 1, left: 0, snapshot: true, skipped: null },
      t0900: 2,
      t1140: 0,
      t1300: 1,
      rows: [[1, '08:00'], [2, '13:00'], [3, '09:00'], [5, '09:00']],
    },
  },
  {
    id: 'AU31',
    name: '0077: 追加の方はその予定の時刻に入れる。12:30 の自動の入浴は入れない。入院中・外泊中・同じ利用者No が2つ・照合できない方と、人が先に入れた方は動かさない',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await flagTodo(h, 'true')
      const x = (s = '10:00') => ({ d: D, k: 'extra', s, e: '15:00', b: true })
      const other = (list) => list.map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, dayOfWeek: (Number(e.dayOfWeek) + 3) % 7 })) }))
      const base = scheduleFor(D)
      // 2 と 5 だけがこの曜日の予定。ほかの方は別の曜日の予定にして、この日の追加にする
      const keep = base.filter((r) => ['s2', 's5'].includes(r.id))
      const extra = other(base.filter((r) => ['s1', 's3', 's6', 's7', 's8', 's11', 's12a', 's12b'].includes(r.id)))
      await putSchedule(h, [...keep, ...withDcr(extra, Object.fromEntries(extra.map((r) => [r.id, [x()]]))), ...plusRes(D, x('10:15'))])
      await h.pg(`insert into public.daycare_attendance (resident_id, day, arrived_at, recorded_by, client_key) values (12, $1::date, '09:50', 1, 'c-au31')`, [D])
      const out = []
      for (const hm of ['09:00', '10:00', '10:15', '15:00']) out.push((await tick(h, hm)).arrived)
      const made = await bathTick(h)
      return { out, made, rows: (await att(h)).map((r) => r.slice(0, 5)) }
    },
    expect: {
      out: [2, 2, 0, 0],
      made: 0,
      rows: [
        [1, '10:00', '15:00', true, true],
        [2, '09:00', null, true, false], // 12:00 の帰りは、15:00 には60分を過ぎているので入れない
        [3, '10:00', '15:00', true, true],
        [5, '09:00', null, true, false],
        [12, '09:50', '15:00', false, true],
      ],
    },
  },
  {
    id: 'AU32',
    name: '0077: 曜日の予定が0件の日でも、追加の方の時刻に「予定なし」の写しを作って入れる（職員が先に開所した日も同じ）。追加が無ければ今までどおり何も作らない',
    async run(h) {
      const D2 = '2030-03-07'
      await prepare(h)
      await flagTodo(h, 'true')
      const none = [(await tick(h, '09:00', D2)).skipped]
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D2, k: 'extra', s: '10:00', e: '15:00' }] }), 8)
      none.push((await tick(h, '09:00', D2)).skipped)
      const before = (await h.pg(`select count(*)::int as n from public.daycare_days where day = $1::date`, [D2]))[0].n
      const t = await tick(h, '10:00', D2)
      const day = await h.pg(`select plan_source, plan_rows, day_changes -> 0 ->> 'sched_id' as s, opened_by from public.daycare_days where day = $1::date`, [D2])
      // 職員が先に開所した「予定なし」の日（次の週）
      const D3 = '2030-03-14'
      await putSchedule(h, withDcr(scheduleFor(D), { s2: [{ d: D3, k: 'extra', s: '10:00', e: '15:00' }] }), 9)
      await h.pg(`insert into public.daycare_days (day, plan_source, plan_rows, opened_by) values ($1::date, 'none', '[]'::jsonb, 1)`, [D3])
      const opened = await tick(h, '10:05', D3)
      return { none, before, t, day, rows: (await att(h, D2)).map((x) => x.slice(0, 2)), opened: [opened.arrived, opened.snapshot], rows3: (await att(h, D3)).map((x) => x.slice(0, 2)) }
    },
    expect: {
      none: ['noplan', 'noplan'],
      before: 0,
      t: { day: '2030-03-07', arrived: 1, left: 0, snapshot: true, skipped: null },
      day: [{ plan_source: 'none', plan_rows: [], s: 's1', opened_by: null }],
      rows: [[1, '10:00']],
      opened: [1, false],
      rows3: [[2, '10:00']],
    },
  },
  {
    id: 'AU33',
    name: '0077: その日の変更を写しに控える（変わった時だけ書く）。週間計画が読めなくなっても前の控えを消さない。旗が切なら控えない。同じ日に予定が2件の方は変更があっても自動にしない',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      const kept = async () => (await h.pg(`select day_changes as c, rev from public.daycare_days where day = $1::date`, [D]))[0]
      const kinds = (x) => (x ?? []).map((y) => [y.sched_id, y.kind])
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }], s4: [{ d: D, k: 'time', s: '10:00', e: '15:00' }] }))
      await tick(h, '09:00')
      const off = (await kept()).c
      await flagTodo(h, 'true')
      await tick(h, '09:05')
      const a = await kept()
      await tick(h, '09:10')
      const b = await kept()
      await tick(h, '10:00')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }] }), 8)
      await tick(h, '10:05')
      const c = await kept()
      await h.pg(`update public.kv_entries set data = '{"residents":"x"}'::jsonb where key = 'care_schedule_v2'`)
      await tick(h, '10:10')
      const d = await kept()
      return { off, a: kinds(a.c), same: a.rev === b.rev, c: kinds(c.c), d: kinds(d.c), four: (await att(h)).filter((x) => x[0] === 4).length }
    },
    expect: { off: null, a: [['s1', 'absent'], ['s4', 'time']], same: true, c: [['s1', 'absent']], d: [['s1', 'absent']], four: 0 },
  },
  {
    id: 'AU34',
    name: '0077: 9:00 の自動の休みを職員が外した後で「時間の変更」の時刻になれば、到着を入れる。当日の変更を読む所で誤りが起きても、ほかの方の到着と休みは 9:00 に入る',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }] }))
      await tick(h, '09:00')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'time', s: '10:30', e: '15:00' }] }), 8)
      const lift = code(await h.as({}, (q) => q(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 1 returning id`, [D])))
      const t = [(await tick(h, '09:45')).arrived, (await tick(h, '10:30')).arrived]
      const one = (await att(h)).filter((x) => x[0] === 1)
      // 別の週: 変更を読む関数が無い（誤りになる）形にして、いつもの予定で動くことを見る
      const D2 = '2030-03-13'
      await putSchedule(h, withDcr(scheduleFor(D2), { s1: [{ d: D2, k: 'absent' }], s2: [{ d: D2, k: 'time', s: '10:30', e: '15:00' }] }), 9)
      await h.pg(`drop function private.daycare_day_changes(date, uuid)`)
      await tick(h, '09:00', D2)
      return { lift, t, one: one.map((x) => x.slice(0, 5)), broken: (await att(h, D2)).slice(0, 2).map((x) => [x[0], x[1], x[5]]) }
    },
    expect: { lift: 'ok', t: [0, 1], one: [[1, '10:30', null, true, false]], broken: [[1, null, true], [2, '09:00', false]] },
  },
  {
    id: 'AU35',
    name: '0077: 9:00 の到着を職員が取り消した後、変わった後の 10:30 に到着が入る（1回だけ）。その 10:30 の到着をまた取り消した時・時刻の変わっていない方の到着を取り消した時は入れ直さない',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      await tick(h, '09:00')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'time', s: '10:30', e: '15:00' }] }), 8)
      const drop = (id) => h.as({}, (q) => q(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = $2 and deleted_at is null returning id`, [D, id]))
      const cancel = [code(await drop(1)), code(await drop(2))]
      const n = []
      for (const hm of ['09:45', '10:25', '10:30', '10:35']) n.push((await tick(h, hm)).arrived)
      const one = (await att(h)).filter((x) => x[0] <= 2).map((x) => x.slice(0, 5))
      await drop(1)
      n.push((await tick(h, '10:40')).arrived)
      const keys = (await h.pg(`select client_key as k from public.daycare_attendance where day = $1::date and resident_id = 1 order by id`, [D])).map((x) => x.k)
      return { cancel, n, one, left: (await att(h)).filter((x) => x[0] <= 2).length, keys }
    },
    expect: {
      cancel: ['ok', 'ok'],
      n: [0, 0, 1, 0, 0],
      one: [[1, '10:30', null, true, false]],
      left: 0,
      keys: ['auto:dcatt:2030-03-06:1', 'auto:dcatt:2030-03-06:1:1030'],
    },
  },
  {
    id: 'AU36',
    name: '0077: 名簿が空の週間計画は「読めない」として、その日の変更の控えを「変更なし」で上書きしない',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'absent' }] }))
      await tick(h, '09:00')
      const kept = async () => (await h.pg(`select day_changes as c, rev from public.daycare_days where day = $1::date`, [D]))[0]
      const a = await kept()
      await putSchedule(h, [], 8)
      const t = await tick(h, '09:05')
      const b = await kept()
      return { a: a.c.map((x) => [x.sched_id, x.kind]), b: b.c.map((x) => [x.sched_id, x.kind]), same: a.rev === b.rev, skipped: t.skipped }
    },
    expect: { a: [['s1', 'absent']], b: [['s1', 'absent']], same: true, skipped: null },
  },
  {
    id: 'AU37',
    name: '0077: 時間の変更で 12:30 より後に来る方には、12:30 の自動の入浴を入れない（12:30 ちょうどの方・人が到着を入れた方には入れる）。旗が切なら 0075 と同じ',
    async run(h) {
      const go = async (day, on, s, by) => {
        await flagTodo(h, on)
        await putSchedule(h, withDcr(scheduleFor(day), { s1: [{ d: day, k: 'time', s, e: '16:00' }] }))
        await h.pg(
          `insert into public.daycare_attendance (resident_id, day, arrived_at, arrived_auto, recorded_by, client_key) values (1, $1::date, '09:00', $2, $3, $4)`,
          [day, by === null, by, `c-au37-${day}`],
        )
        await bathTick(h, day)
        return (await baths(h, day)).filter((x) => x[0] === 1).length
      }
      await prepare(h, D, { bath: 'true' })
      return {
        late: await go(D, 'true', '13:30', null),
        exact: await go('2030-03-13', 'true', '12:30', null),
        human: await go('2030-03-20', 'true', '13:30', 1),
        off: await go('2030-03-27', 'false', '13:30', null),
      }
    },
    expect: { late: 0, exact: 1, human: 1, off: 1 },
  },
  {
    id: 'AU38',
    name: '0077: 職員が取り消した 9:30 の到着は、変更が元の時刻に戻った・取り下げられた・読めなくなった・旗を切った後も、9:00 で入れ直さない（反証4回目 中1）',
    async run(h) {
      const base = (day) => scheduleFor(day).map((r) => (r.id === 's1' ? { ...r, events: r.events.map((e) => ({ ...e, startTime: '10:00' })) } : r))
      const go = async (day, next) => {
        await flagTodo(h, 'true')
        await putSchedule(h, withDcr(base(day), { s1: [{ d: day, k: 'time', s: '9:30', e: '15:30' }] }))
        await tick(h, '09:00', day)
        const n = [(await tick(h, '09:30', day)).arrived]
        await h.as({}, (q) => q(`update public.daycare_attendance set deleted_at = now(), deleted_by = 1 where day = $1::date and resident_id = 1 returning id`, [day]))
        await next(day)
        for (const hm of ['09:45', '09:55']) n.push((await tick(h, hm, day)).arrived)
        return [n, (await att(h, day)).filter((x) => x[0] === 1).length]
      }
      await prepare(h, D, { leave: 'false' })
      return {
        back: await go(D, (day) => putSchedule(h, withDcr(base(day), { s1: [{ d: day, k: 'time', s: '10:00', e: '15:30' }] }), 8)),
        gone: await go('2030-03-13', (day) => putSchedule(h, base(day), 8)),
        unread: await go('2030-03-20', () => putSchedule(h, [], 8)),
        off: await go('2030-03-27', () => flagTodo(h, 'false')),
      }
    },
    expect: { back: [[1, 0, 0], 0], gone: [[1, 0, 0], 0], unread: [[1, 0, 0], 0], off: [[1, 0, 0], 0] },
  },
  {
    id: 'AU39',
    name: '0077: その曜日の予定の時刻が読めない・逆の方の「追加」は、その時刻に入る（デイ利用表と同じ数え方。9:00 に「来た」を入れない・反証4回目 中2）。時間の変更は、予定の時刻が読めなくなっても当てる',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      const times = { s1: ['あとで', '15:30'], s2: ['15:30', '9:30'] }
      const list = scheduleFor(D).map((r) => (times[r.id] ? { ...r, events: r.events.map((e) => ({ ...e, startTime: times[r.id][0], endTime: times[r.id][1] })) } : r))
      const x = [{ d: D, k: 'extra', s: '10:30', e: '15:00' }]
      // 5 の方は、時間の変更の後で予定の時刻が読めなくなった（変更は当てたまま）
      const list5 = list.map((r) => (r.id === 's5' ? { ...r, events: r.events.map((e) => ({ ...e, endTime: '' })) } : r))
      await putSchedule(h, withDcr(list5, { s1: x, s2: x, s3: x, s5: [{ d: D, k: 'time', s: '10:30', e: '15:00' }] }))
      const n = []
      for (const hm of ['09:00', '10:30']) n.push((await tick(h, hm)).arrived)
      return { n, rows: (await att(h)).map((r) => r.slice(0, 2)) }
    },
    // 3 の方は読める予定があるので「追加」は当てない（9:00）
    expect: { n: [1, 3], rows: [[1, '10:30'], [2, '10:30'], [3, '09:00'], [5, '10:30']] },
  },
  {
    id: 'AU40',
    name: '0077: 予定の写しの後で、時間の変更のある方の照合が崩れた（同じ利用者No の記録が増えた・氏名を直した・入院の印）時は、9:00 にも変更の時刻にも入れない。ほかの方は入る（反証4回目 中3）',
    async run(h) {
      await prepare(h, D, { leave: 'false', bath: 'true' })
      await flagTodo(h, 'true')
      const late = (day) => ({ d: day, k: 'time', s: '13:00', e: '16:00' })
      const go = async (day, twist) => {
        const list = withDcr(scheduleFor(day), { s1: [late(day)] })
        await putSchedule(h, list)
        await openDay(h, day)
        await putSchedule(h, twist(list), 8)
        const n = []
        for (const hm of ['09:00', '13:00']) n.push((await tick(h, hm, day)).arrived)
        const made = await bathTick(h, day)
        return [n, made, (await att(h, day)).filter((x) => x[0] === 1).length]
      }
      const one = (list, o) => list.map((r) => (r.id === 's1' ? { ...r, ...o } : r))
      return {
        twice: await go(D, (l) => [...l, { ...l.find((r) => r.id === 's1'), id: 's1b', events: [], dcrDay: [] }]),
        name: await go('2030-03-13', (l) => one(l, { name: '見本 違う名' })),
        hosp: await go('2030-03-20', (l) => one(l, { hospitalized: true })),
      }
    },
    // 12:30 の入浴は、入浴の予定のある 1 の方だけが相手（来るのが 12:30 より後なので入らない）
    expect: { twice: [[3, 0], 0, 0], name: [[4, 0], 0, 0], hosp: [[4, 0], 0, 0] },
  },
  {
    id: 'AU41',
    name: '0077: デイの休業日の「訪問介護で入浴」は、12:30 より後への時間の変更がある方にも入れる（0075 と同じ・反証4回目 軽1）',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await flagTodo(h, 'true')
      await h.pg(`update public.app_settings set value = $1 where key = 'daycare_closed_dates'`, [D])
      await putSchedule(h, withDcr(scheduleFor(D), { s1: [{ d: D, k: 'time', s: '13:30', e: '16:00' }] }))
      const made = await bathTick(h)
      return { made, rows: (await baths(h)).map((x) => x.slice(0, 2)) }
    },
    expect: { made: 1, rows: [[1, 'visit']] },
  },
  {
    id: 'AU42',
    name: '0077: 12:30 より後への「追加」が当たる方（その曜日の予定の時刻が読めず、入浴の印がある）にも、来る前の 12:30 に入浴を入れない。時刻の読める予定がある方の「追加」は当てないので入る（見直し5回目 中2）',
    async run(h) {
      await prepare(h, D, { leave: 'false', bath: 'true' })
      await flagTodo(h, 'true')
      const x = [{ d: D, k: 'extra', s: '13:00', e: '15:30' }]
      const list = scheduleFor(D).map((r) =>
        r.id === 's1' || r.id === 's2' ? { ...r, events: r.events.map((e) => ({ ...e, bathing: true, ...(r.id === 's1' ? { startTime: 'あとで' } : {}) })) } : r,
      )
      await putSchedule(h, withDcr(list, { s1: x, s2: x }))
      await tick(h, '09:00')
      const made = await bathTick(h)
      const n = (await tick(h, '13:00')).arrived
      return { made, n, rows: (await att(h)).filter((r) => r[0] < 3).map((r) => r.slice(0, 2)), bath: (await baths(h)).map((r) => r.slice(0, 2)) }
    },
    expect: { made: 1, n: 1, rows: [[1, '13:00'], [2, '09:00']], bath: [[2, 'full']] },
  },
  {
    id: 'AU43',
    name: '0077: 週間計画の記録の番号が重なった別の方（時間の変更あり・入院の印）がいても、変更の無い方の 9:00 の到着は入る（見直し5回目 中3）',
    async run(h) {
      await prepare(h, D, { leave: 'false' })
      await flagTodo(h, 'true')
      const list = withDcr(scheduleFor(D), { s3: [{ d: D, k: 'time', s: '13:00', e: '16:00' }] })
      await putSchedule(h, list.map((r) => (r.id === 's3' ? { ...r, id: 's1', hospitalized: true } : r)))
      await tick(h, '09:00')
      return { rows: (await att(h)).filter((r) => r[0] === 1 || r[0] === 3).map((r) => r.slice(0, 2)) }
    },
    expect: { rows: [[1, '09:00']] },
  },
  {
    id: 'AU44',
    name: '0077: 12:30 の自動の入浴は、決まりの表（tests/daycare-bath-table.mjs）のとおりに入る（変更の種類 × 12:30 の時の出欠 × 休業日か の全部の組み合わせ。画面の試験も同じ表を読む）',
    async run(h) {
      await prepare(h, D, { bath: 'true' })
      await flagTodo(h, 'true')
      const wrong = []
      let n = 0
      for (const closed of [false, true]) {
        await h.pg(
          `insert into public.app_settings (key, value) values ('daycare_closed_dates', $1)
           on conflict (tenant_id, key) do update set value = excluded.value`,
          [closed ? D : '2030-01-01'],
        )
        for (const [ck, c] of Object.entries(BATH_CHANGES)) {
          const list = scheduleFor(D).map((r) => (r.id === 's1' && c?.plan === 'unread' ? { ...r, events: r.events.map((e) => ({ ...e, startTime: 'あとで' })) } : r))
          await putSchedule(h, c === null ? list : withDcr(list, { s1: [{ d: D, k: c.k, ...(c.k === 'absent' ? {} : { s: c.s, e: c.e }) }] }))
          for (const arrival of BATH_ARRIVALS) {
            await rawUpdate(h, `delete from public.bath_records where bath_on = $1::date`, [D])
            await rawUpdate(h, `delete from public.daycare_attendance where day = $1::date`, [D])
            if (arrival !== 'none') {
              await h.pg(
                `insert into public.daycare_attendance (resident_id, day, arrived_at, arrived_auto, absent, absent_reason, recorded_by, client_key)
                 values (1, $1::date, $2::time, $3, $4, $5, $6, 'c-au44')`,
                [D, arrival === 'rest' ? null : '09:00', arrival === 'auto', arrival === 'rest', arrival === 'rest' ? 'later' : null, arrival === 'person' ? 1 : null],
              )
            }
            await bathTick(h)
            const got = (await baths(h)).filter((x) => x[0] === 1).map((x) => x[1])
            const want = serverGivesBath(ck, arrival, closed) ? [closed ? 'visit' : 'full'] : []
            n += 1
            if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push([ck, arrival, closed, got, want])
          }
        }
      }
      return { n, wrong }
    },
    expect: { n: 56, wrong: [] },
  },
  {
    id: 'AU12',
    name: '予定の写し（private.daycare_auto_plan）は daycare_plan と同じ行を返す（予定あり・予定なしの日・読めない時）',
    async run(h) {
      await prepare(h)
      const pub = async (day) => h.as({}, (q) => q(`select * from public.daycare_plan($1::date)`, [day]))
      const pri = async (day) => h.pg(`select * from private.daycare_auto_plan($1::date, $2::uuid)`, [day, TENANT])
      const same = async (day) => JSON.stringify(await pub(day)) === JSON.stringify(await pri(day))
      const kv = await same(D)
      const kvRows = (await pri(D)).length
      const none = await same('2030-03-07')
      await h.pg(`delete from public.kv_entries where key = 'care_schedule_v2'`)
      const unread = await same(D)
      const unreadRows = (await pri(D)).length
      return { kv, kvRows, none, unread, unreadRows }
    },
    expect: { kv: true, kvRows: 14, none: true, unread: true, unreadRows: 0 },
  },
  {
    id: 'AU13',
    name: '予定の時刻の読み方（画面の planHm と同じ）',
    async run(h) {
      const out = {}
      for (const v of ['9:30', '09:30', ' 9:30〜', '23:59', '24:00', '9:60', 'x', '', null]) {
        out[String(v)] = (await h.pg(`select to_char(private.daycare_auto_hm($1), 'HH24:MI') as t`, [v]))[0].t
      }
      return out
    },
    expect: { '9:30': '09:30', '09:30': '09:30', ' 9:30〜': '09:30', '23:59': '23:59', '24:00': null, '9:60': null, x: null, '': null, null: null },
  },
]

/** 期待と観測の食い違い（daycare-contract の checkDaycareCase と同じ規則） */
export function checkAutoCase(c, observed) {
  const out = []
  for (const [k, v] of Object.entries(c.expect)) {
    const o = observed?.[k]
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && o !== null && typeof o === 'object' && !Array.isArray(o)) {
      for (const [k2, v2] of Object.entries(v)) {
        if (JSON.stringify(o[k2] ?? null) !== JSON.stringify(v2 ?? null)) out.push(`${k}.${k2}: ${JSON.stringify(o[k2])} != ${JSON.stringify(v2)}`)
      }
      for (const k2 of Object.keys(o)) if (!(k2 in v)) out.push(`${k}.${k2}: 期待に無い ${JSON.stringify(o[k2])}`)
      continue
    }
    if (JSON.stringify(o ?? null) !== JSON.stringify(v ?? null)) out.push(`${k}: ${JSON.stringify(o)} != ${JSON.stringify(v)}`)
  }
  return out
}
