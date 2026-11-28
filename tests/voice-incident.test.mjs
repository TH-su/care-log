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
    assert.match(btn, /if \(activeRelease !== null && activeRelease !== handOver\) activeRelease\(\)/)
  })
  it('別の欄へ移る時は、聞き取り中の文を前の欄に入れてからマイクを放す（反証レビュー 2026-11-29）', () => {
    const h = btn.slice(btn.indexOf('const handOver'), btn.indexOf('const release'))
    assert.match(h, /tidyDictation\(pending, termsRef\.current\)/)
    assert.match(h, /onTextRef\.current\(text\)/)
    assert.ok(h.indexOf('onTextRef.current(text)') < h.indexOf('releaseRef.current()'))
  })
  it('手で直したら前に音声で入れた控えを捨てる（消した文が次の音声で戻らない・事故報告と申送の両方）', () => {
    assert.match(form, /lastRef\.current = null/)
    assert.match(read('../src/pages/NoteFormPage.tsx'), /voiceLast\.current = null/)
  })
  it('一度も触っていない欄は末尾に足し、短い表示ではホーム画面の案内を欄ごとに繰り返さない', () => {
    assert.match(form, /el\.value === cur && placedRef\.current/)
    assert.match(btn, /if \(ready\.standalone && compact\) return null/)
  })
  it('短い表示では、説明の長い1行は聞いている間だけ出す（申送の本文は今までどおり）', () => {
    assert.match(btn, /\(!compact \|\| on\) &&/)
    assert.match(form, /loadSettings=\{voice\.load\} compact/)
    assert.doesNotMatch(read('../src/pages/NoteFormPage.tsx'), /<VoiceInputButton[^>]*compact/)
  })
})
