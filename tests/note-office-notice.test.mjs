// 0072（2026-12-09 本人指示）: 「事務連絡」の印（office_notice）の窓・縦のボタン・分類の窓の印・検索の印の絞り込みと、
// 指示・決定事項の窓の見出しの帯の上の角の丸みを確かめる。架空の値だけ（個人情報なし）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pickOfficeRows } from '../src/lib/decision.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('事務連絡の窓に出す行（pickOfficeRows）', () => {
  it('印のある行だけ・期限なし（古い日も出す）・新しい順（同じ日は書いた時刻の新しい順）', () => {
    const rows = [
      { id: 1, note_on: '2025-01-01', office_notice: true, created_at: '2025-01-01T01:00:00Z' }, // 古くても出す
      { id: 2, note_on: '2026-12-08', office_notice: false, created_at: '2026-12-08T01:00:00Z' }, // 印なし
      { id: 3, note_on: '2026-12-08', office_notice: true, created_at: '2026-12-08T01:00:00Z' },
      { id: 4, note_on: '2026-12-08', office_notice: true, created_at: '2026-12-08T05:00:00Z' },
      { id: 5, note_on: '2026-11-20', office_notice: true, created_at: '2026-11-20T01:00:00Z' },
      { id: 6, note_on: '2026-11-20', created_at: '2026-11-20T01:00:00Z' }, // 分からない＝出さない
    ]
    assert.deepEqual(pickOfficeRows(rows).map((r) => r.id), [4, 3, 5, 1])
  })
})

describe('画面の結線', () => {
  const page = read('src/pages/DailySheetPage.tsx')
  const board = read('src/components/DecisionBoard.tsx')
  const css = read('src/styles/sheet.css')
  const db = read('src/lib/db.ts')
  it('〔指示・決定事項〕の下に〔事務連絡〕の縦のボタンを置き、事務連絡の窓を出す', () => {
    assert.match(page, /<DecisionRailButton onOpen=\{\(\) => setDecisionOpen\(true\)\} \/>\s*\{\/\*[^]*?\*\/\}\s*<OfficeRailButton onOpen=\{\(\) => setOfficeOpen\(true\)\} \/>/)
    assert.match(page, /<DecisionDialog\s+kind="office"\s+open=\{officeOpen\}/)
    // 左の列の上に指示・決定事項・下に事務連絡。枠は右の列で2行ぶん
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-decision-rail \{\s*grid-column: 1;\s*grid-row: 1;/)
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-office-rail \{\s*display: flex;\s*grid-column: 1;\s*grid-row: 2;/)
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-frame \{\s*grid-column: 2;\s*grid-row: 1 \/ span 2;/)
    // 紙には出さない
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-office-rail \{\s*display: none;\s*\}/)
  })
  // 2026-12-09 に #7ceb54 から本人が添えた次の緑 #b2fc86 へ変えた（本人指示）
  it('ボタンの色は本人が添えた緑（#b2fc86）・字は黒（差 4.5:1 以上）', () => {
    assert.match(css, /--dsheet-c-office-bg: #b2fc86;/)
    assert.match(css, /--dsheet-c-office-ink: #111111;/)
  })
  it('分類の窓の〔指示・決定事項〕の下に〔事務連絡〕の印（ロックだけの時も押せる）', () => {
    assert.match(page, /<DecisionToggle[\s\S]*?\/>\s*\{\/\*[^]*?\*\/\}\s*<OfficeToggle\s+value=\{n\.office_notice === true\}[\s\S]*?disabled=\{disabled && ctx\.lockOnly !== true\}[\s\S]*?onChange=\{\(v\) => void onUpdateNote\(n, \{ office_notice: v \}\)\}/)
    // 印だけの更新はロックで止めない（サーバーの notes_lock_guard と同じ）
    assert.match(page, /k === 'decision' \|\| k === 'decision_keep' \|\| k === 'office_notice'/)
  })
  it('窓の見出しの帯は上の角を窓と同じに丸める（指示・決定事項も事務連絡も）', () => {
    assert.match(board, /className=\{`flex flex-wrap items-center justify-between gap-gap rounded-t-lg border-b-2 border-ink \$\{\s*office \? 'dsheet-office-head' : 'dsheet-decision-head'/)
  })
  it('申し送りの列・送れる欄・見た行の欄に office_notice を足す', () => {
    assert.match(db, /decision,decision_keep,office_notice,after16/)
    assert.ok((db.match(/'office_notice',/g) ?? []).length >= 2)
    assert.match(db, /\.eq\('office_notice', true\)/)
  })
  it('検索: 分類の下に印の2つのボタン・選ぶと語が空でも引く・分類と印は「どれか」で合わせる', () => {
    const sp = read('src/pages/SearchPage.tsx')
    assert.match(sp, /<FilterRow label="印">\s*<MarkToggles value=\{marks\} onChange=\{setMarks\} \/>/)
    assert.match(sp, /categories\.length > 0 \|\| marks\.length > 0\)\)\)\) \{/)
    assert.match(sp, /marks: marks\.length > 0 \? marks : undefined,/)
    assert.match(db, /export const NOTE_MARKS = \['decision', 'office_notice'\] as const/)
    assert.match(db, /if \(q === '' && levels\.length === 0 && cats\.length === 0 && marks\.length === 0\) return \[\]/)
    assert.match(db, /else if \(pick\.kind === 'mark'\) query = query\.eq\(pick\.mark, true\)/)
  })
})

// 2026-12-09 本人指示: 事務連絡の行にも薄い緑を敷く（指示・決定事項の行の黄色と同じ仕組み）
describe('事務連絡の行の薄い緑（noteRowHex）', async () => {
  const { OFFICE_ROW_HEX, DECISION_ROW_HEX, noteRowHex } = await import('../src/lib/decision.ts')
  const { colorHexStyle, contrastRatio } = await import('../src/lib/noteColor.ts')
  it('事務連絡の行は薄い緑を選んだ色より先に敷く・両方の印は黄色を先にする・印が無ければ選んだ色のまま', () => {
    assert.equal(noteRowHex({ office_notice: true, color_hex: '#123456' }), OFFICE_ROW_HEX)
    assert.equal(noteRowHex({ decision: true, office_notice: true }), DECISION_ROW_HEX)
    assert.equal(noteRowHex({ office_notice: false, color_hex: '#123456' }), '#123456')
    assert.equal(noteRowHex({ office_notice: false }), null)
  })
  // 2026-12-09 本人指示: 予定の行は事務連絡の印があってもピンクのまま（行の色 pink は 5色の型で敷くので、ここは null を返す）
  it('分類に「予定」がある行は事務連絡の印があっても薄い緑を敷かない', () => {
    assert.equal(noteRowHex({ office_notice: true, categories: ['予定'] }), null)
    assert.equal(noteRowHex({ office_notice: true, categories: ['予定', '体調'] }), null)
    assert.equal(noteRowHex({ office_notice: true, categories: ['体調'] }), OFFICE_ROW_HEX)
    assert.equal(noteRowHex({ office_notice: true, categories: null }), OFFICE_ROW_HEX)
  })
  it('薄い緑の地でも主の字・薄い字は 4.5:1 以上', () => {
    const st = colorHexStyle(OFFICE_ROW_HEX)
    assert.ok(st)
    assert.ok(contrastRatio(OFFICE_ROW_HEX, st['--dsheet-hex-ink']) >= 4.5)
    assert.ok(contrastRatio(OFFICE_ROW_HEX, st['--dsheet-hex-ink2']) >= 4.5)
  })
})
