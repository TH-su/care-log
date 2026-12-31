// デイ 4項目の表（2026-12-26 本人の指示「バイタル・機能訓練・食事・排泄の4項目を同じ画面に・未入力だけ目立つ・入力済みはグレー・水分は別」）。
// 実行: npm test（node --experimental-strip-types --test "tests/**/*.test.mjs"）
//
// 1. 純ロジック（src/lib/daycareFour.ts）: 1人の残り（fourRemaining＝バイタル・機能訓練・食事のうち未入力の項目・最大3。来所前と休みの方は数えない・
//    排泄は数えない）・上の札の数（fourCounts）・絞り込み（fourFilterMatch）・氏名の欄の「残り n」／「済」（fourNameLine）・排泄の回数の文
//    （excretionCountText）・特記の鍵と文（specialNoteKey・parseSpecialNoteKey・specialNoteError・specialNoteWithPhrase・specialNoteShort・specialNotesOf）
// 2. 静的検査: 見た目は共通の定数だけ（未入力の方の氏名の欄＝薄い赤（blank-name-bg と ink）・グレー＝surface2 と ink3・色の直書きなし）・機能訓練は読むだけ（保存の処理を写さない・
//    押すと機能訓練の画面へ）・排泄は読むだけ・特記は今ある申し送りの保存（insertNote）だけ・読み取りは表の表示を待たせない
// 個人情報は置かない（利用者は数値IDだけ・文は架空）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
/** 行コメントと複数行コメントを除いた本文 */
const code = (p) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

// どちらも import を持たない純関数のファイル（そのまま読み込める）
const F = await import('../src/lib/daycareFour.ts')
const R = await import('../src/lib/daycareRoutes.ts')

const rem = (p) => F.fourRemaining({ arrived: true, vitalBlank: 0, trainingFilled: true, lunchBlank: 0, ...p })

describe('1人の残り（fourRemaining）', () => {
  it('到着した方: バイタル・機能訓練・食事のうち未入力の項目を数える（最大3）。欄の数ではなく項目の数', () => {
    assert.deepEqual(rem({}), { vitals: false, training: false, meals: false, count: 0, unknown: false })
    assert.deepEqual(rem({ vitalBlank: 5, trainingFilled: false, lunchBlank: 2 }), { vitals: true, training: true, meals: true, count: 3, unknown: false })
    // バイタルが1欄でも空なら1項目・5欄とも空でも1項目
    assert.equal(rem({ vitalBlank: 1 }).count, 1)
    assert.equal(rem({ vitalBlank: 5 }).count, 1)
    assert.deepEqual(rem({ lunchBlank: 1 }), { vitals: false, training: false, meals: true, count: 1, unknown: false })
    assert.deepEqual(rem({ trainingFilled: false }), { vitals: false, training: true, meals: false, count: 1, unknown: false })
  })
  it('来所前・休み・入院中の方は null（黒くしない・数えない）', () => {
    assert.equal(F.fourRemaining({ arrived: false, vitalBlank: 5, trainingFilled: false, lunchBlank: 2 }), null)
    for (const s of ['present', 'left']) assert.equal(F.fourArrived(s), true, s)
    for (const s of ['planned', 'absent', 'hospital', 'none', '', null, undefined]) assert.equal(F.fourArrived(s), false, String(s))
  })
  it('読めていない項目（null）は数えない（読み取りを待つ間・読めない時に「未」と言わない）', () => {
    assert.deepEqual(F.fourRemaining({ arrived: true, vitalBlank: null, trainingFilled: null, lunchBlank: null }), { vitals: false, training: false, meals: false, count: 0, unknown: true })
    // 2026-12-26 反証レビュー: 読めていない項目がある間は「済」と言い切らない（「確認中」）
    assert.equal(F.fourNameLine(rem({ trainingFilled: null })), '確認中')
    assert.equal(F.fourNameLine(rem({})), '済')
    assert.equal(F.fourNameLine(rem({ trainingFilled: null, vitalBlank: 2 })), '残り 1')
    assert.equal(rem({ trainingFilled: null, vitalBlank: 2 }).count, 1)
    assert.equal(rem({ vitalBlank: Number.NaN }).count, 0)
  })
  it('排泄は項目に無い（「未」にしない・残りに数えない）', () => {
    assert.deepEqual([...F.FOUR_ITEMS], ['vitals', 'training', 'meals'])
    assert.deepEqual(Object.keys(rem({})).sort(), ['count', 'meals', 'training', 'unknown', 'vitals'])
  })
})

describe('上の札（fourCounts・fourFilterMatch）と氏名の欄（fourNameLine）', () => {
  const rows = [rem({}), rem({ vitalBlank: 3 }), rem({ vitalBlank: 5, trainingFilled: false, lunchBlank: 2 }), rem({ lunchBlank: 1 }), null, null]
  it('札は5つ（全員・未入力だけ・バイタル・機能訓練・食事）。全員＝並べる方の数・ほかは残っている方の数（来所前の方は入れない）', () => {
    assert.deepEqual([...F.FOUR_FILTERS], ['all', 'blank', 'vitals', 'training', 'meals'])
    assert.deepEqual({ ...F.FOUR_FILTER_LABEL }, { all: '全員', blank: '未入力だけ', vitals: 'バイタル', training: '機能訓練', meals: '食事' })
    assert.deepEqual(F.fourCounts(rows), { all: 6, blank: 3, vitals: 2, training: 1, meals: 2 })
    assert.deepEqual(F.fourCounts([]), { all: 0, blank: 0, vitals: 0, training: 0, meals: 0 })
  })
  it('絞り込み: 全員は誰でも出す・ほかは、その項目が残っている到着した方だけ。札の数と出る行の数は同じ', () => {
    for (const f of F.FOUR_FILTERS) assert.equal(rows.filter((r) => F.fourFilterMatch(f, r)).length, F.fourCounts(rows)[f], f)
    assert.equal(F.fourFilterMatch('all', null), true)
    assert.equal(F.fourFilterMatch('blank', null), false)
    assert.equal(F.fourFilterMatch('vitals', rem({ lunchBlank: 2 })), false)
    assert.equal(F.fourFilterMatch('blank', rem({})), false)
  })
  it('氏名の欄の2段目: 未入力が残れば「残り n」・全部済んだら「済」・来所前と休みの方は出さない（今の表示のまま）', () => {
    assert.equal(F.fourNameLine(rem({ vitalBlank: 5, trainingFilled: false, lunchBlank: 2 })), '残り 3')
    assert.equal(F.fourNameLine(rem({ lunchBlank: 1 })), '残り 1')
    assert.equal(F.fourNameLine(rem({})), '済')
    assert.equal(F.fourNameLine(null), null)
  })
})

describe('排泄の回数の文（excretionCountText）', () => {
  it('「尿2 便1」。片方だけならその方だけ・どちらも無ければ「—」（「未」と言わない）', () => {
    assert.equal(F.excretionCountText({ urine: 2, stools: [{}] }), '尿2 便1')
    assert.equal(F.excretionCountText({ urine: 3, stools: [] }), '尿3')
    assert.equal(F.excretionCountText({ urine: 0, stools: [{}, {}] }), '便2')
    assert.equal(F.excretionCountText({ urine: 0, stools: [] }), '—')
    assert.equal(F.excretionCountText(null), '—')
    assert.equal(F.excretionCountText(undefined), '—')
    assert.doesNotMatch(F.excretionCountText({ urine: 0, stools: [] }), /未/)
  })
})

describe('特記（決まった文・鍵・欄に出す形）', () => {
  const day = '2026-12-26'
  it('決まった文は5つ（食欲なし・入浴中止・早退・体調不良・転倒なし）', () => {
    assert.deepEqual([...F.SPECIAL_NOTE_PHRASES], ['食欲なし', '入浴中止', '早退', '体調不良', '転倒なし'])
  })
  it('鍵は「dcsp:<日>:<利用者>:<token>」（記録の印の鍵 dcn: と別の頭）。形の違う値では作らない・読まない', () => {
    assert.equal(F.specialNoteKey(day, 12, 'ab3'), 'dcsp:2026-12-26:12:ab3')
    assert.ok(F.specialNoteKey(day, 12, 'ab3').startsWith(F.specialNoteDayPrefix(day)))
    assert.deepEqual(F.parseSpecialNoteKey('dcsp:2026-12-26:12:ab3'), { day, residentId: 12 })
    for (const bad of [['2026-12-6', 1, 'a'], [day, 0, 'a'], [day, 1.5, 'a'], [day, 1, ''], [day, 1, 'A:B']]) assert.throws(() => F.specialNoteKey(...bad), String(bad))
    for (const bad of ['dcn:2026-12-26:12:vital:0-ab3', 'dcsp:2026-12-26:0:ab3', 'dcsp:2026-12-26:x:ab3', 'dcsp:2026-12-26:12', ' dcsp:2026-12-26:12:ab3', '', null, undefined]) assert.equal(F.parseSpecialNoteKey(bad), null, String(bad))
  })
  it('文の検査: 空は送らない・100字まで・前後の空白だけ落とす（中身は書き換えない）', () => {
    assert.equal(F.specialNoteError(''), '特記の文を選ぶか、書いてください。')
    assert.equal(F.specialNoteError('  　 '.replace('　', ' ')), '特記の文を選ぶか、書いてください。')
    assert.equal(F.specialNoteError('食欲なし'), null)
    assert.equal(F.specialNoteError('あ'.repeat(F.SPECIAL_NOTE_MAX)), null)
    assert.equal(F.specialNoteError('あ'.repeat(F.SPECIAL_NOTE_MAX + 1)), '特記は 100 字までで入れてください。')
    assert.equal(F.normalizeSpecialNote('  早退 14時 '), '早退 14時')
    assert.equal(F.normalizeSpecialNote('   '), null)
  })
  it('決まった文を押した時: 空なら入れる・同じ文は重ねない・ほかの文があれば「・」でつなぐ', () => {
    assert.equal(F.specialNoteWithPhrase('', '食欲なし'), '食欲なし')
    assert.equal(F.specialNoteWithPhrase('食欲なし', '食欲なし'), '食欲なし')
    assert.equal(F.specialNoteWithPhrase('食欲なし', '早退'), '食欲なし・早退')
    assert.equal(F.specialNoteWithPhrase('食欲なし・早退', '早退'), '食欲なし・早退')
    assert.equal(F.specialNoteWithPhrase(' 昼から眠そう ', '体調不良'), '昼から眠そう・体調不良')
  })
  it('欄に出す形: 決まった文（4字）はそのまま・長い文は先頭の4字＋「…」（特記の列を広げない）', () => {
    assert.equal(F.SPECIAL_NOTE_SHOWN, 4)
    for (const p of F.SPECIAL_NOTE_PHRASES) assert.equal(F.specialNoteShort(p), p)
    assert.equal(F.specialNoteShort('食欲なし・早退'), '食欲なし…')
    assert.equal(F.specialNoteShort('昼から\n眠そう'), '昼から …')
  })
  it('その日・その方の特記だけを拾う（取り消した行・ほかの方・ほかの日・記録の印の申し送りは入れない）', () => {
    const rows = [
      { clientKey: 'dcsp:2026-12-26:1:a1', deleted: false, body: '食欲なし', residentId: 1 },
      { clientKey: 'dcsp:2026-12-26:1:a2', deleted: true, body: '早退', residentId: 1 },
      { clientKey: 'dcsp:2026-12-26:2:a3', deleted: false, body: '体調不良', residentId: 2 },
      { clientKey: 'dcsp:2026-12-25:1:a4', deleted: false, body: '入浴中止', residentId: 1 },
      { clientKey: 'dcn:2026-12-26:1:vital:0-a5', deleted: false, body: 'バイタルの申し送り', residentId: 1 },
      // 鍵の方と行の方が食い違う行は信じない
      { clientKey: 'dcsp:2026-12-26:1:a6', deleted: false, body: '転倒なし', residentId: 2 },
      { clientKey: null, deleted: false, body: '手で書いた申し送り', residentId: 1 },
      { clientKey: 'dcsp:2026-12-26:1:a7', deleted: false, body: ' 昼から眠そう ', residentId: 1 },
    ]
    assert.deepEqual(F.specialNotesOf(rows, day, 1), ['食欲なし', '昼から眠そう'])
    assert.deepEqual(F.specialNotesOf(rows, day, 2), ['体調不良'])
    assert.deepEqual(F.specialNotesOf(rows, day, 3), [])
  })
})

describe('道（機能訓練の画面・今日の一覧）', () => {
  it('機能訓練の欄の行き先は、機能訓練の画面の道（trainingPath）と同じ（今日は日付なし・ほかの日は ?day=）', () => {
    assert.equal(R.DAYCARE_TRAINING_PATH, '/record/daycare/training')
    assert.equal(R.trainingRoutePath('2026-12-26', '2026-12-26'), '/record/daycare/training')
    assert.equal(R.trainingRoutePath('2026-12-25', '2026-12-26'), '/record/daycare/training?day=2026-12-25')
    // 機能訓練の画面の道の決め方と同じ式（画面は変えていない）
    const t = code('../src/pages/DaycareTrainingPage.tsx')
    assert.match(t, /export function trainingPath\(day: string, today: string\): string \{\s*return `\/record\/daycare\/training\$\{day === today \? '' : `\?day=\$\{day\}`\}`\s*\}/)
    assert.match(code('../src/lib/daycareRoutes.ts'), /export function trainingRoutePath\(day: string, today: string\): string \{\s*return `\$\{DAYCARE_TRAINING_PATH\}\$\{day === today \? '' : `\?day=\$\{day\}`\}`\s*\}/)
    assert.equal(R.DAYCARE_TODAY_PATH, '/record/daycare')
  })
})

describe('静的検査: 4項目の欄（DaycareFourColumns.tsx）', () => {
  const four = code('../src/pages/DaycareFourColumns.tsx')
  const lib = code('../src/lib/daycareFour.ts')
  const screen = code('../src/pages/DaycareVitalsMealsPage.tsx')
  const lunch = code('../src/pages/DaycareLunchColumns.tsx')
  it('見た目は共通の定数だけ: 未入力の方の氏名の欄＝薄い赤（2026-12-31 本人の指示・それまでは黒地に白）・入力済み＝グレー（surface2・ink3）。色・幅・文字の大きさを直書きしない', () => {
    assert.match(lib, /export const FOUR_BLANK_NAME_CLS = 'bg-blank-name-bg text-ink'/)
    assert.match(lib, /export const FOUR_DONE_CLS = 'bg-surface2 text-ink3'/)
    for (const [k, p] of Object.entries({ four, screen, lunch })) {
      assert.doesNotMatch(p, /bg-ink\b|bg-blank-name-bg text-ink|bg-surface2 text-ink3'/, `${k}: 定数を使う・黒地は無い`)
      assert.doesNotMatch(p, /\[#[0-9a-fA-F]{3,8}\]|\b(w|h|min-w|max-w|text|p[xytblr]?|m[xytblr]?)-\[[^\]]+\]/, `${k}: 直書きなし`)
    }
    assert.doesNotMatch(four, /animate-|transition|console\./)
  })
  it('グレーの字と地の差は 4.5:1 以上（ink3 と surface2・このアプリの配色 data-ds="ops" の明るい表示と暗い表示）', () => {
    const css = read('../src/styles/tokens.css')
    const lum = (hex) => {
      const n = hex.length === 4 ? [...hex.slice(1)].map((c) => parseInt(c + c, 16)) : [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
      const [r, g, b] = n.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
    // このアプリは index.html の data-ds="ops" だけを使う。ops の区画（明るい表示・暗い表示・OS に合わせる時の暗い表示）ごとに、同じ区画の2色を比べる
    assert.match(read('../index.html'), /<html lang="ja" data-ds="ops">/)
    const blocks = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((m) => /\[data-ds="ops"\]/.test(m[1]) && /--c-ink3:/.test(m[2]) && /--c-surface2:/.test(m[2]))
    assert.ok(blocks.length >= 2, `ops の区画 ${blocks.length}`)
    for (const m of blocks) {
      const ink3 = /--c-ink3:\s*(#[0-9a-fA-F]{6})/.exec(m[2])[1]
      const s2 = /--c-surface2:\s*(#[0-9a-fA-F]{6})/.exec(m[2])[1]
      assert.ok(ratio(ink3, s2) >= 4.5, `${ink3} と ${s2}＝${ratio(ink3, s2).toFixed(2)}`)
    }
  })
  it('2026-12-31 の新しい地（来た人の緑・未入力の氏名の薄い赤）と、その上の字の差は 4.5:1 以上。来た人の緑は知らせの緑（ok-bg）より濃い', () => {
    const css = read('../src/styles/tokens.css')
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
    const val = (body, k) => new RegExp(`--c-${k}:\\s*(#[0-9a-fA-F]{6})`).exec(body)?.[1]
    const pick = (re) => [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((m) => re.test(m[2]))
    const olds = pick(/--c-came-bg:/).map((m) => [val(m[2], 'came-bg'), val(m[2], 'blank-name-bg')])
    assert.equal(olds.length, 4, '明・暗・OS の暗・印刷')
    const ops = pick(/--c-ink3:/).filter((m) => /\[data-ds="ops"\]/.test(m[1]))
    const [light, dark] = [olds[0], olds[1]]
    assert.deepEqual([olds[2], olds[3]], [dark, light])
    for (const m of ops) {
      const isDark = lum(val(m[2], 'surface2')) < 0.2
      const [came, name] = isDark ? dark : light
      for (const k of ['ink', 'ink2']) {
        const c = val(m[2], k)
        assert.ok(ratio(c, came) >= 4.5, `${k} ${c} と ${came}＝${ratio(c, came).toFixed(2)}`)
      }
      assert.ok(ratio(val(m[2], 'ink'), name) >= 4.5, `ink と ${name}`)
      const ok = val(m[2], 'ok-bg')
      if (ok !== undefined && !isDark) assert.ok(lum(came) < lum(ok), `${came} は ${ok} より濃い`)
    }
  })
  // 2026-12-26 本人の指示「機能訓練もこの表の中で入力できるようにして」による固定し直し:
  // 欄は機能訓練の画面へのリンクではなく、その場の小さな窓を開くボタン。保存の処理はこの表に写さず、機能訓練の画面の「1人分だけの窓の形」を使う
  it('機能訓練: 欄を押すとその場の小さな窓（画面は移らない）。保存の処理を写して持たない・読み込みは押した時だけ', () => {
    assert.match(four, /fetchTrainingSessions\(/)
    const writes = four.match(/\b(save\w+|insert\w+|update\w+|delete\w+|softDelete\w+|upsert\w+|discard\w+)\(/g) ?? []
    // saveNote は特記の窓の〔申し送りにする〕（中で呼ぶのは insertNote だけ）。機能訓練の書き込みはこのファイルに無い
    // 2026-12-31 特記の取り消し（固定し直し・仕様の変更）: 特記の窓の〔取り消す〕で、日報と同じ deleteNote を呼ぶ（取り消しの処理を写して持たない）
    assert.deepEqual([...new Set(writes.map((w) => w.slice(0, -1)))].sort(), ['deleteNote', 'insertNote', 'saveNote'], '書くのは特記の申し送り（残す・取り消す）だけ')
    assert.doesNotMatch(four, /supabase|\.from\(|\.rpc\(/)
    // 機能訓練の画面は、欄を押した時に初めて読み込む（先に丸ごと読み込まない＝表の表示を遅くしない）
    assert.doesNotMatch(four, /from '\.\/DaycareTrainingPage'/)
    assert.match(four, /const TrainingEmbed = lazy\(\(\) => import\('\.\/DaycareTrainingPage'\)\.then\(\(m\) => \(\{ default: m\.DaycareTrainingPage \}\)\)\)/)
    assert.match(four, /trainFor !== null && trainFor\.d === day \? \(\s*<Suspense/, '窓は開いている時だけ置く')
    assert.match(four, /<TrainingEmbed staff=\{staff\} actorId=\{actorId\} embed=\{\{ residentId: trainFor\.rid, day: trainFor\.d, onClose: closeTraining, onSaved: reload, show \}\} \/>/)
    // 欄はリンクではなくボタン（画面を移らない）。どの状態の欄も同じ窓を開く・読み上げは「機能訓練を入力：〇〇さん」
    const cell = four.slice(four.indexOf('const trainingCells = '), four.indexOf('const trainingDialog ='))
    assert.ok(cell.length > 500)
    assert.doesNotMatch(cell, /<Link|<a /)
    assert.doesNotMatch(four, /trainingRoutePath/)
    assert.match(cell, /const label = `機能訓練を入力：\$\{name\}さん`/)
    assert.equal((cell.match(/<button type="button" onClick=\{\(\) => openTraining\(rid\)\}/g) ?? []).length, 5)
    assert.equal((cell.match(/min-h-tap w-full/g) ?? []).length, 5, '押す所は 44px 以上・欄の幅いっぱい')
    // 未入力は白い地に太字の「未」・記録済みはグレー（記録済みも押すと直せる）
    assert.match(cell, /<td className="px-1 py-1">\s*<button type="button" onClick=\{\(\) => openTraining\(rid\)\} aria-label=\{`\$\{label\}（未入力）`\}/)
    assert.match(cell, /<td className=\{`px-1 py-1 \$\{FOUR_DONE_CLS\}`\}>\s*<button type="button" onClick=\{\(\) => openTraining\(rid\)\} title=\{`\$\{program\}／\$\{who\}`\}/)
    // 窓を閉じた時（保存できた時も）に今日分を読み直す・日が替わったら窓を閉じる
    assert.match(four, /const closeTraining = useCallback\(\(\) => \{\s*setTrainFor\(null\)\s*void loadTraining\(dayRef\.current\)\s*\}, \[loadTraining\]\)/)
    assert.match(four, /useEffect\(\(\) => \{\s*setTrainFor\(null\)\s*\}, \[day\]\)/)
  })
  it('機能訓練の画面の「1人分だけの窓の形」（embed）: 画面の保存の処理をそのまま使い、見出し・表・配置は出さない', () => {
    const tp = code('../src/pages/DaycareTrainingPage.tsx')
    assert.match(tp, /export interface DaycareTrainingEmbed \{\s*residentId: number\s*day: string\s*onClose: \(\) => void\s*onSaved\?: \(\) => void\s*show\?: \(text: string, undo\?: \(\) => void\) => void\s*\}/)
    assert.match(tp, /const day = embed !== undefined \? embed\.day : readPersonDay\(search\.get\('day'\), today\)/)
    const block = tp.slice(tp.indexOf('const rid = embed.residentId'), tp.lastIndexOf('{header}'))
    assert.ok(block.length > 1000, '窓の形の区画がある')
    // 見出し・対象者の表・職員の配置を出さない／書き込みの関数を直接呼ばない（画面の押す所の関数だけ）
    assert.doesNotMatch(block, /\{header\}|<table|h-staffing|DaycareNav|addStaffing|removeStaffing/)
    assert.doesNotMatch(block, /insertTrainingSession|updateTrainingSession|softDeleteTrainingSession/)
    assert.match(block, /onClick=\{\(\) => void quickDone\(rid\)\}/)
    assert.match(block, /onClick=\{\(\) => openNew\(rid, 'partial'\)\}/)
    assert.match(block, /onClick=\{\(\) => openNew\(rid, 'cancelled'\)\}/)
    assert.match(block, /onClick=\{\(\) => openRow\(s\)\}/)
    // 〔完了〕は窓の先頭（説明より前）・押せる条件は表の行と同じ
    assert.ok(block.indexOf('quickDone(rid)') < block.indexOf('記録済み'), '押す所が先')
    assert.equal((block.match(/disabled=\{!canWrite \|\| busy \|\| waiting\}/g) ?? []).length, 3)
    // 小窓は画面と同じ中身（editorPane）・書きかけの確かめ（tryClose）を通す・取り消しの確かめの間は窓を重ねない
    // 2026-12-31 案A（固定し直し・意図は同じ）: 前回の配置を写す確かめの窓を出している間も、この窓を畳む（窓を2つ重ねない）
    assert.match(block, /<ModalShell open=\{delSession === null && copyAsk === null\} label=\{`\$\{name\}さんの機能訓練`\} onClose=\{ed !== null \? tryClose : closeEmbed\}>/)
    assert.match(block, /\{ed !== null \? \(\s*editorPane\s*\) : \(/)
    assert.match(block, /\{delSessionDialog\}/)
    assert.match(block, /<Link to=\{trainingPath\(day, today\)\}[^>]*>\s*機能訓練の画面を開く<span aria-hidden="true"> ›<\/span>/)
    // 画面の小窓も同じ中身を使う（二重に持たない）
    assert.match(tp, /<ModalShell open=\{ed !== null\} label=\{ed\?\.row === null \? '機能訓練を記録する' : '機能訓練の記録'\} onClose=\{tryClose\}>\s*\{editorPane\}\s*<\/ModalShell>/)
    // 保存できたら窓を閉じる（〔完了〕の1回押し・小窓の保存）。知らせは呼び出し元へ
    assert.match(tp, /const show = embed\?\.show \?\? showHere/)
    const saveNew = tp.slice(tp.indexOf('const saveNew = async'), tp.indexOf('const saveEditor = async'))
    assert.equal((saveNew.match(/embed\?\.onClose\(\)/g) ?? []).length, 2, '保存できた・送信待ちの2か所で閉じる（先の記録があった時は閉じない）')
    assert.match(tp, /embed\.show\?\.\(r === 'queued' \? queuedMsg\(\)\.text : '直しました。'\)\s*embed\.onClose\(\)/)
    // ルートの画面は embed を渡さない（今の動きのまま）
    assert.match(code('../src/App.tsx'), /<DaycareTrainingPage actorId=\{actorId\} staff=\{staff\} \/>/)
  })
  it('排泄: 読むだけ（全員分を1回）。「未」にしない・黒くしない。読めない時はその列に「読めません」（ほかの列は動く）', () => {
    assert.equal((four.match(/fetchExcretion\(/g) ?? []).length, 1)
    assert.match(four, /ex\.status === 'ok' \? \(exText\.get\(rid\) \?\? '—'\) : ex\.status === 'loading' \? '…' : ex\.status === 'unconfigured' \? '—' : '読めません'/)
    const cell = four.slice(four.indexOf('const excretionCells = '), four.indexOf('const [role, setRole]'))
    assert.ok(cell.length > 200)
    assert.doesNotMatch(cell, /FOUR_BLANK_NAME_CLS|未/)
    assert.match(cell, /開く<span aria-hidden="true"> ›<\/span>/)
    // 画面は排泄を残りに数えない（数える材料は バイタル・機能訓練・昼食 の3つだけ）
    assert.match(screen, /fourRemaining\(\{\s*arrived: fourArrived\(r\.state\),\s*vitalBlank,\s*trainingFilled: four\.trainingFilledOf\(r\.residentId\),\s*lunchBlank: lunchReady \? lunch\.fourBlankOf\(r\.residentId\) : null,\s*\}\)/)
  })
  it('特記: 小さな窓（ui.tsx の ModalShell）で決まった文か自由文 → 今ある申し送りの保存（insertNote・鍵は specialNoteKey）。新しい表・列は使わない', () => {
    assert.match(four, /import \{[^}]*\bModalShell\b[^}]*\} from '\.\.\/components\/ui'/)
    assert.match(four, /\{SPECIAL_NOTE_PHRASES\.map\(\(p\) => \{/)
    assert.match(four, /const clientKey = specialNoteKey\(d, rid, token\)\s*const res = await insertNote\(\s*\{\s*note_on: d,\s*shift: 'daycare' as const,[\s\S]{0,700}?\},\s*\{ clientKey \},\s*\)/)
    assert.match(four, /maxLength=\{SPECIAL_NOTE_MAX\}/)
    // 今日の特記がある方は注意の地（warn-bg）に注意の字（warn）
    assert.match(four, /<td className="bg-warn-bg px-1 py-1">/)
    assert.match(four, /text-left text-sm font-bold text-warn"/)
    assert.match(four, /\{specialNoteShort\(all\)\}/)
    // その日の申し送りは、今ある印の読み取り（1日1本）の結果をもらう（特記のために読み取りを増やさない）
    assert.match(screen, /dayNotes: marks\.dayNotes,\s*reloadNotes: marks\.reload,/)
    assert.doesNotMatch(four, /fetchDaycareDayNotes\(/)
  })
  it('表の表示は機能訓練・排泄の読み取りを待たない（読んでいる間は「…」。待つのはバイタルと昼食だけ＝今までどおり）', () => {
    assert.match(four, /const word = tr === null \? '…' : tr\.missing \? '—' : '読めません'/)
    assert.doesNotMatch(screen, /four\.(loading|ready)/)
    assert.match(screen, /<LoadingBlock label="デイのバイタルと昼食を読み込んでいます…" \/>/)
  })
  it('上の札: 5つ・押している札は aria-pressed・数は氏名の欄と同じ薄い赤（0 は薄く）。水分は「水分は別の画面 ›」', () => {
    assert.match(screen, /<div className="flex flex-wrap gap-gap" role="group" aria-label="表示する方を絞る">\s*\{FOUR_FILTERS\.map\(\(f\) => \{/)
    assert.match(screen, /onClick=\{\(\) => setFourFilter\(f\)\}\s*aria-pressed=\{on\}/)
    assert.match(screen, /<span className=\{`rounded px-1\.5 font-num text-sm font-bold \$\{FOUR_BLANK_NAME_CLS\}`\}>\{n\}<\/span>/)
    assert.match(screen, /<span className=\{`font-num text-sm \$\{on \? '' : 'text-ink3'\}`\}>0<\/span>/)
    assert.match(screen, /'inline-flex min-h-tap items-center gap-1\.5 rounded border border-primary bg-primary px-3 text-base font-bold text-primary-ink'/)
    assert.match(screen, /水分は別の画面<span aria-hidden="true"> ›<\/span>/)
    // 絞り込みの間も、テンキーで入れている方・さわっている方の行は残す（入力の途中で行が消えない）
    assert.match(screen, /shownRows\.filter\(\(r\) => fourFilterMatch\(fourFilter, remOf\.get\(r\.residentId\) \?\? null\) \|\| r\.residentId === active\?\.residentId \|\| r\.residentId === heldId\)/)
  })
})

// 2026-12-26 反証レビューの直しの固定
describe('反証レビューの直し（2026-12-26）', () => {
  const LUNCHSRC = readFileSync(new URL('../src/pages/DaycareLunchColumns.tsx', import.meta.url), 'utf8')
  const PAGESRC = readFileSync(new URL('../src/pages/DaycareVitalsMealsPage.tsx', import.meta.url), 'utf8')
  const FOURSRC = readFileSync(new URL('../src/pages/DaycareFourColumns.tsx', import.meta.url), 'utf8')
  it('昼食が外出・入院の記録の方は、この表の「残り」では入力済み（未入力のまま残り続けない）。今日の画面の数え方（blankOf）は変えない', () => {
    assert.match(LUNCHSRC, /const fourBlankOf = \(rid: number\) => \{\s*const m = mealShownFor\(targetOf\(rid\)\)\s*return m\?\.status === 'out' \|\| m\?\.status === 'hospital' \? 0 : lunchBlankFields\(m\)/)
    assert.match(LUNCHSRC, /const blank = tone === 'four' && v === '' && !away/)
  })
  it('テンキーで入れている方の行は、テンキーを閉じた後も絞り込みに残す', () => {
    assert.match(PAGESRC, /useEffect\(\(\) => \{\s*if \(active !== null\) setHeldId\(active\.residentId\)\s*\}, \[active\]\)/)
  })
  it('読めていない項目がある時は、絞り込みの「いません」を言い切らない', () => {
    assert.match(PAGESRC, /const fourUnknown = countRows\.some\(\(r\) => remOf\.get\(r\.residentId\)\?\.unknown === true\)/)
    assert.match(PAGESRC, /fourUnknown \? '読めていない項目があります。/)
  })
  it('止まった特記は文を出さず「送れていません」・送り直しの印は窓を開いた時に決める（同じ鍵）', () => {
    assert.match(FOURSRC, /if \(p\.state === 'pending' && p\.body\.trim\(\) !== ''\) texts\.push/)
    assert.match(FOURSRC, /▲送れていません/)
    assert.match(FOURSRC, /setNoteFor\(\{ rid, name, d: day, token: /)
    assert.doesNotMatch(FOURSRC.slice(FOURSRC.indexOf('const saveNote')), /Math\.random/)
  })
})

// 2026-12-31 特記を表の中で取り消せる・決まった文の付け外し・書けない時は窓を開く前に理由
describe('特記の取り消し（2026-12-31）', () => {
  const FOURSRC = readFileSync(new URL('../src/pages/DaycareFourColumns.tsx', import.meta.url), 'utf8')
  const row = (id, key, body, p = {}) => ({ id, clientKey: key, deleted: false, body, residentId: 2, ...p })
  it('窓の一覧に出すのは、その日・その方の生きている特記の行だけ（欄の文と同じ行・書いた順）', () => {
    const rows = [
      row(1, 'dcsp:2026-12-31:2:aaa', '食欲なし'),
      row(2, 'dcsp:2026-12-31:2:bbb', '早退', { deleted: true }),
      row(3, 'dcsp:2026-12-30:2:ccc', '前の日'),
      row(4, 'dcsp:2026-12-31:3:ddd', 'ほかの方', { residentId: 3 }),
      row(5, 'dcn:2026-12-31:2:vitals:1-x', '申し送りの印'),
      row(6, 'dcsp:2026-12-31:2:eee', ' 体調不良 '),
      row(7, 'dcsp:2026-12-31:2:fff', '   '),
    ]
    assert.deepEqual(F.specialNoteRowsOf(rows, '2026-12-31', 2).map((r) => r.id), [1, 6])
    assert.deepEqual(F.specialNotesOf(rows, '2026-12-31', 2), ['食欲なし', '体調不良'])
  })
  it('決まった文のボタンは、もう一度押すと外れる（ほかの文・自由に書いた文は残す）', () => {
    assert.equal(F.specialNoteTogglePhrase('', '食欲なし'), '食欲なし')
    assert.equal(F.specialNoteTogglePhrase('食欲なし', '食欲なし'), '')
    assert.equal(F.specialNoteTogglePhrase('食欲なし・早退', '食欲なし'), '早退')
    assert.equal(F.specialNoteTogglePhrase('昼から眠そう・早退', '早退'), '昼から眠そう')
    assert.equal(F.specialNoteTogglePhrase('昼から眠そう', '早退'), '昼から眠そう・早退')
    assert.match(FOURSRC, /setNoteText\(\(cur\) => specialNoteTogglePhrase\(cur, p\)\)/)
  })
  it('取り消しは日報と同じ関数（deleteNote＝見た行のままの時だけ）・同じ守り（ロック・記録者）・確かめの窓を通す。自分の処理を書かない', () => {
    assert.match(FOURSRC, /const res = await deleteNote\(\{ id: row\.note\.id \}, row\.note, \{ meta: noteMetaOf\(row\.note\), editedBy: actorId \}\)/)
    assert.equal((FOURSRC.match(/deleteNote\(/g) ?? []).length, 1)
    assert.doesNotMatch(FOURSRC, /deleted_at|supabase|\.from\(|\.rpc\(/)
    // 押した時と送る直前の2回、書けるかを確かめる（19時のロック・記録者・旗）
    const ask = FOURSRC.slice(FOURSRC.indexOf('const askCancel = '), FOURSRC.indexOf('const sendCancel = '))
    const send = FOURSRC.slice(FOURSRC.indexOf('const sendCancel = '), FOURSRC.indexOf('const cancelDialog = '))
    assert.match(ask, /const why = precheck\(\)\s*if \(why !== null\) \{\s*setNoteErr\(why\)\s*return/)
    assert.match(send, /const why = precheck\(\)\s*if \(why !== null\) \{/)
    assert.match(FOURSRC, /if \(lockState\(day, 'daycare', false, Date\.now\(\)\)\.locked && !canUnlockNotes\(role\)\) return MSG_LOCKED_FIELD/)
    // 送るのは確かめの窓の〔取り消す〕だけ
    assert.equal((FOURSRC.match(/sendCancel\(\)/g) ?? []).length, 1)
    assert.match(FOURSRC, /<ConfirmDialog\s+open=\{cancelAsk !== null\}[\s\S]*?confirmLabel="取り消す"\s+danger\s+onConfirm=\{\(\) => void sendCancel\(\)\}/)
    // 他の端末が先に直していた時は消さずに知らせる・サーバーのロックの断りはその文を出す
    assert.match(send, /if \(res !== 'queued' && !noteDeleted\(res\)\) \{[\s\S]*?MSG_CANCEL_HELD/)
    assert.match(send, /isNoteLockedError\(e\) \? NOTE_LOCKED_MESSAGE/)
  })
  it('取り消した後は欄から消える（読み直しの前でも）・日が替わったら控えを捨てる', () => {
    assert.match(FOURSRC, /setRemoved\(\(prev\) => \(prev\.day === d \? \{ day: d, ids: \[\.\.\.prev\.ids, row\.note\.id\] \} : prev\)\)/)
    assert.match(FOURSRC, /\.filter\(\(r\) => !removedIds\.includes\(r\.note\.id\)\)/)
    assert.match(FOURSRC, /setRemoved\(\{ day, ids: \[\] \}\)\s*setCancelAsk\(null\)\s*\}, \[day\]\)/)
  })
  it('書けない時（ロック中・記録者なし・旗）は、窓を開く前に理由を出す', () => {
    assert.match(FOURSRC, /const openNote = \(rid: number, name: string\) => \{[\s\S]{0,200}?const why = precheck\(\)\s*if \(why !== null\) \{\s*show\(`\$\{name\}さんの特記：\$\{why\}`\)\s*return\s*\}/)
  })
  it('確かめの窓でやめた時は、特記の窓（一覧）へ戻る（日が替わっていたら戻らない）', () => {
    assert.match(FOURSRC, /onCancel=\{\(\) => \{[\s\S]{0,160}?const back = cancelAsk\s*setCancelAsk\(null\)\s*if \(back !== null && back\.d === dayRef\.current\) openNote\(back\.rid, back\.name\)\s*\}\}/)
  })
  it('一覧の〔取り消す〕は 44px 以上・読み上げに文と時刻', () => {
    assert.match(FOURSRC, /aria-label=\{`特記「\$\{r\.body\.trim\(\)\}」\$\{at !== '' \? `（\$\{at\}）` : ''\}を取り消す`\}\s*className="min-h-tap shrink-0/)
  })
})
