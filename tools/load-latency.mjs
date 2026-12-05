/*
 * 画面を開く速さを、偽の共通 DB で測る道具（2026-12-05）。本番へは1本も出さない。
 *
 *   node tools/load-latency.mjs [--pages /,/sheet/vitals] [--lat 300] [--gap 400] [--hold 30000] [--residents 16] [--daycare 8] [--role field|office|admin] [--rows 架空の行.json] [--shift 4] [--twice] [--json 保存先]
 *   --hold は少なくともその長さ待つ（裏の先読みの後まで数える時）。--rows は表ごとに架空の行を渡して、下の既定の架空の行より先に使う
 *   --shift N は勤務表の読み口（carelog_shift_duty）に、架空の職員1〜N が今日「早」（開始の時刻なし＝0:00 とみなす）の勤務表を答えさせる
 *   （既定 0＝今までどおり null）。出勤者の表（attendance）は偽物が書いた行を覚えて、読む時に返す（同じ実行の中だけ・メモリだけ）
 *   --twice は画面ごとに2回開く（2回目は1回目に書いた行が残った偽物で開く＝同じ日に開き直した時に書き込みが出ないかを見る）
 *
 * 何をするか:
 *   1. 接続先を架空の名前（https://fakemeasureonly.supabase.co）に向けて vite build する（出力は OS の一時置き場）
 *   2. 組み立てた画面を手元で配り、iPad 横（1180x820）のブラウザで画面ごとに開く
 *   3. 共通 DB への要求（認証・表・関数）は偽物が --lat ミリ秒遅らせて答える。名簿（利用者・職員・利用者ごとの目標）は
 *      架空の行（「架空 利用者N」など・--residents 人）を返し、ほかの表は空、関数は null を返す（記録の無い日の画面）。
 *      名簿が空だと画面は読んだ物を控えない（空は控えない決まり）ため、先読みが同じ物を読み直して、本番に無い重複が出る（2026-12-05）
 *   4. Realtime（WebSocket）も偽物が答える（参加・心拍に ok を返す）。つながらないと「つながり直した→全部取り直し」が動き、
 *      本番に無い読み直しが出るため。つないだ本数と参加の数を出す
 *   5. 画面ごとに、要求の本数・順番待ちの段（前の答えを待って出た要求の段の数）・同じ要求の重複・
 *      書き込み（POST/PATCH/DELETE の表・書く関数）・止まるまでの時間を出す。
 *      「最初」は開いてから最初に要求が途切れる（--gap ミリ秒、既定 400・--lat より長く）までの山＝画面を描くための読み込み。
 *      その後は裏の先読み（App.tsx の PREFETCH_START_MS の後に始まる・設計どおりの直列）として分けて数える
 *   6. 架空の名前が画面に描かれたかを確かめる（描かれていない画面は「名前なし」と出す＝その画面の数字は測れていない
 *      かもしれない。名前を出さない画面もある）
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
const GAP = Number(args.gap || 400);
const NRES = Math.max(1, Math.min(60, Number(args.residents || 16)));
const NDAY = Math.max(0, Math.min(NRES, Number(args.daycare ?? 8)));
const ROLE = ['admin', 'office', 'field'].includes(String(args.role)) ? String(args.role) : 'field';
const HOLD = Math.max(0, Number(args.hold) || 0);
/* --rows <JSON ファイル> … { "表の名前": [架空の行, …] } を渡すと、その表を読んだ時だけ既定の答えの代わりにその行を返す（行は架空の値だけにする） */
const NSHIFT = Math.max(0, Math.min(8, Number(args.shift) || 0));
const TWICE = args.twice === true;
const ROWS = args.rows ? JSON.parse(fs.readFileSync(String(args.rows), 'utf8')) : {};
const PAGES = String(args.pages || '/,/timeline,/sheet/vitals,/sheet/meals,/record,/record/daycare,/record/daycare/vitals-meals,/record/daycare/contact,/karte,/glance,/alerts,/more').split(',').map((s) => s.trim()).filter(Boolean);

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

/* 架空の名簿（実在しない名前・番号だけ）。列は要求の select= から作るので、画面のコードの列が増えても答えられる */
const ROSTER = {
  residents: NRES,
  staff: 8,
  resident_targets: NRES,
  med_slots: NRES,
};
const TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
function colValue(table, col, i) {
  const n = i + 1;
  if (col === 'id') return n;
  if (col === 'resident_id') return n;
  if (col === 'rev') return 1;
  if (col === 'slots') return ['morning', 'evening'];
  if (col === 'name') return table === 'staff' ? `架空 職員${n}` : `架空 利用者${n}`;
  if (col === 'kana') return 'かくう';
  if (col === 'room') return String(100 + n);
  if (col === 'gender') return n % 2 ? '女' : '男';
  if (col === 'care_level') return '要介護' + ((i % 5) + 1);
  if (col === 'active') return true;
  if (col === 'source_id' || col === 'master_no') return `F${String(n).padStart(3, '0')}`;
  if (col === 'hire_order') return n;
  if (/(^|_)(manual|needs_review)$/.test(col) || col === 'needs_review') return false;
  if (/_date$|^day$|^date$/.test(col)) return TODAY;
  if (/_at$/.test(col)) return TODAY + 'T00:00:00+09:00';
  return null;
}
/** select= の列（別名 a:b は a・入れ子 rel(...) は空の一覧）。* は答えない（列が分からない） */
function selectCols(sel) {
  if (!sel || sel.includes('*')) return null;
  const out = []; let depth = 0; let cur = '';
  for (const ch of sel + ',') {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  return out.map((c) => { const nested = c.includes('('); const name = c.replace(/\(.*$/, '').split(':')[0].replace(/::.*$/, '').trim(); return { name, nested }; });
}
/* 施設の設定（app_settings）の架空の行。本番は入力解禁の旗などの行があり、見えない時だけ「許可リストの外か」を職員の名簿で
   確かめに行く（db.ts の deniedWhenSettingMissing）。空のままだと本番に無い確かめの要求が出るため、本番と同じく行を置く */
const SETTINGS = {
  native_input_enabled: 'true',
  facility_name: '架空の施設',
  office_name_daycare: '架空デイ',
  manager_staff_id: '1',
  voice_input_enabled: 'false',
  /* 入力解禁の旗（db.ts の getKindInputGate が input_enabled_<種類> を読む）。無いと「許可リストの外か」を確かめに行く */
  input_enabled_daycare: 'true',
  input_enabled_bath: 'true',
  input_enabled_med: 'true',
  input_enabled_incident: 'true',
  input_enabled_daycare_activity: 'true',
  input_enabled_daycare_training: 'true',
};
function settingRows(u) {
  const cols = selectCols(u.searchParams.get('select')) || [{ name: 'key' }, { name: 'value' }];
  const f = u.searchParams.get('key') || '';
  const eq = /^eq\.(.+)$/.exec(f); const inn = /^in\.\((.*)\)$/.exec(f);
  const want = eq ? [decodeURIComponent(eq[1])] : inn ? inn[1].split(',').map((k) => k.replace(/^"|"$/g, '')) : Object.keys(SETTINGS);
  return want.filter((k) => k in SETTINGS).map((k) => Object.fromEntries(cols.map((c) => [c.name, c.name === 'key' ? k : c.name === 'value' ? SETTINGS[k] : c.name === 'updated_at' ? TODAY + 'T00:00:00+09:00' : null])));
}
function rosterRows(table, u) {
  if (table === 'app_settings') return settingRows(u);
  const n = ROSTER[table];
  if (!n) return null;
  const cols = selectCols(u.searchParams.get('select'));
  if (!cols) return null;
  let rows = Array.from({ length: n }, (_, i) => Object.fromEntries(cols.map((c) => [c.name, c.nested ? [] : colValue(table, c.name, i)])));
  /* id=eq.N・resident_id=eq.N・in.(…) の絞り込みだけ当てる（ほかの条件はそのまま全部返す） */
  for (const k of ['id', 'resident_id']) {
    const f = u.searchParams.get(k);
    if (!f) continue;
    const eq = /^eq\.(\d+)$/.exec(f); const inn = /^in\.\(([\d,]*)\)$/.exec(f);
    if (eq) rows = rows.filter((r) => String(r[k] ?? '') === eq[1]);
    else if (inn) { const s = new Set(inn[1].split(',')); rows = rows.filter((r) => s.has(String(r[k] ?? ''))); }
  }
  const lim = Number(u.searchParams.get('limit'));
  if (lim > 0) rows = rows.slice(0, lim);
  return rows;
}

/** 偽物の出勤者の表（同じ実行の中だけ・--twice の2回目は1回目に書いた行が残る） */
const ATTEND = [];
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
      /* 自分の役割（--role）。null だと「許可リストの外」とみなして役割で開く道が動かない */
      if (fn === 'my_account') return r.fulfill({ status: 200, headers: h, body: JSON.stringify({ role: ROLE }) });
      /* 本番と同じ形の「記録の無い答え」（null だと画面は読めなかった・壊れた答えとみなし、控えずに読み直す＝本番に無い重複になる） */
      const EMPTY_RPC = {
        timeline_chunk: {},
        carelog_haiben_read: { mode: 'live', ok: true, residents: [], records: [] },
        carelog_weight_read: { ok: true, residents: [], records: [] },
        /* その日のデイの予定（週間計画の写し）: 架空の利用者の前から --daycare 名（既定 8）。0行だと「予定を確かめられません」の画面になる */
        daycare_plan: Array.from({ length: NDAY }, (_, i) => ({ sched_id: `S${i + 1}`, event_id: `E${i + 1}`, resident_id: i + 1, match: 'mid', dup: false, external: false, hospitalized: false,
          start_time: '09:30', end_time: '16:00', bathing: i % 2 === 0, bath_resident_id: i + 1, plan_rev: 1, updated_at: TODAY + 'T00:00:00+09:00' })),
      };
      /* 勤務表（--shift N）: 架空の職員1〜N が今日「早」。氏名は職員の名簿（架空 職員N）と同じ＝日報の出勤者の自動入力の対象になる */
      if (fn === 'carelog_shift_duty' && NSHIFT > 0) {
        const d = String(Number(TODAY.slice(8, 10)));
        const staff = Array.from({ length: NSHIFT }, (_, i) => ({ id: 'S' + (i + 1), name: `架空 職員${i + 1}`, mainDivision: '施設' }));
        const plan = { cells: Object.fromEntries(staff.map((x) => [x.id, { [d]: '早' }])) };
        const months = Object.fromEntries((Array.isArray(b.p_months) ? b.p_months : []).map((ym) => [ym, ym === TODAY.slice(0, 7) ? { plan, actual: null } : { plan: { cells: {} }, actual: null }]));
        return r.fulfill({ status: 200, headers: h, body: JSON.stringify({ mode: 'live', staff, symbols: [], months }) });
      }
      if (fn in EMPTY_RPC) return r.fulfill({ status: 200, headers: h, body: JSON.stringify(EMPTY_RPC[fn]) });
      return r.fulfill({ status: 200, headers: h, body: 'null' });
    }
    if (u.pathname.startsWith('/rest/v1/')) {
      const accept = q.headers()['accept'] || '';
      const single = accept.includes('vnd.pgrst.object');
      /* 出勤者の表: 書いた行を覚え、読む時は day=eq・sort=gte の条件だけを当てて返す */
      if (u.pathname === '/rest/v1/attendance') {
        if (q.method() === 'POST') {
          let list = []; try { list = JSON.parse(q.postData() || '[]'); } catch (e) { list = []; }
          const added = [];
          for (const row of Array.isArray(list) ? list : [list]) {
            if (ATTEND.some((a) => a.day === row.day && a.staff_id === row.staff_id)) continue; // ignoreDuplicates と同じ
            const nr = { id: ATTEND.length + 1, ...row, created_at: TODAY + 'T00:00:00+09:00', updated_at: TODAY + 'T00:00:00+09:00' };
            ATTEND.push(nr); added.push(nr);
          }
          return r.fulfill({ status: 201, headers: h, body: JSON.stringify(added) });
        }
        if (q.method() === 'GET') {
          const dq = u.searchParams.get('day'); const sq = u.searchParams.get('sort');
          const rows = ATTEND.filter((a) => (!dq || !dq.startsWith('eq.') || a.day === dq.slice(3)) && (!sq || !sq.startsWith('gte.') || a.sort >= Number(sq.slice(4))));
          if (single) return rows.length ? r.fulfill({ status: 200, headers: h, body: JSON.stringify(rows[0]) }) : r.fulfill({ status: 406, headers: h, body: JSON.stringify({ code: 'PGRST116', message: 'no rows' }) });
          return r.fulfill({ status: 200, headers: { ...h, 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' }, body: JSON.stringify(rows) });
        }
      }
      const given = ROWS[u.pathname.slice(9)];
      if (!single && Array.isArray(given) && given.length) return r.fulfill({ status: 200, headers: { ...h, 'content-range': '0-' + (given.length - 1) + '/' + given.length }, body: JSON.stringify(given) });
      const rows = q.method() === 'GET' ? rosterRows(u.pathname.slice(9), u) : null;
      if (rows) {
        if (single) return rows.length ? r.fulfill({ status: 200, headers: h, body: JSON.stringify(rows[0]) }) : r.fulfill({ status: 406, headers: h, body: JSON.stringify({ code: 'PGRST116', message: 'no rows' }) });
        return r.fulfill({ status: 200, headers: { ...h, 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` }, body: JSON.stringify(rows) });
      }
      return r.fulfill({ status: single ? 406 : 200, headers: { ...h, 'content-range': '*/0' }, body: single ? JSON.stringify({ code: 'PGRST116', message: 'no rows' }) : '[]' });
    }
    return r.fulfill({ status: 200, headers: h, body: '{}' });
  });
  /* Realtime の偽物: 参加（phx_join）と心拍に ok で答える。postgres_changes の購読には番号を付けて返す（返さないと
     つなぎ直しを繰り返す）。届いた知らせは送らない（変更の無い日） */
  const rt = { sockets: 0, joins: 0, other: 0 };
  await ctx.routeWebSocket((u) => u.hostname === 'fakemeasureonly.supabase.co', (ws) => {
    rt.sockets++;
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(String(raw)); } catch (e) { return; }
      const arr = Array.isArray(m);
      const [joinRef, ref, topic, event, payload] = arr ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload];
      let resp = null;
      if (event === 'phx_join') {
        rt.joins++;
        const pc = ((payload && payload.config && payload.config.postgres_changes) || []).map((c, i) => ({ ...c, id: i + 1 }));
        resp = { status: 'ok', response: { postgres_changes: pc } };
      } else if (event === 'heartbeat' || event === 'phx_leave' || event === 'access_token') resp = { status: 'ok', response: {} };
      else rt.other++;
      if (resp && ref != null) ws.send(JSON.stringify(arr ? [joinRef, ref, topic, 'phx_reply', resp] : { join_ref: joinRef, ref, topic, event: 'phx_reply', payload: resp }));
    });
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
  /* 最初の山: 要求が GAP ミリ秒以上途切れた所まで（その後は裏の先読み） */
  let cut = ws.length;
  for (let i = 1; i < ws.length; i++) {
    const doneBefore = Math.max(...ws.slice(0, i).map((x) => x.end || 0));
    if (ws[i].start - doneBefore >= GAP) { cut = i; break; }
  }
  const first = ws.slice(0, cut);
  const firstDups = (() => { const c = {}; for (const x of first) c[same(x)] = (c[same(x)] || 0) + 1; return Object.entries(c).filter(([, n]) => n > 1).map(([k, n]) => label[k] + '×' + n); })();
  let named = false;
  try { named = (await page.evaluate(() => document.body.innerText || '')).includes('架空'); } catch (e) { named = false; }
  const res = { route, firstN: first.length, firstDepth: first.reduce((m, x) => Math.max(m, x.depth), 0), firstIdle: first.length ? Math.max(...first.map((x) => x.end || 0)) : 0, firstDups, named, realtime: rt, n: ws.length, depth: ws.reduce((m, x) => Math.max(m, x.depth), 0), idle: ws.length ? Math.max(...ws.map((x) => x.end || 0)) : 0, dups, writes, blocked, errors, seq: ws.map((x) => x.depth + ':' + key(x) + decodeURIComponent(x.qs).slice(0, 160) + '@' + x.start + '-' + x.end) };
  await ctx.close();
  return res;
}

const out = [];
for (const r of PAGES.flatMap((x) => (TWICE ? [x, x] : [x]))) {
  const m = await measure(r);
  if (TWICE && out.some((o) => o.route === r)) m.route = r + '（2回目）';
  out.push(m);
  console.log([m.route.padEnd(30), '最初 ' + String(m.firstN).padStart(3) + '本・段' + m.firstDepth + '・' + String(m.firstIdle).padStart(5) + 'ms',
    m.firstDups.length ? '(最初の重複 ' + m.firstDups.join(' ') + ')' : '',
    '全体 ' + String(m.n).padStart(3) + '本・段' + String(m.depth).padStart(2) + '・' + String(m.idle).padStart(5) + 'ms',
    'RT ' + m.realtime.sockets + '本/参加' + m.realtime.joins, m.named ? '' : '名前なし',
    m.dups.length ? '重複 ' + m.dups.join(' ') : '', m.writes.length ? '書き込み ' + m.writes.join(' ') : '',
    m.blocked.length ? '本番へ出かけて止めた ' + m.blocked.length : '', m.errors.length ? 'エラー ' + m.errors.length : ''].filter(Boolean).join('  '));
}
if (args.json) fs.writeFileSync(path.resolve(String(args.json)), JSON.stringify(out, null, 1));
await browser.close();
site.close();
fs.rmSync(outDir, { recursive: true, force: true });
