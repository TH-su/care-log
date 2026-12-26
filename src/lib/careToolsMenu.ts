/** 介護ツールのメニュー（ケアログと同じ場所に並んで公開されている。同じタブで移る） */
export const CARE_TOOLS_MENU_HREF = '../care-tools/'

/** 介護ツールのメニューが端末に置く控えの名前（前にログインした人の役割と並び。care-tools の su-menu.js が書く） */
export const CARE_TOOLS_MENU_CACHE_KEY = 'su_menu_v1'

/**
 * 介護ツールのメニューの控えを消す（care-tools の login.js の forgetMenu と同じ）。
 * 右上の丸（ほかのアプリの一覧）は、この控えの役割で出すアプリを決める。ケアログでログアウトした後に、
 * 前の人の役割の並びを残さない（次にメニューを開いた時に確かめ直して書き直される）。消せなくても何もしない
 */
export function forgetCareToolsMenuCache(): void {
  try {
    localStorage.removeItem(CARE_TOOLS_MENU_CACHE_KEY)
  } catch {
    // 消せなくても、メニューを開けば確かめ直す
  }
}
