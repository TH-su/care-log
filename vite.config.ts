import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// ── 版の印（F28・2026-10-10） ─────────────────────────────────────────────
// ビルドの時に、どの版かの印を画面へ焼き込み（define: __CL_BUILD__）、同じ中身を公開物の version.json にも出す。
// 開いたままの端末は version.json を取り直して焼き込んだ印と比べ、違えば「新しい版があります」と知らせる
// （src/lib/appVersion.ts）。GitHub Actions では CL_BUILD_ID（コミット）と CL_BUILD_SEQ（公開の通し番号）を渡す
// （.github/workflows/deploy.yml）。手元のビルドは 'dev'＝比べない。
// 業務データ・秘密の値は入れない（印は公開物にそのまま出る）

/** version.json と同じ形 */
export interface BuildStamp {
  id: string
  seq: number | null
  at: string | null
}

type Env = Record<string, string | undefined>

/** 環境変数から版の印を作る（node の process.env。型の定義は持たないので globalThis から読む） */
export function buildStamp(env: Env = (globalThis as { process?: { env?: Env } }).process?.env ?? {}, now: Date = new Date()): BuildStamp {
  const rawId = (env.CL_BUILD_ID ?? env.GITHUB_SHA ?? '').trim()
  const id = /^[0-9A-Za-z._-]+$/.test(rawId) ? rawId.slice(0, 12) : 'dev'
  const seqNum = Number(env.CL_BUILD_SEQ ?? env.GITHUB_RUN_NUMBER ?? '')
  // tsconfig.node.json は lib を指定していない（ES5 の型）ので Number.isSafeInteger を使わずに整数を確かめる
  const seq = isFinite(seqNum) && Math.floor(seqNum) === seqNum && seqNum > 0 && seqNum < 9007199254740992 ? seqNum : null
  return { id, seq, at: now.toISOString() }
}

/** 公開物に version.json を出す（ビルドの時だけ。開発サーバーでは出さない＝画面は比べない） */
export function versionJsonPlugin(stamp: BuildStamp): Plugin {
  return {
    name: 'cl-version-json',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(stamp)}\n` })
    },
  }
}

// ── 差し込みへの守り（CSP・2026-11-28） ──────────────────────────────────────
// GitHub Pages は応答ヘッダーを付けられないので、公開物の index.html に meta の Content-Security-Policy を入れる。
// 同じ公開元（th-su.github.io）の localStorage にはログインのセッションと GAS の合言葉が並ぶため、
// 万一の差し込みでも外へ持ち出せない・外のスクリプトを読めないようにする（守りの層を1枚足す）。
// - ビルドの時だけ入れる（開発サーバーは React Refresh のインラインのスクリプトを差すため、入れると止まる）
// - style-src の 'unsafe-inline' は要る: 印刷の画面（PrintArea・デイの連絡帳）が <style> を差し込んで用紙の CSS を入れる
// - connect-src: Supabase（https と Realtime の wss）・GAS（script.google.com と、リダイレクト先の script.googleusercontent.com）
// - frame-ancestors は meta では効かないので書かない

/** Supabase の URL から接続先の origin を取る（https の正しい URL の時だけ。それ以外は載せない） */
export function supabaseOrigins(raw: string | undefined): string[] {
  const v = (raw ?? '').trim()
  if (!v) return []
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:' || !/^[a-z0-9.-]+$/i.test(u.host)) return []
    return [`https://${u.host}`, `wss://${u.host}`]
  } catch {
    return []
  }
}

/** CSP の本文を作る */
export function cspContent(supabaseUrl: string | undefined): string {
  const connect = ["'self'", ...supabaseOrigins(supabaseUrl), 'https://script.google.com', 'https://script.googleusercontent.com']
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
}

/** 公開物の index.html の charset の直後（読み込むスクリプトより前）に CSP の meta を入れる */
export function cspPlugin(supabaseUrl: string | undefined): Plugin {
  return {
    name: 'cl-csp-meta',
    apply: 'build',
    transformIndexHtml(html) {
      // URL が渡されているのに通信先へ載せられない形（http・ポート付き等）なら、公開してから通信が全部止まるより先にビルドで止める
      if ((supabaseUrl ?? '').trim() && supabaseOrigins(supabaseUrl).length === 0) {
        throw new Error('VITE_SUPABASE_URL が https のホストだけの形でないため、CSP の通信先に載せられません（https://<ref>.supabase.co の形にしてください）')
      }
      const meta = `<meta http-equiv="Content-Security-Policy" content="${cspContent(supabaseUrl)}" />`
      const marker = /<meta charset="UTF-8"\s*\/?>/i
      if (!marker.test(html)) throw new Error('index.html に charset の meta が見つからないため CSP を入れられません')
      return html.replace(marker, (m) => `${m}\n    ${meta}`)
    },
  }
}

// ── ほかのアプリを開く右上の丸（2026-12-26 本人指示） ─────────────────────────────
// care-tools の共通部品 su-appnav.js を、同じ公開元（th-su.github.io）の隣のフォルダ ../care-tools/ から1本だけ読む。
// 丸を押した時だけ、部品が care-tools のメニューの定義（index.html）と su-menu.js（一覧の絞り込み）を読み、選んだアプリを新しいタブで開く。
// - CSP は変えない（script-src 'self' は同じ公開元の ../care-tools/ を含む）。外の配信元のスクリプトは今までどおり読めない
// - この画面で動くスクリプトは「自分の束」と「care-tools の丸の部品（su-appnav.js・su-menu.js）」の2つ（代表者の決定 2026-12-26）
// - ビルドの時だけ入れる（開発サーバーには隣の care-tools が無い）。defer＝読み込みを待たずに画面を組み立てる。読めなくても画面はそのまま動く
// - 版の文字（?v=）は足した時のままでよい（care-tools の .claude/rules/shared-parts.md）

/** 丸の部品の住所（同じ公開元の隣のフォルダ） */
export const APPNAV_SRC = '../care-tools/su-appnav.js?v=2026-12-26.2'

/** 公開物の index.html の body の終わりに、丸の部品の読み込みを1本入れる */
export function appNavPlugin(): Plugin {
  return {
    name: 'cl-appnav',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: APPNAV_SRC, defer: true }, injectTo: 'body' }]
    },
  }
}

const STAMP = buildStamp()

// base: './' → GitHub Pages のサブパス配信でも相対パスで動作する
export default defineConfig(({ mode }) => ({
  plugins: [react(), versionJsonPlugin(STAMP), cspPlugin(loadEnv(mode, '.', 'VITE_').VITE_SUPABASE_URL), appNavPlugin()],
  base: './',
  define: {
    __CL_BUILD__: JSON.stringify(STAMP),
  },
}))
