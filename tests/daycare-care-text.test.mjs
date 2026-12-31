// デイの個別記録（2026-12-30 本人指示・0078）: 押した言葉から文を作る純ロジックと、画面・保存の決まり。
// 個人情報は置かない（合成の数値IDだけ）。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as C from '../src/lib/daycareCareText.ts'
import * as HV from '../src/lib/historyView.ts'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const all = C.CARE_KINDS.flatMap((k) => C.CARE_GROUPS[k].flatMap((g) => g.chips.map((c) => ({ k, g, pick: `${g.id}.${c.id}` }))))
/** 決まった並びで乱数の代わりにする */
const rng = (seed) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff)

describe('言葉から文を作る', () => {
  it('どの言葉も、1つ押しただけで句点で終わる文になる', () => {
    for (const { k, pick } of all) for (let s = 0; s < 20; s++) {
      const t = C.composeCareText(k, [pick], s)
      assert.match(t, /^[^。、].*[^、。]。$/, `${k} ${pick}: ${t}`)
    }
  })
  it('でたらめに組み合わせても、文がこわれない・長さの上限を超えない（5項目×400通り）', () => {
    const r = rng(7)
    for (const k of C.CARE_KINDS) for (let i = 0; i < 400; i++) {
      let p = []
      for (const g of C.CARE_GROUPS[k]) if (r() < 0.6) p = C.toggleCarePick(k, p, `${g.id}.${g.chips[Math.floor(r() * g.chips.length)].id}`)
      const t = C.composeCareText(k, p, i)
      assert.doesNotMatch(t, /undefined|null|、、|。。|、。|ががが|たた|れれ/, `${k} ${p}: ${t}`)
      // 続く形のまま文が終わっていない（「〜し。」「〜おり。」）
      for (const line of t.split('。').filter((x) => x !== '')) assert.match(line, /(た|実施)$/, line)
      assert.ok([...t].length <= C.CARE_BODY_MAX - C.CARE_FREE_MAX, `${t.length}`)
    }
  })
  it('全部の「いくつでも選べる」言葉を押しても上限に収まる', () => {
    for (const k of C.CARE_KINDS) {
      let p = []
      for (const g of C.CARE_GROUPS[k]) for (const c of g.multi ? g.chips : g.chips.slice(-1)) p = C.toggleCarePick(k, p, `${g.id}.${c.id}`)
      for (let s = 0; s < 30; s++) assert.ok([...C.composeCareText(k, p, s, 'あ'.repeat(C.CARE_FREE_MAX))].length <= C.CARE_BODY_MAX, k)
    }
  })
  it('良い事と注意する事が並ぶ時は「が、」でつなぐ・同じ程度の動作は1つにまとめる', () => {
    for (let s = 0; s < 20; s++) {
      assert.match(C.composeCareText('bath', ['trans.ok', 'hold.shaky'], s), /移乗動作.*が、立位保持.*不安定/)
      assert.match(C.composeCareText('bath', ['trans.ok', 'hold.ok'], s), /移乗動作や立位保持/)
    }
  })
  it('番号で言い回しが変わる。同じ番号なら同じ文・言葉を足しても、前の言葉の言い回しは変わらない', () => {
    const p = ['face.calm', 'part.eager', 'talk.good', 'walk.ok']
    const seen = new Set(Array.from({ length: 40 }, (_, s) => C.composeCareText('behavior', p, s)))
    assert.ok(seen.size >= 15, String(seen.size))
    assert.equal(C.composeCareText('behavior', p, 3), C.composeCareText('behavior', p, 3))
    const a = C.composeCareText('bath', ['call.smooth'], 5)
    assert.ok(C.composeCareText('bath', ['call.smooth', 'skin.ok'], 5).startsWith(a))
  })
  it('前回と同じ文を避ける（pickSeed）。言い回しが1つしか無い時は止まらない', () => {
    const p = ['what.group', 'will.eager']
    const before = C.composeCareText('exercise', p, 0)
    assert.notEqual(C.composeCareText('exercise', p, C.pickSeed('exercise', p, 0, [before])), before)
    assert.equal(C.pickSeed('exercise', [], 4, ['']), 4)
  })
  it('手で打った文は最後にそのまま付く（句点が無ければ付ける）・手で打つだけでも残せる', () => {
    assert.ok(C.composeCareText('meal', ['amt.10'], 0, '37.8℃の発熱あり').endsWith('。37.8℃の発熱あり。'))
    assert.equal(C.composeCareText('meal', [], 0, ' ゴロ音あり。 '), 'ゴロ音あり。')
    assert.equal(C.composeCareText('meal', [], 0), '')
  })
})

describe('押した言葉の扱い', () => {
  it('1つだけの組は入れ替え・いくつでもの組は足す・もう一度押すと外す', () => {
    assert.deepEqual(C.toggleCarePick('bath', ['skin.ok'], 'skin.red'), ['skin.red'])
    assert.deepEqual(C.toggleCarePick('bath', ['spot.back'], 'spot.toe'), ['spot.back', 'spot.toe'])
    assert.deepEqual(C.toggleCarePick('bath', ['skin.ok'], 'skin.ok'), [])
  })
  it('両立しない言葉は外す（できなかった ⇔ 回数・危険行為なし ⇔ 注意する事・昼食の量は1つ）', () => {
    assert.deepEqual(C.toggleCarePick('stand', ['n.20', 'daily.ok'], 'no.refuse'), ['daily.ok', 'no.refuse'])
    assert.deepEqual(C.toggleCarePick('stand', ['no.refuse'], 'n.20'), ['n.20'])
    assert.deepEqual(C.toggleCarePick('behavior', ['risk.none'], 'risk.rise'), ['risk.rise'])
    assert.deepEqual(C.toggleCarePick('behavior', ['risk.rise', 'risk.knee'], 'risk.none'), ['risk.none'])
    assert.deepEqual(C.toggleCarePick('meal', ['amt.m10s8'], 'amt.7'), ['amt.7'])
  })
})

describe('今日の記録から', () => {
  const meal = (m, s, status = 'eaten') => ({ main_amount: m, side_amount: s, status })
  it('昼食の量は記録のとおり（0割・片方だけ・拒食も）', () => {
    assert.equal(C.mealPick(meal(10, 8)), 'amt.m10s8')
    assert.match(C.composeCareText('meal', ['amt.m10s8'], 0), /主食10割・副食8割/)
    assert.match(C.composeCareText('meal', ['amt.m0s0'], 0), /召し上がらなかった/)
    assert.match(C.composeCareText('meal', [C.mealPick(meal(5, null))], 0), /主食5割/)
    assert.equal(C.mealPick(meal(null, null, 'refused')), 'amt.refuse')
    assert.equal(C.mealPick(meal(null, null)), null)
    assert.equal(C.mealPick(null), null)
    assert.equal(C.isCarePick('meal', 'amt.m-s-'), false)
  })
  it('参加した活動だけを言葉にする（見学・不参加・休息は使わない）', () => {
    const a = [{ label: '脳トレ', participation: 'full' }, { label: '歌', participation: 'observed' }, { label: '体操', participation: 'partial' }, { label: '休息', participation: 'full' }]
    assert.deepEqual(C.activityPicks(a), ['act.brain'])
    assert.deepEqual(C.exercisePicks(a), ['what.group'])
    assert.deepEqual(C.exercisePicks([{ label: '体操', participation: 'declined' }]), [])
  })
  it('前回の昼食の量・活動は写さず、今日の記録を使う', () => {
    assert.deepEqual(C.carryPicks('meal', ['amt.m10s10', 'how.self'], ['amt.m5s5']), ['amt.m5s5', 'how.self'])
    assert.deepEqual(C.carryPicks('meal', ['amt.m10s10', 'how.self'], []), ['how.self'])
    assert.deepEqual(C.carryPicks('behavior', ['act.song', 'face.calm'], ['act.brain']), ['act.brain', 'face.calm'])
  })
})

describe('下書きと保存した行', () => {
  const row = (o = {}) => ({ id: 1, resident_id: 1, day: '2026-12-01', kind: 'bath', body: '', choice: { v: 1, p: [], s: 0, f: '', manual: false }, recorded_by: null, rev: 1, ...o })
  it('保存した行を開いただけでは未保存にならない（言い回しの表が後で変わっても、文は保存したまま）', () => {
    const body = C.composeCareText('bath', ['skin.ok'], 3)
    const same = C.draftOfRow(row({ body, choice: { v: 1, p: ['skin.ok'], s: 3, f: '', manual: false } }))
    assert.equal(same.text, null)
    assert.equal(C.isDraftDirty('bath', same), false)
    const old = C.draftOfRow(row({ body: '前の版の言い回し。', choice: { v: 1, p: ['skin.ok'], s: 3, f: '', manual: false } }))
    assert.equal(C.draftText('bath', old), '前の版の言い回し。')
    assert.equal(C.isDraftDirty('bath', old), false)
  })
  it('空の下書きは未保存に数えない', () => {
    assert.equal(C.isDraftDirty('bath', { p: [], s: 0, f: '', text: null, base: null }), false)
    assert.equal(C.isDraftDirty('bath', { p: [], s: 0, f: '', text: ' ', base: null }), false)
    assert.equal(C.isDraftDirty('bath', { p: ['skin.ok'], s: 0, f: '', text: null, base: null }), true)
  })
  it('受信した控えを信じない（知らない言葉・形の違う値は捨てる）', () => {
    assert.deepEqual(C.readCareChoice('bath', { p: ['skin.ok', 'x.y', 3, 'skin.ok'], s: -1, f: 5 }), { v: 1, p: ['skin.ok'], s: 0, f: '', manual: false })
    assert.deepEqual(C.readCareChoice('bath', null).p, [])
  })
  it('前回は項目ごとに、その日より前でいちばん新しい行', () => {
    const l = [row({ id: 1, day: '2026-12-01' }), row({ id: 2, day: '2026-12-03' }), row({ id: 3, day: '2026-12-05' }), row({ id: 4, day: '2026-12-04', resident_id: 2 })]
    assert.equal(C.previousCare(l, 1, '2026-12-05').bath.id, 2)
    assert.equal(C.previousCare(l, 1, '2026-12-05').meal, undefined)
  })
  it('空・500字を超える文は送らない', () => {
    assert.ok(C.careBodyError('  '))
    assert.equal(C.careBodyError('あ'.repeat(500)), null)
    assert.ok(C.careBodyError('あ'.repeat(501)))
  })
})

describe('配線と規律（静的検査）', () => {
  const page = code('../src/pages/DaycareCarePage.tsx')
  const db = read('../src/lib/db.ts')
  const part = db.slice(db.indexOf('// ── デイ（せせらぎ）の個別記録'))
  it('外部へ送らない・端末に残さない・console に出さない', () => {
    for (const s of [page, code('../src/lib/daycareCareText.ts')]) assert.doesNotMatch(s, /fetch\(|https?:|localStorage|sessionStorage|console\./)
  })
  it('保存は入力解禁・rev 照合つき・物理削除なし。連絡帳の表に触れない', () => {
    // 2026-12-31 登録した言葉の保存・外すが加わり、2つずつ増えた（固定し直し・意図は同じ）
    assert.equal((part.match(/await assertKindWritable\('daycare'\)/g) ?? []).length, 4)
    assert.equal((part.match(/\.eq\('rev', base\.rev\)\.is\('deleted_at', null\)/g) ?? []).length, 4)
    assert.doesNotMatch(part, /\.delete\(|daycare_contact_notes|daycare_training_sessions/)
  })
  it('前回から入れるのは下書きだけ（保存を呼ばない）・離れる前に確かめる', () => {
    const f = page.slice(page.indexOf('const fillAll'), page.indexOf('const putRecord'))
    assert.ok(f.length > 100)
    assert.doesNotMatch(f, /saveDaycareCareRecord|save\(/)
    assert.match(page, /registerUnsaved\(\(\) => anyDirtyRef\.current\)/)
  })
  it('入口は今日の画面・活動一括・1人の記録。ルートと画面名', () => {
    const app = code('../src/App.tsx')
    assert.match(app, /<Route path="\/record\/daycare\/notes" element=\{<DaycareCarePage actorId=\{actorId\} staff=\{staff\} \/>\} \/>/)
    assert.match(app, /'\/record\/daycare\/notes'\) return 'デイ 個別記録'/)
    for (const f of ['DaycarePage', 'DaycareActivityBulkPage', 'DaycarePersonPage']) assert.match(code(`../src/pages/${f}.tsx`), /to=\{careNotesPath\(day, today/, f)
  })
  it('デイの画面の上の切り替えで、機能訓練の右に個別記録がある（2026-12-31 本人指示）', () => {
    const s = code('../src/pages/DaycarePage.tsx')
    assert.match(s, /key: 'training'[^\n]*\},\s*\{ key: 'care', to: DAYCARE_CARE_PATH, label: '個別記録', cats: \[\] \},\s*\]/)
  })
  it('変更の記録に読める名前で出る（言葉の控えは出さない）', () => {
    assert.equal(HV.HISTORY_TABLE_LABEL.daycare_care_records, 'デイの個別記録')
    assert.equal(HV.historyColumnLabel('daycare_care_records', 'body'), '文')
    assert.equal(HV.historyColumnLabel('daycare_care_records', 'picks'), null)
    assert.equal(HV.fmtHistoryValue('daycare_care_records', 'kind', 'stand', () => null), '起立訓練')
  })
  it('0078: 項目と上限が画面と同じ・do $$ を使わない・戻しがある', () => {
    const m = read('../supabase/migrations/0078_daycare_care_records.sql')
    assert.ok(m.includes(`check (kind in (${C.CARE_KINDS.map((k) => `'${k}'`).join(', ')}))`))
    assert.match(m, new RegExp(`between 1 and ${C.CARE_BODY_MAX}\\)`))
    assert.doesNotMatch(m.replace(/^--.*$/gm, ''), /do \$\$|drop table/i)
    assert.match(read('../supabase/rollback/0078_back.sql'), /drop table if exists public\.daycare_care_records;/)
  })
})

describe('職員が登録した言葉（2026-12-31 本人指示・0079）', () => {
  const ph = (over = {}) => ({ id: 7, kind: 'bath', label: '入浴剤', texts: ['入浴剤の香りを喜ばれた'], rev: 1, ...over })
  it('登録した文は、決まった言葉の文の後ろ・手で打った文の前に、そのまま1文で入る', () => {
    const t = C.composeCareText('bath', ['skin.ok', 'x.7'], 0, '右肘に小さな傷あり', [ph()])
    assert.ok(t.startsWith(C.composeCareText('bath', ['skin.ok'], 0)))
    assert.ok(t.endsWith('入浴剤の香りを喜ばれた。右肘に小さな傷あり。'))
  })
  it('ほかの項目の登録・外した登録は文に出ない（印は控えに残る）', () => {
    assert.equal(C.composeCareText('meal', ['x.7'], 0, '', [ph()]), '')
    assert.equal(C.composeCareText('bath', ['x.7'], 0, '', []), '')
    assert.deepEqual(C.readCareChoice('bath', { p: ['x.7', 'x.0', 'x.a', 'zz.1'], s: 1 }).p, ['x.7'])
  })
  it('言い方が2つ以上あれば番号で変わり、別の言い方を選べる', () => {
    const l = [ph({ texts: ['一つ目の文', '二つ目の文', '三つ目の文'] })]
    const seen = new Set(Array.from({ length: 60 }, (_, s) => C.composeCareText('bath', ['x.7'], s, '', l)))
    assert.deepEqual([...seen].sort(), ['一つ目の文。', '三つ目の文。', '二つ目の文。'])
    const now = C.composeCareText('bath', ['x.7'], 5, '', l)
    assert.notEqual(C.composeCareText('bath', ['x.7'], C.pickSeed('bath', ['x.7'], 5, [now], '', l), '', l), now)
  })
  it('いくつでも選べ、もう一度押すと外れる', () => {
    const p = C.toggleCarePick('bath', C.toggleCarePick('bath', ['skin.ok'], 'x.7'), 'x.8')
    assert.deepEqual(p, ['skin.ok', 'x.7', 'x.8'])
    assert.deepEqual(C.toggleCarePick('bath', p, 'x.7'), ['skin.ok', 'x.8'])
  })
  it('前回からは今ある登録だけを写す', () => {
    assert.deepEqual(C.carryPicks('bath', ['skin.ok', 'x.7', 'x.8'], [], [ph()]), ['skin.ok', 'x.7'])
    assert.deepEqual(C.carryPicks('bath', ['skin.ok', 'x.7'], []), ['skin.ok'])
  })
  it('登録を直しても・外しても、書き終えた記録の文は変わらない', () => {
    const body = C.composeCareText('bath', ['x.7'], 3, '', [ph()])
    const row = { id: 1, resident_id: 1, day: '2026-12-31', kind: 'bath', body, choice: { v: 1, p: ['x.7'], s: 3, f: '', manual: false }, recorded_by: null, rev: 1 }
    assert.equal(C.draftOfRow(row, [ph()]).text, null)
    for (const l of [[], [ph({ texts: ['直した文'] })]]) {
      const d = C.draftOfRow(row, l)
      assert.equal(C.draftText('bath', d, l), body)
      assert.equal(C.isDraftDirty('bath', d, l), false)
    }
  })
  it('登録の検査: 空・長すぎ・同じ項目の同じ言葉は断る', () => {
    const e = (label, texts, list = [], self = null) => C.carePhraseError({ label, texts }, 'bath', list, self)
    assert.equal(e('入浴剤', ['文']), null)
    assert.ok(e(' ', ['文']))
    assert.ok(e('入浴剤', [' ']))
    assert.ok(e('あ'.repeat(21), ['文']))
    assert.ok(e('入浴剤', ['あ'.repeat(101)]))
    assert.ok(e(' 入浴剤 ', ['文'], [ph()]))
    assert.equal(e('入浴剤', ['文'], [ph()], 7), null)
    assert.equal(e('入浴剤', ['文'], [ph({ kind: 'meal' })]), null)
    assert.deepEqual(C.cleanPhrase(' 入浴剤 ', ['a ', '', 'a', 'b']), { label: '入浴剤', texts: ['a', 'b'] })
  })
  it('0079: 上限が画面と同じ・do $$ と消す処理が無い・戻しがある。変更の記録に読める名前で出る', () => {
    const m = read('../supabase/migrations/0079_daycare_care_phrases.sql')
    assert.ok(m.includes(`check (kind in (${C.CARE_KINDS.map((k) => `'${k}'`).join(', ')}))`))
    assert.match(m, new RegExp(`char_length\\(label\\) between 1 and ${C.CARE_LABEL_MAX}\\)`))
    assert.equal((m.match(new RegExp(`between 1 and ${C.CARE_PHRASE_MAX}\\b`, 'g')) ?? []).length, 3)
    assert.match(m, new RegExp(`cardinality\\(texts\\) between 1 and ${C.CARE_PHRASE_WAYS}\\b`))
    assert.doesNotMatch(m.replace(/^--.*$/gm, ''), /do \$\$|drop table/i)
    assert.match(read('../supabase/rollback/0079_back.sql'), /drop table if exists public\.daycare_care_phrases;/)
    assert.equal(HV.historyColumnLabel('daycare_care_phrases', 'label'), 'ボタンの言葉')
    assert.equal(HV.fmtHistoryValue('daycare_care_phrases', 'texts', ['a', 'b'], () => null), 'a／b')
  })
  it('登録の書きかけは端末に残さず、離れる前に確かめる。外す前に確かめる', () => {
    const page = code('../src/pages/DaycareCarePage.tsx')
    const comp = code('../src/components/DaycareCarePhrases.tsx')
    assert.doesNotMatch(comp, /localStorage|sessionStorage|console\.|fetch\(/)
    assert.match(page, /anyDirtyRef\.current = anyDirty \|\| Object\.values\(forms\)/)
    assert.match(page, /onRemove=\{\(x\) => setAsk\(\{ kind: 'phrase', row: x \}\)\}/)
  })
})
