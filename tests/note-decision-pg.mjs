// 0071（自由に選んだ行の色 color_hex・「指示・決定事項」の印 decision と保護 decision_keep）を素の Postgres で確かめる実行器。
// npm test には含めない（DB が要る）。使い捨てのクラスタでだけ動かす（本番に向けない）。
//
//   CARELOG_PG_URL=postgres://postgres@127.0.0.1:<port>/<db> node tests/note-decision-pg.mjs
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
const row = async () => (await client.query(`select color, color_hex, decision, decision_keep, body from notes where id = 901`)).rows[0]

const CASES = [
  {
    name: '事務所: 自由な色を書くと #rrggbb の小文字で残り、返す行にも載る',
    async run() {
      const r = await as('office', (q) => edit(q, { color_hex: { value: '#A1B2C3', base: null }, color: { value: null, base: null } }))
      const w = await row()
      return r.status === 'applied' && w.color_hex === '#a1b2c3' && w.color === null && r.row.color_hex === '#a1b2c3'
    },
  },
  {
    name: '事務所: 形の違う色（#abc・red）は check で止まり、何も書かない',
    async run() {
      const a = await as('office', (q) => edit(q, { color_hex: { value: '#abc', base: null } }))
      const b = await as('office', (q) => edit(q, { color_hex: { value: 'red', base: null } }))
      return a.error === '23514' && b.error === '23514' && (await row()).color_hex === null
    },
  },
  {
    name: '事務所: 指示・決定事項の印と保護を付けて外せる（既定は false）',
    async run() {
      const before = await row()
      const r1 = await as('office', (q) => edit(q, { decision: { value: true, base: false }, decision_keep: { value: true, base: false } }))
      const mid = await row()
      const r2 = await as('office', (q) => edit(q, { decision_keep: { value: false, base: true } }))
      const after = await row()
      return before.decision === false && before.decision_keep === false && r1.status === 'applied' && mid.decision && mid.decision_keep
        && r2.status === 'applied' && after.decision && !after.decision_keep && r1.row.decision === true
    },
  },
  {
    name: '印に true/false 以外（null・文字）を送ると 22023 で断る',
    async run() {
      const a = await as('office', (q) => edit(q, { decision: { value: null, base: false } }))
      const b = await as('office', (q) => edit(q, { decision_keep: { value: 'true', base: false } }))
      return a.error === '22023' && b.error === '22023'
    },
  },
  {
    name: '基準が違う保護の変更は競合として止める（黙って上書きしない）',
    async run() {
      await client.query(`update notes set decision_keep = true where id = 901`)
      const r = await as('office', (q) => edit(q, { decision_keep: { value: false, base: false } }))
      return r.status === 'conflict' && (await row()).decision_keep === true
    },
  },
  {
    name: '5色と自由な色を両方送り、5色だけが競合したら自由な色も書かない（色の組）',
    async run() {
      await client.query(`update notes set color = 'green' where id = 901`)
      const r = await as('office', (q) => edit(q, { color: { value: null, base: 'blue' }, color_hex: { value: '#123456', base: null } }))
      const w = await row()
      return r.status === 'conflict' && w.color === 'green' && w.color_hex === null
    },
  },
  {
    name: '5色と自由な色を両方送り、自由な色だけが競合したら5色も書かない（色の組）',
    async run() {
      await client.query(`update notes set color_hex = '#abcdef' where id = 901`)
      const r = await as('office', (q) => edit(q, { color: { value: 'yellow', base: null }, color_hex: { value: null, base: null } }))
      const w = await row()
      return r.status === 'conflict' && w.color === null && w.color_hex === '#abcdef'
    },
  },
  {
    name: '現場・ロック後: 印と保護だけの変更は止めない',
    async run() {
      await setNow('2026-11-05T10:00:00+09:00')
      const r = await as('field', (q) => edit(q, { decision: { value: true, base: false }, decision_keep: { value: true, base: false } }))
      const w = await row()
      return r.status === 'applied' && w.decision && w.decision_keep
    },
  },
  {
    name: '現場・ロック後: 自由な色・本文の変更は今までどおりロックで止まる',
    async run() {
      await setNow('2026-11-05T10:00:00+09:00')
      const a = await as('field', (q) => edit(q, { color_hex: { value: '#112233', base: null } }))
      const b = await as('field', (q) => edit(q, { body: { value: '本文B', base: '本文A' }, decision: { value: true, base: false } }))
      const w = await row()
      return a.error === 'P0001' && b.error === 'P0001' && w.color_hex === null && w.body === '本文A' && w.decision === false
    },
  },
  {
    name: '窓の読み取り（印あり・直近 または 保護あり）が部分索引の条件で引ける',
    async run() {
      await client.query(`update notes set decision = true where id = 901`)
      const n = (
        await client.query(
          `select count(*)::int n from notes where decision and deleted_at is null and (note_on >= '2026-10-26' or decision_keep)`,
        )
      ).rows[0].n
      const idx = (await client.query(`select indexdef from pg_indexes where indexname = 'notes_decision_idx'`)).rows[0]?.indexdef ?? ''
      return n === 1 && /WHERE \(decision AND \(deleted_at IS NULL\)\)/.test(idx)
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
