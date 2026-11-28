// 事故・ヒヤリハットとデイの連絡帳の文章の欄の音声入力（2026-11-29 代表者「推奨どおり、事故報告にも／デイの連絡帳にも音声入力を付けて」）。
// 実行: npm test。画面のコードを読んで、決まりが崩れていないかを確かめる（個人情報は置かない）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const form = read('../src/pages/IncidentFormPage.tsx')
const contact = read('../src/pages/DaycareContactPage.tsx')
const dialog = read('../src/components/DaycareContactSectionDialog.tsx')
const ins = read('../src/components/VoiceInsertButton.tsx')
const btn = read('../src/components/VoiceInputButton.tsx')

describe('文章の欄の音声入力（事故報告・デイの連絡帳）', () => {
  it('事故報告の文章の欄（TextArea）は全部、音声入力の値を受け取り、共通の部品で入れる', () => {
    const uses = form.match(/<TextArea\b[^>]*?(\/>|>)/gs) ?? []
    assert.ok(uses.length >= 9, `TextArea の数 ${uses.length}`)
    for (const u of uses) assert.match(u, /voice=\{voice\}/)
    assert.match(form, /<VoiceInsertButton[\s\S]*?targetId=\{id\}[\s\S]*?disabled=\{voice\.off\}/)
    assert.match(form, /off: !editable/)
  })
  it('デイの連絡帳の一覧の欄と項目ごとの窓にも付き、入力できない時は止め、字数の上限を渡す', () => {
    assert.match(contact, /<VoiceInsertButton[\s\S]*?targetId=\{id\}[\s\S]*?onChange=\{\(v\) => onInput\(key, v\)\}[\s\S]*?disabled=\{!notesWritable \|\| busy\}[\s\S]*?maxLength=\{max\}/)
    assert.match(dialog, /<VoiceInsertButton[\s\S]*?targetId=\{id\}[\s\S]*?onChange=\{\(v\) => onInput\(f, v\)\}[\s\S]*?disabled=\{!inputsOn\}[\s\S]*?maxLength=\{CONTACT_SECTION_MAX\}/)
  })
  it('旗と言い換え表は画面（窓）で1回だけ読む', () => {
    for (const src of [form, contact, dialog]) {
      assert.match(src, /useMemo\(\(\) => onceVoiceLoader\(fetchVoiceInputSettings\), \[\]\)/)
      assert.equal((src.match(/fetchVoiceInputSettings\(/g) ?? []).length, 0)
    }
    assert.match(ins, /p \?\?= load\(\)/)
  })
  it('入れ方: カーソルの位置・前の文を消さない・手で直したら控えを捨てる・触っていない欄は末尾・上限を超えない・フォーカスを移さない', () => {
    assert.match(ins, /insertDictation\(cur, s, e, add\)/)
    assert.match(ins, /pending\.base !== pending\.body/)
    assert.match(ins, /addEventListener\('input', onInput\)/)
    assert.match(ins, /lastRef\.current = null/)
    assert.match(ins, /el\.value === cur && placedRef\.current/)
    assert.match(ins, /if \(room <= 0\) return/)
    assert.match(ins, /next\.body\.length > max\) return/)
    assert.doesNotMatch(ins, /\.focus\(/)
  })
  it('同時に聞くのは1つの欄だけ（別の欄を押したら、聞き取り中の文を前の欄に入れてからマイクを放す）', () => {
    assert.match(btn, /let activeRelease/)
    assert.match(btn, /if \(activeRelease !== null && activeRelease !== handOver\) activeRelease\(\)/)
    const h = btn.slice(btn.indexOf('const handOver'), btn.indexOf('const release'))
    assert.match(h, /tidyDictation\(pending, termsRef\.current\)/)
    const a = h.indexOf('onTextRef.current(text)')
    const b = h.indexOf('releaseRef.current()')
    assert.ok(a >= 0 && b >= 0 && a < b)
  })
  it('入力できなくなった時も、聞き取り中の文を入れてから放す', () => {
    assert.match(btn, /if \(disabled\) handOver\(\)/)
  })
  it('聞き取り中（止めた後に最後の文を待つ間を含む）は、4つの画面とも保存せずに知らせる（反証レビュー 2026-11-29）', () => {
    assert.match(btn, /setLive\(liveId, state === 'starting' \|\| state === 'listening' \|\| state === 'stopping'\)/)
    assert.match(btn, /useEffect\(\(\) => \(\) => setLive\(liveId, false\), \[liveId\]\)/)
    const note = read('../src/pages/NoteFormPage.tsx')
    for (const [name, src] of [['事故報告', form], ['連絡帳', contact], ['連絡帳の窓', dialog], ['申送', note]]) {
      assert.match(src, /if \(voiceActiveNow\(\)\) \{[\s\S]{0,120}VOICE_LIVE_MSG/, name)
    }
    // 保存の守りは、保存の中身を作るより前
    const sv = form.slice(form.indexOf('async function save('))
    assert.ok(sv.indexOf('voiceActiveNow()') < sv.indexOf('const next: FormState'))
  })
  it('字数の上限で切る時は、2つで1字の文字を割らない', () => {
    assert.match(ins, /for \(const ch of add\)/)
  })
  it('前に入れた控えを使うのは、入れてから短い間だけ', () => {
    assert.match(ins, /Date\.now\(\) - pending\.at < VOICE_PENDING_MS/)
  })
  it('申送の本文は今までどおり（短い表示にしない・手で直したら控えを捨てる）', () => {
    const note = read('../src/pages/NoteFormPage.tsx')
    assert.doesNotMatch(note, /<VoiceInputButton[^>]*compact/)
    assert.match(note, /voiceLast\.current = null/)
    assert.match(ins, /compact = true/)
    assert.match(btn, /if \(ready\.standalone && compact\) return null/)
    assert.match(btn, /\(!compact \|\| on\) &&/)
  })
})
