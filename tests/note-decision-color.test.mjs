// 0071（2026-12-08 本人指示）: 申し送りの自由な色（noteColor.ts）と「指示・決定事項」の窓の決まり（decision.ts）、
// 画面の結線（日報の枠の左のボタン・分類の窓の印・確認欄の「夜勤」の字・余白の詰め）を確かめる。
// 架空の値だけ（個人情報なし）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  COLOR_SWATCHES,
  colorHexLabel,
  colorHexStyle,
  contrastRatio,
  INK_ON_DARK,
  INK_ON_LIGHT,
  inkFor,
  normalizeColorHex,
} from '../src/lib/noteColor.ts'
import { DECISION_DAYS, DECISION_ROW_HEX, decisionSince, decisionUntil, noteRowHex, pickDecisionRows } from '../src/lib/decision.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('自由な色（noteColor）', () => {
  it('#rrggbb の小文字にそろえ、形の違う値は null', () => {
    assert.equal(normalizeColorHex('#A1B2C3'), '#a1b2c3')
    assert.equal(normalizeColorHex(' #ffe066 '), '#ffe066')
    for (const bad of ['#abc', 'red', '#12345g', '', null, undefined, 3, '#1234567']) assert.equal(normalizeColorHex(bad), null)
  })
  it('候補は24色・重複なし・すべて正しい形・文字（濃い字）との差 4.5:1 以上', () => {
    assert.equal(COLOR_SWATCHES.length, 24)
    assert.equal(new Set(COLOR_SWATCHES).size, 24)
    for (const h of COLOR_SWATCHES) {
      assert.equal(normalizeColorHex(h), h)
      assert.ok(contrastRatio(h, INK_ON_LIGHT.ink) >= 4.5, `${h} と濃い字の差`)
      assert.ok(contrastRatio(h, INK_ON_LIGHT.ink2) >= 4.5, `${h} と薄い字（ink2）の差`)
    }
  })
  it('濃い地には明るい字、明るい地には濃い字（どちらも 4.5:1 以上）', () => {
    assert.equal(inkFor('#ffffff'), INK_ON_LIGHT)
    assert.equal(inkFor('#000080'), INK_ON_DARK)
    // 「その他の色」で選べるどの色でも、行の主の字は地との差 4.5:1 以上（真ん中あたりの明るさは黒か白に切り替える）
    for (const h of ['#000000', '#123456', '#ff0000', '#00ff00', '#0000ff', '#808080', '#ffff00', '#ffffff', '#7f7f7f', '#e05050']) {
      assert.ok(contrastRatio(h, colorHexStyle(h)['--dsheet-hex-ink']) >= 4.5, `${h}`)
    }
  })
  it('行の style は地の色と文字の変数を返す。形の違う色は null（塗らない）', () => {
    const st = colorHexStyle('#FFE066')
    assert.equal(st['--dsheet-hex-bg'], '#ffe066')
    assert.equal(st['--dsheet-hex-ink'], INK_ON_LIGHT.ink)
    assert.equal(st['--dsheet-hex-danger'], INK_ON_LIGHT.danger)
    // 字の色の差し替えは画面だけ（紙は地を刷らないので、明るい字にすると白い紙に白い字になる）
    const css = read('src/styles/sheet.css')
    assert.match(css, /@media screen \{\s*\.dsheet-hex-row \{\s*background-color: var\(--dsheet-hex-bg\);\s*--c-ink: var\(--dsheet-hex-ink\);/)
    assert.equal(colorHexStyle('nope'), null)
    assert.equal(colorHexStyle(null), null)
  })
  it('読み上げの名前（候補は色の名前・候補でない色は値）', () => {
    assert.equal(colorHexLabel('#fde2e2'), '赤（ごく淡い）')
    assert.equal(colorHexLabel('#ffffff'), '白')
    assert.equal(colorHexLabel('#123456'), '自由な色 #123456')
  })
})

describe('指示・決定事項の窓（decision）', () => {
  it('期間は今日を含めて7日・保護しない行は記録日＋6日まで', () => {
    assert.equal(DECISION_DAYS, 7)
    assert.equal(decisionSince('2026-12-08'), '2026-12-02')
    assert.equal(decisionSince('2026-03-03'), '2026-02-25')
    assert.equal(decisionUntil('2026-12-02'), '2026-12-08')
  })
  it('印のある行だけ・期間内か保護した行だけ・新しい順（同じ日は書いた時刻の新しい順）', () => {
    const rows = [
      { id: 1, note_on: '2026-12-01', decision: true, decision_keep: false, created_at: '2026-12-01T01:00:00Z' }, // 期間外
      { id: 2, note_on: '2026-11-20', decision: true, decision_keep: true, created_at: '2026-11-20T01:00:00Z' }, // 保護
      { id: 3, note_on: '2026-12-08', decision: true, decision_keep: false, created_at: '2026-12-08T01:00:00Z' },
      { id: 4, note_on: '2026-12-08', decision: true, decision_keep: false, created_at: '2026-12-08T05:00:00Z' },
      { id: 5, note_on: '2026-12-05', decision: false, decision_keep: true, created_at: '2026-12-05T01:00:00Z' }, // 印なし
      { id: 6, note_on: '2026-12-02', decision: true, decision_keep: false, created_at: '2026-12-02T01:00:00Z' }, // 期間の初日
    ]
    assert.deepEqual(
      pickDecisionRows(rows, '2026-12-02').map((r) => r.id),
      [4, 3, 6, 2],
    )
  })
})

describe('画面の結線', () => {
  const page = read('src/pages/DailySheetPage.tsx')
  const css = read('src/styles/sheet.css')
  it('日報の枠の左に縦長のボタンを置き、窓を出す', () => {
    assert.match(page, /<div className="dsheet-frame-wrap">\s*<DecisionRailButton/)
    assert.match(page, /<DecisionDialog\s/)
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-decision-rail \{\s*display: flex;[\s\S]*?writing-mode: vertical-rl;/)
    // 紙には出さない（@media screen の外では隠す）
    assert.match(css, /\.dsheet-frame-wrap > \.dsheet-decision-rail \{\s*display: none;\s*\}/)
  })
  it('分類の窓に印のボタン・色の窓に自由な色をつなぐ', () => {
    assert.match(page, /<DecisionToggle[\s\S]*?disabled=\{disabled && ctx\.lockOnly !== true\}[\s\S]*?onChange=\{\(v\) => void onUpdateNote\(n, v \? \{ decision: true \} : \{ decision: false, \.\.\.\(n\.decision_keep \? \{ decision_keep: false \} : \{\}\) \}\)\}/)
    assert.equal((page.match(/onPickHex=\{/g) ?? []).length, 3)
  })
  it('確認欄に「夜勤」の字を出さない', () => {
    const rc = read('src/components/DailyReadCheck.tsx')
    assert.doesNotMatch(rc, />夜勤<\/span>/)
  })
  it('余白の詰めは画面だけ（main 4px・表題行 4px・空の入力中の行は詰める）', () => {
    assert.match(css, /main:has\(\.dsheet-frame\) \{\s*padding-top: var\(--sp-1\);/)
    assert.match(css, /\.dsheet-stack > p\[data-presence-empty\] \{\s*display: none;/)
    assert.match(read('src/components/presence.tsx'), /data-presence-empty=\{text === null \? '' : undefined\}/)
  })
  it('申し送りの列に3列を足し、送れる欄にも足す', () => {
    const db = read('src/lib/db.ts')
    // 0072（2026-12-09）で事務連絡の印 office_notice を decision_keep の後に足した
    assert.match(db, /color,color_hex,decision,decision_keep,office_notice,after16/)
    for (const f of ['color_hex', 'decision', 'decision_keep']) {
      assert.ok((db.match(new RegExp(`'${f}',`, 'g')) ?? []).length >= 2, f)
    }
  })
})

describe('指示・決定事項の見た目（2026-12-08 本人指示の2回目）', () => {
  it('印の付いた行は明るい黄色を敷き、選んだ色より先に当てる。印の無い行は選んだ自由な色のまま', () => {
    assert.equal(noteRowHex({ decision: true, color_hex: '#123456' }), DECISION_ROW_HEX)
    assert.equal(noteRowHex({ decision: false, color_hex: '#123456' }), '#123456')
    assert.equal(noteRowHex({ decision: false }), null)
    // 明るい黄色の地でも主の字は 4.5:1 以上（暗い表示でも行の字は地に合わせる）
    assert.ok(contrastRatio(DECISION_ROW_HEX, colorHexStyle(DECISION_ROW_HEX)['--dsheet-hex-ink']) >= 4.5)
    const daily = read('src/pages/DailySheetPage.tsx')
    assert.match(daily, /colorHexStyle\(noteRowHex\(first\)\)/)
    assert.match(daily, /colorHexStyle\(noteRowHex\(n\)\) !== null/)
  })
  // 色は本人が添えた黄色（2026-12-09 に #ffeb3b から #ffff54 へ本人指示で変えた）
  it('縦のボタンと窓の見出しは明るい黄色', () => {
    assert.match(read('src/styles/sheet.css'), /--dsheet-c-decision-bg: #ffff54;/)
  })
  it('窓は広く（約2.2倍）、body の直下に描く（外の覆いが画面全体に届く＝外を押すと閉じる）', () => {
    const src = read('src/components/DecisionBoard.tsx')
    // 0072（2026-12-09）で事務連絡と同じ部品にしたので、窓の名前は種類から決める（指示・決定事項は今までどおり）
    assert.match(src, /label=\{title\} wide>/)
    assert.match(src, /const title = office \? '事務連絡' : '指示・決定事項'/)
    assert.match(src, /createPortal\(/)
    assert.match(src, /document\.body,/)
    assert.match(read('src/components/ui.tsx'), /wide \? 'max-w-\[61\.5rem\]'/)
  })
  it('窓の行は勤務の区分・記入者を出さず、1行目に入居者（大きく太字）・右端に期限と〔保護〕、2行目に本文（3回目の指示）', () => {
    const src = read('src/components/DecisionBoard.tsx')
    assert.doesNotMatch(src, /SHIFT_LABEL/)
    assert.doesNotMatch(src, /16時以降/)
    assert.doesNotMatch(src, /reporterText|記入 \{/)
    assert.match(src, /<div className="flex flex-wrap items-center gap-gap">\s*<p className="min-w-\[8em\] flex-1 break-words text-lg font-bold text-ink">\{targetLabel\(n\.resident_id\)\}<\/p>\s*<span className="shrink-0 text-sm text-ink2">[\s\S]*?まで表示[\s\S]*?<\/span>\s*\{onJumpNote \? \([\s\S]*?\) : null\}\s*\{office \? \([\s\S]*?\) : \(\s*<button[\s\S]*?dsheet-decision-keep[\s\S]*?<\/button>\s*\)\}\s*<\/div>\s*<p className="whitespace-pre-wrap break-words text-base text-ink">\s*<RichText text=\{n\.body\} \/>\s*<\/p>/)
  })
  it('縦のボタンを左へ寄せる（左の余白 4px・画面だけ）', () => {
    assert.match(read('src/styles/sheet.css'), /@media screen \{\s*\.dsheet-stack > \.dsheet-frame-wrap \{\s*margin-left: calc\(4px - var\(--sp-4, 1rem\)\);/)
  })
})

describe('16時以降の帯の水色と、セルの中の改行（2026-12-08 本人指示・4回目と5回目）', () => {
  it('帯の地は #5796f2・字 #14191f（4.5:1 以上）・画面だけ（紙はピンク）', () => {
    assert.ok(contrastRatio('#5796f2', '#14191f') >= 4.5)
    assert.match(read('src/styles/sheet.css'), /@media screen \{\s*\.dsheet-title-late \{\s*background: #5796f2;\s*color: #14191f;/)
  })
  it('16時以降の欄の帯にだけ当て、記載の行は日勤の欄と同じ（行に地の色を敷かない・5回目の指示）', () => {
    const src = read('src/pages/DailySheetPage.tsx')
    assert.match(src, /late: 'dsheet-title-note dsheet-title-late',/)
    assert.equal((src.match(/tone="late"/g) ?? []).length, 1)
    assert.match(src, /title="日勤申し送り（16時以降）"\s*tone="late"/)
    assert.doesNotMatch(src, /baseHex|AFTER16_ROW_HEX/)
  })
  it('改行のセルは Enter・return だけで改行し、⌘/Ctrl+Enter で確定（1行のセルは Enter で確定のまま）', () => {
    const src = read('src/components/sheet.tsx')
    assert.match(src, /if \(e\.key === 'Enter'\) \{[\s\S]*?if \(multiline && !\(e\.metaKey \|\| e\.ctrlKey\)\) return\s*e\.preventDefault\(\)\s*finish\(true, true\)/)
    assert.doesNotMatch(src, /multiline && e\.shiftKey/)
  })
})

describe('色を敷いた行の字の色（2026-12-08 反証レビューの4件）', () => {
  it('候補の24色・指示決定事項の黄色のどれでも、行の中の字の色（薄い字・注意・保存の一言を含む）は全部 4.5:1 以上', () => {
    for (const hex of [...COLOR_SWATCHES, DECISION_ROW_HEX]) {
      const st = colorHexStyle(hex)
      for (const k of ['ink', 'ink2', 'ink3', 'danger', 'link', 'ok', 'warn']) {
        assert.ok(contrastRatio(st['--dsheet-hex-bg'], st[`--dsheet-hex-${k}`]) >= 4.5, `${hex} の ${k}`)
      }
    }
  })
  it('画面の地を自分で敷く部品・まとめた行の5色の記録は、元の字の色に戻す（暗い表示で読めなくならない）', () => {
    const css = read('src/styles/sheet.css')
    assert.match(css, /\.dsheet-hex-row :is\(\.cl-color-pop, \.cl-modal-root, \.bg-surface, \.dsheet-own-color\) \{[^}]*--c-ink: var\(--dsheet-base-ink\);[^}]*--c-ok: var\(--dsheet-base-ok\);[^}]*--c-warn: var\(--dsheet-base-warn\);/)
    assert.match(css, /\.dsheet-hex-row \{[^}]*--c-ok: var\(--dsheet-hex-ok\);[^}]*--c-warn: var\(--dsheet-hex-warn\);/)
    assert.match(read('src/pages/DailySheetPage.tsx'), /n\.color \? ` \$\{NOTE_COLOR_CLASS\[n\.color\]\} dsheet-own-color`/)
  })
})

describe('指示・決定事項の〔リンク〕（2026-12-08 本人指示・6回目）', () => {
  it('〔保護〕の左に〔リンク〕を置き、押すと窓を閉じてその記事へ移る', () => {
    const src = read('src/components/DecisionBoard.tsx')
    assert.match(src, /まで表示`\}\s*<\/span>\s*\{onJumpNote \? \([\s\S]*?onClose\(\)\s*onJumpNote\(n\)[\s\S]*?リンク\s*<\/button>\s*\) : null\}\s*\{office \? \([\s\S]*?\) : \(\s*<button\s*type="button"\s*aria-pressed=\{keep\}/)
  })
  it('日報は記事の行（cl-note-row-日-番号）を待って中ほどへ送る・ほかの日なら先にその日へ移る', () => {
    const src = read('src/pages/DailySheetPage.tsx')
    assert.match(src, /onJumpNote=\{\(n\) => goDecisionNote\(n\.note_on, n\.id\)\}/)
    assert.match(src, /const here = visibleDays\.includes\(noteDay\)/)
    assert.match(src, /if \(!here\) goDay\(noteDay\)/)
    assert.match(src, /document\.getElementById\(`cl-note-row-\$\{j\.noteDay\}-\$\{j\.noteId\}`\)/)
    assert.match(src, /el\.scrollIntoView\(\{ block: 'center', inline: 'nearest' \}\)/)
    assert.match(read('src/styles/sheet.css'), /\.dsheet-jump-hit \{\s*outline: 3px solid var\(--c-ink\);/)
  })
})

describe('日付バーの〔今日〕（2026-12-08 本人指示・7回目）', () => {
  it('「今日へ」を「今日」にし、今日を見ている時も出す（紙は今日以外の時だけ）', () => {
    const src = read('src/pages/DailySheetPage.tsx')
    assert.doesNotMatch(src, />\s*今日へ\s*</)
    assert.doesNotMatch(src, /\{day !== today && \(\s*<button/)
    const btns = src.match(/className=\{`dsheet-today-btn min-h-tap shrink-0 rounded-md px-3 text-base font-bold\$\{day === today \? ' print:hidden' : ''\}`\}\s*>\s*今日\s*<\/button>/g) ?? []
    assert.equal(btns.length, 2)
  })
  it('今日を見ている時に押すと今日の頭へ送る（日付バーは goBarDay を通す）', () => {
    const src = read('src/pages/DailySheetPage.tsx')
    assert.match(src, /const goBarDay = useCallback\(\s*\(next: string\) => \{\s*if \(next === day\) scrollToDay\(next\)\s*else goDay\(next\)/)
    assert.equal((src.match(/onGo=\{goBarDay\}/g) ?? []).length, 2)
  })
  it('青い太枠・青い字（明るい・暗い表示とも 4.5:1 以上）', () => {
    const css = read('src/styles/sheet.css')
    assert.match(css, /\.dsheet-today-btn \{\s*border: 3px solid var\(--dsheet-today-ink\);\s*color: var\(--dsheet-today-ink\);/)
    assert.ok(contrastRatio('#0057d9', '#ffffff') >= 4.5)
    assert.ok(contrastRatio('#8ab4ff', '#1a2127') >= 4.5)
  })
})

describe('与薬・入浴の〔今日〕も申送と同じ見た目（2026-12-08 本人指示・8回目）', () => {
  for (const [p, what] of [['src/pages/MedRecordPage.tsx', '与薬'], ['src/pages/BathRecordPage.tsx', '入浴']]) {
    it(`${what}: 名前は「今日」・青い太枠・青い字`, () => {
      const src = read(p)
      assert.doesNotMatch(src, />\s*今日へ\s*</)
      assert.match(src, new RegExp(`aria-label="今日の${what}の記録を見る"[\\s\\S]*?className="dsheet-today-btn min-h-tap rounded-md bg-surface px-3 text-base font-bold"\\s*>\\s*今日\\s*</button>`))
    })
  }
})
