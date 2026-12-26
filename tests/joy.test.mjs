// 彩りと小さな動き（2026-12-26 本人の指示「記録していて楽しめる色合いや小さめのアニメーション」「挙動が遅くならないことを前提」）の決まりを固定する。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const css = read('../src/styles/joy.css')
/** コメントを外した本体 */
const body = css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('彩りと小さな動き（joy.css）', () => {
  it('画面だけに効かせる（紙は変えない）: 一番外の規則は全部 @media screen', () => {
    let depth = 0
    let top = ''
    const tops = []
    for (const ch of body) {
      if (ch === '{') {
        if (depth === 0) tops.push(top.trim())
        depth++
        top = ''
      } else if (ch === '}') {
        depth--
        top = ''
      } else if (depth === 0) top += ch
    }
    assert.ok(tops.length >= 2)
    for (const t of tops) assert.match(t, /^@media screen\b/, t)
  })

  it('動きは「視差効果を減らす」を選んでいない端末だけ（animation・transition は prefers-reduced-motion: no-preference の中だけ）', () => {
    const i = body.indexOf('@media screen and (prefers-reduced-motion: no-preference)')
    assert.ok(i > 0)
    assert.doesNotMatch(body.slice(0, i), /animation|transition|@keyframes/)
  })

  it('遅くしない: 動かすのは透明度と transform だけ・長さは 0.25 秒まで・繰り返さない', () => {
    const frames = [...body.matchAll(/@keyframes [\w-]+ \{([\s\S]*?\})\s*\}/g)].map((m) => m[1])
    assert.ok(frames.length >= 2)
    // 選んだ印のボタンを弾ませない（画面を開いた時に、選んである全部のボタンがいっせいに動くため）
    assert.doesNotMatch(body, /aria-pressed[^{]*\{[^}]*animation/)
    for (const f of frames) {
      const props = [...f.matchAll(/([a-z-]+):/g)].map((m) => m[1])
      for (const p of props) assert.ok(p === 'opacity' || p === 'transform', p)
    }
    for (const m of body.matchAll(/(\d+)ms/g)) assert.ok(Number(m[1]) <= 250, m[0])
    assert.doesNotMatch(body, /infinite|will-change|filter:|backdrop/)
    // transition も並べ直しを起こさない物だけ
    for (const m of body.matchAll(/transition:([^;]+);/g)) assert.doesNotMatch(m[1], /\ball\b|width|height|margin|padding|top|left/)
  })

  it('色はトークンだけ（色の直書きをしない）', () => {
    assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })

  it('入口ごとの色のトークンは、明るい表示・暗い表示（設定で選んだ時・OS に合わせる時）の3か所にある', () => {
    const tokens = read('../src/styles/tokens.css')
    for (const name of ['daily', 'vitals', 'meals', 'karte', 'daycare', 'alerts', 'search', 'timeline', 'record', 'etc']) {
      assert.equal([...tokens.matchAll(new RegExp(`--c-nav-${name}:`, 'g'))].length, 3, name)
    }
  })

  it('殻（App.tsx）: 左の列と下のタブの項目に入口の色の印を付け、joy.css を読み込む', () => {
    const app = read('../src/App.tsx')
    assert.equal([...app.matchAll(/className=\{`cl-nav cl-nav-\$\{item\.view\} /g)].length, 2)
    assert.match(read('../src/main.tsx'), /import '\.\/styles\/joy\.css'/)
  })

  it('デイ 1人の記録: 氏名の隣からその方のカルテへ行ける（名簿に居る方だけ・押す所は 44px）', () => {
    const page = read('../src/pages/DaycarePersonPage.tsx')
    assert.match(page, /\{resident \? \(\s*<Link to=\{`\/karte\/\$\{residentId\}`\} className="[^"]*min-h-tap[^"]*">\s*カルテ/)
    assert.match(page, /<div className="dc-person mx-auto /)
  })
})
