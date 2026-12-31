// 0078（デイの個別記録の表・2026-12-30）と 0079（登録した言葉・2026-12-31）を、素の Postgres（0001〜最新を適用済み）で確かめる実行器。
// npm test には含めない（DB が要る）。使い捨てのクラスタでだけ動かす（本番に向けない）。
//   CARELOG_PG_URL=postgres://postgres@127.0.0.1:<port>/<db> node tests/daycare-care-records-pg.mjs
// 1件ずつトランザクションを張り、最後に必ず rollback する。個人情報は置かない（利用者01・職員01 と数値IDだけ）。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import pg from 'pg'

const url = process.env.CARELOG_PG_URL
if (!url || !/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error('CARELOG_PG_URL に使い捨てのローカル DB（127.0.0.1）を指定してください。')
  process.exit(2)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIG = readFileSync(path.join(ROOT, 'supabase', 'migrations', '0078_daycare_care_records.sql'), 'utf8')
/** 試験の取引の中で流す本文（移行の begin … commit を外す＝試験の取引を閉じない） */
const MIG_BODY = MIG.replace(/^begin;$/m, '-- begin').replace(/^commit;$/m, '-- commit')

const A = '00000000-0000-0000-0000-0000000000aa'
const B = '00000000-0000-0000-0000-0000000000bb'
const UID = '00000000-0000-0000-0000-000000000001'
const T = 'daycare_care_records'
const QUAL = '(tenant_id = ( SELECT private.my_tenant() AS my_tenant))'

const client = new pg.Client({ connectionString: url })
await client.connect()
pg.types.setTypeParser(1082, (v) => v)
const q = async (text, params) => (await client.query(text, params)).rows
let failed = 0
const ok = (label, cond, detail) => {
  if (cond) console.log(`  ✓ ${label}`)
  else { failed++; console.log(`  ✗ ${label}${detail === undefined ? '' : '  → ' + JSON.stringify(detail)}`) }
}

async function inTx(title, fn) {
  console.log(`── ${title}`)
  await client.query('begin')
  try {
    await fn()
  } catch (e) {
    failed++
    console.log(`  ✗ 例外: ${e?.code ?? ''} ${e?.message ?? e}`)
  } finally {
    await client.query('rollback')
  }
}

/** 1文を流して、誤りの符号・制約の名前を返す（誤りが無ければ code は null）。前後の取引は保つ */
async function tryq(text, params) {
  await client.query('savepoint t')
  try {
    const res = await client.query(text, params)
    await client.query('release savepoint t')
    const r = Array.isArray(res) ? res[res.length - 1] : res // 何文も流した時は最後の文（確かめの行）
    return { code: null, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await client.query('rollback to savepoint t')
    return { code: e.code ?? 'x', constraint: e.constraint ?? null, message: e.message }
  }
}

/** ログインした人（authenticated）として fn を流す。例外は SQLSTATE で返す */
async function asUser(tenant, fn, { member = true, role = 'authenticated' } = {}) {
  await client.query('savepoint as_user')
  await client.query(`set local role ${role}`)
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: UID, role })])
  await client.query(`select set_config('test.member', $1, true)`, [member ? 'true' : 'false'])
  await client.query(`select set_config('test.tenant', $1, true)`, [tenant])
  try {
    const r = await fn()
    await client.query('reset role')
    await client.query('release savepoint as_user')
    return r
  } catch (e) {
    await client.query('rollback to savepoint as_user')
    await client.query('reset role')
    if (typeof e?.code !== 'string') throw e
    return { error: e.code, constraint: e.constraint ?? null }
  }
}

/** 施設 B と、両方の施設の利用者・職員を置く */
async function seedTwo() {
  await q(`insert into public.tenants (id, name) values ($1, '見本の施設B') on conflict (id) do nothing`, [B])
  await q(`insert into public.residents (id, source_id, name, active, tenant_id) overriding system value
           values (1101, 'S01', '利用者01', true, $1), (1102, 'S02', '利用者02', true, $1), (2101, 'S01', '利用者01', true, $2)`, [A, B])
  await q(`insert into public.staff (id, name, tenant_id) overriding system value values (1201, '職員01', $1), (2201, '職員01', $2)`, [A, B])
}


const ins = (over = {}) => {
  const v = { resident_id: 1101, day: '2026-11-02', kind: 'bath', body: '見本の文。', picks: '{}', recorded_by: 1201, ...over }
  return q(`insert into public.${T} (resident_id, day, kind, body, picks, recorded_by) values ($1, $2, $3, $4, $5::jsonb, $6) returning *`, [v.resident_id, v.day, v.kind, v.body, v.picks, v.recorded_by])
}

await inTx('形: 施設の印・トリガ・守り・権限', async () => {
  const trg = (await q(`select tgname from pg_trigger where not tgisinternal and tgrelid = $1::regclass order by 1`, [`public.${T}`])).map((x) => x.tgname)
  ok('印・版・変更の記録・過去の日の守りのトリガ', trg.join(',') === `carelog_fill_tenant,trg_${T}_day_guard,trg_history_${T},trg_updated_${T}`, trg)
  const pol = await q(`select policyname, permissive, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = $1 order by 1`, [T])
  ok('守りは5本・消す守りは無い', pol.map((x) => x.policyname).join(',') === 'insert_auth,member_only,read_auth,tenant_only,update_auth' && !pol.some((x) => x.cmd === 'DELETE'), pol)
  const to = pol.find((x) => x.policyname === 'tenant_only')
  ok('tenant_only は 0054 と同じ形', to?.permissive === 'RESTRICTIVE' && to.cmd === 'ALL' && to.qual === QUAL && to.with_check === QUAL, to)
  const g = await q(`select grantee, privilege_type p from information_schema.role_table_grants where table_schema = 'public' and table_name = $1 and grantee in ('anon', 'authenticated')`, [T])
  ok('anon には何も無い・authenticated に消す権限は無い', !g.some((x) => x.grantee === 'anon' || ['DELETE', 'TRUNCATE'].includes(x.p)), g)
})

await inTx('足す・直す・変更の記録', async () => {
  await seedTwo()
  const r = await asUser(A, () => ins({ picks: '{"v":1,"p":["skin.ok"],"s":3,"f":"","manual":false}' }))
  ok('施設の印が入る・rev 1', !r.error && r[0].tenant_id === A && r[0].rev === 1, r)
  const u = await asUser(A, () => q(`update public.${T} set body = '直した文。', edited_by = 1201 where id = $1 and rev = 1 returning rev, body, picks`, [r[0].id]))
  ok('直すと rev が進む・控えは残る', !u.error && u[0]?.rev === 2 && u[0].picks.p[0] === 'skin.ok', u)
  const late = await asUser(A, () => q(`update public.${T} set body = '遅れた文。' where id = $1 and rev = 1 returning id`, [r[0].id]))
  ok('古い rev では書き換わらない', !late.error && late.length === 0, late)
  const h = await q(`select tenant_id from public.record_history where table_name = $1 and row_id = $2`, [T, r[0].id])
  ok('変更の記録に施設の印つきで残る', h.length === 1 && h[0].tenant_id === A, h)
})

await inTx('一意・値の検査・よその施設', async () => {
  await seedTwo()
  const r = await asUser(A, () => ins())
  const dup = await asUser(A, () => ins())
  ok('同じ人・日・項目の2件目は 23505', dup.error === '23505' && dup.constraint === `uq_${T}`, dup)
  ok('項目が違えば足せる', !(await asUser(A, () => ins({ kind: 'meal' }))).error)
  await asUser(A, () => q(`update public.${T} set deleted_at = now(), deleted_by = 1201 where id = $1`, [r[0].id]))
  ok('取り消した後は同じ項目を足せる', !(await asUser(A, () => ins())).error)
  for (const [w, o] of [['知らない項目', { kind: 'x' }], ['空の文', { body: '  ' }], ['501字', { body: 'あ'.repeat(501) }], ['控えが並び', { picks: '[]' }], ['大きすぎる控え', { picks: JSON.stringify({ f: 'あ'.repeat(5000) }) }]]) {
    const e = await asUser(A, () => ins({ day: '2026-11-03', ...o }))
    ok(`${w}は 23514`, e.error === '23514', e)
  }
  ok('500字は入る', !(await asUser(A, () => ins({ day: '2026-11-03', body: 'あ'.repeat(500) }))).error)
  ok('よその施設の利用者を指す行は 23503', (await asUser(A, () => ins({ resident_id: 2101, day: '2026-11-03' }))).error === '23503')
  ok('よその施設からは見えない', (await asUser(B, () => q(`select id from public.${T}`))).length === 0)
  ok('よその施設からは直せない', (await asUser(B, () => q(`update public.${T} set body = 'x' returning id`))).length === 0)
  ok('許可リストに無い人は見えない', (await asUser(A, () => q(`select id from public.${T}`), { member: false })).length === 0)
  ok('anon は読めない', (await asUser(A, () => q(`select id from public.${T}`), { role: 'anon' })).error === '42501')
  ok('物理削除はできない', (await asUser(A, () => q(`delete from public.${T}`))).error === '42501')
})

await inTx('過去の日の守り', async () => {
  await seedTwo()
  const [{ d0, dm, dp }] = await q(`select ((now() at time zone 'Asia/Tokyo')::date)::text d0, ((now() at time zone 'Asia/Tokyo')::date - 1)::text dm, ((now() at time zone 'Asia/Tokyo')::date + 1)::text dp`)
  await client.query(`select set_config('test.role', 'field', true)`)
  ok('現場は今日の分を書ける', !(await asUser(A, () => ins({ day: d0 }))).error)
  ok('現場は過去の日を書けない（42501）', (await asUser(A, () => ins({ day: dm }))).error === '42501')
  await client.query(`select set_config('test.role', 'office', true)`)
  ok('事務所は過去の日も書ける', !(await asUser(A, () => ins({ day: dm }))).error)
  ok('未来の日は誰も書けない（22023）', (await asUser(A, () => ins({ day: dp }))).error === '22023')
  ok('トリガ関数は誰も実行できない', !(await q(`select has_function_privilege('authenticated', 'public.daycare_care_day_guard()', 'execute') x`))[0].x)
})

const P = 'daycare_care_phrases'
const MIG79 = readFileSync(path.join(ROOT, 'supabase', 'migrations', `0079_${P}.sql`), 'utf8').replace(/^begin;$/m, '-- begin').replace(/^commit;$/m, '-- commit')
const insP = (over = {}) => {
  const v = { kind: 'bath', label: '見本の言葉', texts: ['見本の文'], by: 1201, ...over }
  return q(`insert into public.${P} (kind, label, texts, recorded_by) values ($1, $2, $3::text[], $4) returning *`, [v.kind, v.label, v.texts, v.by])
}
await inTx('登録した言葉（0079）', async () => {
  await seedTwo()
  const trg = (await q(`select tgname from pg_trigger where not tgisinternal and tgrelid = $1::regclass order by 1`, [`public.${P}`])).map((x) => x.tgname)
  ok('印・版・変更の記録のトリガ', trg.join(',') === `carelog_fill_tenant,trg_history_${P},trg_updated_${P}`, trg)
  const to = (await q(`select permissive, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = $1 and policyname = 'tenant_only'`, [P]))[0]
  ok('tenant_only は 0054 と同じ形', to?.permissive === 'RESTRICTIVE' && to.cmd === 'ALL' && to.qual === QUAL && to.with_check === QUAL, to)
  await client.query(`select set_config('test.role', 'field', true)`)
  const r = await asUser(A, () => insP({ texts: ['一つ目', '二つ目', '三つ目'] }))
  ok('現場のログインでも登録できる・施設の印が入る', !r.error && r[0].tenant_id === A && r[0].rev === 1 && r[0].texts.length === 3, r)
  const dup = await asUser(A, () => insP())
  ok('同じ項目の同じ言葉は 23505', dup.error === '23505' && dup.constraint === `uq_${P}`, dup)
  ok('項目が違えば登録できる', !(await asUser(A, () => insP({ kind: 'meal' }))).error)
  ok('よその施設では同じ言葉を登録できる', !(await asUser(B, () => insP({ by: 2201 }))).error)
  ok('よその施設の職員を指す行は 23503', (await asUser(A, () => insP({ label: '別', by: 2201 }))).error === '23503')
  const u = await asUser(A, () => q(`update public.${P} set texts = array['直した文'], edited_by = 1201 where id = $1 and rev = 1 returning rev`, [r[0].id]))
  ok('直すと rev が進む', u[0]?.rev === 2, u)
  ok('古い rev では書き換わらない', (await asUser(A, () => q(`update public.${P} set label = '遅れ' where id = $1 and rev = 1 returning id`, [r[0].id]))).length === 0)
  const h = await q(`select tenant_id from public.record_history where table_name = $1 and row_id = $2`, [P, r[0].id])
  ok('変更の記録に施設の印つきで残る', h.length === 1 && h[0].tenant_id === A, h)
  await asUser(A, () => q(`update public.${P} set deleted_at = now(), deleted_by = 1201 where id = $1`, [r[0].id]))
  ok('外した後は同じ言葉を登録できる', !(await asUser(A, () => insP())).error)
  for (const [w, o] of [['知らない項目', { kind: 'x' }], ['空の言葉', { label: '' }], ['前後に空白のある言葉', { label: ' あ' }], ['21字の言葉', { label: 'あ'.repeat(21) }], ['文が無い', { texts: [] }], ['文が4つ', { texts: ['1', '2', '3', '4'] }], ['空の文', { texts: ['1', ' '] }], ['null の文', { texts: ['1', null] }], ['101字の文', { texts: ['あ'.repeat(101)] }]]) {
    const e = await asUser(A, () => insP({ label: '検査', ...o }))
    ok(`${w}は 23514`, e.error === '23514', e)
  }
  ok('20字の言葉・100字の文は入る', !(await asUser(A, () => insP({ label: 'あ'.repeat(20), texts: ['あ'.repeat(100)] }))).error)
  ok('よその施設の言葉は見えない', (await asUser(B, () => q(`select tenant_id from public.${P}`))).every((x) => x.tenant_id === B))
  ok('よその施設からは直せない', (await asUser(B, () => q(`update public.${P} set label = 'x' where tenant_id = '${A}' returning id`))).length === 0)
  ok('許可リストに無い人は見えない', (await asUser(A, () => q(`select id from public.${P}`), { member: false })).length === 0)
  ok('anon は読めない', (await asUser(A, () => q(`select id from public.${P}`), { role: 'anon' })).error === '42501')
  ok('物理削除はできない', (await asUser(A, () => q(`delete from public.${P}`))).error === '42501')
  const again = await tryq(MIG79)
  ok('もう一度流しても最後の確かめが ok', again.code === null && again.rows?.[0]?.result === 'ok', again)
  const back = await tryq(readFileSync(path.join(ROOT, 'supabase', 'rollback', '0079_back.sql'), 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, ''))
  ok('戻しも最後の確かめが ok', back.code === null && back.rows?.[0]?.result === 'ok', back)
})

await inTx('冪等と戻し', async () => {
  const again = await tryq(MIG_BODY)
  ok('もう一度流しても最後の確かめが ok', again.code === null && again.rows?.[0]?.result === 'ok', again)
  const back = await tryq(readFileSync(path.join(ROOT, 'supabase', 'rollback', '0078_back.sql'), 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, ''))
  ok('戻しも最後の確かめが ok', back.code === null && back.rows?.[0]?.result === 'ok', back)
})

await client.end()
console.log(failed === 0 ? '\nすべて成功' : `\n失敗 ${failed} 件`)
process.exit(failed === 0 ? 0 : 1)
