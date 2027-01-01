// 本物の React（react-dom）で部品を描いて動かすための、ごく小さな DOM（2027-01-01）。
// このリポジトリの試験は node --test で、jsdom などの DOM の部品を入れていない。部品を足さずに「キーを押した・ボタンを押した結果」を
// 確かめるため、react-dom が使う分だけ（木の組み立て・属性・イベントの伝わり方・フォーカス・簡単な selector）をここに持つ。
// 見た目（配置・CSS）は持たない。個人情報は扱わない。

class MiniEventTarget {
  #listeners = []
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'object' && opts !== null ? Boolean(opts.capture) : Boolean(opts)
    if (!this.#listeners.some((l) => l.type === type && l.fn === fn && l.capture === capture)) this.#listeners.push({ type, fn, capture })
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'object' && opts !== null ? Boolean(opts.capture) : Boolean(opts)
    this.#listeners = this.#listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture))
  }
  listenerCount(type) {
    return this.#listeners.filter((l) => l.type === type).length
  }
  /** この場所の受け手を呼ぶ（phase: capture / bubble） */
  invoke(ev, capture) {
    ev.currentTarget = this
    for (const l of [...this.#listeners]) if (l.type === ev.type && l.capture === capture) l.fn.call(this, ev)
  }
}

class MiniNode extends MiniEventTarget {
  constructor(nodeType, nodeName, ownerDocument) {
    super()
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get lastChild() {
    return this.childNodes.at(-1) ?? null
  }
  get nextElementSibling() {
    let n = this.nextSibling
    while (n && n.nodeType !== 1) n = n.nextSibling
    return n
  }
  get childElementCount() {
    return this.childNodes.filter((c) => c.nodeType === 1).length
  }
  get nextSibling() {
    const s = this.parentNode?.childNodes
    return s ? (s[s.indexOf(this) + 1] ?? null) : null
  }
  get isConnected() {
    let n = this
    while (n.parentNode) n = n.parentNode
    return n.nodeType === 9
  }
  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true
    return false
  }
  insertBefore(child, before) {
    child.parentNode?.removeChild(child)
    const i = before ? this.childNodes.indexOf(before) : this.childNodes.length
    this.childNodes.splice(i, 0, child)
    child.parentNode = this
    return child
  }
  appendChild(child) {
    return this.insertBefore(child, null)
  }
  removeChild(child) {
    const doc = this.ownerDocument ?? this
    if (child.contains(doc.activeElement)) doc.activeElement = doc.body
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }
  get textContent() {
    return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(v) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (v !== '') this.appendChild(this.ownerDocument.createTextNode(String(v)))
  }
  dispatchEvent(ev) {
    const path = []
    for (let n = this; n; n = n.parentNode) path.push(n)
    if (path.at(-1).nodeType === 9) path.push(path.at(-1).defaultView)
    ev.target = this
    const win = path.at(-1)
    win.event = ev
    for (const n of [...path].reverse()) if (!ev.stopped) n.invoke(ev, true)
    for (const n of path) if (!ev.stopped) n.invoke(ev, false)
    win.event = undefined
    return !ev.defaultPrevented
  }
}

/** 「tag[attr="値"]」「[attr]」「tag」をカンマで並べた selector だけを読む */
function matches(el, selector) {
  return selector.split(',').some((one) => {
    const m = one.trim().match(/^([a-z]*)((?:\[[^\]]+\])*)(?::not\(.*\))?$/)
    if (!m) throw new Error(`mini-dom が読めない selector: ${one}`)
    if (m[1] && el.nodeName.toLowerCase() !== m[1]) return false
    return [...m[2].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, k, v]) => el.hasAttribute(k) && (v === undefined || el.getAttribute(k) === v))
  })
}

class MiniElement extends MiniNode {
  constructor(tag, doc) {
    super(1, tag.toUpperCase(), doc)
    this.tagName = this.nodeName
    this.namespaceURI = 'http://www.w3.org/1999/xhtml'
    this.attrs = new Map()
    this.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }
  }
  setAttribute(k, v) {
    this.attrs.set(k.toLowerCase(), String(v))
  }
  getAttribute(k) {
    return this.attrs.get(k.toLowerCase()) ?? null
  }
  hasAttribute(k) {
    return this.attrs.has(k.toLowerCase())
  }
  removeAttribute(k) {
    this.attrs.delete(k.toLowerCase())
  }
  get isContentEditable() {
    for (let n = this; n?.nodeType === 1; n = n.parentNode) {
      const v = n.getAttribute('contenteditable')
      if (v !== null) return v !== 'false'
    }
    return false
  }
  focus() {
    this.ownerDocument.activeElement = this
  }
  // 配置は持たない（吹き出しの位置決めが動けばよいので、大きさは全部 0）
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }
  get offsetWidth() {
    return 0
  }
  get offsetHeight() {
    return 0
  }
  scrollIntoView() {}
  setSelectionRange(start, end) {
    this.selectionStart = start
    this.selectionEnd = end
  }
  click() {
    this.dispatchEvent(miniEvent('click'))
  }
  closest(sel) {
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, sel)) return n
    return null
  }
  querySelectorAll(sel) {
    return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [...(matches(c, sel) ? [c] : []), ...c.querySelectorAll(sel)] : []))
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null
  }
}

class MiniDocument extends MiniNode {
  constructor() {
    super(9, '#document', null)
    this.documentElement = new MiniElement('html', this)
    this.appendChild(this.documentElement)
    this.body = new MiniElement('body', this)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
    // 無いと react-dom が古い IE 向けの道（propertychange）に入る
    this.oninput = null
  }
  createElement(tag) {
    return new MiniElement(tag, this)
  }
  createTextNode(v) {
    const t = new MiniNode(3, '#text', this)
    t.nodeValue = v
    return t
  }
  querySelector(sel) {
    return this.documentElement.querySelector(sel)
  }
  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel)
  }
}

/** イベントを1つ作る（props: key・metaKey など） */
export function miniEvent(type, props = {}) {
  return {
    type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    stopped: false,
    timeStamp: 0,
    button: 0,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
    ...props,
  }
}

/** globalThis に window・document を置く（react-dom を読み込む前に呼ぶ）。戻り値は document */
export function installMiniDom() {
  const document = new MiniDocument()
  const window = new MiniEventTarget()
  Object.assign(window, {
    document,
    HTMLIFrameElement: class {},
    innerWidth: 1280,
    innerHeight: 800,
    // 試験が時計を差し替えられるよう、呼ばれた時の globalThis の物を使う
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    getSelection: () => null,
    getComputedStyle: () => ({}),
    requestAnimationFrame: (fn) => setImmediate(fn),
    cancelAnimationFrame: (id) => clearImmediate(id),
  })
  document.defaultView = window
  globalThis.Node = MiniNode
  globalThis.Element = MiniElement
  globalThis.HTMLElement = MiniElement
  globalThis.requestAnimationFrame = (fn) => setImmediate(fn)
  globalThis.window = window
  globalThis.document = document
  return document
}
