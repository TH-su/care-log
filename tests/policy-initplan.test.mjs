// 表の守り（ポリシー）に「1行ごとに確かめる形」を書いた移行を、取り込む前に止める（2027-01-01 本人指示）。
// 役割・ログインの確かめ（private.is_member() など）を ( select … ) で包まずに書くと、読み書きする行の1行ごとに呼ばれて遅くなる。
// 0078・0079 が member_only を裸の形で書き、共通 DB の毎朝の点検（care-backend の tools/ops-percall.mjs）が本番に入った後で赤にした。
// 見る関数は毎朝の点検と同じ。DB は使わない（移行ファイルの文字だけを読む）。個人情報は置かない。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/** これより前の移行は見ない。0079 までの裸の形は、共通 DB の統合 0152・0299 が本番で包んだ形に直してある */
const FROM_MIGRATION = 80
/** これより前の応急の直しは見ない（ファイル名の頭の日付） */
const FROM_HOTFIX = '2027-01-01'

const CHECKS = 'private\\.(?:has_role|kintai_can|my_tenant|office_writable|resident_targets_writable|is_member)|auth\\.(?:uid|jwt|role)|current_setting'
const BARE = new RegExp(`(?<!\\bselect\\s+)\\b(${CHECKS})\\s*\\(`, 'gi')

/** 注記（-- の行・/* *\/）を外す */
const strip = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, '')

/** 移行の文から、守りを作る・直す文（create policy / alter policy）のうち、確かめを裸で呼んでいる所を返す */
export function findBarePolicyChecks(sql) {
  const out = []
  for (const m of strip(sql).matchAll(/\b(?:create|alter)\s+policy\b[\s\S]*?;/gi)) {
    const stmt = m[0]
    const name = /\bpolicy\s+("[^"]+"|[\w$]+)/i.exec(stmt)?.[1] ?? '?'
    const table = /\bon\s+([\w$."]+)/i.exec(stmt)?.[1] ?? '?'
    for (const b of stmt.matchAll(BARE)) out.push({ policy: name, table, call: b[1] })
  }
  return out
}

describe('守りの文の読み方', () => {
  it('裸の private.is_member() を見つける（using も with check も）', () => {
    const r = findBarePolicyChecks(`create policy member_only on public.t_x as restrictive for all to authenticated
      using (private.is_member()) with check (private.is_member());`)
    assert.deepEqual(r, [
      { policy: 'member_only', table: 'public.t_x', call: 'private.is_member' },
      { policy: 'member_only', table: 'public.t_x', call: 'private.is_member' },
    ])
  })
  it('( select … ) で包んだ形は通す（大文字・改行・空白が違っても）', () => {
    assert.deepEqual(findBarePolicyChecks(`create policy member_only on public.t_x as restrictive for all to authenticated
      using ((select private.is_member())) with check (( SELECT
        private.is_member() ));
      create policy tenant_only on public.t_x as restrictive for all to authenticated
      using (tenant_id = (select private.my_tenant()));
      alter policy own_rows on public.t_x using (owner = (select auth.uid()));`), [])
  })
  it('役割・ログイン・設定の確かめも同じに見る（毎朝の点検と同じ関数）', () => {
    const calls = (sql) => findBarePolicyChecks(sql).map((x) => x.call)
    assert.deepEqual(calls(`create policy p on public.t_x for select to authenticated using (private.has_role('office'));`), ['private.has_role'])
    assert.deepEqual(calls(`alter policy p on public.t_x using (owner = auth.uid());`), ['auth.uid'])
    assert.deepEqual(calls(`create policy p on public.t_x for select using (tenant_id = private.my_tenant());`), ['private.my_tenant'])
    assert.deepEqual(calls(`create policy p on public.t_x for select using (current_setting('x.y', true) = 'a');`), ['current_setting'])
  })
  it('注記の中と、守りでない文（関数の本文・確かめの select）は見ない', () => {
    assert.deepEqual(findBarePolicyChecks(`-- create policy member_only on public.t_x using (private.is_member());
      /* alter policy p on public.t_x using (auth.uid() = owner); */
      create function public.f() returns boolean language sql as $$ select private.is_member() and auth.uid() is not null $$;
      select case when private.is_member() then 'ok' end;
      drop policy if exists member_only on public.t_x;`), [])
  })
  it('do の中で組み立てた守りの文も見る', () => {
    const r = findBarePolicyChecks(`do $$ begin
      execute format('create policy member_only on public.%I as restrictive for all to authenticated using (private.is_member())', t);
    end $$;`)
    assert.equal(r.length, 1)
    assert.equal(r[0].call, 'private.is_member')
  })
})

describe('移行と応急の直しの守りの書き方', () => {
  const root = fileURLToPath(new URL('../supabase/', import.meta.url))
  const files = []
  for (const f of readdirSync(join(root, 'migrations'))) {
    const n = /^(\d{4})_.*\.sql$/.exec(f)
    if (n && Number(n[1]) >= FROM_MIGRATION) files.push(join('migrations', f))
  }
  if (existsSync(join(root, 'hotfix'))) {
    for (const f of readdirSync(join(root, 'hotfix'))) {
      const d = /^(\d{4}-\d{2}-\d{2})_.*\.sql$/.exec(f)
      if (f.endsWith('.sql') && (!d || d[1] >= FROM_HOTFIX)) files.push(join('hotfix', f))
    }
  }

  it(`${String(FROM_MIGRATION).padStart(4, '0')} からの移行と ${FROM_HOTFIX} からの応急の直しは、守りの確かめを ( select … ) で包んで書く`, () => {
    const bad = []
    for (const f of files) {
      for (const b of findBarePolicyChecks(readFileSync(join(root, f), 'utf8'))) {
        bad.push(`${f}: ${b.table} の ${b.policy} が ${b.call}() を裸で呼んでいる`)
      }
    }
    assert.deepEqual(bad, [], `1行ごとに確かめる形の守りがあります。using ((select private.is_member())) のように ( select … ) で包んでください:\n${bad.join('\n')}`)
  })

  it('見る範囲の境目が合っている（0079 までの移行は、この試験が見つけられる裸の形を持つ＝見張りが空振りしていない）', () => {
    const old = readdirSync(join(root, 'migrations')).filter((f) => /^00(78|79)_.*\.sql$/.test(f))
    assert.equal(old.length, 2)
    for (const f of old) {
      const r = findBarePolicyChecks(readFileSync(join(root, 'migrations', f), 'utf8'))
      assert.ok(r.some((x) => x.policy === 'member_only' && x.call === 'private.is_member'), `${f} の裸の member_only を見つけられない`)
    }
  })
})
