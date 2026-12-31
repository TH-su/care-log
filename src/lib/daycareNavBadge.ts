// メニューの「デイ」の札「未n」（2026-12-31 本人の指示「バイタルの測り忘れに後から気づくことがあるため、それを予防する」の続き）の純ロジック
// （副作用なし・DB/DOM に触れない）。tests/daycare-nav-badge.test.mjs から node で直接読む（拡張子付きで import する）。
//
// 決まり:
// ・数えるのは「今日 到着した方（在席・帰宅）のうち、数える回のバイタルに空の欄がある人数」＝バイタル・食事の画面（4項目の表）の「バイタル n」の札と
//   同じ数え方（1人の数え方は daycareProgress.ts の countedVitalBlank・到着したかは daycareFour.ts の fourArrived＝表と同じ関数）。
//   機能訓練・食事は数えない。画面で入れている途中の値（まだ送っていない下書き）と〔＋再測定〕で足しただけの回は、表の画面の中にしか無いので見ない
// ・読むのは日中（NAV_BADGE_FROM_MIN〜NAV_BADGE_TO_MIN・仮置き）だけ。到着が0人の日（デイが休みの日を含む）は測定を読まない・札を出さない
// ・0人・読めない・読み込み中は札を出さない（null）
// 個人情報は扱わない（数だけ。氏名・番号は残さない）。


/** 札を読む時間帯（0時からの分・日本時間）。デイの送迎の前後を含めて 7:00〜19:00（仮置き。19:00 は申し送りのロックと同じ時刻） */
export const NAV_BADGE_FROM_MIN = 7 * 60
export const NAV_BADGE_TO_MIN = 19 * 60
/** 起動から最初に読むまで（名簿・記録の読み込みと重ねない。新しい版の確かめ 10 秒の後） */
export const NAV_BADGE_FIRST_MS = 12_000
/** 開いたままの端末で読み直す間隔（新しい版の確かめと同じ5分） */
export const NAV_BADGE_EVERY_MS = 5 * 60_000
/** 画面に戻った時の読み直しは、前に読んでからこの時間が過ぎている時だけ（タブの行き来で続けて読まない） */
export const NAV_BADGE_MIN_GAP_MS = 60_000
/** この端末の書込の後、少し待ってまとめて読み直す */
export const NAV_BADGE_WRITE_DELAY_MS = 800
/**
 * この端末の書込の後の読み直しの下限（2026-12-31 反証レビュー）: 前の読み取りからこの時間が過ぎていなければ、過ぎた時に1回だけ読む
 * （入力が続く間に読み続けない）
 */
export const NAV_BADGE_WRITE_MIN_GAP_MS = 15_000
/** 時間外になった・日が替わったかを確かめる間隔（通信しない。古い数を出し続けない） */
export const NAV_BADGE_CLOCK_MS = 60_000

/**
 * この端末の書込の後、読み直すまで待つ時間（ms）。前の読み取り（lastAt・まだなら 0）から下限（NAV_BADGE_WRITE_MIN_GAP_MS）が過ぎていれば
 * まとめの待ち（NAV_BADGE_WRITE_DELAY_MS）だけ・過ぎていなければ下限が過ぎる時まで
 */
export function navBadgeWriteWait(now: number, lastAt: number): number {
  if (!Number.isFinite(now) || !Number.isFinite(lastAt) || lastAt <= 0) return NAV_BADGE_WRITE_DELAY_MS
  return Math.max(NAV_BADGE_WRITE_DELAY_MS, lastAt + NAV_BADGE_WRITE_MIN_GAP_MS - now)
}

/** いまが札を読む時間帯か（nowMin＝日本時間の0時からの分） */
export function navBadgeHours(nowMin: number): boolean {
  return Number.isFinite(nowMin) && nowMin >= NAV_BADGE_FROM_MIN && nowMin < NAV_BADGE_TO_MIN
}

/** 札の字（「未3」）。0・数でない時は null（札を出さない）。100人以上は「未99+」 */
export function navBadgeText(count: number | null): string | null {
  if (count === null || !Number.isInteger(count) || count <= 0) return null
  return count > 99 ? '未99+' : `未${count}`
}

/** 「デイ」の読み上げ（札がある時だけ人数を足す） */
export function navBadgeLabel(label: string, count: number | null): string {
  return navBadgeText(count) === null ? label : `${label}（バイタルが未入力 ${count}人）`
}
