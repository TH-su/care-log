// Command＋Z（Windows は Ctrl＋Z）で、いま出ている知らせの「元に戻す」を押す（2027-01-01 本人指示）。
//
// - 新しい履歴は作らない。画面に出ている「元に戻す」のボタンと同じ関数を呼ぶだけ（端末に何も書かない・通信しない）
// - 働くのは、知らせが出た直後だけ。知らせの外を押した・別のキーを打った・欄に文字が入った時は、その時に出ている知らせを
//   全部キーの対象から外す（直前の操作でなく前の記録を取り消さないように・2027-01-01 の反証レビュー・仮置き）。外すのはキーだけで、
//   ボタン・8秒・✕は変わらない
// - 知らせは同時に2つ以上出うる（画面と、その中の部品がそれぞれ useToast を持つ）。いちばん後に出た1つだけを戻す
// - 入力欄の中では何もしない（ブラウザの文字の取り消しに任せる）。窓・小窓（CellPopover）・テンキーが出ている間も何もしない
// - 戻すキーの受け手は document に1つだけ。別の操作を見る受け手は window の capture に1組だけ（画面の部品が止めた出来事も見える）。
//   どちらも対象が無くなったら外す
// - 限界: 操作の応答が遅れ、次の操作を始めた後に出た知らせは、その時点ではまだ対象になる（次に何かを押す・打つと外れる）

/** 出ている「元に戻す」1つ分 */
export interface UndoTarget {
  /** 「元に戻す」のボタンを押した時と同じ処理 */
  press: () => void
  /** ボタンがいま画面に描かれているか（知らせを描いていない画面の分は戻さない） */
  isShown: () => boolean
  /** 出来事の的が、この知らせの箱の中か */
  contains: (target: EventTarget | null) => boolean
}

/** この間は働かない物: 窓・小窓・欄を持たずにキーや指で値を入れる部品（data-undo-block を付ける） */
const BLOCKING = '[aria-modal="true"], dialog[open], [data-cell-popover], [data-undo-block]'

const MODIFIER_KEYS = ['Meta', 'Control', 'Shift', 'Alt', 'CapsLock', 'Fn']

/** 別の操作が始まったと分かる出来事 */
const OTHER_ACTIONS = ['pointerdown', 'keydown', 'input', 'compositionstart']

/** 出ている順（後ろがいちばん新しい） */
let targets: UndoTarget[] = []

function keep(rest: UndoTarget[]): void {
  targets = rest
  if (targets.length > 0) return
  document.removeEventListener('keydown', onKeyDown)
  for (const type of OTHER_ACTIONS) window.removeEventListener(type, onOtherAction, true)
}

function remove(target: UndoTarget): void {
  keep(targets.filter((t) => t !== target))
}

/** いま出ている知らせを、全部キーの対象から外す（ボタンは今までどおり）。押す・打つを伴わずに欄の文が変わる時に呼ぶ（音声入力） */
export function dropUndoTargets(): void {
  if (targets.length > 0) keep([])
}

function isUndoCombo(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'z'
}

function isEditable(node: EventTarget | null): boolean {
  if (!(node instanceof Object) || !('tagName' in node)) return false
  const tag = String(node.tagName).toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ('isContentEditable' in node && node.isContentEditable === true)
}

/** チェック・丸の選択は、押した後に input が届く。知らせを出した操作自身で外れないよう数えない（押したことは pointerdown・keydown で分かる） */
function isToggle(node: EventTarget | null): boolean {
  return node instanceof Object && 'type' in node && (node.type === 'checkbox' || node.type === 'radio')
}

function onOtherAction(e: Event): void {
  try {
    if (e.type === 'keydown') {
      const k = e as KeyboardEvent
      if (isUndoCombo(k) || MODIFIER_KEYS.includes(k.key)) return
    }
    if (e.type === 'input' && isToggle(e.target)) return
    // 知らせの箱の中の操作は、その知らせを残す（ほかの知らせは外す）
    keep(targets.filter((t) => t.contains(e.target)))
  } catch {
    // 判定できない時は外す（前の記録を取り消さない側へ）
    dropUndoTargets()
  }
}

/** このキーで戻す相手。働かない時は null */
function targetOf(e: KeyboardEvent): UndoTarget | null {
  if (!isUndoCombo(e)) return null
  if (e.isComposing || e.repeat || e.defaultPrevented) return null
  if (isEditable(e.target) || isEditable(document.activeElement)) return null
  if (document.querySelector(BLOCKING) !== null) return null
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
  for (const type of OTHER_ACTIONS) window.addEventListener(type, onOtherAction, true)
  return () => remove(target)
}
