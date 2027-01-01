// デイ せせらぎ 計画B3（2026-11-09 代表者の指示「バイタル一括と食事一括画面は、それぞれだと余白が多く無駄で見づらいため、一つの画面に統合せよ」）:
// バイタル・食事の画面（DaycareVitalsMealsPage・/record/daycare/vitals-meals）の昼食と水分の列（主食｜副食｜水分（cc））。
// それまでの食事一括の画面（/record/daycare/meals）の読み込み・保存・知らせを、そのままフック useDaycareLunchColumns にした
// （処理は変えない。業務日・入力解禁・名簿・〔最新に更新〕は画面から受け取る。日付の切り替えと表の枠・見出しの段は画面が持つ）。
// 食事一括の画面の来歴: 今日の画面の改善 2回目。2026-10-24 代表承認（決定 6・親の回答 1〜2）。2026-10-28（代表者の依頼・親の回答 A1〜A9）に
// 「昼食だけの1行1人の表」にした。
//
// ・並べるのは、一括の画面と同じ方（予定の方のうち休み・入院中を除く全員と、予定外で来た方＝mealBulkRows）。到着の前でも入れられる
//   （2026-10-24 代表者の決定 §9.4 の4。それまでは在席・帰宅だけ）。今日の一覧の並び（五十音）のまま1人1行
// ・主食・副食はどちらを押しても、主食・副食が左右に並ぶ1つの窓が開き、数字か拒食を選ぶとすぐ保存する（2026-12-30 本人の指示。それまでは
//   端末の選択肢）。窓の外を押すと閉じる。保存の印（✓ 保存済み・⚠ 未送信・▲ 要確認）は画面の「状態」の列に、
//   バイタルの印と合わせて出す（2026-11-09 計画B3）。空の選択肢（未入力）は注意の地＋太い点線で目立たせる（2026-11-09 計画B2）
// ・おやつ（meals の snack）は2026-10-28にこの画面から外した（記録・1人の画面・care-log のおやつはそのまま）
// ・決まりはデイの1人の画面（DaycarePersonPage）の昼食と同じ:
//   - 保存は既存の saveMealEdits（meals の lunch＝care-log の昼食と同じ行）。基準は読んだ時のサーバーの値。
//     送り先は押した時の人・日・枠で固定する（応答の前に日を切り替えても、次の日へ書かない）
//   - 状態は「食べた」「拒食」だけ（外出・入院はデイにいる方の記録なので出さない）。割合を選ぶと、拒食なら「食べた」に戻して送る
//   - 送信待ちの値は欄に重ねて出す。止まった値（食い違い）・拒まれた値は重ねず、サーバーの値を出して行の下で知らせる
//   - 〔元に戻す〕はオンラインで実際に書けた時だけ（送信待ちの時は出さない）
//   - 入力解禁は input_enabled_daycare（saveMealEdits の入口で native_input_enabled も効く）。過去の日は書ける・未来の日は書けない
// ・水分（2026-12-26 本人の指示「水分量は別で入力すればよい」）: この表から水分の列（合計と足す欄）を外した。水分は1人の画面で入れる
//   （記録・1人の画面の水分はそのまま。それまでは 2026-10-28 からこの表に合計と足す欄があった）
// ・見た目（2026-12-26 本人の指示「入力済みの欄からグレーにしていき、未入力だけが目立って残る（黒の背景に白い名前など）」）:
//   到着した方の空の選択肢は白い地に太字の「未」（2026-12-31 に黒地をやめた）・入った選択肢はグレー（FOUR_DONE_CLS）。来所前・休みの方は今の見た目のまま
// ・取り込みとの関係は既存のまま（画面で入れた行は edited_by が付き、取り込みが上書きしない）。取り込みの印は行の下に小さく出す
//   （2026-11-09 計画B3 の手直しで氏名の列から移した）
// ・端末に業務データを残さない（localStorage を使わない。日付は画面の URL の ?day= で、再読み込みでも同じ日に戻る）

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  DbError,
  FORBIDDEN_REASON,
  OUTDATED_REASON,
  discardPendingRow,
  fetchDaycareIntake,
  isQueuePersisted,
  kindBlockedMessage,
  pendingRow,
  saveMealEdits,
} from '../lib/db'
import type { CellConflict, CellEditInput, DaycareMealRow, MealCellField, MealTarget } from '../lib/db'
import { useToast } from '../components/ui'
import { CellPopover, POPOVER_W_WIDE } from '../components/CellPopover'
import { MealPad } from '../components/MealPad'
import { buildDaycareBoard } from '../lib/daycare'
import type { DaycareDayChange } from '../lib/daycareChanges'
import { FOUR_DONE_CLS } from '../lib/daycareFour'
import { lunchBlankFields, lunchShownWith } from '../lib/daycareProgress'
import {
  isLunchFull,
  lunchFullPatch,
  lunchSelectPatch,
  lunchSelectValue,
  mealBandMark,
  mealBulkRows,
  mealSourceLabel,
} from '../lib/daycarePerson'
import type { LunchAmountField, MealSaveKind } from '../lib/daycarePerson'
import type { DaycareAttendance, DaycarePlanRow, DaycarePlanSource, FluidIntake, Meal, Resident } from '../lib/types'
import { undoActionSeq } from '../lib/undoKey'
import type { ShowToast } from '../lib/undoKey'

const ERR_LOAD = 'デイの記録を読み込めませんでした。通信状態を確認して、再試行してください。'
const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから入れてください。'
const MSG_QUEUED = '電波が届かないため、この端末に保存しました（電波が戻ると自動で送信します）。'
const MSG_NOT_PERSISTED =
  '送信できませんでした。この端末にも保存できていません（保存領域の空きが不足している可能性があります）。この画面を閉じずに、電波が戻ってからもう一度押してください。'
const MSG_GATE_UNKNOWN =
  'デイの記録を使える期間かどうかを確認できませんでした（通信エラー）。電波状態を確認して、再試行してください。記録の閲覧はこのままできます。'
const MSG_MISSING = 'デイの記録はまだ使えません（サーバー側の設定待ち）。管理者に連絡してください。'

/** 読んだ食事と水分（2026-11-09 計画B3 の手直し 軽4: その日の写し・予定・出欠は画面が読んだ materials を使う） */
export interface MealsData {
  day: string
  meals: DaycareMealRow[]
  /** その日の水分の記録（全員分・1人の画面の分も含む）。合計に使う */
  fluids: FluidIntake[]
}

type MealField = 'main_amount' | 'side_amount' | 'status'

/**
 * 昼食の保存の状態。人・日・枠ごとに持つ（保存の途中で日を切り替えても、前の日の結果を次の日の行に出さない）。
 * 食い違い・止まり・拒否は、その送り先（target）を持ち、解く操作はその送り先へ送る（1人の画面と同じ）
 */
type SaveState =
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'queued'; persisted: boolean }
  | { kind: 'conflict'; conflicts: CellConflict[]; target: MealTarget }
  | { kind: 'held'; target: MealTarget }
  | { kind: 'rejected'; target: MealTarget; reason?: string }
  | { kind: 'error'; text: string }

const mealKeyOf = (t: MealTarget) => `${t.residentId}:${t.day}:${t.slot}`
const AMOUNT_WORD: Record<LunchAmountField, string> = { main_amount: '主食', side_amount: '副食' }

/**
 * 画面が読んだその日の材料（写しか週間計画の予定・出欠・サーバーの設定待ちか）。それまでの食事一括の画面は自前で読んでいた
 * （2026-11-09 計画B3 の手直し 軽4: 同じ物を2回読まない・変更の購読も画面の1組だけ）。画面の読み込みの結果をそのまま渡す
 */
export interface DaycareLunchMaterials {
  day: string
  planRows: DaycarePlanRow[]
  planSource: DaycarePlanSource
  attendance: DaycareAttendance[]
  missing: boolean
}

/** 画面から受け取るもの（業務日・今日・記録者・名簿・入力解禁・〔最新に更新〕の回数）。それまでの食事一括の画面が自前で持っていたもの */
export interface DaycareLunchColumnsInput {
  /** 業務日（画面の URL の ?day=） */
  day: string
  today: string
  actorId: number | null
  residents: Resident[]
  /** 入力解禁（input_enabled_daycare）。画面が getKindInputGate('daycare') で読んだもの */
  gate: { value: boolean; observed: boolean; forbidden?: true; outdated?: true } | null
  /** 〔最新に更新〕で増える（読み直す） */
  reloadKey: number
  /** その日の材料（画面が読んだもの。読めていない間は null） */
  materials: DaycareLunchMaterials | null
  /** デイ利用表の当日の変更（段1b・画面が読んだもの） */
  changes: readonly DaycareDayChange[] | null
  /** 送信待ちが増減した回数（画面の queueSubscribe の数。知らせの出し直しに使う） */
  queueTick: number
}

/** 画面に返すもの（行ごとの列・知らせ・空の欄の数と、読み込みの状態） */
export interface DaycareLunchColumns {
  data: MealsData | null
  loading: boolean
  error: string | null
  /** 1人の空の欄の数（主食・副食の2欄。拒食は入力済み・水分は数えない） */
  blankOf: (residentId: number) => number
  /** 4項目の表の「残り」の数え方（外出・入院の記録は入力済み＝0） */
  fourBlankOf: (residentId: number) => number
  /** 状態の列に出す昼食の保存の印（無ければ null） */
  markOf: (residentId: number) => { mark: string; text: string; tone: 'ok' | 'info' | 'warn' } | null
  /**
   * 主食｜副食の2つの欄（td）。2026-12-26: 水分の欄は外した。tone＝'four'（到着した方: 空は黒地に白・入った欄はグレー）・
   * 'plain'（来所前・休みの方: 黒くしない）
   */
  cells: (residentId: number, tone?: 'four' | 'plain') => ReactNode
  /** 行の下の知らせ（昼食の外出・入院の記録と取り込みの印、昼食の送信待ち・失敗・止まり・食い違い）。無ければ null */
  notes: (residentId: number) => ReactNode
  /** 昼食の〔元に戻す〕の知らせ（画面の最後に置く） */
  toast: ReactNode
  /**
   * 同じ知らせの部品に出す（2026-11-10 未測定: バイタルの〔未測定〕の〔元に戻す〕も同じ所に出す＝知らせを2つ重ねない）。
   * undo を渡すと〔元に戻す〕つき（8秒）
   */
  show: ShowToast
  /** 静かに読み直す（画面の購読が食事・水分の変更と、送信待ちが送れて減った時に呼ぶ） */
  reload: () => void
}

export function useDaycareLunchColumns({
  day,
  today,
  actorId,
  residents,
  gate,
  reloadKey,
  materials,
  changes,
  queueTick,
}: DaycareLunchColumnsInput): DaycareLunchColumns {
  const [data, setData] = useState<MealsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [mealState, setMealState] = useState<Record<string, SaveState>>({})
  /** 順番待ちの保存（人・日・枠ごと・押した順）。送り終わるまで画面に重ねて出す */
  const [waiting, setWaiting] = useState<Record<string, { id: number; values: Partial<Record<MealField, number | string | null>> }[]>>({})
  const waitSeqRef = useRef(0)
  /** 開いている昼食の窓（人・日・枠の鍵と、押した欄）。日を切り替えると鍵が合わなくなり閉じる */
  const [pad, setPad] = useState<{ key: string; anchor: HTMLElement } | null>(null)
  const closePad = useCallback(() => {
    // 窓の中にフォーカスがある時だけ、押した欄へ戻す（外の欄を押して閉じた時は奪わない）
    if (document.activeElement?.closest('[data-cell-popover]')) pad?.anchor.focus({ preventScroll: true })
    setPad(null)
  }, [pad])
  /** 人・日・枠ごとの順番待ちの末尾 */
  const chainRef = useRef(new Map<string, Promise<void>>())
  const { toast, show } = useToast()
  const genRef = useRef(0)
  const dayRef = useRef(day)
  dayRef.current = day
  /**
   * いちばん新しいデータの控え（読み込みと自分の保存の応答で、描画を待たずにすぐ入れ替える）。
   * 順番待ちの保存は、送る時にここから基準を取る（前の保存の応答が描画に出る前でも、最新の値を基準にする＝#45 の確認の反証 中）
   */
  const dataRef = useRef<MealsData | null>(null)
  /** 自分の保存の応答の時刻（行の id ごと）。その後に始まった読み込みには載っている */
  const savedAtRef = useRef(new Map<number, number>())
  const commitData = useCallback((next: MealsData) => {
    dataRef.current = next
    setData(next)
  }, [])

  const load = useCallback(async (target: string, quiet: boolean) => {
    const gen = ++genRef.current
    const startedAt = Date.now()
    if (!quiet) {
      setLoading(true)
      setError(null)
    }
    try {
      // 2026-11-09 計画B3 の手直し（軽4）: その日の写し・予定・出欠は画面が読んだもの（materials）を使い、ここでは食事と水分だけを読む
      const intake = await fetchDaycareIntake(target)
      if (gen !== genRef.current || target !== dayRef.current) return
      // 読み込みを始めた後に自分の保存の応答で受け取った行は、読んだ行より新しいことがある（版 rev の大きい方を残す）
      const prev = dataRef.current
      const meals = intake.meals.map((m) => {
        const mine = prev !== null && prev.day === target ? prev.meals.find((x) => x.meal.id === m.meal.id) : undefined
        return mine !== undefined && (savedAtRef.current.get(m.meal.id) ?? 0) > startedAt && mine.meal.rev > m.meal.rev ? mine : m
      })
      if (prev !== null && prev.day === target)
        for (const mine of prev.meals)
          if ((savedAtRef.current.get(mine.meal.id) ?? 0) > startedAt && !meals.some((m) => m.meal.id === mine.meal.id)) meals.push(mine)
      commitData({ day: target, meals, fluids: intake.fluids })
      setError(null)
    } catch {
      if (gen !== genRef.current) return
      if (!quiet) setError(ERR_LOAD)
    } finally {
      if (gen === genRef.current) setLoading(false)
    }
  }, [commitData])

  useEffect(() => {
    // 日の切り替えと〔最新に更新〕では、その場限りの知らせ（保存しました・保存できませんでした）を外す。
    // 送信待ち・食い違い・拒否の知らせは残し、届いた・解けたと分かった時に外す（下の出し直し）
    setMealState((prev) => {
      const next: Record<string, SaveState> = {}
      for (const [k, v] of Object.entries(prev)) if (v.kind !== 'saved' && v.kind !== 'error') next[k] = v
      return next
    })
    void load(day, false)
  }, [day, reloadKey, load])

  // 他の端末の変更（Realtime）と送信待ちの減り（送れた）で静かに読み直す。2026-11-09 計画B3 の手直し（軽4）: 購読は画面の1組
  // （subscribeChanges の meals・fluid_intake と queueSubscribe）で、画面がここの reload を呼ぶ（購読の数を増やさない）
  const reloadTimer = useRef<number | null>(null)
  const scheduleReload = useCallback(() => {
    if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = null
      void load(dayRef.current, true)
    }, 400)
  }, [load])
  useEffect(
    () => () => {
      if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
    },
    [],
  )

  // その日の材料は画面が読んだもの（同じ日の時だけ使う）
  const mat = materials !== null && materials.day === day ? materials : null
  const board = useMemo(
    () => (mat === null ? null : buildDaycareBoard({ planRows: mat.planRows, source: mat.planSource, residents, attendance: mat.attendance, changes })),
    [mat, residents, changes],
  )
  const came = useMemo(() => (board === null ? [] : mealBulkRows(board.rows)), [board])
  const cameKey = came.map((r) => r.residentId).join(',')
  const nameOf = (id: number) => residents.find((r) => r.id === id)?.name ?? `利用者ID ${id}`
  const missing = mat?.missing ?? false
  const canWrite = gate !== null && gate.observed && gate.value === true && !missing && day <= today

  // ── 昼食（1人の画面と同じ決まり） ──
  const targetOf = (residentId: number): MealTarget => ({ residentId, day, slot: 'lunch' })
  const mealRowFor = (t: MealTarget): DaycareMealRow | null => {
    const d = dataRef.current
    return d === null || d.day !== t.day ? null : (d.meals.find((m) => m.meal.resident_id === t.residentId && m.meal.meal_slot === t.slot) ?? null)
  }
  /**
   * 画面に出す値: 送信待ち（まだ送っていない・送っている途中）の値だけ重ねる。止まった値（食い違い）・拒まれた値は重ねず、
   * サーバーの値を出して行の下で知らせる（1人の画面・既存の食事一括と同じ）。順番待ちの値（後に押した方）→ 送信待ちの値 → サーバーの値。
   * 2026-11-09 計画B: 今日の画面の印と同じ純関数（daycareProgress.ts の lunchShownWith。中身は前と同じ）
   */
  const mealShownFor = (t: MealTarget): Pick<Meal, 'main_amount' | 'side_amount' | 'status'> | null =>
    lunchShownWith(mealRowFor(t)?.meal ?? null, pendingRow('meals', t), waiting[mealKeyOf(t)] ?? [])
  const setMealFor = (t: MealTarget, st: SaveState | null) =>
    setMealState((prev) => {
      const next = { ...prev }
      const k = mealKeyOf(t)
      if (st === null) delete next[k]
      else next[k] = st
      return next
    })

  const precheck = (): string | null => {
    if (missing) return MSG_MISSING
    if (!canWrite) {
      return gate?.forbidden ? FORBIDDEN_REASON : gate?.outdated ? OUTDATED_REASON : gate?.observed ? kindBlockedMessage('daycare') : MSG_GATE_UNKNOWN
    }
    if (actorId === null) return MSG_NO_RECORDER
    return null
  }

  /**
   * 昼食の欄を保存する（既存の saveMealEdits。rebase は〔あなたの値で直す〕・〔元に戻す〕）。
   * 送り先（t）は押した時の人・日・枠で固定する（応答の前に日を切り替えても、次の日へ書かない）。
   * 同じ人・日・枠は順番待ちにして、前の保存の応答を待ってから次を送る（基準をいちばん新しいサーバーの値にする。
   * 続けて押した時に値が古い値へ戻って見える・自分の書き込みを「他の端末が先に記録しました」と出す、を防ぐ＝
   * care-log の食事一括の行ごとの順番待ちと同じ・#45 の確認の反証 中）。順番待ちの値は画面に重ねて出す
   */
  const saveMeal = (
    t: MealTarget,
    patch: Partial<Record<MealField, number | string | null>>,
    o: { rebase?: Record<string, unknown>; undoable?: boolean } = {},
  ): Promise<void> => {
    // 順番待ち・応答待ちの間に別の操作をしたら、知らせを Command＋Z の対象にしない（lib/undoKey.ts）
    const opts = { ...o, since: undoActionSeq() }
    const why = precheck()
    if (why !== null) {
      setMealFor(t, { kind: 'error', text: why })
      return Promise.resolve()
    }
    const k = mealKeyOf(t)
    const id = ++waitSeqRef.current
    setWaiting((prev) => ({ ...prev, [k]: [...(prev[k] ?? []), { id, values: patch }] }))
    const tail = (chainRef.current.get(k) ?? Promise.resolve())
      .then(() => sendMeal(t, patch, opts))
      .catch(() => {})
      .finally(() => {
        setWaiting((prev) => {
          const rest = (prev[k] ?? []).filter((w) => w.id !== id)
          const next = { ...prev }
          if (rest.length === 0) delete next[k]
          else next[k] = rest
          return next
        })
        if (chainRef.current.get(k) === tail) chainRef.current.delete(k)
      })
    chainRef.current.set(k, tail)
    return tail
  }

  /** 順番が来た保存を送る（基準・記入者・〔元に戻す〕の値は、送る時のいちばん新しい値から取る） */
  const sendMeal = async (
    t: MealTarget,
    patch: Partial<Record<MealField, number | string | null>>,
    opts: { rebase?: Record<string, unknown>; undoable?: boolean; since: number },
  ) => {
    const before = mealShownFor(t)
    const cur = mealRowFor(t)?.meal ?? null
    const send: Record<string, { value: unknown; base: unknown }> = {}
    for (const [f, v] of Object.entries(patch)) {
      const base = opts.rebase !== undefined && f in opts.rebase ? opts.rebase[f] : (cur?.[f as MealField] ?? null)
      send[f] = { value: v, base }
    }
    setMealFor(t, { kind: 'saving' })
    const here = () => dayRef.current === t.day
    try {
      const r = await saveMealEdits(t, send as CellEditInput<MealCellField>, {
        // 記入者は新しい行の時だけ（更新では編集した欄だけ＝部分更新）。edited_by は既定の操作者＝取り込みの上書きを止める印
        ...(cur === null ? { fill: { recorded_by: actorId } } : {}),
        editedBy: actorId,
        rebase: opts.rebase !== undefined,
      })
      if (r === 'queued') {
        // 送信待ちにした: 〔元に戻す〕は出さない（送る前の値を基準にした取り消しが、送った時に偽の食い違いになるため）
        setMealFor(t, { kind: 'queued', persisted: isQueuePersisted() })
        return
      }
      if (r.row !== null) {
        const saved = r.row
        const wrote = r.applied.length > 0
        const prev = dataRef.current
        // 日を移った後の応答は前の日の表に入れない
        if (prev !== null && prev.day === saved.meal_on) {
          const old = prev.meals.find((m) => m.meal.id === saved.id)
          const meals = [
            ...prev.meals.filter((m) => m.meal.id !== saved.id),
            // 画面の入力の印は、実際に書けた時だけ（同じ値＝何も書かなかった時は edited_by が付かない）
            { meal: saved, imported: old?.imported ?? false, editedInApp: (old?.editedInApp ?? false) || wrote },
          ]
          savedAtRef.current.set(saved.id, Date.now())
          commitData({ ...prev, meals })
        }
      }
      if (r.held === true) {
        const p = pendingRow('meals', t)
        setMealFor(t, p !== null && p.conflicts.length > 0 ? { kind: 'conflict', conflicts: p.conflicts, target: t } : { kind: 'held', target: t })
        return
      }
      if (r.conflicts.length > 0) {
        setMealFor(t, { kind: 'conflict', conflicts: r.conflicts, target: t })
        return
      }
      setMealFor(t, { kind: 'saved' })
      // 〔元に戻す〕はオンラインで実際に書けた時だけ。日を移った後は出さない
      if (opts.undoable !== false && r.applied.length > 0 && here()) {
        const undoPatch: Partial<Record<MealField, number | string | null>> = {}
        for (const f of Object.keys(patch) as MealField[]) undoPatch[f] = before?.[f] ?? null
        show(`${nameOf(t.residentId)}さんの昼食を記録しました`, () => {
          const base: Record<string, unknown> = {}
          for (const f of Object.keys(patch)) base[f] = patch[f as MealField] ?? null
          void saveMeal(t, undoPatch, { rebase: base, undoable: false })
        }, { since: opts.since })
      }
    } catch (e) {
      const text = e instanceof DbError ? e.message : '保存できませんでした。通信状態を確認して、もう一度押してください。'
      // 拒まれた値が送信待ちに残った時は、押した直後から〔取り下げる〕を出す（読み直すまで外す手段が無いままにしない）
      const p = pendingRow('meals', t)
      setMealFor(t, p !== null && p.state === 'rejected' ? { kind: 'rejected', target: t, reason: text } : { kind: 'error', text })
    }
  }

  /** 食い違い・止まり・拒否を解く（送り先は状態が持つ target） */
  const resolveTake = async (t: MealTarget, fields?: readonly string[]) => {
    const p = pendingRow('meals', t)
    await discardPendingRow('meals', t, fields ?? (p === null ? [] : Object.keys(p.values)), p?.vers)
    setMealFor(t, null)
    scheduleReload()
  }
  const resolveMine = async (t: MealTarget, conflicts: CellConflict[]) => {
    const p = pendingRow('meals', t)
    const patch: Partial<Record<MealField, number | string | null>> = {}
    const base: Record<string, unknown> = {}
    for (const c of conflicts) {
      const mine = p !== null && Object.prototype.hasOwnProperty.call(p.values, c.field) ? p.values[c.field] : c.mine
      patch[c.field as MealField] = (mine ?? null) as number | string | null
      base[c.field] = c.server
    }
    await saveMeal(t, patch, { rebase: base, undoable: false })
  }

  // 読み込みの後と、送信待ちが動いた時（背景の再送で止まった・拒まれた・届いた）: 行の下の知らせを、送信待ちの今の状態に合わせて出し直す
  // （止まった値を保存済みのように見せない。画面を開いたまま背景で止まった時も切り替える＝1人の画面と同じ）
  useEffect(() => {
    if (data === null) return
    const ids = cameKey === '' ? [] : cameKey.split(',').map(Number)
    setMealState((prev) => {
      let next = prev
      for (const residentId of ids) {
        const t: MealTarget = { residentId, day: data.day, slot: 'lunch' }
        const k = mealKeyOf(t)
        const cur = prev[k]
        if (cur !== undefined && cur.kind === 'saving') continue
        const p = pendingRow('meals', t)
        let st: SaveState | undefined = cur
        if (p !== null && p.state !== 'pending') {
          if (p.state === 'rejected') st = cur !== undefined && cur.kind === 'rejected' ? cur : { kind: 'rejected', target: t }
          else if (p.conflicts.length > 0)
            st =
              cur !== undefined && cur.kind === 'conflict' && JSON.stringify(cur.conflicts) === JSON.stringify(p.conflicts)
                ? cur
                : { kind: 'conflict', conflicts: p.conflicts, target: t }
          else st = cur !== undefined && cur.kind === 'held' ? cur : { kind: 'held', target: t }
        } else if (p !== null && p.state === 'pending' && (cur === undefined || cur.kind === 'saved')) {
          // まだ届いていない値（開き直した時・別のタブや1人の画面で入れた分・送り直しの待ち）: 値だけ押された状態に見せず、
          // 氏名の列と行の下に「未送信」を出す（care-log の食事一括と同じ＝#45 の反証 中2）
          st = { kind: 'queued', persisted: isQueuePersisted() }
        } else if (cur !== undefined && (cur.kind === 'conflict' || cur.kind === 'held' || cur.kind === 'rejected' || (cur.kind === 'queued' && p === null))) {
          // 届いた（送信待ちから消えた）・別のタブで解かれた: 送信待ち・食い違い・拒否の知らせを外す
          st = undefined
        }
        if (st === cur) continue
        if (next === prev) next = { ...prev }
        if (st === undefined) delete next[k]
        else next[k] = st
      }
      return next
    })
  }, [data, cameKey, queueTick])

  // ── 画面に返すもの（2026-11-09 計画B3: それまでの食事一括の画面の表の行の中身。見出しの段・表の枠・氏名の列は画面が持つ） ──
  // 未入力の数は画面に出している値（送信待ち・順番待ちを重ねた値）で数える。2026-11-09 計画B2: 到着を問わず、1人2欄（主食・副食。
  // 拒食はどちらも入力済み・水分は数えない）の空の欄を数える（画面がバイタルの5欄と合わせて bulkBlankSummary に渡す）
  const blankOf = (rid: number) => lunchBlankFields(mealShownFor(targetOf(rid)))
  // 4項目の表の「残り」だけの数え方（2026-12-26 反証レビュー）: 外出・入院の記録（量を持たない）は入力済み＝黒い「未」のまま残り続けない。
  // 今日の画面などの数え方（lunchBlankFields＝外出は空の2欄）は変えない
  const fourBlankOf = (rid: number) => {
    const m = mealShownFor(targetOf(rid))
    return m?.status === 'out' || m?.status === 'hospital' ? 0 : lunchBlankFields(m)
  }
  // 左右の余白は 4px（2026-11-09 計画B3 の手直し: 行の高さを欄の 44px に保ったまま、iPad 横 1180px で横に送らずに収めるため 8px から詰めた）
  // 来所前・休みの方の選択肢（今の見た目のまま）
  const selectCls = 'min-h-tap min-w-tap rounded border border-border-strong bg-surface px-1 text-lg text-ink disabled:text-ink3'
  // 到着した方の空の選択肢（未入力）＝白い地に太字の「未」（2026-12-31 本人の指示で黒地をやめた。12-26 より前は注意の地＋太い点線＝2026-11-09 計画B2）。「未」の字は選択肢の文字で出る
  // （バイタルの空の欄と同じ「未」・凡例の「未＝未入力」。読み上げは「いま: 未入力」）。選択肢の一覧（option）はふつうの地と字
  const selectBlankCls = 'min-h-tap min-w-tap rounded border border-border-strong bg-surface px-1 text-lg font-bold text-ink disabled:text-ink3'
  // 到着した方の入った選択肢＝グレーに沈める（2026-12-26。字と地の差は 4.5:1 以上＝ink3 と surface2）
  const selectDoneCls = `min-h-tap min-w-tap rounded border border-border ${FOUR_DONE_CLS} px-1 text-lg`
  // 順番待ちが残っている枠は「送信中」（前の応答の「保存済み」を出したままにしない）
  const kindOf = (t: MealTarget, st: SaveState | undefined): MealSaveKind | undefined =>
    (waiting[mealKeyOf(t)]?.length ?? 0) > 0 ? 'saving' : (st?.kind as MealSaveKind | undefined)
  const markOf = (rid: number) => {
    const lt = targetOf(rid)
    return mealBandMark([kindOf(lt, mealState[mealKeyOf(lt)])])
  }
  /** 窓に出す量（拒食・外出・入院の時は選んでいない見た目） */
  const amountShown = (m: ReturnType<typeof mealShownFor>, f: LunchAmountField): number | null =>
    m === null || (m.status ?? 'eaten') !== 'eaten' ? null : (m[f] ?? null)
  const cells = (rid: number, tone: 'four' | 'plain' = 'plain'): ReactNode => {
    const name = nameOf(rid)
    const lt = targetOf(rid)
    const lunch = mealShownFor(lt)
    const padOpen = canWrite && pad !== null && pad.key === mealKeyOf(lt) && pad.anchor.isConnected
    const padSt = padOpen ? mealState[mealKeyOf(lt)] : undefined
    // 〔完食〕の見た目（2026-12-26 4項目の表）: 到着した方（four）は、主食か副食に空が残る間だけ目立たせ（白地に primary）、入った後はグレーに沈める
    // （押した印 aria-pressed はそのまま。主食 10・副食 10 は隣の欄に見えている）。来所前・休みの方（plain）は今までどおり（完食なら primary の塗り）
    const full = isLunchFull(lunch)
    const fullCls = tone !== 'four' ? (full ? 'border-primary bg-primary text-primary-ink' : 'border-primary bg-surface text-primary') : lunchBlankFields(lunch) > 0 ? 'border-primary bg-surface text-primary' : `border-border ${FOUR_DONE_CLS}`
    return (
      <>
        {(['main_amount', 'side_amount'] as const).map((f) => {
          const v = lunchSelectValue(lunch, f)
          const now = v === '' ? (lunch?.status === 'out' ? '外出' : lunch?.status === 'hospital' ? '入院' : '未入力') : v === 'refused' ? '拒食' : v
          // 外出・入院の記録（量を持たない）は入力済み（2026-12-26 反証レビュー）
          const away = lunch?.status === 'out' || lunch?.status === 'hospital'
          const blank = tone === 'four' && v === '' && !away
          return (
            <td key={f} className={`px-1 py-1 ${tone !== 'four' || blank ? '' : FOUR_DONE_CLS}`}>
              <div className="flex items-center gap-gap">
              <button
                type="button"
                disabled={!canWrite}
                aria-expanded={padOpen}
                aria-label={`${AMOUNT_WORD[f]}：${name}さん（いま: ${now}）`}
                // テンキーの KT の次にフォーカスを移す先（主食だけ・2026-11-09 計画B3）
                data-dc-lunch-main={f === 'main_amount' ? rid : undefined}
                onClick={(e) => setPad({ key: mealKeyOf(lt), anchor: e.currentTarget })}
                className={`whitespace-nowrap ${tone !== 'four' ? selectCls : blank ? selectBlankCls : selectDoneCls}`}
              >
                {v === '' ? '未' : now}
              </button>
                {/* 〔完食〕（2026-12-26 本人の指示）: 押すと主食・副食とも 10 で保存する。列は増やさず、副食の欄の右に置く */}
                {f === 'side_amount' ? (
                  <button
                    type="button"
                    disabled={!canWrite}
                    aria-pressed={full}
                    aria-label={`完食（主食・副食とも10）：${name}さん`}
                    onClick={() => void saveMeal(lt, lunchFullPatch(lunch?.status))}
                    className={`min-h-tap min-w-tap whitespace-nowrap rounded border text-sm font-bold disabled:border-border disabled:bg-surface disabled:text-ink3 ${fullCls}`}
                  >
                    完食
                  </button>
                ) : null}
              </div>
            </td>
          )
        })}
        {padOpen && pad !== null ? (
          <CellPopover
            label={`${name}さんの昼食の入力`}
            width={POPOVER_W_WIDE}
            anchor={pad.anchor}
            onClose={closePad}
            head={
              <>
                <p className="truncate text-base font-bold text-ink">{name}さん</p>
                <p className="text-sm text-ink2">昼食</p>
              </>
            }
          >
            <MealPad
              main={amountShown(lunch, 'main_amount')}
              side={amountShown(lunch, 'side_amount')}
              onPick={(f, n) => {
                const patch = lunchSelectPatch(f, n === null ? '' : String(n), lunch?.status)
                if (patch !== null) void saveMeal(lt, patch)
              }}
            />
            <button
              type="button"
              data-dc-refused={lunch?.status === 'refused' ? 'on' : 'off'}
              onClick={() => void saveMeal(lt, { status: 'refused' })}
              className={`mt-3 min-h-tap w-full rounded border text-base ${lunch?.status === 'refused' ? 'border-primary bg-primary font-bold text-primary-ink' : 'border-border bg-surface text-ink'}`}
            >
              {lunch?.status === 'refused' ? '拒食（選択中）' : '拒食'}
            </button>
            {/* 行の下の知らせは窓に隠れることがあるので、保存できない時は窓の中でも知らせる */}
            {padSt?.kind === 'error' || padSt?.kind === 'conflict' || padSt?.kind === 'held' || padSt?.kind === 'rejected' ? (
              <p role="alert" className="mt-2 text-sm font-bold text-danger">
                <span aria-hidden="true">▲ </span>
                {padSt.kind === 'error' ? padSt.text : '保存できていない値があります。閉じて、行の下の案内を見てください。'}
              </p>
            ) : null}
          </CellPopover>
        ) : null}
      </>
    )
  }
  const notes = (rid: number): ReactNode => {
    const name = nameOf(rid)
    const lt = targetOf(rid)
    const stL = mealState[mealKeyOf(lt)]
    const lunch = mealShownFor(lt)
    const source = mealSourceLabel(mealRowFor(lt))
    // 外出・入院（care-log の食事の画面で入れた状態）は選択肢に無いので、文字で出す（選ぶと「食べた」に戻して送る）。
    // 取り込みの印も同じ行に出す（2026-11-09 計画B3 の手直し: 氏名の列に積まず、行の下の知らせへ＝行の高さを 53px に保つ）
    const otherStatus = lunch?.status === 'out' ? '外出' : lunch?.status === 'hospital' ? '入院' : null
    const showSource = source !== null && source !== '画面で入力'
    const lunchNote = stL !== undefined && stL.kind !== 'saving' && stL.kind !== 'saved'
    const detail = lunchNote || otherStatus !== null || showSource
    if (!detail) return null
    return (
      <>
        {otherStatus !== null || showSource ? (
          <p className="text-sm text-ink2">
            <span className="sr-only">{name}さん：</span>
            {otherStatus !== null ? `昼食の記録: ${otherStatus}` : ''}
            {otherStatus !== null && showSource ? '・' : ''}
            {showSource ? source : ''}
          </p>
        ) : null}
        <MealNote
          word="昼食"
          name={name}
          st={stL}
          onTake={(t, fields) => void resolveTake(t, fields)}
          onMine={(t, cs) => void resolveMine(t, cs)}
        />
      </>
    )
  }

  return { data, loading, error, blankOf, fourBlankOf, markOf, cells, notes, toast, show, reload: scheduleReload }
}

/**
 * 行の下の昼食の知らせ（送信待ち・失敗・止まり・拒否・食い違い）。送信中・保存できた時は状態の列の印だけで、ここには出さない。
 * 文と解き方は1人の画面の昼食と同じ
 */
function MealNote({
  word,
  name,
  st,
  onTake,
  onMine,
}: {
  word: string
  name: string
  st: SaveState | undefined
  onTake: (t: MealTarget, fields?: readonly string[]) => void
  onMine: (t: MealTarget, cs: CellConflict[]) => void
}) {
  if (st === undefined || st.kind === 'saving' || st.kind === 'saved') return null
  const who = <span className="sr-only">{name}さん：</span>
  if (st.kind === 'queued')
    return (
      <p className="text-sm text-ink2">
        <span aria-hidden="true">⚠ </span>
        {who}
        {word}: {st.persisted ? MSG_QUEUED : MSG_NOT_PERSISTED}
      </p>
    )
  if (st.kind === 'error')
    return (
      <p className="text-sm text-danger" role="alert">
        <span aria-hidden="true">▲ </span>
        {who}
        {word}: {st.text}
      </p>
    )
  if (st.kind === 'held' || st.kind === 'rejected')
    return (
      <div role="alert" className="space-y-2 rounded border border-warn bg-warn-bg p-2 text-sm text-ink">
        <p>
          <span aria-hidden="true">▲ </span>
          {who}
          {word}:{' '}
          {st.kind === 'held'
            ? '他の端末の記録と食い違って止まっている値があります（送っていません）。表の主食・副食はサーバーの値です。'
            : `${st.reason === undefined ? '' : `${st.reason} `}サーバーに受け付けられなかった値があります（送っていません）。表の主食・副食はサーバーの値です。`}
          〔取り下げる〕で送信待ちから外し、必要なら選び直してください。
        </p>
        <button type="button" onClick={() => onTake(st.target)} className="min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink">
          取り下げる
        </button>
      </div>
    )
  const words: Record<string, string> = { main_amount: '主食', side_amount: '副食', status: '状態' }
  const val = (v: unknown) =>
    v === null || v === undefined
      ? '—'
      : v === 'refused'
        ? '拒食'
        : v === 'eaten'
          ? '食べた'
          : v === 'out'
            ? '外出'
            : v === 'hospital'
              ? '入院'
              : String(v)
  return (
    <div role="alert" className="space-y-2 rounded border border-warn bg-warn-bg p-2 text-sm text-ink">
      <p>
        <span aria-hidden="true">▲ </span>
        {who}
        {word}: 他の端末が先に記録しました（表の主食・副食はサーバーの値です）。
        {st.conflicts.map((c) => `${words[c.field] ?? c.field}: いまの値 ${val(c.server)}（あなた ${val(c.mine)}）`).join('・')}
      </p>
      <div className="flex flex-wrap gap-gap">
        <button
          type="button"
          onClick={() => onTake(st.target, st.conflicts.map((c) => c.field))}
          className="min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink"
        >
          いまの値にする
        </button>
        <button type="button" onClick={() => onMine(st.target, st.conflicts)} className="min-h-tap rounded border border-primary bg-surface px-3 text-base text-primary">
          あなたの値で直す
        </button>
      </div>
    </div>
  )
}

