// 0068 の言い換え表の保存の口（public.voice_terms_save）を、素の Postgres で確かめる実行器（2026-11-28）。
// npm test には含めない（DB が要る）。使い捨てのクラスタでだけ動かす（本番に向けない）。
//
//   CARELOG_PG_URL=postgres://postgres@127.0.0.1:<port>/<db> node tests/voice-terms-pg.mjs
//
// 前提: tests/pg-run-all.mjs が用意する DB（スタブ＋移行 0001〜最新）。private.my_role() は test.role、
//   private.my_tenant() は test.tenant（既定は見本の施設 …aa）を返す真似。
// 1件ずつトランザクションを張り、最後に必ず rollback する（表に何も残さない）。個人情報は置かない。

import pg from 'pg'

const url = process.env.CARELOG_PG_URL
if (!url || !/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error('CARELOG_PG_URL に使い捨てのローカル DB（127.0.0.1）を指定してください。')
  process.exit(2)
}

const client = new pg.Client({ connectionString: url })
await client.connect()
const UID = '00000000-0000-0000-0000-000000000001'
const A = '00000000-0000-0000-0000-0000000000aa'
const B = '00000000-0000-0000-0000-0000000000bb'

/** opts.role・appRole・tenant で fn を流す。例外は SQLSTATE で返す */
async function as(opts, fn) {
  const role = opts.role ?? 'authenticated'
  await client.query('savepoint as_user')
  await client.query(`set local role ${role}`)
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: UID, role })])
  await client.query(`select set_config('test.member', 'true', true)`)
  await client.query(`select set_config('test.role', $1, true)`, [opts.appRole ?? ''])
  await client.query(`select set_config('test.tenant', $1, true)`, [opts.tenant ?? ''])
  const q = async (text, params) => (await client.query(text, params)).rows
  const clear = async () => {
    await client.query('reset role')
    await client.query(`select set_config('test.role', '', true), set_config('request.jwt.claims', '', true), set_config('test.tenant', '', true)`)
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

const save = (q, v, prev) => q(`select public.voice_terms_save($1, $2) as r`, [v, prev]).then((rows) => rows[0].r)
const row = async (tenant) =>
  (await client.query(`select value, updated_at from public.app_settings where tenant_id = $1 and key = 'voice_terms'`, [tenant])).rows[0] ?? null

const CASES = [
  {
    name: '事務所: 行が無い時は足し、読んだ時の時刻を渡せば直せる',
    async run() {
      const r1 = await as({ appRole: 'office' }, (q) => save(q, 'a=b', null))
      if (r1?.result !== 'ok' || r1.value !== 'a=b') return `足せない: ${JSON.stringify(r1)}`
      const r2 = await as({ appRole: 'office' }, (q) => save(q, 'a=c', r1.updated_at))
      if (r2?.result !== 'ok' || (await row(A))?.value !== 'a=c') return `直せない: ${JSON.stringify(r2)}`
      return null
    },
  },
  {
    name: '管理者も保存できる',
    async run() {
      const r = await as({ appRole: 'admin' }, (q) => save(q, 'x=y', null))
      return r?.result === 'ok' ? null : JSON.stringify(r)
    },
  },
  {
    name: '古い時刻（ほかの端末が先に保存）なら何も書かずに conflict',
    async run() {
      const r1 = await as({ appRole: 'office' }, (q) => save(q, 'a=b', null))
      await as({ appRole: 'office' }, (q) => save(q, 'a=c', r1.updated_at))
      const r3 = await as({ appRole: 'office' }, (q) => save(q, 'a=OLD', r1.updated_at))
      if (r3?.result !== 'conflict') return `断らない: ${JSON.stringify(r3)}`
      return (await row(A))?.value === 'a=c' ? null : '上書きされた'
    },
  },
  {
    name: '行がある時に「無い」として足そうとしたら conflict（上書きしない）',
    async run() {
      await as({ appRole: 'office' }, (q) => save(q, 'a=b', null))
      const r = await as({ appRole: 'office' }, (q) => save(q, 'z=z2', null))
      if (r?.result !== 'conflict') return JSON.stringify(r)
      return (await row(A))?.value === 'a=b' ? null : '上書きされた'
    },
  },
  {
    name: '現場・役割なしは 42501',
    async run() {
      const f = await as({ appRole: 'field' }, (q) => save(q, 'a=b', null))
      const n = await as({ appRole: '' }, (q) => save(q, 'a=b', null))
      if (f?.error !== '42501' || n?.error !== '42501') return `現場=${JSON.stringify(f)} なし=${JSON.stringify(n)}`
      return (await row(A)) === null ? null : '書けてしまった'
    },
  },
  {
    name: 'anon は呼べない（42501）',
    async run() {
      const r = await as({ role: 'anon', appRole: 'office' }, (q) => save(q, 'a=b', null))
      return r?.error === '42501' ? null : JSON.stringify(r)
    },
  },
  {
    name: '長すぎる値は 22023',
    async run() {
      const r = await as({ appRole: 'office' }, (q) => save(q, 'a'.repeat(30001), null))
      return r?.error === '22023' ? null : JSON.stringify(r)
    },
  },
  {
    name: 'ほかの施設の行には触らない（自分の施設の行だけ）',
    async run() {
      await client.query(`insert into public.tenants (id, name) values ($1, '見本の施設B') on conflict (id) do nothing`, [B])
      await client.query(`insert into public.app_settings (tenant_id, key, value) values ($1, 'voice_terms', 'b=B')`, [B])
      const rb = await row(B)
      const r = await as({ appRole: 'office' }, (q) => save(q, 'a=A', rb.updated_at))
      if (r?.result !== 'conflict') return `よその時刻で書けた: ${JSON.stringify(r)}`
      return (await row(B))?.value === 'b=B' ? null : 'よその施設の行が変わった'
    },
  },
  {
    name: 'app_settings そのものは今までどおりアプリから書けない（F40）',
    async run() {
      const r = await as({ appRole: 'office' }, (q) => q(`insert into public.app_settings (key, value) values ('voice_input_enabled', 'false')`))
      return r?.error === '42501' ? null : JSON.stringify(r)
    },
  },
]

let failed = 0
for (const c of CASES) {
  await client.query('begin')
  let mism
  try {
    mism = await c.run()
  } catch (e) {
    mism = `例外 ${e?.code ?? ''} ${e?.message ?? e}`
  } finally {
    await client.query('rollback')
  }
  if (mism) {
    failed += 1
    console.log(`NG ${c.name}\n   ${mism}`)
  } else console.log(`ok ${c.name}`)
}
await client.end()
console.log(`\n${CASES.length - failed}/${CASES.length} 件が 0068（言い換え表の保存の口）の契約と一致`)
process.exit(failed === 0 ? 0 : 1)
