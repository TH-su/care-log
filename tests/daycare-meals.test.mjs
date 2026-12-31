// デイ せせらぎ 今日の画面の改善 2回目: 昼食・おやつの一括入力（/record/daycare/meals）の回帰テスト（2026-10-24・代表承認・決定 6／親の回答 1〜2）。
// 実行: npm test（node --experimental-strip-types --test "tests/**/*.test.mjs"）
//
// 1. 純ロジック（src/lib/daycarePerson.ts）: 並べる方（在席・帰宅だけ・一覧の並びのまま）・画面のルート・帯の端の保存の印
// 2. 静的検査: 書き込みは既存の saveMealEdits・discardPendingRow だけ・決まりは1人の画面と同じ（送り先の固定・送信待ちの重ね方・
//    拒食から戻す・〔元に戻す〕はオンラインで書けた時だけ・旗と未来の日）・切り替えとルートと画面名・care-log の食事一括は変えない・
//    端末に業務データを残さない・「自動」の文字を出さない・押せる範囲 44px と角
// 3. 2026-10-28 昼食だけの1行1人の表にした（代表者の依頼・親の回答 A1〜A9）: 選択肢の並びと送る値・未入力の数え方・水分の検査と
//    送信待ちの消し込み（純ロジック）、表の作り（列・見出しの行を上に残す・dc-table-fit・useTableFit・isolate）・水分の form・
//    insertFluid の送る値・〔元に戻す〕の softDeleteFluid・おやつを画面に出さない（静的検査）
// 個人情報は置かない（利用者は数値IDだけ）。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerLoadFailure } from './ts-load.mjs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
/** 行コメントと複数行コメントを除いた本文 */
const code = (p) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

let DP = null
let loadError = null
try {
  const { registerHooks } = await import('node:module')
  if (typeof registerHooks !== 'function') throw new Error('no registerHooks')
  registerHooks({
    resolve(specifier, context, next) {
      if (/^\.{1,2}\//.test(specifier) && !/\.[a-zA-Z0-9]+$/.test(specifier)) {
        try {
          return next(`${specifier}.ts`, context)
        } catch {
          // .ts が無いものは元の指定へ戻す
        }
      }
      return next(specifier, context)
    },
  })
  DP = await import('../src/lib/daycarePerson.ts?daycare-meals')
} catch (e) {
  loadError = e
  DP = null
}

if (DP === null) {
  registerLoadFailure('デイ 食事一括の試験', loadError, 'この Node は型の除去か解決フックを持たない（古い Node）', { hooks: true })
} else {
  describe('純ロジック', () => {
    it('並べる方: 一括の画面と同じ（予定の方のうち休み・入院中を除く全員＋予定外で来た方・2026-10-24 §9.4 の4）・一覧の並びのまま', () => {
      // 到着の前（予定）の方も出す＝食事は到着の前でも入れられる（意図した変更。それまでは在席・帰宅だけ）
      const rows = [
        { residentId: 4, state: 'present', planned: true, hospitalized: false },
        { residentId: 2, state: 'absent', planned: true, hospitalized: false },
        { residentId: 9, state: 'left', planned: false, hospitalized: false },
        { residentId: 1, state: 'planned', planned: true, hospitalized: false },
        { residentId: 5, state: 'planned', planned: true, hospitalized: true },
        { residentId: 6, state: 'planned', planned: false, hospitalized: false },
        { residentId: 7, state: 'present', planned: true, hospitalized: true },
      ]
      assert.deepEqual(DP.mealBulkRows(rows).map((r) => r.residentId), [4, 9, 1, 7])
      assert.deepEqual(DP.mealBulkRows([]), [])
    })
    it('画面のルート: 今日は ?day= を付けない・それ以外は付ける', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 食事一括はバイタル一括と1つの画面（バイタル・食事）にしたので、その道を返す
      assert.equal(DP.mealBulkPath('2026-10-24', '2026-10-24'), '/record/daycare/vitals-meals')
      assert.equal(DP.mealBulkPath('2026-10-20', '2026-10-24'), '/record/daycare/vitals-meals?day=2026-10-20')
    })
    it('帯の端の印: 手当てが要る方（食い違い・止まり・拒否・失敗）が先・送信中・未送信・保存済み・無し', () => {
      for (const k of ['conflict', 'held', 'rejected', 'error']) assert.deepEqual(DP.mealBandMark(['saved', k]), { mark: '▲', text: '要確認', tone: 'warn' })
      assert.deepEqual(DP.mealBandMark(['queued', 'saving']), { mark: '↻', text: '送信中', tone: 'info' })
      assert.deepEqual(DP.mealBandMark([undefined, 'queued']), { mark: '⚠', text: '未送信', tone: 'warn' })
      assert.deepEqual(DP.mealBandMark(['saved', undefined]), { mark: '✓', text: '保存済み', tone: 'ok' })
      assert.equal(DP.mealBandMark([undefined, undefined]), null)
    })
  })

  describe('静的検査（食事一括の決まり）', () => {
    // 2026-11-09 計画B3（固定し直し・意図は同じ）: 食事一括の処理は DaycareLunchColumns.tsx（バイタル・食事の画面の昼食と水分の列のフック）に、
    // 業務日・入力解禁・日付の切り替え・読み込みの3状態はバイタル・食事の画面（DaycareVitalsMealsPage.tsx）に移した
    const page = code('../src/pages/DaycareLunchColumns.tsx')
    const screen = code('../src/pages/DaycareVitalsMealsPage.tsx')
    it('書き込みは既存の saveMealEdits・discardPendingRow・insertFluid・softDeleteFluid だけ（新しい書き込みの経路を作らない）・supabase を直に呼ばない', () => {
      const writes = page.match(/\b(save\w+|insert\w+|update\w+|delete\w+|softDelete\w+|upsert\w+|discard\w+)\(/g) ?? []
      const names = [...new Set(writes.map((w) => w.slice(0, -1)))].sort()
      // 2026-10-28 昼食だけの表にした（固定し直し・意図は同じ）: 水分を足す欄を足したので、1人の画面の水分と同じ insertFluid・softDeleteFluid が加わる
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の欄をこの表から外したので、フックの書き込みは昼食だけ（insertFluid・softDeleteFluid は1人の画面だけ）
      assert.deepEqual(names, ['discardPendingRow', 'saveMeal', 'saveMealEdits'])
      assert.doesNotMatch(page, /supabase|\.from\(|\.rpc\(|console\./)
    })
    it('並べる方は mealBulkRows（その日の一覧から）・読み込みは fetchDaycareIntake（昼食・おやつ）', () => {
      assert.match(page, /mealBulkRows\(board\.rows\)/)
      assert.match(page, /fetchDaycareIntake\(target\)/)
    })
    it('決まりは1人の画面と同じ: 送り先は押した時の人・日・枠／記入者は新しい行だけ／edited_by／rebase', () => {
      // 2026-10-28 昼食だけの表にした（固定し直し・意図は同じ）: 枠は昼食だけ（押した時の人・日で固定）
      assert.match(page, /const targetOf = \(residentId: number\): MealTarget => \(\{ residentId, day, slot: 'lunch' \}\)/)
      assert.match(page, /const mealKeyOf = \(t: MealTarget\) => `\$\{t\.residentId\}:\$\{t\.day\}:\$\{t\.slot\}`/)
      assert.match(page, /\.\.\.\(cur === null \? \{ fill: \{ recorded_by: actorId \} \} : \{\}\),\s*editedBy: actorId,\s*rebase: opts\.rebase !== undefined,/)
    })
    it('送信待ちの値・順番待ちの値だけ重ねて出す（止まった値・拒まれた値は重ねない）', () => {
      // 2026-11-09 計画B（固定し直し・意図は同じ）: 重ね方は今日の画面の印と同じ純関数 lunchShownWith（daycareProgress.ts）に移した
      // （中身の試験は daycare-progress.test.mjs）
      assert.match(page, /const mealShownFor = \(t: MealTarget\): Pick<Meal, 'main_amount' \| 'side_amount' \| 'status'> \| null =>\s*lunchShownWith\(mealRowFor\(t\)\?\.meal \?\? null, pendingRow\('meals', t\), waiting\[mealKeyOf\(t\)\] \?\? \[\]\)/)
      const pg = read('../src/lib/daycareProgress.ts')
      const fn = pg.slice(pg.indexOf('export function lunchShownWith('), pg.indexOf('export function daycareVitalSlotsWithPending('))
      assert.match(fn, /const p = pending !== null && pending\.state === 'pending' \? pending : null\s*if \(p === null && wait\.length === 0\) return cur/)
      assert.match(fn, /if \(p !== null && f in p\.values\) return p\.values\[f\]/)
    })
    it('同じ人・日・枠は順番待ち（前の応答を待ってから次を送る）・基準は送る時のいちばん新しい値（#45 の確認の反証 中）', () => {
      assert.match(page, /const tail = \(chainRef\.current\.get\(k\) \?\? Promise\.resolve\(\)\)\s*\.then\(\(\) => sendMeal\(t, patch, opts\)\)/)
      assert.match(page, /chainRef\.current\.set\(k, tail\)/)
      // 送る時の基準は、描画を待たずに入れ替わる控え（dataRef）から取る
      assert.match(page, /const mealRowFor = \(t: MealTarget\): DaycareMealRow \| null => \{\s*const d = dataRef\.current/)
      assert.match(page, /const commitData = useCallback\(\(next: MealsData\) => \{\s*dataRef\.current = next\s*setData\(next\)/)
      // 順番待ちが残る枠は「送信中」
      assert.match(page, /\(waiting\[mealKeyOf\(t\)\]\?\.length \?\? 0\) > 0 \? 'saving'/)
      // 読み込みを始めた後に受け取った自分の保存の応答は、版の大きい方を残す
      assert.match(page, /\(savedAtRef\.current\.get\(m\.meal\.id\) \?\? 0\) > startedAt && mine\.meal\.rev > m\.meal\.rev \? mine : m/)
    })
    it('〔元に戻す〕はオンラインで実際に書けた時だけ・同じ日の間だけ（送信待ちの時は出さない）', () => {
      assert.match(page, /if \(r === 'queued'\) \{\s*setMealFor\(t, \{ kind: 'queued', persisted: isQueuePersisted\(\) \}\)\s*return\s*\}/)
      assert.match(page, /if \(opts\.undoable !== false && r\.applied\.length > 0 && here\(\)\) \{/)
      assert.match(page, /const here = \(\) => dayRef\.current === t\.day/)
    })
    it('主食・副食の選択肢は拒食なら「食べた」に戻して送る・状態は「食べた／拒食」だけ（外出・入院の選択肢は出さない）・おやつは画面に出さない', () => {
      // 2026-10-28 昼食だけの表にした（固定し直し・意図は同じ）: 0〜10 のボタン・〔拒食〕のボタンは端末の選択肢（—・0〜10・拒食）に。
      // 送る値は lunchSelectPatch（数字・「—」は拒食なら「食べた」に戻す＝withEaten と同じ・「拒食」は { status: 'refused' }。下の純ロジックで確かめる）
      // 2026-12-30（本人の指示・固定し直し・仕様の変更）: 端末の選択肢を、主食・副食が左右に並ぶ窓（MealPad）を開くボタンに変えた。送る値の決まりは同じ
      assert.match(page, /const patch = lunchSelectPatch\(f, n === null \? '' : String\(n\), lunch\?\.status\)\s*if \(patch !== null\) void saveMeal\(lt, patch\)/)
      assert.match(page, /onClick=\{\(\) => void saveMeal\(lt, \{ status: 'refused' \}\)\}/)
      assert.doesNotMatch(page, /status: 'out'|status: 'hospital'/)
      // おやつ（meals の snack）の欄・ボタン・知らせは画面に出さない（記録・1人の画面・care-log のおやつはそのまま）
      assert.doesNotMatch(page, /DAYCARE_SNACK_CHOICES|snackLabel|'snack'|おやつ/)
      // 2026-12-26 本人の指示で〔完食〕だけボタンを足した（固定し直し）: 0〜10・拒食は選択肢のまま、押した印（aria-pressed）は〔完食〕の1つだけ
      assert.doesNotMatch(page, /DAYCARE_MEAL_AMOUNTS\.map|chipCls/)
      assert.equal((page.match(/aria-pressed/g) ?? []).length, 1)
      assert.match(page, /\{f === 'side_amount' \? \(\s*<button\s+type="button"\s+disabled=\{!canWrite\}\s+aria-pressed=\{full\}\s+aria-label=\{`完食（主食・副食とも10）：\$\{name\}さん`\}\s+onClick=\{\(\) => void saveMeal\(lt, lunchFullPatch\(lunch\?\.status\)\)\}\s+className=\{`min-h-tap min-w-tap /)
      // 2026-12-26 4項目の表（本人の指示「入力済みはグレー」・固定し直し・意図は同じ）: 押した印は同じ（full＝isLunchFull）。到着した方の行は、主食・副食が入った後は
      // 〔完食〕もグレーに沈める（空が残る間だけ白地に primary）。来所前・休みの方の行は今までどおり
      assert.match(page, /const full = isLunchFull\(lunch\)/)
      assert.match(page, /const fullCls = tone !== 'four' \? \(full \? 'border-primary bg-primary text-primary-ink' : 'border-primary bg-surface text-primary'\) : lunchBlankFields\(lunch\) > 0 \? 'border-primary bg-surface text-primary' : `border-border \$\{FOUR_DONE_CLS\}`/)
    })
    it('入力解禁は input_enabled_daycare・サーバーの設定待ちと未来の日は書かない・記録者が無ければ書かない', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 入力解禁は画面が読み、フックに渡す
      assert.match(screen, /getKindInputGate\('daycare'\)/)
      // 2026-11-09 計画B3 の反証の直し（固定し直し・意図は同じ）（軽4）: その日の材料（写し・予定・出欠）と送信待ちの増減も画面から渡す
      assert.match(screen, /useDaycareLunchColumns\(\{ day, today, actorId, residents, gate, reloadKey, materials: data, changes: dayChanges, queueTick \}\)/)
      assert.match(page, /const canWrite = gate !== null && gate\.observed && gate\.value === true && !missing && day <= today/)
      assert.match(page, /if \(actorId === null\) return MSG_NO_RECORDER/)
      assert.match(page, /disabled=\{!canWrite\}/)
    })
    it('業務日は URL の ?day=（再読み込みで同じ日に戻る）・端末に業務データを残さない・「自動」の文字を出さない', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 業務日と日付の切り替えはバイタル・食事の画面（道は vitalsMealsPath）
      assert.match(screen, /const day = readPersonDay\(search\.get\('day'\), today\)/)
      assert.match(screen, /navigate\(vitalsMealsPath\(d, today\), \{ replace: true \}\)/)
      assert.doesNotMatch(page, /localStorage|sessionStorage/)
      // 「自動」の印（自動の到着・入浴など）は出さない。送信待ちの決まり文句（電波が戻ると自動で送信します）は全画面共通なので除く
      assert.doesNotMatch(page.replace("'電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'", ''), /自動/)
    })
    it('押せる範囲 44px（min-h-tap・min-w-tap）・角は rounded（6px）・rounded-full を使わない・文字は text-lg（選択肢・水分の欄）', () => {
      // 2026-10-28 昼食だけの表にした（固定し直し・意図は同じ）: ボタン列の帯（.dc-meal-row）は表になったので CSS ごと外した
      // 2026-11-09 計画B3 の手直し（固定し直し・意図は同じ）: 選択肢の左右の余白は 4px（1180px に収める）。押せる範囲・角・文字の大きさは同じ
      assert.match(page, /const selectCls = 'min-h-tap min-w-tap rounded border border-border-strong bg-surface px-1 text-lg text-ink disabled:text-ink3'/)
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 水分の欄の幅は 80px から 56px に（左右の余白 4px・バイタルと同じ表で iPad 横 1180px に横に送らずに収める）
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の欄と〔＋〕は外した。押す所は選択肢（3つの見た目とも 44px・rounded・text-lg）と〔完食〕（44px・rounded）
      assert.match(page, /const selectBlankCls = 'min-h-tap min-w-tap rounded border border-border-strong bg-surface px-1 text-lg font-bold text-ink disabled:text-ink3'/)
      assert.match(page, /const selectDoneCls = `min-h-tap min-w-tap rounded border border-border \$\{FOUR_DONE_CLS\} px-1 text-lg`/)
      assert.match(page, /className=\{`min-h-tap min-w-tap whitespace-nowrap rounded border text-sm font-bold disabled:border-border disabled:bg-surface disabled:text-ink3 \$\{fullCls\}`\}/)
      assert.doesNotMatch(page, /<input\b|<form\b/)
      assert.doesNotMatch(page, /rounded-full/)
      assert.doesNotMatch(page, /dc-meal-row/)
      assert.doesNotMatch(read('../src/index.css'), /dc-meal-row/)
      // 文字は 15px 以上（text-xs・text-2xs を使わない）
      assert.doesNotMatch(page, /text-(2?xs)\b/)
    })
    it('日を移った後の応答は前の日の表に入れない・画面の入力の印は実際に書けた時だけ（#45 の反証 軽5）', () => {
      assert.match(page, /if \(prev !== null && prev\.day === saved\.meal_on\) \{/)
      assert.match(page, /editedInApp: \(old\?\.editedInApp \?\? false\) \|\| wrote/)
    })
    it('知らせの出し直し: 止まった・拒まれた値・まだ届いていない値（開き直した時も「未送信」）・届いたら外す（#45 の反証 中2・軽5）', () => {
      assert.match(page, /\}, \[data, cameKey, queueTick\]\)/)
      assert.match(page, /if \(p\.state === 'rejected'\) st = cur !== undefined && cur\.kind === 'rejected' \? cur : \{ kind: 'rejected', target: t \}/)
      assert.match(page, /\} else if \(p !== null && p\.state === 'pending' && \(cur === undefined \|\| cur\.kind === 'saved'\)\) \{\s*(\/\/[^\n]*\s*)*st = \{ kind: 'queued', persisted: isQueuePersisted\(\) \}/)
      assert.match(page, /\(cur\.kind === 'queued' && p === null\)\)\) \{\s*(\/\/[^\n]*\s*)*st = undefined/)
    })
    it('解き方: 〔いまの値にする〕〔取り下げる〕は送信待ちから外す・〔あなたの値で直す〕は基準をサーバーの値にして送り直す（#45 の反証 軽5）', () => {
      assert.match(page, /await discardPendingRow\('meals', t, fields \?\? \(p === null \? \[\] : Object\.keys\(p\.values\)\), p\?\.vers\)/)
      assert.match(page, /base\[c\.field\] = c\.server/)
      assert.match(page, /await saveMeal\(t, patch, \{ rebase: base, undoable: false \}\)/)
      assert.match(page, /onClick=\{\(\) => onTake\(st\.target, st\.conflicts\.map\(\(c\) => c\.field\)\)\}/)
      assert.match(page, /onClick=\{\(\) => onMine\(st\.target, st\.conflicts\)\}/)
    })
    it('3状態: 読み込み中・読めない時の再試行・予定の方がいない時の案内', () => {
      // 2026-10-28 昼食だけの表にした（固定し直し・意図は同じ）
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 3状態はバイタル・食事の画面が出す（昼食と水分も読めてから表を出す・昼食を読めない時も再試行）。
      // 予定の方がいない時の案内はバイタル一括の文（「全員」の絞り込みがある）
      assert.match(screen, /<LoadingBlock label="デイのバイタルと昼食を読み込んでいます…" \/>/)
      assert.match(screen, /const lunchLoading = \(lunch\.loading && lunch\.data === null\) \|\| \(lunch\.data !== null && lunch\.data\.day !== day && lunch\.error === null\)/)
      // 2026-11-09 計画B3 の反証の直し（固定し直し・意図は同じ）（軽3）: 昼食と水分だけ読めない時は表を止めず、昼食の列を「読み込めません」にして、表の上に理由と〔最新に更新〕
      assert.doesNotMatch(screen, /<ErrorBlock message=\{lunch\.error\}/)
      assert.match(screen, /const lunchFailed = !lunchReady && lunch\.error !== null/)
      assert.match(screen, /\{lunchFailed \? \(\s*<div role="alert"[^>]*>\s*<p className="min-w-0 flex-1">\s*<span aria-hidden="true">▲ <\/span>\s*\{MSG_LUNCH_UNREAD\}/)
      // 2026-12-26 4項目の表（本人の指示・固定し直し・意図は同じ）: 「全員（休み・入院を含む）」のボタンの名前は「休み・入院も出す」にした（「全員」は上の札の名前に使う）
      assert.match(screen, /この日の予定の方がいません（休み・入院中の方は「休み・入院も出す」で出せます）。/)
      assert.doesNotMatch(page, /来た方（在席・帰宅）/)
    })
  })

  // ── 2026-10-28 食事一括を「昼食だけの1行1人の表」にした（代表者の依頼・親の回答 A1〜A9） ──
  describe('純ロジック（昼食だけの表・2026-10-28）', () => {
    it("主食・副食の選択肢の並びと value: 「未」→ 10〜0 → 「拒食」（value は ''・'10'〜'0'・'refused'）", () => {
      assert.deepEqual(
        DP.LUNCH_SELECT_OPTIONS.map((o) => o.value),
        // 2026-12-26 本人の指示（固定し直し）: 10 を上・0 を下・その下に拒食
        ['', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0', 'refused'],
      )
      assert.deepEqual(
        DP.LUNCH_SELECT_OPTIONS.map((o) => o.label),
        // 2026-11-09 計画B3（固定し直し・意図は同じ）: 空の選択肢の文字を「—（未入力）」から「未入力」に（バイタルと同じ表で iPad 横 1180px に収める幅にする）
        // 2026-11-09 計画B3 の手直し（固定し直し・意図は同じ）: 「未」（バイタルの空の枠と同じ字・凡例の「未＝未入力」）
        ['未', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0', '拒食'],
      )
    })
    it('いまの値: 拒食なら主食・副食の両方が「拒食」・そうでなければその欄の値（null は「—」）・記録なしは「—」', () => {
      assert.equal(DP.lunchSelectValue({ main_amount: 7, side_amount: null, status: 'eaten' }, 'main_amount'), '7')
      assert.equal(DP.lunchSelectValue({ main_amount: 7, side_amount: null, status: 'eaten' }, 'side_amount'), '')
      assert.equal(DP.lunchSelectValue({ main_amount: 0, side_amount: 10, status: null }, 'main_amount'), '0')
      assert.equal(DP.lunchSelectValue({ main_amount: 5, side_amount: 5, status: 'refused' }, 'main_amount'), 'refused')
      assert.equal(DP.lunchSelectValue({ main_amount: 5, side_amount: 5, status: 'refused' }, 'side_amount'), 'refused')
      assert.equal(DP.lunchSelectValue(null, 'main_amount'), '')
      assert.equal(DP.lunchSelectValue(undefined, 'side_amount'), '')
    })
    it('選んだ時の送る値: 数字＝その欄（拒食なら「食べた」に戻す）・「拒食」＝状態だけ（主食・副食は変えない）・「—」＝その欄を未入力に（拒食なら「食べた」に戻す）', () => {
      // 数字
      assert.deepEqual(DP.lunchSelectPatch('main_amount', '7', 'eaten'), { main_amount: 7 })
      assert.deepEqual(DP.lunchSelectPatch('side_amount', '0', null), { side_amount: 0 })
      assert.deepEqual(DP.lunchSelectPatch('main_amount', '10', undefined), { main_amount: 10 })
      assert.deepEqual(DP.lunchSelectPatch('main_amount', '3', 'refused'), { main_amount: 3, status: 'eaten' })
      assert.deepEqual(DP.lunchSelectPatch('side_amount', '6', 'out'), { side_amount: 6, status: 'eaten' })
      // 拒食
      assert.deepEqual(DP.lunchSelectPatch('main_amount', 'refused', 'eaten'), { status: 'refused' })
      assert.deepEqual(DP.lunchSelectPatch('side_amount', 'refused', null), { status: 'refused' })
      // 「—」
      assert.deepEqual(DP.lunchSelectPatch('main_amount', '', 'eaten'), { main_amount: null })
      assert.deepEqual(DP.lunchSelectPatch('side_amount', '', 'refused'), { side_amount: null, status: 'eaten' })
      // 選択肢に無い値は送らない
      for (const v of ['11', '-1', '1.5', 'eaten', 'out', ' 7']) assert.equal(DP.lunchSelectPatch('main_amount', v, 'eaten'), null, v)
    })
    it('〔完食〕（2026-12-26 本人の指示）: 主食・副食とも 10・拒食／外出／入院からは「食べた」に戻す。完食の印は両方 10 で食べた時だけ', () => {
      for (const st of ['eaten', null, undefined]) assert.deepEqual(DP.lunchFullPatch(st), { main_amount: 10, side_amount: 10 }, String(st))
      for (const st of ['refused', 'out', 'hospital']) assert.deepEqual(DP.lunchFullPatch(st), { main_amount: 10, side_amount: 10, status: 'eaten' }, st)
      assert.equal(DP.isLunchFull({ main_amount: 10, side_amount: 10, status: 'eaten' }), true)
      assert.equal(DP.isLunchFull({ main_amount: 10, side_amount: 9, status: 'eaten' }), false)
      assert.equal(DP.isLunchFull({ main_amount: 10, side_amount: 10, status: 'refused' }), false)
      assert.equal(DP.isLunchFull({ main_amount: null, side_amount: null, status: 'eaten' }), false)
      assert.equal(DP.isLunchFull(null), false)
      assert.equal(DP.isLunchFull(undefined), false)
      // 1人の記録の画面も同じ値を同じ保存の口で送る
      const person = readFileSync(new URL('../src/pages/DaycarePersonPage.tsx', import.meta.url), 'utf8')
      assert.match(person, /disabled=\{!intakeWritable\}\s+onClick=\{\(\) => void saveMeal\(targetOf\('lunch'\), lunchFullPatch\(lunch\?\.status\)\)\}/)
    })
    it('未入力の数: 在席・帰宅の方だけ・拒食は入力済み・主食か副食の片方でも null なら未入力・未到着は別に数える', () => {
      const r = (state, lunch) => ({ state, lunch })
      assert.deepEqual(
        DP.lunchUnfilledCount([
          r('present', { main_amount: 7, side_amount: 5, status: 'eaten' }), // 入力済み
          r('present', { main_amount: 7, side_amount: null, status: 'eaten' }), // 副食が未入力
          r('left', { main_amount: null, side_amount: 3, status: null }), // 主食が未入力
          r('left', null), // 記録なし
          r('present', { main_amount: null, side_amount: null, status: 'refused' }), // 拒食＝入力済み
          r('left', { main_amount: 0, side_amount: 0, status: 'eaten' }), // 0 は入力済み
          r('planned', null), // 未到着（数えない）
          r('planned', { main_amount: 5, side_amount: 5, status: 'eaten' }), // 未到着（入っていても未到着に数える）
        ]),
        { unfilled: 3, notArrived: 2 },
      )
      assert.deepEqual(DP.lunchUnfilledCount([]), { unfilled: 0, notArrived: 0 })
      assert.deepEqual(DP.lunchUnfilledCount([r('present', { main_amount: 1, side_amount: 1, status: null })]), { unfilled: 0, notArrived: 0 })
    })
    it('水分の量の検査は fluidAmountError（1〜2000）。この画面の文は cc で出す（1人の画面の ml の文は変えない）', () => {
      assert.equal(DP.fluidAmountError('300', 'cc'), null)
      assert.equal(DP.fluidAmountError('２００', 'cc'), null)
      assert.equal(DP.fluidAmountError('2000', 'cc'), null)
      assert.equal(DP.fluidAmountError('2001', 'cc'), '量は 1〜2000 cc で入れてください。')
      assert.equal(DP.fluidAmountError('0', 'cc'), '量は 1〜2000 cc で入れてください。')
      assert.equal(DP.fluidAmountError('1.5', 'cc'), '量は整数の cc で入れてください。')
      assert.equal(DP.fluidAmountError('', 'cc'), '量を入れてください。')
      // 単位を渡さない時（1人の画面）は ml のまま
      assert.equal(DP.fluidAmountError('2001'), '量は 1〜2000 ml で入れてください。')
      assert.equal(DP.fluidAmountError('abc'), '量は整数の ml で入れてください。')
    })
    it('水分の送信待ち → 届く: 合計が二重にならない（画面と同じ順に fluidTotalOf・settleQueuedFluid を回す）', () => {
      const day = '2026-10-28'
      const rows = [{ resident_id: 1, taken_on: day, amount_ml: 300 }]
      const shown = (fluids, held) => ({ total: DP.fluidTotalOf(fluids, 1, day), queued: held?.ml ?? 0 })
      // 圏外で ＋200: 基準は退避した時のサーバーの合計 300
      let held = { base: DP.fluidTotalOf(rows, 1, day), ml: 200 }
      assert.deepEqual(shown(rows, held), { total: 300, queued: 200 })
      // まだ載っていない読み直し: 送信待ちはそのまま
      held = DP.settleQueuedFluid(held, DP.fluidTotalOf(rows, 1, day))
      assert.deepEqual(shown(rows, held), { total: 300, queued: 200 })
      // 届いた後の読み直し: 合計 500・送信待ちは消える（500 ＋ 200 ＝ 700 と二重に出さない）
      const landed = [...rows, { resident_id: 1, taken_on: day, amount_ml: 200 }]
      held = DP.settleQueuedFluid(held, DP.fluidTotalOf(landed, 1, day))
      assert.equal(held, null)
      assert.deepEqual(shown(landed, held), { total: 500, queued: 0 })
      // 送信待ちの間にオンラインで ＋100 を足した時は、画面が基準も ＋100 上げる（いま足した分を「送信待ちが載った」と見て減らさない）
      let h2 = { base: 300, ml: 200 }
      const online = [...rows, { resident_id: 1, taken_on: day, amount_ml: 100 }]
      h2 = { ...h2, base: h2.base + 100 }
      h2 = DP.settleQueuedFluid(h2, DP.fluidTotalOf(online, 1, day))
      assert.deepEqual(h2, { base: 400, ml: 200 })
      // ほかの方・ほかの日の水分は合計に入れない
      assert.equal(DP.fluidTotalOf([...online, { resident_id: 2, taken_on: day, amount_ml: 900 }, { resident_id: 1, taken_on: '2026-10-27', amount_ml: 900 }], 1, day), 400)
    })
  })

  describe('静的検査（昼食だけの1行1人の表・2026-10-28）', () => {
    // 2026-11-09 計画B3（固定し直し・意図は同じ）: 食事一括はバイタル一括と1つの画面にした。表の枠・見出し・氏名の列は画面（DaycareVitalsMealsPage.tsx）、
    // 昼食と水分の処理と欄（主食｜副食｜水分）・行の下の知らせはフック（DaycareLunchColumns.tsx の cells・notes）
    const page = code('../src/pages/DaycareLunchColumns.tsx')
    const screen = code('../src/pages/DaycareVitalsMealsPage.tsx')
    const table = screen.slice(screen.indexOf('<table'), screen.indexOf('</table>'))
    const head = table.slice(table.indexOf('<thead>'), table.indexOf('</thead>'))
    const screenBody = table.slice(table.indexOf('<tbody>'), table.indexOf('</tbody>'))
    // 2026-12-26 4項目の表（本人の指示・固定し直し）: 昼食の欄は見た目の種類（four＝未入力は黒地に白・入力済みはグレー／plain＝今までどおり）を受け取る
    const body = page.slice(page.indexOf("const cells = (rid: number, tone: 'four' | 'plain' = 'plain')"), page.indexOf('return { data, loading'))
    assert.ok(body.length > 500)
    it('見出しは「昼食」・説明の1行は新しい操作に合わせる', () => {
      // 2026-11-09 1画面に多くの行を出すため詰めた（固定し直し・意図は同じ）: 見出しの文字を 22px から 18px に（未入力の数・予定の人数と同じ段）
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 「昼食」の見出しは、表の見出しの帯（主食｜副食｜水分＝食事の分類の色）にした。説明は1行に詰めて凡例の下に
      assert.doesNotMatch(screen, /id="h-meals"/)
      assert.match(head, /className=\{`sticky top-0 z-20 \$\{DAYCARE_CATEGORY_CLS\.meals\.band\} px-2 py-2 text-sm font-bold text-ink`\}>\s*主食\s*<\/th>/)
      // 2026-11-10 未測定の反証（固定し直し・意図は同じ）（軽6）: 凡例に3語を足すと凡例だけで2行になるので、説明を短くして凡例と同じ段落の続きに置いた（1180px で2段のまま）
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し）: 水分の説明は外し、機能訓練と排泄の説明に。水分は上の「水分は別の画面 ›」から
      assert.match(screen, /<span>主食・副食は選ぶとすぐ保存します。機能訓練・排泄は欄を押して入れます。<\/span>/)
      assert.match(screen, /水分は別の画面<span aria-hidden="true"> ›<\/span>/)
    })
    it('表の枠はバイタル一括・活動一括と同じ（dc-table-fit・isolate・縦横に送る・useTableFit・キーボードで選べる）', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 表の枠はバイタル・食事の画面の1つ（テンキーの高さも引く）
      assert.match(screen, /ref=\{setTableBox\}\s+role="region"\s+aria-label=\{`\$\{fmtDayLabel\(day\)\}のデイのバイタル・機能訓練・昼食・排泄の表\$\{tableScrolls \? '（横にスクロールできます）' : ''\}`\}\s+tabIndex=\{tableScrolls \|\| tableScrollsY \? 0 : undefined\}\s+className="dc-table-fit relative isolate overflow-auto"/)
      assert.match(screen, /useTableFit\(tableBox, active !== null \? kpHeight : 0\)/)
      assert.match(screen, /const check = \(\) => \{\s*setTableScrolls\(el\.scrollWidth > el\.clientWidth \+ 1\)\s*setTableScrollsY\(el\.scrollHeight > el\.clientHeight \+ 1\)\s*setTableBoxWidth\(el\.clientWidth\)/)
      assert.match(screen, /const ro = new ResizeObserver\(check\)\s*ro\.observe\(el\)\s*if \(el\.firstElementChild\) ro\.observe\(el\.firstElementChild\)/)
      assert.match(screen, /<table className="w-full min-w-max border-collapse text-base">\s*<caption className="sr-only">/)
    })
    it('列は 氏名｜主食｜副食｜水分（cc）。見出しの行は上に残す（角の氏名は z-30・ほかは z-20）・氏名の列は左に残す（z-10）', () => {
      // 2026-11-09 1画面に多くの行を出すため詰めた（固定し直し・意図は同じ）: 氏名の列は dc-meal-name で「未到着（予定 …）」が1行に入る幅に
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: バイタルと同じ表の右の3列（主食｜副食｜水分（cc））。氏名の列はバイタルの幅（dc-vital-name・iPad 横で横に送らずに収める）。
      // 見出しの帯は食事の分類の色・行の地は1人ずつ交互（氏名の列も同じ地）
      assert.match(head, /<th scope="col" className="sticky left-0 top-0 z-30 bg-surface2 px-2 py-2 text-sm font-bold text-ink2">\s*<span className="dc-vital-name block">氏名<\/span>/)
      const meals = [...head.matchAll(/<th scope="col" className=\{`sticky top-0 z-20 \$\{DAYCARE_CATEGORY_CLS\.meals\.band\} px-2 py-2 text-sm font-bold text-ink`\}>\s*([^<\n]+)/g)].map((m) => m[1].trim())
      // 2026-12-26（固定し直し・意図は同じ）: 合計の「計」を見出しへ移した
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の列は外した。食事の列は主食・副食の2つ
      assert.deepEqual(meals, ['主食', '副食'])
      assert.ok(head.indexOf('状態<span') > 0 && head.indexOf('状態<span') < head.indexOf('主食'), '食事の列はバイタル・状態の列の右')
      // 2026-12-26 4項目の表（本人の指示・固定し直し・意図は同じ）: 1回目の行の氏名の欄は残りの地（未入力あり＝黒・全部済み＝グレー・来所前と休みの方＝行の地）
      assert.match(screenBody, /<th scope="row" className=\{`sticky left-0 z-10 \$\{si === 0 \? nameBg : rowBg\} px-2 py-1 text-left font-normal`\}>\s*(\{\}\s*)?<div className="dc-vital-name">/)
      assert.doesNotMatch(screen, /dc-meal-name/)
      // 行の列は見出しと同じ並び（氏名 → バイタル → 状態 → 主食・副食の選択肢 → 水分）
      const iName = screenBody.indexOf('<th scope="row"')
      const iCells = screenBody.indexOf("lunch.cells(row.residentId, rem !== null ? 'four' : 'plain')")
      assert.ok(iName > 0 && iName < screenBody.indexOf('DC_BULK_VITAL_ORDER.map') && screenBody.indexOf('addRecheck(row, slot)') < iCells)
      const iSel = body.indexOf('<MealPad')
      assert.ok(iSel > 0 && body.indexOf('<form') < 0, '選択肢だけ（水分の form は無い）')
      assert.match(body, /\{\(\['main_amount', 'side_amount'\] as const\)\.map\(\(f\) => \{/)
    })
    it('行の下の知らせは、表の幅を広げず左に残す行で出す（colSpan・w-0 min-w-full・sticky left-0・枠の幅で折り返す）', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 知らせの行はバイタル・食事の画面の1回目の行の下（バイタルの知らせと同じ行・列は10）
      // 2026-12-26 4項目の表（本人の指示・固定し直し）: 列は12（機能訓練・排泄・特記を足し、水分を外した）
      assert.match(screenBody, /<td colSpan=\{DAYCARE_VITAL_FIELDS\.length \+ 7\} className="p-0">\s*<div className="w-0 min-w-full">\s*<div className="sticky left-0 space-y-1 px-2 pb-2" style=\{\{ maxWidth: tableBoxWidth > 0 \? tableBoxWidth : undefined \}\}>/)
      assert.match(screenBody, /const lunchNotes = lunchRow \? lunch\.notes\(row\.residentId\) : null/)
      // 昼食の知らせ（食い違い・止まり・拒否・送信待ち・失敗）と水分の知らせ（送信待ち・失敗・数の誤り）
      assert.match(body, /<MealNote\s+word="昼食"/)
      // 2026-11-09 計画B3 の手直し（固定し直し・意図は同じ）: 取り込みの印・外出／入院の記録も同じ行の下に出す
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し）: 水分の知らせ（送信待ち・失敗・数の誤り）は外した
      assert.match(page, /const detail = lunchNote \|\| otherStatus !== null \|\| showSource/)
    })
    it('氏名の列: 1人の画面へのリンク（44px）・在席／帰宅／未到着・保存の印（昼食だけ）・取り込みの印', () => {
      // 2026-11-09 1画面に多くの行を出すため詰めた（固定し直し・意図は同じ）: 来た・まだの文字は氏名のリンクの中（押せる高さ 44px の中に2段）
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 氏名の列はバイタル・食事の画面（1回目の行）。昼食の保存の印は状態の列へ（バイタルの印と合わせて手当ての要る方）
      assert.match(screenBody, /<Link to=\{personPath\(row\.residentId, day, today\)\} className="flex min-h-tap flex-col justify-center/)
      // 2026-11-09 計画B（固定し直し・意図は同じ）: 来た・まだは今日のカードと同じ記号＋言葉（daycareCameMark・色は文字だけ）
      // 2026-11-09 計画B3 の手直し（固定し直し・意図は同じ）: 氏名のリンクの2段目は基準の札（活動一括と同じ形）。来た・まだは状態の列の1段目に短い形（daycareCameShort・時刻なし）。
      // 取り込みの印・外出／入院の記録は氏名の列に積まず、行の下の知らせ（フックの notes）へ
      assert.match(screenBody, /const cm = daycareCameShort\(row\)/)
      // 2026-11-09 計画B3 の反証の直し（固定し直し・意図は同じ）（中3）: 1段目は保存の印があれば印、無ければ来た・まだ（〔＋再測定〕を出す行は出さない）
      // 2026-11-09 計画B3 の確認の反証の直し（固定し直し・意図は同じ）（中1）: 1段目はいつも来た・まだ（〔＋再測定〕を出す行はボタン）。保存の印に置き換えない
      assert.match(screenBody, /\) : si === 0 && inBulk \? \(\s*<span className=\{`whitespace-nowrap text-sm leading-tight \$\{cm\.textCls\}`\}>\s*<span aria-hidden="true">\{cm\.mark\} <\/span>\s*\{cm\.word\}\s*<\/span>\s*\) : null\}/)
      assert.match(page, /return mealBandMark\(\[kindOf\(lt, mealState\[mealKeyOf\(lt\)\]\)\]\)/)
      assert.match(screenBody, /const mark = lunchRow \? mergeSaveMarks\(vitalMark, lunch\.markOf\(row\.residentId\)\) : vitalMark/)
      assert.match(page, /const showSource = source !== null && source !== '画面で入力'/)
      assert.match(page, /const detail = lunchNote \|\| otherStatus !== null \|\| showSource/)
      assert.doesNotMatch(page + screen, /nameNotes/)
    })
    it('主食・副食は窓を開くボタン（44px・text-lg）。読み上げは見えている列の名前で始まる・押せない時（旗・未来の日）は disabled', () => {
      // 2026-12-30（本人の指示・固定し直し・仕様の変更）: 端末の選択肢を、主食・副食が左右に並ぶ窓（MealPad）を開くボタンに変えた
      assert.match(body, /<button\s+type="button"\s+disabled=\{!canWrite\}\s+aria-expanded=\{padOpen\}\s+aria-label=\{`\$\{AMOUNT_WORD\[f\]\}：\$\{name\}さん（いま: \$\{now\}）`\}/)
      assert.match(page, /const AMOUNT_WORD: Record<LunchAmountField, string> = \{ main_amount: '主食', side_amount: '副食' \}/)
      assert.match(body, /const v = lunchSelectValue\(lunch, f\)/)
      // いまの値は画面に出している値（送信待ち・順番待ちを重ねた mealShownFor）
      assert.match(body, /const lunch = mealShownFor\(lt\)/)
    })
    it('未入力の数は表の上に（画面に出している値で数える）。1名以上は「▲ 未入力 n名」（赤字）・0名は「✓ 未入力なし」・未到着は灰色で別に', () => {
      // 2026-11-09 計画B2（固定し直し・仕様の変更で数え方を変えた）: 到着を問わず、1人2欄（主食・副食・拒食は入力済み）の空の欄を数える
      // （画面に出している値＝mealShownFor で数えるのは同じ）。表示は「▲ 未入力 n名（m欄）」・全部埋まった時だけ「✓ 全員入力済み」・未到着は出さない
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 1人の昼食の空の欄はフックの blankOf（同じ lunchBlankFields・画面に出している値）。画面がバイタルの5欄と合わせて数える
      assert.match(page, /const blankOf = \(rid: number\) => lunchBlankFields\(mealShownFor\(targetOf\(rid\)\)\)/)
      // 2026-11-09 計画B3 の反証の直し（固定し直し・意図は同じ）（軽3）: 昼食を読めない時は行の印をバイタルの5欄で出す（上の数は出さない）
      assert.match(screen, /return \[r\.residentId, lunchReady \? \(vitalsMealsBlankFields\(vitalBlank, lunch\.blankOf\(r\.residentId\)\) \?\? 0\) : vitalBlank\]/)
      // 2026-12-26 4項目の表（本人の指示・固定し直し・仕様の変更）: 上の数は、押して絞れる札（未入力だけ n・食事 n など）に替えた。食事の数は、到着した方（在席・帰宅）のうち
      // 主食か副食が空の方（fourRemaining の meals・画面に出している値で数えるのは同じ）。昼食を読めていない間は食事を数えない（null）
      assert.match(screen, /lunchBlank: lunchReady \? lunch\.fourBlankOf\(r\.residentId\) : null,/)
      assert.match(screen, /const fourCount = fourCounts\(countRows\.map\(\(r\) => remOf\.get\(r\.residentId\) \?\? null\)\)/)
      // 2026-11-09 計画B（固定し直し・意図は同じ）: 表示は一括の4画面で同じ部品（DaycareUnfilledCount）にした
      const unf = code('../src/components/DaycareUnfilledCount.tsx')
      assert.match(unf, /<span className="font-bold text-danger">\s*<span aria-hidden="true">▲ <\/span>未入力 <span className="font-num">\{counts\.people\}<\/span>名（<span className="font-num">\{counts\.fields\}<\/span>欄）/)
      assert.match(unf, /<span className="font-bold text-ok">\s*<span aria-hidden="true">✓ <\/span>全員入力済み/)
      assert.doesNotMatch(unf, /未到着|未入力なし|hideNotArrivedNarrow/)
      assert.ok(screen.indexOf('aria-label="表示する方を絞る"') > 0 && screen.indexOf('aria-label="表示する方を絞る"') < screen.indexOf('<table'), '札は表の上')
      assert.match(screen, /\{FOUR_FILTERS\.map\(\(f\) => \{\s*const on = fourFilter === f\s*const n = fourCount\[f\]/)
      assert.match(screen, /aria-pressed=\{on\}/)
    })
    it('水分: form の submit（改行キー）でも〔＋〕でも足す・欄は inputMode numeric（44px・text-lg）・〔＋〕は 44px と「水分を足す」', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の欄（form・数の欄・〔＋〕）はこの表から外した。
      // 水分を入れるのは1人の画面（今日の一覧から開く）で、表の上に「水分は別の画面 ›」（今日の一覧へ）を置く
      assert.doesNotMatch(body, /<form\b|<input\b|type="submit"|水分/)
      assert.match(screen, /<Link to=\{DAYCARE_TODAY_PATH\} className="inline-flex min-h-tap items-center [^"]*">\s*水分は別の画面<span aria-hidden="true"> ›<\/span>\s*<\/Link>/)
      assert.equal(code('../src/lib/daycareRoutes.ts').match(/export const DAYCARE_TODAY_PATH = '([^']+)'/)?.[1], '/record/daycare')
    })
    it('水分: 検査は fluidAmountError（cc の文）・誤りは行の下に（何が違うか＋どうすればよいか）・足せたら欄を空にする', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分を足す処理（submitFluid・欄の控え）はこの表から外した。
      // 量の検査の純関数（fluidAmountError・createFluidInputs）は daycarePerson.ts に残し（下の試験で確かめる）、1人の画面の水分は同じ検査を使う
      assert.doesNotMatch(page, /submitFluid|fluidInputs|createFluidInputs|fluidAmountError|noteFluid/)
      assert.match(code('../src/pages/DaycarePersonPage.tsx'), /\bfluidAmountError\b/)
    })
    it('水分の欄の控え（2026-10-29 親の検収）: 同じ値で続けて2回押しても1回しか送らない・送れなかったら欄に戻す・入れ直した値は上書きしない', () => {
      assert.ok(DP !== null, String(loadError))
      const f = DP.createFluidInputs('cc')
      f.set(1, '150')
      // 改行キーが続けて2回届いた（1回目の書き込みの後、欄が空になる描き直しの前）: 送るのは1回だけ・2回目は誤りの文も出さない
      const sends = [f.take(1), f.take(1)].filter((t) => t.kind === 'send')
      assert.equal(sends.length, 1)
      assert.deepEqual(sends[0], { kind: 'send', ml: 150, text: '150' })
      assert.deepEqual(f.take(1), { kind: 'ignored' })
      assert.equal(f.all()[1], '', '送る前に欄を空にする')
      // 送れなかった: 欄が空のままなら戻す → もう一度押すと送れる
      assert.equal(f.restore(1, '150'), true)
      assert.equal(f.all()[1], '150')
      assert.equal(f.take(1).kind, 'send')
      // 送っている間に欄へ入れ直していたら、戻さない（入れ直した値を消さない）
      f.set(1, '80')
      assert.equal(f.restore(1, '150'), false)
      assert.equal(f.all()[1], '80')
      // 入れ直した後の空の改行キーは、ふつうの誤り（量を入れてください）
      f.set(1, '')
      assert.deepEqual(f.take(1), { kind: 'error', message: '量を入れてください。' })
      // 空の改行キーを無視するのは、送っている間と、書き込みが終わってから少しの間だけ（後で空のまま押したのは知らせる＝確認の反証 軽1）
      f.set(5, '120')
      assert.equal(f.take(5, 1000).kind, 'send')
      assert.deepEqual(f.take(5, 5000), { kind: 'ignored' }, '送っている間はいつまでも無視')
      f.done(5, 6000)
      assert.deepEqual(f.take(5, 6000 + DP.FLUID_REPEAT_IGNORE_MS - 1), { kind: 'ignored' })
      assert.deepEqual(f.take(5, 6000 + DP.FLUID_REPEAT_IGNORE_MS), { kind: 'error', message: '量を入れてください。' })
      assert.deepEqual(f.take(5, 6000 + DP.FLUID_REPEAT_IGNORE_MS + 1), { kind: 'error', message: '量を入れてください。' }, '一度知らせたら、その後も知らせる')
      // 誤り・全角・人ごと・日の切り替え
      f.set(2, '2500')
      assert.deepEqual(f.take(2), { kind: 'error', message: '「2500」は足せません。量は 1〜2000 cc で入れてください。' })
      assert.equal(f.all()[2], '2500', '誤りの時は欄を残す')
      f.set(3, '８０')
      assert.deepEqual(f.take(3), { kind: 'send', ml: 80, text: '８０' })
      f.set(4, '50')
      f.clearAll()
      assert.deepEqual(f.all(), {})
      assert.deepEqual(f.take(4), { kind: 'error', message: '量を入れてください。' })
    })
    it('水分: insertFluid の送る値は1人の画面と同じ（taken_at は今日だけいまの時刻・過去の日は null・kind null・記録者）・送り先は押した時に固定', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: この表は水分を書かない（insertFluid を呼ばない）。
      // 水分を書くのは1人の画面だけ（送る値はそちらの試験 tests/daycare-person.test.mjs）
      assert.doesNotMatch(page, /insertFluid|addFluid|nowHm\(|personKeyOf/)
      assert.match(code('../src/pages/DaycarePersonPage.tsx'), /await insertFluid\(\{/)
    })
    it('水分: 書き込み中はその方の欄（readOnly）と〔＋〕（disabled）を押せない・描画を待たずに二重に足さない', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の欄が無いので、書き込み中の守りも持たない
      assert.doesNotMatch(page, /fluidBusy|setBusyFor|readOnly=/)
    })
    it('水分: 送信待ちは合計に「（＋n cc 送信待ち）」を重ね、取り直した合計で載った分だけ減らす（1人の画面の queuedFluids と同じ）', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: 水分の合計・送信待ちの重ね方はこの表から外した（合計は1人の画面で見る）。
      // 純関数（settleQueuedFluid・fluidTotalOf）は残り、1人の画面が使う（上の「水分の合計」の試験）
      assert.doesNotMatch(page, /settleQueuedFluid|fluidTotalOf|queuedFluids|visibleFluids|fmtCc/)
      assert.match(code('../src/pages/DaycarePersonPage.tsx'), /settleQueuedFluid\(held, fluidTotalOf\(visible, Number\(ridText\), d\)\)/)
      // 2026-11-09 計画B3 の反証の直し（固定し直し・意図は同じ）（軽4）: 食事・水分の変更の購読は画面の1組（subscribeChanges）で、昼食の列を読み直す
      const screen = code('../src/pages/DaycareVitalsMealsPage.tsx')
      assert.match(screen, /else if \(table === 'meals' \|\| table === 'fluid_intake'\) \{\s*if \(info\?\.row && isSelfWrite\(table, info\.row\)\) return\s*lunchReloadRef\.current\(\)/)
      assert.doesNotMatch(page, /subscribeChanges|subscribeDaycareChanges|queueSubscribe/)
    })
    it('水分の〔元に戻す〕は softDeleteFluid（1人の画面の removeFluid(fromUndo) と同じ扱い）・送信待ちの取り消しは合計から外す', () => {
      // 2026-12-26 4項目の表（本人の指示「水分量は別で入力すればよい」・固定し直し・仕様の変更）: この表は水分を取り消さない（softDeleteFluid を呼ばない）。1人の画面はそのまま
      assert.doesNotMatch(page, /softDeleteFluid|undoFluid|hiddenFluidIds/)
      assert.match(code('../src/pages/DaycarePersonPage.tsx'), /\bsoftDeleteFluid\b/)
    })
    it('氏名・記録を端末に残さない・console に出さない（localStorage・sessionStorage を使わない）', () => {
      assert.doesNotMatch(page, /localStorage|sessionStorage|console\./)
    })
  })

  describe('配線（切り替え・ルート・画面名）と、care-log の食事一括を変えていないこと', () => {
    it('デイの切り替えは「今日／バイタル一括／食事一括／活動一括／機能訓練」の順（2026-10-24「活動をまとめて」→「活動一括」・ルートと key は変えない）', () => {
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 〔バイタル一括〕〔食事一括〕を〔バイタル・食事〕1つにまとめた（道は /record/daycare/vitals-meals・分類の色の印つき）。
      // ほかの項目のルートと key は変えない
      const p = code('../src/pages/DaycarePage.tsx')
      const nav = p.slice(p.indexOf('export function DaycareNav'), p.indexOf('return (', p.indexOf('export function DaycareNav')))
      assert.deepEqual(
        [...nav.matchAll(/\{ key: '(\w+)', to: ('[^']+'|DAYCARE_VITALS_MEALS_PATH), label: '([^']+)', cats: \[([^\]]*)\] \}/g)].map((m) => [m[1], m[2], m[3], m[4]]),
        [
          ['today', "'/record/daycare'", '今日（到着・休み）', ''],
          ['vitalsMeals', 'DAYCARE_VITALS_MEALS_PATH', 'バイタル・食事', "'vitals', 'meals'"],
          ['activity', "'/record/daycare/bulk'", '活動一括', "'activity'"],
          ['training', "'/record/daycare/training'", '機能訓練', "'training'"],
        ],
      )
      assert.equal(code('../src/lib/daycareRoutes.ts').match(/export const DAYCARE_VITALS_MEALS_PATH = '([^']+)'/)?.[1], '/record/daycare/vitals-meals')
      // 2026-10-25（§9.7）: 食事一括の次に〔排泄〕（別のアプリ＝a・同じタブ・押した直前に受け渡しのキーを書く）。計画B3: 食事＝バイタル・食事の次
      const full = p.slice(p.indexOf('export function DaycareNav'), p.indexOf('/** 予定の帯'))
      assert.match(full, /\.\.\.\(it\.key === 'vitalsMeals' \? \[excretion\] : \[\]\)/)
      assert.match(full, /<a\s+key="excretion"\s+href=\{HAIBEN_DAYCARE_HREF\}\s+onClick=\{\(\) => handoff\?\.\(\)\}/)
      assert.match(full, /排泄<span className="ml-1 text-sm">（別アプリ）<\/span>/)
      assert.doesNotMatch(full, /target="_blank"/, '同じタブで開く')
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 切り替えはバイタル・食事の画面が出す
      // 2026-12-26 4項目の表（本人の指示・固定し直し・意図は同じ）: 受け渡しの書き直しは、切り替えの〔排泄〕と表の排泄の列の〔開く ›〕が同じ関数（handoff）を使う
      assert.match(code('../src/pages/DaycareVitalsMealsPage.tsx'), /const handoff = \(\) => writeDaycareHandoffFor\(\{ rows: board\?\.rows \?\? null, residents, boardDay: data\?\.day \?\? null, today \}\)/)
      assert.match(code('../src/pages/DaycareVitalsMealsPage.tsx'), /<DaycareNav current="vitalsMeals" handoff=\{handoff\} \/>/)
    })
    it('App.tsx: ルート・画面名・遅れて読む', () => {
      const a = code('../src/App.tsx')
      // 2026-11-09 計画B3（固定し直し・意図は同じ）: 食事一括の道は、バイタル・食事の画面へ送る（?day= を引き継ぐ・置き換えの移動）。画面名と遅れて読む部品はバイタル・食事
      assert.match(a, /<Route path="\/record\/daycare\/meals" element=\{<DaycareVitalsMealsRedirect \/>\} \/>/)
      assert.match(a, /<Navigate to=\{vitalsMealsRedirect\(location\.search\)\} replace \/>/)
      assert.match(a, /if \(pathname === '\/record\/daycare\/vitals-meals'\) return 'デイ バイタル・食事'/)
      assert.match(a, /const loadDaycareVitalsMealsPage = \(\) => import\('\.\/pages\/DaycareVitalsMealsPage'\)/)
      assert.doesNotMatch(a, /DaycareMealsPage|'デイ 食事一括'/)
    })
    it('care-log の食事一括（MealsGridPage）は読み込まず・変えない（デイの画面から import しない）', () => {
      const page = code('../src/pages/DaycareLunchColumns.tsx')
      assert.doesNotMatch(page, /MealsGridPage/)
    })
  })
}
