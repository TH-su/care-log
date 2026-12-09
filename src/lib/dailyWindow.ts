// 日報（申送）の表示する日の並び（2026-12-09 本人指示「1日を20日に変える・12/10 から › で 12/11 へ・12/10 以降へのスクロールで次の日」）。
// ・区切りは今までどおり 1〜10 / 11〜20 / 21〜月末（月末が31日なら 21〜31）。取得もこの区切りごとに1回（件数の上限を超えない）
// ・表示単位 10日＝その日の区切り。20日＝その日の区切りと次の区切り（仮置き・次の日へ進む用途に合わせた）
// ・続きの区切りを下に足せる（› で表示の外へ進んだ時・下の端まで読んだ時）。足すのは DAILY_MAX_BLOCKS の区切りまで
// ・画面・先読み（cachedReads）が同じ規則を使う。import を持たない（node の試験がそのまま読む）

export type DailyUnit = '10' | '20'
export const DAILY_UNITS: readonly DailyUnit[] = ['10', '20']
export const DAILY_DEFAULT_UNIT: DailyUnit = '10'
/** 1画面に並べる区切りの上限（10日＋続き2つ・20日＋続き1つ＝最大33日。取り置きの上限より少なく保つ） */
export const DAILY_MAX_BLOCKS = 3

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
const pad2 = (n: number) => String(n).padStart(2, '0')

/** 保存済みの値を既知値で照合する（前の版の '1'〔1日〕・未知値・読めない値は既定の10日） */
export function parseDailyUnit(raw: string | null | undefined): DailyUnit {
  return raw === '10' || raw === '20' ? raw : DAILY_DEFAULT_UNIT
}

/**
 * その日が属する10日区切りの日を並べる（1〜10 / 11〜20 / 21〜月末）。
 * 壊れた値では「その日1日だけ」を返す（区切りが作れなくても画面は開ける）。
 */
export function dailyBlockDays(iso: string): string[] {
  if (!ISO_RE.test(iso)) return [iso]
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  const last = new Date(y, m, 0).getDate()
  if (!Number.isFinite(last) || last < 28 || m < 1 || m > 12 || d < 1 || d > last) return [iso]
  const start = d <= 10 ? 1 : d <= 20 ? 11 : 21
  const end = start === 21 ? last : start + 9
  const out: string[] = []
  for (let i = start; i <= end; i++) out.push(`${y}-${pad2(m)}-${pad2(i)}`)
  return out
}

/** 次の日（壊れた値はそのまま返す） */
function nextIso(iso: string): string {
  if (!ISO_RE.test(iso)) return iso
  const dt = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + 1)
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
}

/** 区切りの数（表示単位の分＋足した続きの分。上限で抑える） */
export function dailyBlockCount(unit: DailyUnit, ext: number): number {
  const base = unit === '20' ? 2 : 1
  const e = Number.isInteger(ext) && ext > 0 ? ext : 0
  return Math.min(DAILY_MAX_BLOCKS, base + e)
}

/** あと何区切り足せるか（0 なら足せない＝次の区切りへ移る） */
export function dailyExtRoom(unit: DailyUnit, ext: number): number {
  const base = unit === '20' ? 2 : 1
  const e = Number.isInteger(ext) && ext > 0 ? ext : 0
  return Math.max(0, DAILY_MAX_BLOCKS - base - e)
}

/** 表示する日の並び（古い順）。base の区切りから、表示単位と続きの数だけ区切りを並べる */
export function dailyWindowDays(base: string, unit: DailyUnit, ext: number): string[] {
  const out = dailyBlockDays(base)
  // 区切りが作れない壊れた値は、その日1日だけ（続きは足さない。正しい区切りは必ず8日以上）
  if (out.length < 8) return out
  const n = dailyBlockCount(unit, ext)
  for (let i = 1; i < n; i++) out.push(...dailyBlockDays(nextIso(out[out.length - 1])))
  return out
}

/** 表示の最後の日の次の日（続きの区切りの頭。並びが空なら null） */
export function dailyAfterLast(days: readonly string[]): string | null {
  if (days.length === 0) return null
  const last = days[days.length - 1]
  return ISO_RE.test(last) ? nextIso(last) : null
}

/** 並びを取得の単位（10日区切り）に分ける（区切りの順・各区切りの中は並びの順） */
export function dailySplitBlocks(days: readonly string[]): string[][] {
  const groups = new Map<string, string[]>()
  for (const d of days) {
    const k = dailyBlockDays(d)[0] ?? d
    const g = groups.get(k)
    if (g) g.push(d)
    else groups.set(k, [d])
  }
  return [...groups.values()]
}

/**
 * 日付を移す時の動き（純関数）。
 * - 'scroll'  … もう表示している日。並びは変えず、その日の頭へ送るだけ
 * - 'append'  … 表示の最後の次の日で、まだ区切りを足せる。続きの区切りを下に足してからその日へ送る
 * - 'rebuild' … それ以外。その日の区切りから並べ直す（表示から外れる日に書きかけがあれば確かめる）
 */
export type DailyMove = { kind: 'scroll' } | { kind: 'append' } | { kind: 'rebuild' }
export function dailyMoveKind(visible: readonly string[], next: string, unit: DailyUnit, ext: number): DailyMove {
  if (visible.includes(next)) return { kind: 'scroll' }
  if (dailyAfterLast(visible) === next && dailyExtRoom(unit, ext) > 0) return { kind: 'append' }
  return { kind: 'rebuild' }
}
