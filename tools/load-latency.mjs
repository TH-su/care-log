/*
 * 画面を開く速さを、偽の共通 DB で測る道具（2026-12-05）。本番へは1本も出さない。
 *
 *   node tools/load-latency.mjs [--pages /,/sheet/vitals] [--lat 300] [--hold 30000] [--json 保存先]
 *   --hold は裏の先読みまで数える時に使う。偽物の表は0件なので、空の結果を控えない種類（storeEmpty の無いもの）は先読みでもう一度読まれ、重複に見える（本番で行がある時は起きない）
 *
 * 何をするか:
 *   1. 接続先を架空の名前（https://fakemeasureonly.supabase.co）に向けて vite build する（出力は OS の一時置き場）
 *   2. 組み立てた画面を手元で配り、iPad 横（1180x820）のブラウザで画面ごとに開く
 *   3. 共通 DB への要求（認証・表・関数）は偽物が --lat ミリ秒遅らせて答える。表は空、関数は null を返す
 *      （「何も無い日」の画面。中身の多さによる遅さではなく、要求の本数と順番待ちを数えるため）
 *   4. 画面ごとに、要求の本数・順番待ちの段（前の答えを待って出た要求の段の数）・同じ要求の重複・
 *      書き込み（POST/PATCH/DELETE の表・書く関数）・止まるまでの時間を出す
 *
 * 本番の接続先・鍵は使わない（.env は読まない・組み立ての時に偽の値を渡す）。
 * 偽物以外の外への通信（*.supabase.co・Google）は止めて数える。Realtime（WebSocket）は数えない。
 * Playwright が node_modules に無い時は、PW_DIR に Playwright を入れたフォルダを渡す。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2);
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
  args[k] = v;
}
const LAT = Number(args.lat || 300);
const HOLD = Math.max(0, Number(args.hold) || 0);
/* --rows <JSON ファイル> … { "表の名前": [架空の行, …] } を渡すと、その表を読んだ時だけ0件の代わりにその行を返す
   （空の結果を控えない種類が、本番のように中身がある時に2回目を読まないかを確かめる時に使う。行は架空の値だけにする） */
const ROWS = args.rows ? JSON.parse(fs.readFileSync(String(args.rows), 'utf8')) : {};
const PAGES = String(args.pages || '/,/sheet/vitals,/sheet/meals,/timeline,/record,/record/daycare,/karte,/glance,/alerts,/more').split(',').map((s) => s.trim()).filter(Boolean);

function loadPlaywright() {
  const tries = [repo, process.env.PW_DIR].filter(Boolean);
  for (const d of tries) {
    try { return createRequire(path.join(d, 'package.json'))('playwright'); } catch (e) { /* 次を試す */ }
  }
  throw new Error('Playwright が見つかりません。PW_DIR に Playwright を入れたフォルダを渡してください');
}

/* 組み立ての決まり（CSP）が https の Supabase の形を求めるため、本物に無い架空の名前を使う。
   その名前は DNS で止めたうえで、ブラウザの中で偽物が答える（外へは出ない） */
const FAKE = 'https://fakemeasureonly.supabase.co';
const FAKE_KEY = 'sb_publishable_fake_for_local_measure_only';
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carelog-latency-'));

/* 1. 偽の接続先で組み立てる（本番の .env より先に、渡した値が使われる） */
execFileSync(process.execPath, [path.join(repo, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
  cwd: repo, stdio: 'inherit', env: { ...process.env, VITE_SUPABASE_URL: FAKE, VITE_SUPABASE_ANON_KEY: FAKE_KEY },
});

/* 2. 組み立てた画面を配る */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const site = http.createServer((q, s) => {
  let p = decodeURIComponent((q.url || '/').split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.normalize(path.join(outDir, p));
  if (!f.startsWith(outDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(s);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = 'http://127.0.0.1:' + site.address().port;

/* 偽のログイン（署名の無い作り物の印。偽物の中でだけ通る） */
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const exp = Math.floor(Date.now() / 1000) + 3600 * 24;
const USER = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'staff@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const TOKEN = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: USER.id, role: 'authenticated', aud: 'authenticated', exp, aal: 'aal1' }) + '.fake';
const SESSION = { access_token: TOKEN, refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 86400, expires_at: exp, user: USER };
const STORAGE_KEY = 'sb-fakemeasureonly-auth-token';

const pw = loadPlaywright();
const browser = await pw.chromium.launch({ args: ['--host-resolver-rules=MAP *.supabase.co ~NOTFOUND, MAP script.google.com ~NOTFOUND, MAP script.googleusercontent.com ~NOTFOUND'] });

const WRITE_FN = /(put|save|set|upsert|insert|update|delete|submit|apply|import|mark|lock|seen|note|beat|touch)/i;

async function measure(route) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch (e) { /* 何もしない */ } }, [STORAGE_KEY, JSON.stringify(SESSION)]);
  const t0 = Date.now();
  const reqs = []; const blocked = []; const errors = [];
  let inflight = 0; let lastDone = 0;
  await ctx.route(/^https:\/\/([a-z0-9-]+\.supabase\.co|script\.google\.com|script\.googleusercontent\.com)\//i, (r) => { const h = new URL(r.request().url()).hostname; if (h === 'fakemeasureonly.supabase.co') return r.fallback(); blocked.push(h); return r.abort('blockedbyclient'); });
  await ctx.route((u) => u.origin === FAKE, async (r) => {
    const q = r.request();
    const u = new URL(q.url());
    const start = Date.now() - t0;
    /* 段: この要求が出た時に、すでに答えが返っていた偽物の要求の最大の段 + 1（答えを待って出た分だけ深くなる） */
    const depth = 1 + reqs.filter((x) => x.end != null && x.end <= start).reduce((m, x) => Math.max(m, x.depth), 0);
    let pb = {}; try { pb = JSON.parse(q.postData() || '{}'); } catch (e) { /* 空のまま */ }
    const probe = (u.pathname === '/rest/v1/rpc/apply_cell_edits' && pb.p_table === 'probe') || (u.pathname === '/rest/v1/rpc/apply_note_edits' && pb.p_id == null);
    const rec = { m: q.method(), p: u.pathname + (probe ? '(有無の確かめ)' : ''), qs: u.search, body: q.method() === 'POST' ? (q.postData() || '') : '', probe, depth, start, end: null };
    reqs.push(rec); inflight++;
    await new Promise((s) => setTimeout(s, LAT));
    rec.end = Date.now() - t0; inflight--; lastDone = rec.end;
    const h = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': 'content-range' };
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h, body: '' });
    if (u.pathname.startsWith('/auth/v1/user')) return r.fulfill({ status: 200, headers: h, body: JSON.stringify(USER) });
    if (u.pathname.startsWith('/auth/v1/token')) return r.fulfill({ status: 200, headers: h, body: JSON.stringify(SESSION) });
    if (u.pathname.startsWith('/auth/v1/factors') || u.pathname.startsWith('/auth/v1/')) return r.fulfill({ status: 200, headers: h, body: '{}' });
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      /* 保存の関数の「有るか」の問い合わせ（何も書かない）には本番と同じ印で答える。null だと「無い」とみなして聞き直すため */
      let b = {}; try { b = JSON.parse(q.postData() || '{}'); } catch (e) { /* 空のまま */ }
      const fn = u.pathname.slice(13);
      if ((fn === 'apply_cell_edits' && b.p_table === 'probe') || (fn === 'apply_note_edits' && b.p_id == null)) return r.fulfill({ status: 200, headers: h, body: JSON.stringify({ status: 'probe' }) });
      return r.fulfill({ status: 200, headers: h, body: 'null' });
    }
    if (u.pathname.startsWith('/rest/v1/')) {
      const accept = q.headers()['accept'] || '';
      const single = accept.includes('vnd.pgrst.object');
      const rows = ROWS[u.pathname.slice(9)];
      if (!single && Array.isArray(rows) && rows.length) return r.fulfill({ status: 200, headers: { ...h, 'content-range': '0-' + (rows.length - 1) + '/' + rows.length }, body: JSON.stringify(rows) });
      return r.fulfill({ status: single ? 406 : 200, headers: { ...h, 'content-range': '*/0' }, body: single ? JSON.stringify({ code: 'PGRST116', message: 'no rows' }) : '[]' });
    }
    return r.fulfill({ status: 200, headers: h, body: '{}' });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e && e.message || e).slice(0, 120)));
  await page.goto(SITE + '/#' + route, { waitUntil: 'load' });
  /* 止まるまで待つ: 偽物の要求が 1.5 秒出なくなるまで（最長 15 秒）。--hold <ms> を付けると、少なくともその長さは待つ（裏の先読みまで数える時） */
  const until = Date.now() + Math.max(15000, HOLD + 5000);
  const holdEnd = Date.now() + HOLD;
  while (Date.now() < until) {
    await page.waitForTimeout(250);
    const now = Date.now() - t0;
    if (Date.now() >= holdEnd && inflight === 0 && now - Math.max(lastDone, reqs.length ? reqs[reqs.length - 1].start : 0) > 1500) break;
  }
  const ws = reqs.filter((x) => x.m !== 'OPTIONS');
  const key = (x) => x.m + ' ' + x.p;
  /* 重複は、同じ表・関数を同じ条件（URL の ? 以降・送る中身）で読んだ分だけを数える */
  const same = (x) => key(x) + ' ' + x.qs + ' ' + x.body;
  const counts = {}; const label = {};
  for (const x of ws) { counts[same(x)] = (counts[same(x)] || 0) + 1; label[same(x)] = key(x); }
  const dups = Object.entries(counts).filter(([, n]) => n > 1).map(([k, n]) => label[k] + '×' + n);
  const writes = ws.filter((x) => !x.probe && (x.p.startsWith('/rest/v1/rpc/') ? WRITE_FN.test(x.p.slice(13)) : x.m !== 'GET' && x.m !== 'HEAD')).map(key);
  const res = { route, n: ws.length, depth: ws.reduce((m, x) => Math.max(m, x.depth), 0), idle: ws.length ? Math.max(...ws.map((x) => x.end || 0)) : 0, dups, writes, blocked, errors, seq: ws.map((x) => x.depth + ':' + key(x) + decodeURIComponent(x.qs) + '@' + x.start) };
  await ctx.close();
  return res;
}

const out = [];
for (const r of PAGES) {
  const m = await measure(r);
  out.push(m);
  console.log([m.route.padEnd(24), '本数 ' + String(m.n).padStart(3), '段 ' + m.depth, '止まるまで ' + String(m.idle).padStart(5) + 'ms',
    m.dups.length ? '重複 ' + m.dups.join(' ') : '', m.writes.length ? '書き込み ' + m.writes.join(' ') : '',
    m.blocked.length ? '本番へ出かけて止めた ' + m.blocked.length : '', m.errors.length ? 'エラー ' + m.errors.length : ''].filter(Boolean).join('  '));
}
if (args.json) fs.writeFileSync(path.resolve(String(args.json)), JSON.stringify(out, null, 1));
await browser.close();
site.close();
fs.rmSync(outDir, { recursive: true, force: true });
