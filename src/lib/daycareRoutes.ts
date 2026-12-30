// デイのバイタル・食事の画面の道（2026-11-09 計画B3・代表者の指示「バイタル一括と食事一括画面は…一つの画面に統合せよ」）。
// App の道の振り分け（古い2つの道からの送り）からも読む小さな部品（依存なし・副作用なし）。tests/daycare-vitals-meals.test.mjs から node で直接読む

/** バイタル・食事の画面のルート */
export const DAYCARE_VITALS_MEALS_PATH = '/record/daycare/vitals-meals'

/** それまでのバイタル一括・食事一括の道（今はバイタル・食事の画面へ送る） */
export const DAYCARE_OLD_BULK_PATHS: readonly string[] = ['/record/daycare/vitals', '/record/daycare/meals']

/** バイタル・食事の画面のルート（業務日は ?day= で持つ。今日は付けない） */
export function vitalsMealsPath(day: string, today: string): string {
  return `${DAYCARE_VITALS_MEALS_PATH}${day === today ? '' : `?day=${day}`}`
}

/**
 * 古い2つの道から、バイタル・食事の画面への送り先。業務日（?day=）だけを引き継ぐ（形の検査は送り先の画面の readPersonDay がする）。
 * search は location.search（先頭の ? はあってもなくてもよい）
 */
export function vitalsMealsRedirect(search: string): string {
  const day = new URLSearchParams(search).get('day')
  return day === null || day === '' ? DAYCARE_VITALS_MEALS_PATH : `${DAYCARE_VITALS_MEALS_PATH}?day=${encodeURIComponent(day)}`
}

/**
 * 機能訓練の画面のルート（業務日は ?day= で持つ。今日は付けない）。機能訓練の画面（DaycareTrainingPage.tsx の trainingPath）と同じ道。
 * バイタル・食事の表の機能訓練の欄から移る時に使う（2026-12-26。画面の部品を読み込まずに道だけを作る＝表示を遅くしない）
 */
export const DAYCARE_TRAINING_PATH = '/record/daycare/training'
export function trainingRoutePath(day: string, today: string): string {
  return `${DAYCARE_TRAINING_PATH}${day === today ? '' : `?day=${day}`}`
}

/** デイの今日の一覧のルート（水分を入れられる1人の画面への入口。2026-12-26: バイタル・食事の表から水分の列を外した時の行き先） */
export const DAYCARE_TODAY_PATH = '/record/daycare'

/** デイの個別記録の画面のルート（2026-12-30・業務日は ?day=・開く方は ?rid= で持つ。今日は付けない） */
export const DAYCARE_CARE_PATH = '/record/daycare/notes'
export function careNotesPath(day: string, today: string, residentId: number | null = null): string {
  const q = [day === today ? '' : `day=${day}`, residentId === null ? '' : `rid=${residentId}`].filter((x) => x !== '').join('&')
  return `${DAYCARE_CARE_PATH}${q === '' ? '' : `?${q}`}`
}
