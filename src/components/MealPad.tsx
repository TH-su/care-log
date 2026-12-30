// 食事の量を選ぶ窓の中身（2026-12-30 本人の指示「主食・副食どちらを押しても、主・副が左右に表示され、2セル分を1つの窓で入力」）。
// 施設の食事一覧と、デイのバイタル・食事の昼食で同じ物を使う。押した時点で保存し、窓は開いたまま（選んだ数字の色が変わる）。
// 〔完食〕は onFull を渡した画面（施設）だけに出す。デイは表の〔完食〕を使う

type AmountField = 'main_amount' | 'side_amount'

/** 並びは 10 から（デイの選択肢と同じ・2026-12-26 本人の指示「よく選ぶ 10 に近い方から」） */
export const PAD_AMOUNTS: readonly number[] = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
const COLUMNS: readonly { field: AmountField; word: string }[] = [
  { field: 'main_amount', word: '主食' },
  { field: 'side_amount', word: '副食' },
]
const ON = 'border-primary bg-primary font-bold text-primary-ink'
const OFF = 'border-border bg-surface text-ink'

export interface MealPadProps {
  /** 主食・副食の値（外出・入院・拒食の時は null＝どの数字も選んでいない見た目にする） */
  main: number | null
  side: number | null
  /** 数字を選んだ（null＝未入力に戻す） */
  onPick: (field: AmountField, value: number | null) => void
  /** 渡すと〔完食〕を出す（主食・副食とも 10） */
  onFull?: () => void
}

export function MealPad({ main, side, onPick, onFull }: MealPadProps) {
  const values = { main_amount: main, side_amount: side }
  const full = main === 10 && side === 10
  return (
    <>
      {onFull ? (
        <button
          type="button"
          aria-pressed={full}
          aria-label="完食（主食・副食とも10）"
          onClick={onFull}
          className={`mt-2 min-h-tap w-full rounded border text-base font-bold ${full ? ON : 'border-primary bg-surface text-primary'}`}
        >
          完食（主食・副食とも 10）
        </button>
      ) : null}
      <div className="mt-2 grid grid-cols-2 divide-x divide-border">
        {COLUMNS.map(({ field, word }, i) => {
          const value = values[field]
          return (
            <div key={field} role="group" aria-label={`${word}の量を選ぶ`} className={i === 0 ? 'pr-2' : 'pl-2'}>
              <p className="tabular text-center text-base font-bold text-ink">{`${word} ${value ?? '未'}`}</p>
              <div className="mt-1 grid grid-cols-3 gap-gap">
                {PAD_AMOUNTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={value === n}
                    aria-label={`${word} ${n}`}
                    onClick={() => onPick(field, n)}
                    className={`tabular min-h-tap rounded border text-lg ${value === n ? ON : OFF}`}
                  >
                    {n}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label={`${word}を未入力に戻す`}
                  disabled={value === null}
                  onClick={() => onPick(field, null)}
                  className="min-h-tap rounded border border-border bg-surface text-base text-ink2 disabled:opacity-60"
                >
                  消す
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}
