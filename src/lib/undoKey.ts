// Command＋Z（Windows は Ctrl＋Z）で、いま出ている知らせの「元に戻す」を押す（2027-01-01 本人指示）。
//
// - 新しい履歴は作らない。画面に出ている「元に戻す」のボタンと同じ関数を呼ぶだけ（端末に何も書かない・通信しない）
// - 働くのは、知らせが出た直後だけ。知らせの外を押した・別のキーを打った・欄に文字が入った時は、その時に出ている知らせを
//   全部キーの対象から外す（直前の操作でなく前の記録を取り消さないように・2027-01-01 の反証レビュー・仮置き）。外すのはキーだけで、
//   ボタン・8秒・✕は変わらない
// - 応答が遅れて、次の操作の後に出た知らせも対象にしない: 保存を待つ処理は、頭（await より前）で undoActionSeq() の番号を取り、
//   useToast の show の3つ目に { since } で渡す。その後に別の操作があれば、知らせは出すがキーの対象には入れない
// - 知らせは同時に2つ以上出うる（画面と、その中の部品がそれぞれ useToast を持つ）。いちばん後に出た1つだけを戻す
// - 入力欄の中では何もしない（ブラウザの文字の取り消しに任せる）。窓・小窓（CellPopover）・テンキーが出ている間も何もしない
// - 戻すキーの受け手は document に1つだけで、対象が無くなったら外す。操作を数える受け手は window の capture に1組だけ、
//   読み込んだ時から置いたままにする（画面の部品が止めた出来事も見える・画面の処理より先に数える）
// - since を渡さない呼び出しは、出た時から対象になる。await の後で出すのに渡していないのは、送信中は画面の欄・ボタンを全部止める
//   申し送りの登録（NoteFormPage）と、保存が済むまで閉じない機能訓練の小さな窓（DaycareTrainingEmbed）だけ

/** 知らせを出す関数（useToast の show） */
export type ShowToast = (msg: string, undo?: () => void, opts?: ToastOptions) => void

export interface ToastOptions {
  /** 保存を始めた時の操作の番号（undoActionSeq）。その後に別の操作があれば、Command＋Z の対象にしない */
  since?: number
}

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

/** 操作が始まったと分かる出来事（click は、押し始めの出来事を伴わない読み上げソフトなどの分） */
const ACTIONS = ['pointerdown', 'keydown', 'input', 'compositionstart', 'click']

/** 出ている順（後ろがいちばん新しい） */
let targets: UndoTarget[] = []

/** 操作の通し番号（別の操作が始まるたびに1つ進む） */
let seq = 0
/** 押し始め（pointerdown）の後で、まだ click が来ていない */
let pressing = false

/** いまの操作の番号。保存を待つ処理の頭（await より前）で取り、知らせを出す時に since で渡す */
export function undoActionSeq(): number {
  return seq
}

/** show に、いまの操作の番号を since として付ける（処理の頭で作る。show の書き方を変えずに渡す時に使う） */
export function showSince(show: ShowToast): (msg: string, undo?: () => void) => void {
  const since = undoActionSeq()
  return (msg, undo) => show(msg, undo, { since })
}

function keep(rest: UndoTarget[]): void {
  targets = rest
  if (targets.length > 0) return
  document.removeEventListener('keydown', onKeyDown)
}

function remove(target: UndoTarget): void {
  keep(targets.filter((t) => t !== target))
}

/** いま出ている知らせを、全部キーの対象から外す（ボタンは今までどおり）。押す・打つを伴わずに欄の文が変わる時に呼ぶ（音声入力） */
export function dropUndoTargets(): void {
  seq += 1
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

/** 押すと何かが起きる部品（この上の click は、それだけで1つの操作） */
const CONTROLS =
  'button, a, input, select, textarea, label, summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"]'

/**
 * 何も無い所の押し始めに続く click か（同じ1回なので二度数えない）。欄の外を押すと、押し始めの直後に欄の保存が始まる。
 * その click を数えると、いま確定した欄の知らせがいつも対象から外れる。部品の上の click は、前の欄の保存とは別の操作なので数える
 */
function isSamePress(e: Event): boolean {
  const wasPressing = pressing
  pressing = false
  return wasPressing && e.target instanceof Element && e.target.closest(CONTROLS) === null
}

function onAction(e: Event): void {
  try {
    if (e.type === 'pointerdown') pressing = true
    if (e.type === 'click' && isSamePress(e)) return
    if (e.type === 'keydown') {
      const k = e as KeyboardEvent
      if (isUndoCombo(k) || MODIFIER_KEYS.includes(k.key)) return
    }
    if (e.type === 'input' && isToggle(e.target)) return
    seq += 1
    // 知らせの箱の中の操作は、その知らせを残す（ほかの知らせは外す）
    if (targets.length > 0) keep(targets.filter((t) => t.contains(e.target)))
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
  return () => remove(target)
}

if (typeof window !== 'undefined') for (const type of ACTIONS) window.addEventListener(type, onAction, { capture: true, passive: true })
