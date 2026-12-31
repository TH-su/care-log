// デイ（せせらぎ）の「バイタル・食事」の画面を「4項目の表」にした時の純ロジック（副作用なし・DB/DOM に触れない）。
// 2026-12-26 本人の指示「バイタル・機能訓練・食事・排泄の4項目を同じ画面に並べる・入力済みの欄からグレーにしていき、未入力だけが目立って残る・
// 水分量は別で入力すればよい」。tests/daycare-four.test.mjs から node で直接読む（拡張子付きで import する）。
//
// 決まり:
// ・「残り n」に数えるのは バイタル・機能訓練・食事 の3項目（1項目に空の欄が1つでもあれば1・最大3）。排泄は数えない（別アプリの記録を読むだけ）
// ・数えるのは到着した方（在席・帰宅）だけ。来所前・休み・入院中の方は数えない・氏名の欄を赤くしない
// ・読めていない項目（昼食・機能訓練を読めない時）は数えない（「未」と言い切らない）
// 個人情報は扱わない（数と決まった語だけ。氏名は画面が持つ）。

/** 残りを数える3項目（排泄は入れない） */
export type FourItem = 'vitals' | 'training' | 'meals'
export const FOUR_ITEMS: readonly FourItem[] = ['vitals', 'training', 'meals']
export const FOUR_ITEM_LABEL: Record<FourItem, string> = { vitals: 'バイタル', training: '機能訓練', meals: '食事' }

/** 上の札の絞り込み（all＝全員・blank＝未入力が1つでも残る方・ほかはその項目が残る方） */
export type FourFilter = 'all' | 'blank' | FourItem
export const FOUR_FILTERS: readonly FourFilter[] = ['all', 'blank', 'vitals', 'training', 'meals']
export const FOUR_FILTER_LABEL: Record<FourFilter, string> = { all: '全員', blank: '未入力だけ', vitals: 'バイタル', training: '機能訓練', meals: '食事' }

/**
 * 未入力の方の氏名の欄（と上の札の数）の見た目＝薄い赤。2026-12-31 本人の指示「行が黒くなるのをやめたい・前回の数値が見えるように・名前欄の列だけ薄い赤」で、
 * 12-26 の黒地に白から替えた。空の欄そのものは塗らない（白い地のまま＝前回の値が読める）
 */
export const FOUR_BLANK_NAME_CLS = 'bg-blank-name-bg text-ink'
/** 入力済みの欄の見た目（グレーに沈める。字と地の差は 4.5:1 以上＝ink3 と surface2） */
export const FOUR_DONE_CLS = 'bg-surface2 text-ink3'

/** 1人の残り（その項目に未入力がある＝true）。null＝数えない方（来所前・休み・入院中） */
export interface FourRemaining {
  vitals: boolean
  training: boolean
  meals: boolean
  /** 残っている項目の数（0〜3） */
  count: number
  /** 読めていない項目がある（機能訓練・昼食を読み込み中か読めない）＝「済」と言い切らない（2026-12-26 反証レビュー） */
  unknown: boolean
}

/**
 * 1人の残り。arrived＝到着した方（在席・帰宅）。vitalBlank・lunchBlank＝空の欄の数（null＝読めていない＝数えない）。
 * trainingFilled＝機能訓練の記録がある（null＝読めていない＝数えない）。到着していない方は null（数えない・氏名の欄を赤くしない）
 */
export function fourRemaining(p: { arrived: boolean; vitalBlank: number | null; trainingFilled: boolean | null; lunchBlank: number | null }): FourRemaining | null {
  if (!p.arrived) return null
  const vitals = p.vitalBlank !== null && Number.isFinite(p.vitalBlank) && p.vitalBlank > 0
  const training = p.trainingFilled === false
  const meals = p.lunchBlank !== null && Number.isFinite(p.lunchBlank) && p.lunchBlank > 0
  const unknown = p.vitalBlank === null || p.trainingFilled === null || p.lunchBlank === null
  return { vitals, training, meals, count: (vitals ? 1 : 0) + (training ? 1 : 0) + (meals ? 1 : 0), unknown }
}

/** 到着した方か（在席・帰宅）。来所前（planned）・休み（absent）は false */
export function fourArrived(state: string | null | undefined): boolean {
  return state === 'present' || state === 'left'
}

/** その方を絞り込みに出すか。数えない方（null）は「全員」の時だけ出す */
export function fourFilterMatch(filter: FourFilter, rem: FourRemaining | null): boolean {
  if (filter === 'all') return true
  if (rem === null) return false
  return filter === 'blank' ? rem.count > 0 : rem[filter]
}

/** 上の札の数（all＝並べる方の数・ほかは残っている方の数）。rems は並べる方の1人ずつの残り（数えない方は null） */
export function fourCounts(rems: readonly (FourRemaining | null)[]): Record<FourFilter, number> {
  const out: Record<FourFilter, number> = { all: rems.length, blank: 0, vitals: 0, training: 0, meals: 0 }
  for (const r of rems) {
    if (r === null) continue
    if (r.count > 0) out.blank += 1
    for (const k of FOUR_ITEMS) if (r[k]) out[k] += 1
  }
  return out
}

/** 氏名の欄の2段目の文（「残り n」・全部済んだら「済」・読めていない項目があれば「確認中」）。数えない方は null（今の表示のまま） */
export function fourNameLine(rem: FourRemaining | null): string | null {
  if (rem === null) return null
  return rem.count > 0 ? `残り ${rem.count}` : rem.unknown ? '確認中' : '済'
}

/**
 * 排泄の欄の文（読むだけ）: その日の回数（「尿2 便1」）。記録が無い・その日を読めない時は「—」（「未」にしない・0回と言い切らない）。
 * d＝その日の記録（urine＝排尿の回数・stools＝排便の件）。null＝その日の記録を出せない
 */
export function excretionCountText(d: { urine: number; stools: readonly unknown[]; recorded?: boolean } | null | undefined): string {
  if (d === null || d === undefined) return '—'
  const parts: string[] = []
  if (Number.isFinite(d.urine) && d.urine > 0) parts.push(`尿${d.urine}`)
  if (d.stools.length > 0) parts.push(`便${d.stools.length}`)
  return parts.length > 0 ? parts.join(' ') : '—'
}

// ── 特記（決まった文か自由な文を、区分「デイ」の申し送りとして残す。新しい表・列は作らない） ──

/** 特記の決まった文（2026-12-26 本人の指示の案） */
export const SPECIAL_NOTE_PHRASES: readonly string[] = ['食欲なし', '入浴中止', '早退', '体調不良', '転倒なし']
/** 特記の長さの上限（申し送りのひと言と同じ 100 字） */
export const SPECIAL_NOTE_MAX = 100
/** 表の欄に出す長さ（決まった文の4字。これより長い時は先頭だけ＋「…」＝特記の列を広げない） */
export const SPECIAL_NOTE_SHOWN = 4

/** 特記の申し送りの冪等キーの頭（その日の全員）。申し送りの印（dcn:）とは別の頭＝印の部品の数え方に混ざらない */
export function specialNoteDayPrefix(day: string): string {
  return `dcsp:${day}:`
}
/** 特記の冪等キー: dcsp:<業務日>:<利用者id>:<送るたびの印>（印は英小文字と数字・1〜16字。送り直しは同じ鍵＝二重にならない） */
export function specialNoteKey(day: string, residentId: number, token: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('特記の鍵の日付の形が違います')
  if (!Number.isSafeInteger(residentId) || residentId <= 0) throw new Error('特記の鍵の利用者の番号が違います')
  if (!/^[0-9a-z]{1,16}$/.test(token)) throw new Error('特記の鍵の token の形が違います')
  return `${specialNoteDayPrefix(day)}${residentId}:${token}`
}
/** 鍵を読む（形が違えば null） */
export function parseSpecialNoteKey(key: string | null | undefined): { day: string; residentId: number } | null {
  if (typeof key !== 'string') return null
  const m = /^dcsp:(\d{4}-\d{2}-\d{2}):(\d+):[0-9a-z]{1,16}$/.exec(key)
  if (m === null) return null
  const residentId = Number(m[2])
  return Number.isSafeInteger(residentId) && residentId > 0 ? { day: m[1], residentId } : null
}

/** 特記の文を送る形にそろえる（前後の空白を落とすだけ。全角・半角や記号は書き換えない）。空なら null */
export function normalizeSpecialNote(text: string): string | null {
  const t = text.trim()
  return t === '' ? null : t
}
/** 特記の文の検査（理由の文。null＝送れる） */
export function specialNoteError(text: string): string | null {
  const t = normalizeSpecialNote(text)
  if (t === null) return '特記の文を選ぶか、書いてください。'
  return [...t].length > SPECIAL_NOTE_MAX ? `特記は ${SPECIAL_NOTE_MAX} 字までで入れてください。` : null
}
/** 決まった文を押した時の欄の文: 空なら入れ、既にその文が入っていれば変えず、ほかの文があれば「・」でつなぐ */
export function specialNoteWithPhrase(current: string, phrase: string): string {
  const cur = current.trim()
  if (cur === '') return phrase
  if (cur.split('・').includes(phrase)) return cur
  return `${cur}・${phrase}`
}
/**
 * 決まった文のボタンの付け外し（2026-12-31 反証レビューの軽い指摘）: 入っていなければ足し（specialNoteWithPhrase）、入っていれば、その文だけを外す
 * （ほかの文・自由に書いた文は残す）
 */
export function specialNoteTogglePhrase(current: string, phrase: string): string {
  const parts = current.trim().split('・')
  if (!parts.includes(phrase)) return specialNoteWithPhrase(current, phrase)
  return parts.filter((x) => x !== phrase).join('・')
}
/** 表の欄に出す短い形（長ければ先頭だけ＋「…」。改行は空白に） */
export function specialNoteShort(text: string, max: number = SPECIAL_NOTE_SHOWN): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

/**
 * その日・その方の特記の行（生きている申し送りのうち、鍵が特記のもの）を、書いた順に並べる（2026-12-31: 表の中の取り消しの一覧が、欄の文と同じ行を使う）。
 * rows＝その日のデイの申し送り（鍵・取り消しの印つき）。受信した行を信じない: 日・人の違う鍵・本文が空の行は捨てる
 */
export function specialNoteRowsOf<T extends { clientKey: string | null; deleted: boolean; body: string; residentId: number | null }>(
  rows: readonly T[],
  day: string,
  residentId: number,
): T[] {
  const out: T[] = []
  for (const r of rows) {
    if (r.deleted || r.residentId !== residentId) continue
    const k = parseSpecialNoteKey(r.clientKey)
    if (k === null || k.day !== day || k.residentId !== residentId) continue
    if (r.body.trim() !== '') out.push(r)
  }
  return out
}

/** その日・その方の特記の文（specialNoteRowsOf の行の本文。前後の空白は落とす） */
export function specialNotesOf(
  rows: readonly { clientKey: string | null; deleted: boolean; body: string; residentId: number | null }[],
  day: string,
  residentId: number,
): string[] {
  return specialNoteRowsOf(rows, day, residentId).map((r) => r.body.trim())
}
