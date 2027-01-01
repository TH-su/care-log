// Command＋Z（Windows は Ctrl＋Z）で、いま出ている知らせの「元に戻す」を押す（2027-01-01 本人指示）。
//
// - 新しい履歴は作らない。画面に出ている「元に戻す」のボタンと同じ関数を呼ぶだけ（端末に何も書かない・通信しない）
// - 知らせは同時に2つ以上出うる（画面と、その中の部品がそれぞれ useToast を持つ）。いちばん後に出た1つだけを戻す
// - 入力欄の中では何もしない（ブラウザの文字の取り消しに任せる）。窓が開いている間も何もしない
// - キーの受け手は document に1つだけ。出ている知らせが無くなったら外す

/** 出ている「元に戻す」1つ分 */
export interface UndoTarget {
  /** 「元に戻す」のボタンを押した時と同じ処理 */
  press: () => void
  /** ボタンがいま画面に描かれているか（知らせを描いていない画面の分は戻さない） */
  isShown: () => boolean
}

/** 出ている順（後ろがいちばん新しい） */
let targets: UndoTarget[] = []

function remove(target: UndoTarget): void {
  targets = targets.filter((t) => t !== target)
  if (targets.length === 0) document.removeEventListener('keydown', onKeyDown)
}

function isEditable(node: EventTarget | null): boolean {
  if (!(node instanceof Object) || !('tagName' in node)) return false
  const tag = String(node.tagName).toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ('isContentEditable' in node && node.isContentEditable === true)
}

/** このキーで戻す相手。働かない時は null */
function targetOf(e: KeyboardEvent): UndoTarget | null {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return null
  if (String(e.key).toLowerCase() !== 'z') return null
  if (e.isComposing || e.repeat || e.defaultPrevented) return null
  if (isEditable(e.target) || isEditable(document.activeElement)) return null
  if (document.querySelector('[aria-modal="true"], dialog[open]') !== null) return null
  return targets.filter((t) => t.isShown()).pop() ?? null
}

function onKeyDown(e: KeyboardEvent): void {
  let target: UndoTarget | null = null
  try {
    target = targetOf(e)
  } catch {
    // 判定できない時は働かない（ボタンは今までどおり押せる）
  }
  if (target === null) return
  e.preventDefault()
  // 描き直しを待たずに外す（続けて押しても同じ関数を2回呼ばない）
  remove(target)
  target.press()
}

/** 「元に戻す」付きの知らせが出た時に呼ぶ。戻り値は、消えた時に呼ぶ関数（何度呼んでもよい） */
export function registerUndoTarget(target: UndoTarget): () => void {
  targets = [...targets, target]
  // 同じ関数の登録は何度呼んでも1つ
  document.addEventListener('keydown', onKeyDown)
  return () => remove(target)
}
