// 申し送りの行の「自由に選んだ色」（notes.color_hex・0071・2026-12-08 本人指示「エクセルなどのように自由に色を選べる」）の純関数。
// 値は #rrggbb の小文字だけ（サーバーの check notes_color_hex_check と同じ形）。ある時は 5色の名前（color）より優先して塗る。
// 地の色が濃い時も文字が読めるように、地の明るさから文字の色（明るい表示／暗い表示のどちらの文字の値を使うか）を決める。
// 拡張子付きで import する（tests から直接読めるようにするため・noteCategory.ts と同じ）。個人情報は扱わない。

const HEX_RE = /^#[0-9a-f]{6}$/

/** #rrggbb（大文字・前後の空白は許して小文字にそろえる）。形が違えば null */
export function normalizeColorHex(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim().toLowerCase()
  return HEX_RE.test(t) ? t : null
}

/**
 * 色の候補（エクセルの「標準の色」に倣った淡い地の並び・6色×5段）。文字は濃い色のまま読める明るさにしてある
 * （5段目まで地との差 4.5:1 以上＝tests/note-color.test.mjs で確かめる）。並びは列ごとに 赤・橙・黄・緑・青・紫
 */
export const COLOR_SWATCHES: readonly string[] = [
  '#fde2e2', '#fde9d7', '#fff6cc', '#e2f5dc', '#dcecfb', '#ece3f7',
  '#f9c5c5', '#fbd3b0', '#ffec99', '#c6ebba', '#bcdaf7', '#d9c8ef',
  '#f6b3b3', '#f8b98a', '#ffe066', '#a8e09a', '#9cc8f2', '#cdb8ec',
  '#ffffff', '#f2f2f2', '#e6e6e6', '#d9d9d9', '#cccccc', '#bfbfbf',
]

/** 色の名前（読み上げ用・候補だけ）。候補にない色は #rrggbb のまま読む */
const HUE_NAMES = ['赤', '橙', '黄', '緑', '青', '紫'] as const
export function colorHexLabel(hex: string): string {
  const i = COLOR_SWATCHES.indexOf(hex)
  if (i < 0) return `自由な色 ${hex}`
  const row = Math.floor(i / 6)
  if (row === 3) return ['白', '薄い灰色', '灰色1', '灰色2', '灰色3', '灰色4'][i % 6]
  return `${HUE_NAMES[i % 6]}（${['ごく淡い', '淡い', 'やや淡い'][row]}）`
}

/** sRGB の相対輝度（WCAG 2.x） */
export function relativeLuminance(hex: string): number {
  const h = normalizeColorHex(hex)
  if (h === null) return 1
  const ch = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
  const lin = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

/** 2色のコントラスト比（WCAG 2.x） */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

/** 濃い文字（明るい表示の値）・明るい文字（暗い表示の値）。tokens.css の --c-ink 系・--c-danger と同じ値 */
export const INK_ON_LIGHT = { ink: '#14191f', ink2: '#414e5a', ink3: '#5f6c77', danger: '#9e1c24' } as const
export const INK_ON_DARK = { ink: '#e9eef2', ink2: '#b0bdc7', ink3: '#8695a0', danger: '#f5919a' } as const

/** 地の色に合わせた文字の組（濃い文字の方が地との差が大きければ濃い文字） */
export function inkFor(hex: string): typeof INK_ON_LIGHT | typeof INK_ON_DARK {
  return contrastRatio(hex, INK_ON_LIGHT.ink) >= contrastRatio(hex, INK_ON_DARK.ink) ? INK_ON_LIGHT : INK_ON_DARK
}

/** 自由な色を敷く行に付ける印（sheet.css が画面だけで地の色と字の色を当てる。紙は今までどおり地なし・濃い字） */
export const COLOR_HEX_CLASS = 'dsheet-hex-row'

/**
 * 行に敷く時の style（地の色と、行の中の字の色を CSS の変数で渡す）。形が違う色は null（塗らない）。
 * 実際に当てるのは sheet.css の .dsheet-hex-row（@media screen の中だけ）＝紙では字の色を変えない
 * （紙は地を刷らないので、明るい字に変えると白い紙に白い字になる）
 */
export function colorHexStyle(hex: string | null | undefined): Record<string, string> | null {
  const h = normalizeColorHex(hex)
  if (h === null) return null
  const k = inkFor(h)
  // 真ん中あたりの明るさの地（例 #ff0000）は濃い字・明るい字のどちらも 4.5:1 に届かないことがあるので、主の字だけ黒か白にする
  // （黒・白の強い方は、どの地でも 4.5:1 以上になる）
  const ink =
    contrastRatio(h, k.ink) >= 4.5 ? k.ink : contrastRatio(h, '#000000') >= contrastRatio(h, '#ffffff') ? '#000000' : '#ffffff'
  return {
    '--dsheet-hex-bg': h,
    '--dsheet-hex-ink': ink,
    // 薄い字（✕・空の欄の「内容」など）も 4.5:1 に届かない地では、届く方へ寄せる（薄い字→やや薄い字→主の字・2026-12-08 反証レビュー）
    '--dsheet-hex-ink2': contrastRatio(h, k.ink2) >= 4.5 ? k.ink2 : ink,
    '--dsheet-hex-ink3': contrastRatio(h, k.ink3) >= 4.5 ? k.ink3 : contrastRatio(h, k.ink2) >= 4.5 ? k.ink2 : ink,
    // 注意の赤が淡い灰・紫の地で 4.5:1 に届かない時は主の字にする（読めることを先にする）
    '--dsheet-hex-danger': contrastRatio(h, k.danger) >= 4.5 ? k.danger : ink,
    // リンク色の字（分類・記入者のボタン）は地に合わせられないので主の字にそろえる（下線などの形はそのまま）
    '--dsheet-hex-link': ink,
    // 行の中の保存の一言（保存しました・送信待ち）の緑・茶も地に合わせられないので主の字にそろえる（意味は文字が持つ）
    '--dsheet-hex-ok': ink,
    '--dsheet-hex-warn': ink,
  }
}

/** 日勤申し送り（16時以降）の欄の行に敷く地の色（2026-12-08 本人指示「ビビッドな水色」・添付の色から取った値）。
 *  色を選んでいない行だけに敷き、5色・自由な色・指示・決定事項の黄色を選んだ行はその色が勝つ。画面だけで紙は変えない */
export const AFTER16_ROW_HEX = '#5796f2'
