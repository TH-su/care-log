// 介護ツールのメニュー（同じサイトの別の画面）の「今日の数字」へ、今日の要注意の人数を渡す控え（2026-12-25・鍵と形は仮置き）。
//
// 残すのは人数・うち危険の人数・日付・時刻だけ（氏名・番号・理由は残さない）。読むのは介護ツールの su-six-calc.js の alerts で、
// 今日の控えだけを使う。現場の端末（su_device_role が field）では書かない（介護ツールの札の控えと同じ決まり）。

export const MENU_ALERT_KEY = 'cl_alerts_due'

export interface MenuAlertCount {
  /** 日本時間の今日（YYYY-MM-DD） */
  day: string
  /** 0時からの分 */
  nowMin: number
  count: number
  danger: number
}

/** 控えの文字（読む側の形） */
export function menuAlertText(c: MenuAlertCount): string {
  const hm = `${Math.floor(c.nowMin / 60)}:${String(c.nowMin % 60).padStart(2, '0')}`
  return JSON.stringify({ v: 1, at: c.day, hm, n: c.count, d: c.danger })
}

export function writeMenuAlertCount(c: MenuAlertCount): void {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem('su_device_role') === 'field') return
    const v = menuAlertText(c)
    if (localStorage.getItem(MENU_ALERT_KEY) !== v) localStorage.setItem(MENU_ALERT_KEY, v)
  } catch {
    // 残せなくても画面は成立する（メニューの数字が「—」のままになるだけ）
  }
}
