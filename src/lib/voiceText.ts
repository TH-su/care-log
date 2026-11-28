// 音声入力（マイクで話した内容を本文へ入れる）の文字の整え方の純関数。
//
// - 認識の道具（ブラウザの音声認識など）から届いた「確定した文」を、本文へ入れる前に整える
//   （日本語の間の空白を詰める・話した「句点」「読点」「改行」を記号にする・用語の言い換え表を当てる）
// - 本文のどこへ入れるか（カーソルの位置）を決める
// - 通信・DOM・React に触れない（tests/ から直接読み込んで確かめる）
// - 音声そのものは扱わない（ここに来るのは文字だけ。音声は保存しない設計・2026-11-28）
// - 実名・病名・記録本文由来の文字列を書かない（既定の言い換え表は一般の介護の用語だけ）

/** 言い換えの1件（認識で出やすい書き方 → 記録で使う書き方） */
export interface VoiceTerm {
  readonly from: string
  readonly to: string
}

/** 言い換え表の上限（設定の画面で編集できる分。多すぎると1回の置き換えが遅くなるため） */
export const VOICE_TERMS_MAX = 300
/** 1件の語の長さの上限 */
export const VOICE_TERM_LEN_MAX = 40

/**
 * 既定の言い換え表（仮置き・2026-11-28）。施設の設定（app_settings の voice_terms）があればそちらを足す。
 * 誤認識の実測は無く、表記の揺れを記録の書き方にそろえる控えめな分だけ。増やすのは現場で実際に出た誤りから
 * （設定の画面の言い換え表に足す）。
 */
export const DEFAULT_VOICE_TERMS: readonly VoiceTerm[] = [
  // ひらがなの短い読み（「ごえん」など）は「ご遠慮」の中にも当たるので入れない。足すのは前後に紛れない語だけ
  { from: 'エスピーオーツー', to: 'SpO2' },
  { from: 'エスピーオー2', to: 'SpO2' },
  { from: 'SPO2', to: 'SpO2' },
  { from: 'spo2', to: 'SpO2' },
  { from: 'SpO２', to: 'SpO2' },
  { from: '体変換', to: '体位変換' },
  { from: '端坐位', to: '端座位' },
]

/** 話して入れる記号（言葉 → 記号）。「まる」「てん」は普段の言葉に多いので使わない */
const SPOKEN_MARKS: readonly [RegExp, string][] = [
  [/(?:句点|くてん)/g, '。'],
  [/(?:読点|とうてん)/g, '、'],
  [/(?:改行|かいぎょう)/g, '\n'],
]

// 日本語の文字（ひらがな・カタカナ・漢字・全角の記号と数字）
const JA = '\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef'
const SPACE_BETWEEN_JA = new RegExp(`([${JA}])[ \\u3000]+(?=[${JA}])`, 'g')
const SPACE_AROUND_MARK = /[ 　]*([。、\n])[ 　]*/g

/** 言い換え表の1行の読めなかった理由（設定画面で行の番号と一緒に出す） */
export interface VoiceTermProblem {
  /** 1 から数えた行の番号 */
  readonly line: number
  readonly reason: string
}

/**
 * 言い換え表の文字（1行に「認識で出る語=記録の語」）を読み、読めなかった行とその理由も返す。
 * 空の行は飛ばす（理由は出さない）。同じ「認識で出る語」は後の行が勝ち、前の行に理由を付ける。
 * 上限を超えた行は読まない。
 */
export function checkVoiceTerms(raw: string | null | undefined): { terms: VoiceTerm[]; problems: VoiceTermProblem[] } {
  const problems: VoiceTermProblem[] = []
  if (typeof raw !== 'string' || raw.trim() === '') return { terms: [], problems }
  const map = new Map<string, { to: string; line: number }>()
  const lines = raw.split(/\r?\n/)
  lines.forEach((text, i) => {
    const line = i + 1
    if (text.trim() === '') return
    const eq = text.search(/[=＝]/)
    if (eq < 0) return void problems.push({ line, reason: '「=」がありません（「認識の語=記録の語」の形で書きます）' })
    const from = text.slice(0, eq).trim()
    const to = text.slice(eq + 1).trim()
    if (from === '') return void problems.push({ line, reason: '「=」の左（認識で出る語）が空です' })
    if (to === '') return void problems.push({ line, reason: '「=」の右（記録で使う語）が空です' })
    if (from.length > VOICE_TERM_LEN_MAX || to.length > VOICE_TERM_LEN_MAX)
      return void problems.push({ line, reason: `語が長すぎます（${VOICE_TERM_LEN_MAX}字まで）` })
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(from + to) || /[=＝]/.test(to))
      return void problems.push({ line, reason: '使えない文字（「=」の2つ目・制御文字）があります' })
    if (from === to) return void problems.push({ line, reason: '左右が同じ語です（言い換えになりません）' })
    const prev = map.get(from)
    if (prev !== undefined) {
      problems.push({ line: prev.line, reason: `同じ語が ${line} 行目にもあります（後の行を使います）` })
      map.delete(from)
    } else if (map.size >= VOICE_TERMS_MAX) {
      return void problems.push({ line, reason: `${VOICE_TERMS_MAX}件を超えたので読みません` })
    }
    map.set(from, { to, line })
  })
  problems.sort((a, b) => a.line - b.line)
  return { terms: [...map].map(([from, v]) => ({ from, to: v.to })), problems }
}

/** 言い換え表の文字を読む（崩れた行は飛ばす。理由が要る時は checkVoiceTerms） */
export function parseVoiceTerms(raw: string | null | undefined): VoiceTerm[] {
  return checkVoiceTerms(raw).terms
}

/** 既定の表と施設の表を合わせる（同じ語は施設の表が勝つ） */
export function mergeVoiceTerms(base: readonly VoiceTerm[], extra: readonly VoiceTerm[]): VoiceTerm[] {
  const map = new Map<string, string>()
  for (const t of base) map.set(t.from, t.to)
  for (const t of extra) map.set(t.from, t.to)
  return [...map].map(([from, to]) => ({ from, to }))
}

/** 言い換え表を当てる（長い語から先に当て、置き換えた後の文字は二度と置き換えない） */
export function applyVoiceTerms(text: string, terms: readonly VoiceTerm[]): string {
  if (text === '' || terms.length === 0) return text
  const sorted = [...terms].filter((t) => t.from !== '').sort((a, b) => b.from.length - a.from.length)
  if (sorted.length === 0) return text
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const to = new Map(sorted.map((t) => [t.from, t.to]))
  const re = new RegExp(sorted.map((t) => esc(t.from)).join('|'), 'g')
  return text.replace(re, (m) => to.get(m) ?? m)
}

/**
 * 認識の道具から届いた確定した文を整える。
 * 日本語の間の空白を詰める → 話した記号を入れる → 言い換え表を当てる → 前後の空白を落とす
 */
export function tidyDictation(raw: string, terms: readonly VoiceTerm[]): string {
  let s = typeof raw === 'string' ? raw : ''
  s = s.replace(/\r\n?/g, '\n')
  for (const [re, mark] of SPOKEN_MARKS) s = s.replace(re, mark)
  s = s.replace(SPACE_BETWEEN_JA, '$1')
  s = s.replace(SPACE_AROUND_MARK, '$1')
  s = applyVoiceTerms(s, terms)
  return s.replace(/^[ 　]+|[ 　]+$/g, '')
}

/**
 * 本文のカーソルの位置（選んでいる範囲はその文字を置き換える）へ文を入れる。
 * 前の文が「。」「、」「改行」以外で終わり、入れる文が日本語で始まる時は間に何も足さない
 * （句読点は話した人が「句点」と言うか、後で手で直す。勝手に「。」を足さない）。
 * 位置が範囲の外・数でない時は末尾へ入れる。
 */
export function insertDictation(
  body: string,
  selStart: number,
  selEnd: number,
  text: string,
): { body: string; caret: number } {
  const b = typeof body === 'string' ? body : ''
  if (text === '') return { body: b, caret: clamp(selEnd, b.length) }
  let s = Number.isInteger(selStart) ? selStart : b.length
  let e = Number.isInteger(selEnd) ? selEnd : b.length
  if (s < 0 || s > b.length) s = b.length
  if (e < s || e > b.length) e = s
  const next = b.slice(0, s) + text + b.slice(e)
  return { body: next, caret: s + text.length }
}

function clamp(n: number, max: number): number {
  return Number.isInteger(n) && n >= 0 && n <= max ? n : max
}
