// 事故・ヒヤリハットの入力の文章の欄の音声入力（2026-11-29 代表者「推奨どおり、事故報告にも音声入力を付けて」）。
// 実行: npm test。画面のコードを読んで、決まりが崩れていないかを確かめる（個人情報は置かない）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const form = read('../src/pages/IncidentFormPage.tsx')
const btn = read('../src/components/VoiceInputButton.tsx')

describe('事故報告の音声入力', () => {
  it('文章の欄（TextArea）は全部、音声入力の値を受け取る', () => {
    const uses = form.match(/<TextArea\b[^>]*?(\/>|>)/gs) ?? []
    assert.ok(uses.length >= 9, `TextArea の数 ${uses.length}`)
    for (const u of uses) assert.match(u, /voice=\{voice\}/)
  })
  it('旗と言い換え表は画面で1回だけ読み、入力できない間は止める', () => {
    assert.match(form, /p \?\?= fetchVoiceInputSettings\(\)/)
    assert.match(form, /off: !editable/)
    assert.match(form, /disabled=\{voice\.off\}/)
    assert.equal((form.match(/fetchVoiceInputSettings\(/g) ?? []).length, 1)
  })
  it('欄へはフォーカスを移さずに入れ、前の文が描画される前の次の文でも前の文を消さない', () => {
    assert.match(form, /insertDictation\(cur, s, e, text\)/)
    assert.match(form, /pending\.base !== pending\.body/)
    assert.doesNotMatch(form.slice(form.indexOf('function TextArea('), form.indexOf('function DateField(')), /\.focus\(/)
  })
  it('同時に聞くのは1つの欄だけ（別の欄を押したら前の欄のマイクを放す）', () => {
    assert.match(btn, /let activeRelease/)
    assert.match(btn, /if \(activeRelease !== null && activeRelease !== release\) activeRelease\(\)/)
  })
  it('短い表示では、説明の長い1行は聞いている間だけ出す（申送の本文は今までどおり）', () => {
    assert.match(btn, /\(!compact \|\| on\) &&/)
    assert.match(form, /loadSettings=\{voice\.load\} compact/)
    assert.doesNotMatch(read('../src/pages/NoteFormPage.tsx'), /<VoiceInputButton[^>]*compact/)
  })
})
