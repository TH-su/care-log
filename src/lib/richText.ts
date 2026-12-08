// 申し送りの本文の太字・斜体（2026-12-08 本人指示「入力時に太字・斜体にでき、そのまま表示できるように」）。
//
// 保存の形は変えない: 本文（notes.body・text）の中に印を書くだけ。
//   **太字**  … 太字
//   __斜体__  … 斜体
// 本番の申し送り（約9400件・2026-12-08 に件数だけ数えた）に「**」「__」は1件も無い＝今ある記事の見え方は変わらない。
// 印は組で使う。組にならない印・中身が空の印はそのまま文字として出す（読み違えて文字を消さない）。
// 太字の中に斜体（またはその逆）を入れられる。組は改行をまたいでもよい。
//
// どの関数も例外を出さない（どんな文字でも描ける・壊れた印は文字のまま）。画面へは React の要素で描き、innerHTML は使わない。

export type RichNode = { t: 'text'; s: string } | { t: 'b' | 'i'; c: RichNode[] }

export type RichKind = 'b' | 'i'

export const RICH_MARK: Record<RichKind, string> = { b: '**', i: '__' }

/**
 * 組になった印を探す（印・中身1文字以上・同じ印で閉じる）。中身は最短。
 * ・「*」「_」が3つ以上続く所（記入欄の線「______」・区切りの「*****」）は印にしない（文字を消さない）
 * ・英数字に挟まれた「__」（a__b__c のような書き方）は斜体にしない
 * ・閉じた印のすぐ後ろに次の組の印が続く形（**甲****乙**＝ボタンで続けて太字にした時）は2つの組
 */
const PAIR_RE = /(?<!\*)\*\*(?!\*)([\s\S]+?)(?<!\*)\*\*|(?<![_A-Za-z0-9])__(?!_)([\s\S]+?)(?<!_)__(?![A-Za-z0-9])/

/** 解析の深さの上限（組の中の組。極端に深い文でも止まる） */
const MAX_DEPTH = 8

function parseAt(s: string, depth: number): RichNode[] {
  const out: RichNode[] = []
  let rest = s
  // 印の無い文は1つの文字の塊（ほとんどの記事はここで終わる）
  while (rest !== '') {
    const m = depth < MAX_DEPTH ? PAIR_RE.exec(rest) : null
    if (m === null) {
      out.push({ t: 'text', s: rest })
      break
    }
    if (m.index > 0) out.push({ t: 'text', s: rest.slice(0, m.index) })
    const kind: RichKind = m[1] !== undefined ? 'b' : 'i'
    out.push({ t: kind, c: parseAt(m[1] ?? m[2] ?? '', depth + 1) })
    rest = rest.slice(m.index + m[0].length)
  }
  return out
}

/** 本文を文字と太字・斜体の塊に分ける（文字以外の値は空として扱う） */
export function parseRich(s: unknown): RichNode[] {
  if (typeof s !== 'string' || s === '') return []
  try {
    return parseAt(s, 0)
  } catch {
    return [{ t: 'text', s }]
  }
}

/** 印を含むか（描き分けが要るか）。含まない本文はそのまま文字で描く */
export function hasRich(s: unknown): boolean {
  return typeof s === 'string' && PAIR_RE.test(s)
}

function flatten(nodes: RichNode[]): string {
  let out = ''
  for (const n of nodes) out += n.t === 'text' ? n.s : flatten(n.c)
  return out
}

/**
 * 組になった印を外した文（検索・切り詰め・読み上げ・確かめの窓・紙など、太字・斜体を描かない所で使う）。
 * 組にならない印は残す（画面に出す文字と同じ）
 */
export function plainText(s: unknown): string {
  if (typeof s !== 'string') return ''
  if (!hasRich(s)) return s
  return flatten(parseRich(s))
}

/**
 * 入力欄の選んだ範囲を太字・斜体の印で囲む（もう囲まれていれば外す）。
 * 何も選んでいない時は、印の組を入れて間にカーソルを置く（空の組の間でもう一度押すと組を外す）。
 * 選んだ範囲の前後の空白・改行は印の外に出す（「** 文**」のような形にしない）。
 * 太字の中の斜体（またはその逆）を選んで押した時は、外側の同じ印を外す。
 * 印の片方だけを含む範囲（組をまたいだ選び方）は何もしない（本文を崩さない）。返すのは新しい本文と、選び直す範囲
 */
export function toggleRich(
  value: string,
  start: number,
  end: number,
  kind: RichKind,
): { value: string; start: number; end: number } {
  const mark = RICH_MARK[kind]
  const len = mark.length
  let a = Math.max(0, Math.min(start, end, value.length))
  let b = Math.max(0, Math.min(Math.max(start, end), value.length))
  // 前後の空白・改行は印の外に出す
  while (a < b && /\s/.test(value[a])) a += 1
  while (b > a && /\s/.test(value[b - 1])) b -= 1
  if (a === b) {
    // 空の組の間でもう一度押した: 組を外す
    if (a >= len && value.slice(a - len, a) === mark && value.slice(a, a + len) === mark) {
      return { value: value.slice(0, a - len) + value.slice(a + len), start: a - len, end: a - len }
    }
    // 何も選んでいない: 印の組を入れて、間にカーソル
    return { value: value.slice(0, a) + mark + mark + value.slice(a), start: a + len, end: a + len }
  }
  // 選んだ範囲のすぐ外側が同じ印なら外す（間に別の印の組が挟まっていても、その外側を見る）
  const other = mark === RICH_MARK.b ? RICH_MARK.i : RICH_MARK.b
  let l = a
  let r = b
  for (let i = 0; i < MAX_DEPTH && l >= len; i += 1) {
    if (value.slice(l - len, l) === mark && value.slice(r, r + len) === mark) {
      return { value: value.slice(0, l - len) + value.slice(l, r) + value.slice(r + len), start: a - len, end: b - len }
    }
    if (value.slice(l - other.length, l) === other && value.slice(r, r + other.length) === other) {
      l -= other.length
      r += other.length
      continue
    }
    break
  }
  // 選んだ範囲が印ごと囲まれていれば外す
  const sel = value.slice(a, b)
  if (sel.length > len * 2 && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(len, sel.length - len)
    return { value: value.slice(0, a) + inner + value.slice(b), start: a, end: a + inner.length }
  }
  // 組をまたいだ選び方（印の片方だけを含む）: 何もしない
  if (/\*\*|__/.test(plainText(sel))) return { value, start, end }
  return { value: value.slice(0, a) + mark + sel + mark + value.slice(b), start: a + len, end: b + len }
}
