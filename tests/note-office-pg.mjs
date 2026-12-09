// 0072（「事務連絡」の印 office_notice・2026-12-09 本人指示）を素の Postgres で確かめる実行器。
// npm test には含めない（DB が要る）。使い捨てのクラスタでだけ動かす（本番に向けない）。
//
//   CARELOG_PG_URL=postgres://postgres@127.0.0.1:<port>/<db> node tests/note-office-pg.mjs
//
// 前提は note-lock-pg.mjs と同じ（tests/pg-run-all.mjs が 0001〜最新を当てた DB を用意する）。
// 1件ずつトランザクションを張り、最後に必ず rollback する（表に何も残さない）。
// 個人情報は置かない（利用者・職員は合成の名前と数値IDのみ。本文は記号だけ）。

import pg from 'pg'

const url = process.env.CARELOG_PG_URL
if (!url || !/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error('CARELOG_PG_URL に使い捨てのローカル DB（127.0.0.1）を指定してください。')
  process.exit(2)
}

const client = new pg.Client({ connectionString: url })
await client.connect()

const UID = '00000000-0000-0000-0000-000000000001'
const SEED = [
  `insert into staff (id, name) overriding system value values (1, '職員01') on conflict (id) do nothing`,
  `insert into residents (id, source_id, name, active) overriding system value values (1, 'CR1', '利用者01', true) on conflict (id) do nothing`,
  `insert into notes (id, note_on, shift, after16, resident_id, body, reporter_id) overriding system value
     values (901, '2026-11-01', 'day', false, 1, '本文A', 1)`,
]

/** private.note_lock_now() をこのトランザクションの中だけ iso にする */
async function setNow(iso) {
  await client.query(
    `create or replace function private.note_lock_now() returns timestamptz language sql stable
     set search_path = public, pg_temp as $fn$ select '${iso}'::timestamptz $fn$`,
  )
}

/** authenticated・役割 appRole で fn を流す。例外は SQLSTATE で返す */
async function as(appRole, fn) {
  await client.query('savepoint as_user')
  await client.query('set local role authenticated')
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: UID, role: 'authenticated' })])
  await client.query(`select set_config('test.member', 'true', true)`)
  await client.query(`select set_config('test.role', $1, true)`, [appRole ?? ''])
  const q = async (text, params) => (await client.query(text, params)).rows
  const clear = async () => {
    await client.query('reset role')
    await client.query(`select set_config('test.role', '', true), set_config('request.jwt.claims', '', true)`)
  }
  try {
    const r = await fn(q)
    await clear()
    await client.query('release savepoint as_user')
    return r
  } catch (e) {
    await client.query('rollback to savepoint as_user')
    await clear()
    if (typeof e?.code !== 'string') throw e
    return { error: e.code }
  }
}

const edit = (q, edits) => q(`select public.apply_note_edits(901, $1::jsonb, 1) as r`, [JSON.stringify(edits)]).then((x) => x[0].r)
const row = async () => (await client.query(`select office_notice, decision, body from notes where id = 901`)).rows[0]

const CASES = [
  {
    name: '事務所: 事務連絡の印を付けて外せる（既定は false・返す行にも載る）',
    async run() {
      const before = await row()
      const r1 = await as('office', (q) => edit(q, { office_notice: { value: true, base: false } }))
      const mid = await row()
      const r2 = await as('office', (q) => edit(q, { office_notice: { value: false, base: true } }))
      const after = await row()
      return before.office_notice === false && r1.status === 'applied' && r1.row.office_notice === true && mid.office_notice
        && r2.status === 'applied' && after.office_notice === false
    },
  },
  {
    name: '印に true/false 以外（null・文字）を送ると 22023 で断る',
    async run() {
      const a = await as('office', (q) => edit(q, { office_notice: { value: null, base: false } }))
      const b = await as('office', (q) => edit(q, { office_notice: { value: 'true', base: false } }))
      return a.error === '22023' && b.error === '22023' && (await row()).office_notice === false
    },
  },
  {
    name: '基準が違う印の変更は競合として止める（黙って上書きしない）',
    async run() {
      await client.query(`update notes set office_notice = true where id = 901`)
      const r = await as('office', (q) => edit(q, { office_notice: { value: false, base: false } }))
      return r.status === 'conflict' && (await row()).office_notice === true
    },
  },
  {
    name: '指示・決定事項の印と一緒に付けても、両方そのまま残る',
    async run() {
      const r = await as('office', (q) => edit(q, { decision: { value: true, base: false }, office_notice: { value: true, base: false } }))
      const w = await row()
      return r.status === 'applied' && w.decision && w.office_notice
    },
  },
  {
    name: '現場・ロック後: 事務連絡の印だけの変更は止めない',
    async run() {
      await setNow('2026-11-05T10:00:00+09:00')
      const r = await as('field', (q) => edit(q, { office_notice: { value: true, base: false } }))
      return r.status === 'applied' && (await row()).office_notice === true
    },
  },
  {
    name: '現場・ロック後: 本文と一緒の変更は今までどおりロックで止まる（印も書かない）',
    async run() {
      await setNow('2026-11-05T10:00:00+09:00')
      const r = await as('field', (q) => edit(q, { body: { value: '本文B', base: '本文A' }, office_notice: { value: true, base: false } }))
      const w = await row()
      return r.error === 'P0001' && w.body === '本文A' && w.office_notice === false
    },
  },
  {
    name: '取り消しの「見た行」に事務連絡の印を入れて比べられる（違えば取り消さない）',
    async run() {
      await client.query(`update notes set office_notice = true where id = 901`)
      const r = await as('office', (q) =>
        edit(q, { deleted_at: { value: '2026-11-01T00:00:00Z', base: '本文A', seen: { body: '本文A', office_notice: false } } }),
      )
      const gone = (await client.query(`select deleted_at from notes where id = 901`)).rows[0].deleted_at
      return r.status === 'conflict' && gone === null
    },
  },
  {
    name: '窓の読み取り（印あり・取り消していない）が部分索引の条件で引ける',
    async run() {
      await client.query(`update notes set office_notice = true where id = 901`)
      const n = (await client.query(`select count(*)::int n from notes where office_notice and deleted_at is null`)).rows[0].n
      const idx = (await client.query(`select indexdef from pg_indexes where indexname = 'notes_office_notice_idx'`)).rows[0]?.indexdef ?? ''
      return n === 1 && /WHERE \(office_notice AND \(deleted_at IS NULL\)\)/.test(idx)
    },
  },
]

let failed = 0
for (const c of CASES) {
  await client.query('begin')
  let ok = false
  let thrown = ''
  try {
    for (const s of SEED) await client.query(s)
    ok = await c.run()
  } catch (e) {
    thrown = `${e?.code ?? ''} ${e?.message ?? e}`
  } finally {
    await client.query('rollback')
  }
  if (ok === true) console.log(`ok ${c.name}`)
  else {
    failed += 1
    console.log(`NG ${c.name}${thrown ? `\n   thrown: ${thrown}` : ''}`)
  }
}
await client.end()
console.log(failed === 0 ? `すべて一致（${CASES.length} 件）` : `NG ${failed} 件`)
process.exit(failed === 0 ? 0 : 1)
