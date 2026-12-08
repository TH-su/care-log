// 申し送りの本文の太字・斜体（2026-12-08 本人指示）。印の読み書き（lib/richText.ts）と、画面の結線を確かめる。
// 架空の文だけ（個人情報なし）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { hasRich, parseRich, plainText, toggleRich } from '../src/lib/richText.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('印の読み取り（parseRich・plainText）', () => {
  it('印の無い文は1つの文字の塊のまま', () => {
    assert.deepEqual(parseRich('架空の申し送り'), [{ t: 'text', s: '架空の申し送り' }])
    assert.equal(hasRich('架空の申し送り'), false)
    assert.equal(plainText('架空の申し送り'), '架空の申し送り')
  })
  it('**太字** と __斜体__', () => {
    assert.deepEqual(parseRich('朝は**必ず**確認'), [
      { t: 'text', s: '朝は' },
      { t: 'b', c: [{ t: 'text', s: '必ず' }] },
      { t: 'text', s: '確認' },
    ])
    assert.deepEqual(parseRich('__要注意__'), [{ t: 'i', c: [{ t: 'text', s: '要注意' }] }])
    assert.equal(plainText('朝は**必ず**__確認__'), '朝は必ず確認')
  })
  it('太字の中に斜体（入れ子）・改行をまたぐ組', () => {
    assert.deepEqual(parseRich('**大事な__点__です**'), [
      { t: 'b', c: [{ t: 'text', s: '大事な' }, { t: 'i', c: [{ t: 'text', s: '点' }] }, { t: 'text', s: 'です' }] },
    ])
    assert.equal(plainText('**1行目\n2行目**'), '1行目\n2行目')
  })
  it('組にならない印・空の印・今ある記号の形はそのまま文字（消さない）', () => {
    for (const s of ['**だけ', '途中__', '****', '＊印あり＊', '*一つ星*', 'a*b', '//', '※', '__**', '***']) {
      assert.equal(plainText(s), s, s)
    }
    assert.equal(plainText('**a__b**c__'), 'a__bc__')
  })
  it('どんな値でも例外を出さない（文字以外・とても長い・深い入れ子）', () => {
    for (const v of [null, undefined, 3, {}, '']) assert.deepEqual(parseRich(v), [])
    assert.equal(plainText(null), '')
    const deep = '**'.repeat(50) + 'x' + '**'.repeat(50)
    assert.doesNotThrow(() => parseRich(deep))
    const long = '**太**'.repeat(5000)
    assert.equal(plainText(long), '太'.repeat(5000))
  })
})

describe('選んだ文字に印を付ける・外す（toggleRich）', () => {
  it('選んだ範囲を囲み、選び直す範囲は中の文字', () => {
    assert.deepEqual(toggleRich('朝は必ず確認', 2, 4, 'b'), { value: '朝は**必ず**確認', start: 4, end: 6 })
    assert.deepEqual(toggleRich('朝は必ず確認', 2, 4, 'i'), { value: '朝は__必ず__確認', start: 4, end: 6 })
  })
  it('もう一度押すと外す（中の文字を選んだ時も、印ごと選んだ時も）', () => {
    assert.deepEqual(toggleRich('朝は**必ず**確認', 4, 6, 'b'), { value: '朝は必ず確認', start: 2, end: 4 })
    assert.deepEqual(toggleRich('朝は**必ず**確認', 2, 8, 'b'), { value: '朝は必ず確認', start: 2, end: 4 })
  })
  it('何も選んでいない時は印の組を入れて間にカーソル・前後の空白は印の外', () => {
    assert.deepEqual(toggleRich('あい', 1, 1, 'b'), { value: 'あ****い', start: 3, end: 3 })
    assert.deepEqual(toggleRich('a 必ず b', 1, 5, 'b'), { value: 'a **必ず** b', start: 4, end: 6 })
  })
  it('範囲が逆・はみ出しでも壊れない', () => {
    assert.deepEqual(toggleRich('あいう', 3, 1, 'b'), { value: 'あ**いう**', start: 3, end: 5 })
    assert.doesNotThrow(() => toggleRich('あ', -5, 99, 'i'))
  })
})

describe('画面の結線', () => {
  it('申送の本文のセル（2か所）は rich・登録の画面は〔太字〕〔斜体〕と ⌘/Ctrl+B・I', () => {
    const daily = read('src/pages/DailySheetPage.tsx')
    assert.equal((daily.match(/multiline\n\s*\/\/ 太字・斜体[^\n]*\n\s*rich\n/g) ?? []).length, 2)
    const form = read('src/pages/NoteFormPage.tsx')
    assert.match(form, /<RichTools\s*areaRef=\{bodyRef\}/)
    assert.match(form, /richKeyKind\(e\)/)
  })
  it('セルは表示で RichText・編集中は〔太字〕〔斜体〕と ⌘/Ctrl+B・I（変換中は効かせない）', () => {
    const sheet = read('src/components/sheet.tsx')
    assert.match(sheet, /\{rich \? <RichText text=\{text\} \/> : text\}/)
    assert.match(sheet, /\{rich \? <RichTools areaRef=\{areaRef\} onChange=\{setRichDraft\}/)
    assert.match(sheet, /const rk = rich && !e\.nativeEvent\.isComposing \? richKeyKind\(e\) : null/)
    const tools = read('src/components/RichText.tsx')
    // ボタンを押しても入力欄から焦点を外さない（外れると改行のセルが確定して閉じる）
    assert.equal((tools.match(/onPointerDown=\{\(e\) => e\.preventDefault\(\)\}/g) ?? []).length, 2)
    assert.doesNotMatch(tools.replace(/^\s*\/\/.*$/gm, ''), /dangerouslySetInnerHTML|innerHTML/)
    // 紙では太さ・斜めを付けない（印刷の行の折り返し・ページ数を今までのまま）
    assert.match(tools, /className="rt-b print:\[font-weight:inherit\]"/)
    assert.match(tools, /className="rt-i print:\[font-style:inherit\]"/)
  })
  it('本文をそのまま描く所が残っていない（印が生で見えない）', () => {
    const files = []
    const walk = (d) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (p.endsWith('.tsx')) files.push(p)
      }
    }
    walk(new URL('../src', import.meta.url).pathname)
    const bad = []
    for (const p of files) {
      const s = readFileSync(p, 'utf8')
      for (const m of s.matchAll(/(?<!=)\{[A-Za-z_.?]*(?:\bbody|Body)\}/g)) {
        if (/document\.body|ids\.body|\{body\}|\{(?:initial|default)Body\}/.test(m[0])) continue
        bad.push(`${p.split('/src/')[1]}: ${m[0]}`)
      }
      // 切り詰め（slice）する前に印を外す
      for (const m of s.matchAll(/\b(?:n|note|it|row)\.body\.slice\(/g)) bad.push(`${p.split('/src/')[1]}: ${m[0]}`)
    }
    assert.deepEqual(bad, [])
  })
  it('検索は印を外して比べる', () => {
    assert.match(read('src/lib/noteSearch.ts'), /normalizeSearchText\(plainText\(p\)\)/)
  })
})

describe('反証レビューの指摘（2026-12-08）', () => {
  it('「*」「_」が3つ以上続く所・英数字に挟まれた「__」は文字のまま', () => {
    for (const s of ['______', '*'.repeat(10), '*****', 'a__init__b', '記入欄＿＿＿', '***強調***']) {
      assert.equal(plainText(s), s, s)
    }
  })
  it('ボタンで続けて太字にした形（**甲****乙**）は2つの組', () => {
    assert.equal(plainText('**大事な****申し送り**'), '大事な申し送り')
    assert.equal(parseRich('**甲****乙**').length, 2)
  })
  it('何も選ばずに2回押すと組を外す', () => {
    const once = toggleRich('あい', 1, 1, 'b')
    assert.deepEqual(toggleRich(once.value, once.start, once.end, 'b'), { value: 'あい', start: 1, end: 1 })
  })
  it('太字の中の斜体を選んで太字を押すと、外側の太字だけを外す（斜体は残る）', () => {
    let r = toggleRich('abc', 0, 3, 'b')
    r = toggleRich(r.value, r.start, r.end, 'i')
    assert.equal(r.value, '**__abc__**')
    r = toggleRich(r.value, r.start, r.end, 'b')
    assert.deepEqual(r, { value: '__abc__', start: 2, end: 5 })
    assert.equal(plainText(r.value), 'abc')
  })
  it('組をまたいだ選び方は何もしない（本文を崩さない）', () => {
    const v = '**abc** def'
    assert.deepEqual(toggleRich(v, 4, 11, 'i'), { value: v, start: 4, end: 11 })
  })
  it('Mac・iPad は ⌘ だけ（Ctrl+B は1文字戻るのまま）・ほかは Ctrl だけ', async () => {
    const src = read('src/components/RichText.tsx')
    assert.match(src, /const mod = apple \? e\.metaKey && !e\.ctrlKey : e\.ctrlKey && !e\.metaKey/)
    // 日報のセルは Tab でボタンへ移らない（セルが閉じて焦点を失わない）
    assert.equal((src.match(/tabIndex=\{skipTab \? -1 : undefined\}/g) ?? []).length, 2)
    assert.match(read('src/components/sheet.tsx'), /<RichTools areaRef=\{areaRef\} onChange=\{setRichDraft\} skipTab/)
  })
  it('デイの印の「直されました」・直す案は印を外した本文で比べる', () => {
    const a = read('src/components/DaycareNoteMark.tsx')
    assert.match(a, /isStale\(plainText\(live\.note\.body\), text\)/)
    assert.match(a, /fixProposal\(plainText\(live\.note\.body\), text\)/)
    const b = read('src/components/DaycareNoteMarkDay.tsx')
    assert.equal((b.match(/markDiffers\(rec\.kind, plainText\(live\.note\.body\), text\)/g) ?? []).length, 2)
    assert.match(b, /markFixProposal\(rec\.kind, plainText\(live\.note\.body\), text\)/)
  })
})
