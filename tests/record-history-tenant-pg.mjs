// 0069 の変更の記録のトリガ（public.record_history_capture）を、素の Postgres で確かめる実行器（2026-12-07）。
// 施設の印（tenant_id）を空から入れただけの更新は記録せず、中身の変わった更新・施設の印が別の施設へ変わった更新は今までどおり記録すること。
// npm test には含めない（DB が要る）。使い捨てのクラスタでだけ動かす（本番に向けない）。
//
//   CARELOG_PG_URL=postgres://postgres@127.0.0.1:<port>/<db> node tests/record-history-tenant-pg.mjs
//
// 前提: tests/pg-run-all.mjs が用意する DB（スタブ＋移行 0001〜最新）。
// 試しの表を1つ作ってトリガを付け、1件ずつトランザクションを張って最後に必ず rollback する（表に何も残さない）。個人情報は置かない。

import pg from 'pg'

const url = process.env.CARELOG_PG_URL
if (!url || !/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error('CARELOG_PG_URL に使い捨てのローカル DB（127.0.0.1）を指定してください。')
  process.exit(2)
}

const client = new pg.Client({ connectionString: url })
await client.connect()
const A = '00000000-0000-0000-0000-0000000000aa'
const B = '00000000-0000-0000-0000-0000000000bb'

async function setup(tenant) {
  await client.query(`insert into public.tenants (id, name) values ($1, '見本の施設A'), ($2, '見本の施設B') on conflict (id) do nothing`, [A, B])
  await client.query(`select set_config('test.tenant', $1, true)`, [A])
  await client.query(
    `create table public.rh0069_t (id bigint primary key, resident_id bigint, d date, tenant_id uuid, rev int,
                                   updated_at timestamptz, edited_by bigint, body text, deleted_at timestamptz)`,
  )
  await client.query(`create trigger rh0069 after update on public.rh0069_t for each row execute function public.record_history_capture('d')`)
  await client.query(
    `insert into public.rh0069_t values (1, 1, '2026-11-01', $1, 1, '2026-11-01T00:00:00Z', null, '見本の記録', null)`,
    [tenant],
  )
}
const count = async () =>
  Number((await client.query(`select count(*)::int n from public.record_history where table_name = 'rh0069_t'`)).rows[0].n)

const CASES = [
  {
    name: '施設の印を空から入れただけ（版・更新時刻も動く）は記録しない',
    tenant: null,
    sql: `update public.rh0069_t set tenant_id = '${A}', rev = rev + 1, updated_at = now() where id = 1`,
    want: 0,
  },
  {
    name: '施設の印を空から入れると同時に中身も変わった更新は記録する',
    tenant: null,
    sql: `update public.rh0069_t set tenant_id = '${A}', body = '直した記録', rev = rev + 1 where id = 1`,
    want: 1,
  },
  {
    name: '施設の印が別の施設へ変わる更新は記録する',
    tenant: A,
    sql: `update public.rh0069_t set tenant_id = '${B}', rev = rev + 1 where id = 1`,
    want: 1,
  },
  {
    name: '中身が変わった更新は今までどおり記録する',
    tenant: A,
    sql: `update public.rh0069_t set body = '直した記録', rev = rev + 1, edited_by = 1 where id = 1`,
    want: 1,
  },
  {
    name: '版・更新時刻・触った人だけの更新は今までどおり記録しない',
    tenant: A,
    sql: `update public.rh0069_t set rev = rev + 1, updated_at = now(), edited_by = 2 where id = 1`,
    want: 0,
  },
  {
    name: '施設の印を空のまま版だけ動かす更新も記録しない',
    tenant: null,
    sql: `update public.rh0069_t set rev = rev + 1 where id = 1`,
    want: 0,
  },
]

let failed = 0
for (const c of CASES) {
  await client.query('begin')
  let mism = null
  try {
    await setup(c.tenant)
    const n0 = await count()
    await client.query(c.sql)
    const n1 = await count()
    if (n1 - n0 !== c.want) mism = `記録の数の増え ${n1 - n0}（期待 ${c.want}）`
  } catch (e) {
    mism = `例外 ${e?.code ?? ''} ${e?.message ?? e}`
  } finally {
    await client.query('rollback')
  }
  if (mism) {
    failed++
    console.error(`NG ${c.name}: ${mism}`)
  } else {
    console.log(`ok ${c.name}`)
  }
}
await client.end()
if (failed) console.error(`${failed} 件が契約と違います`)
else console.log(`変更の記録のトリガ（0069）: ${CASES.length} 件すべて契約どおり`)
process.exit(failed === 0 ? 0 : 1)
