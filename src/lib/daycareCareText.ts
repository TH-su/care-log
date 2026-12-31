// デイの個別記録の文を、押した言葉（チップ）から組み立てる純ロジック（副作用なし・DB/DOM に触れない・外部の AI を使わない）。
// tests/daycare-care-text.test.mjs から node で直接読む。2026-12-30 本人指示。
//
// ・項目は5つ（入浴・体操・起立訓練・行動観察・食事）。残す単位は1人・1日・1項目（2026-12-23 代表者の決定）
// ・押した言葉だけを文にする。押していない事（事実）を言い回しの中で足さない。言い回しの候補は同じ意味のものだけ
// ・言葉ごとに「続く形・逆接の形・言い切りの形」を持ち、良い事と注意する事が並ぶ時は「〜が、」でつなぐ
// ・同じ言葉でも番号（seed）で言い回しが変わる。前回と同じ文にならない番号を選ぶ（pickSeed）
// ・いつもと違う事（発熱・ゴロ音など）は手で打つ（free）。文の最後にそのまま付ける
// ・昼食の量は食事の記録から（amt.m10s8 の形）。参加した活動は活動の記録から入れる
// ・職員が後から登録した言葉（daycare_care_phrases・0079・2026-12-31 本人指示）は 'x.番号'。登録した文をそのまま1文として、決まった言葉の文の後ろに足す
// 個人情報は扱わない（氏名を文に入れない）。

export type CareKind = 'bath' | 'exercise' | 'stand' | 'behavior' | 'meal'
export const CARE_KINDS: readonly CareKind[] = ['bath', 'exercise', 'stand', 'behavior', 'meal']
export const CARE_KIND_LABEL: Record<CareKind, string> = {
  bath: '入浴',
  exercise: '体操',
  stand: '起立訓練',
  behavior: '行動観察',
  meal: '食事',
}
/** 文の長さの上限（DB の check と同じ） */
export const CARE_BODY_MAX = 500
/** 手で打つ欄の長さの上限 */
export const CARE_FREE_MAX = 200

export interface CareChip {
  id: string
  label: string
}
export interface CareGroup {
  id: string
  label: string
  multi?: true
  chips: readonly CareChip[]
  /** この組を選んだら外す組（両立しない組。逆向きにも効く） */
  not?: readonly string[]
}

const c = (id: string, label: string): CareChip => ({ id, label })
const CARE_LEVELS = [c('self', '自分で'), c('prompt', '声かけで'), c('part', '一部介助'), c('full', '全介助')]
const MOVE_LEVELS = [c('ok', '安定'), c('shaky', 'やや不安定'), c('assist', '介助')]

export const CARE_GROUPS: Record<CareKind, readonly CareGroup[]> = {
  bath: [
    { id: 'call', label: '声かけに', chips: [c('smooth', 'スムーズ'), c('slow', '何度か声かけ'), c('refuse', 'はじめ拒否')] },
    { id: 'dress', label: '着脱', chips: CARE_LEVELS },
    { id: 'wash', label: '洗身', chips: CARE_LEVELS },
    { id: 'hair', label: '洗髪', chips: CARE_LEVELS },
    { id: 'spot', label: '介助した所', multi: true, chips: [c('back', '背部'), c('toe', '足先'), c('hip', '臀部'), c('lower', '下半身'), c('reach', '手の届かない所')] },
    { id: 'go', label: '移動', chips: MOVE_LEVELS },
    { id: 'trans', label: '移乗', chips: MOVE_LEVELS },
    { id: 'rise', label: '立ち上がり', chips: MOVE_LEVELS },
    { id: 'hold', label: '立位保持', chips: MOVE_LEVELS },
    { id: 'step', label: '浴槽の跨ぎ', chips: MOVE_LEVELS },
    { id: 'note', label: '気づき', multi: true, chips: [c('left', '左への傾き'), c('right', '右への傾き'), c('knee', '膝折れ'), c('sway', 'ふらつき'), c('sudden', '急な立ち上がり')] },
    { id: 'mood', label: 'お湯の中', multi: true, chips: [c('relax', 'リラックス'), c('song', '歌を歌う'), c('talk', '会話を楽しむ')] },
    { id: 'skin', label: '皮膚', chips: [c('ok', 'トラブルなし'), c('same', '悪化なし'), c('dry', '乾燥あり'), c('red', '赤みあり')] },
    { id: 'after', label: '入浴後', chips: [c('fine', '変わりなし'), c('tired', '疲れあり・静養')] },
  ],
  exercise: [
    { id: 'what', label: '内容', multi: true, not: ['no'], chips: [c('group', '集団体操'), c('stick', '棒体操'), c('ball', 'ボール体操'), c('band', 'セラバンド体操'), c('leg', '下肢筋力訓練'), c('kick', 'キッキング')] },
    { id: 'will', label: '取り組み', not: ['no'], chips: [c('eager', '意欲的'), c('fun', '楽しみながら'), c('prompt', '声かけで動き出す'), c('part', '促すと部分的')] },
    { id: 'move', label: '動き', multi: true, not: ['no'], chips: [c('smooth', 'スムーズ'), c('big', '大きく動かす'), c('focus', '最後まで集中'), c('watch', '職員を見ながら'), c('para', '麻痺側も動かす'), c('small', '動きが小さい')] },
    { id: 'walk', label: '歩行', chips: MOVE_LEVELS },
    { id: 'wheel', label: '車椅子自走', chips: MOVE_LEVELS },
    { id: 'say', label: '訴え', multi: true, chips: [c('nopain', '痛みの訴えなし'), c('nobreath', '息苦しさなし'), c('tired', '疲れの訴え')] },
    { id: 'no', label: 'できなかった', not: ['what', 'will', 'move'], chips: [c('refuse', '拒否'), c('sleepy', '眠気が強い')] },
  ],
  stand: [
    { id: 'n', label: '回数', not: ['no'], chips: [c('5', '5'), c('10', '10'), c('15', '15'), c('18', '18'), c('20', '20'), c('25', '25'), c('30', '30')] },
    { id: 'hand', label: 'つかまる所', multi: true, not: ['no'], chips: [c('rail', '手すり'), c('table', 'テーブル')] },
    { id: 'rise', label: '立ち上がり', not: ['no'], chips: [c('smooth', 'スムーズ'), c('slow', '自分のペースでゆっくり'), c('back', '後ろから軽く支える'), c('waist', '腰を軽く支える'), c('assist', '介助')] },
    { id: 'hold', label: '立位保持', not: ['no'], chips: MOVE_LEVELS },
    { id: 'say', label: '訴え', multi: true, not: ['no'], chips: [c('nopain', '痛みの訴えなし'), c('tired', '疲れの訴え')] },
    { id: 'no', label: 'できなかった', not: ['n', 'hand', 'rise', 'hold', 'say'], chips: [c('refuse', '拒否'), c('sleepy', '眠気が強い')] },
    { id: 'daily', label: '普段の動作', chips: [c('ok', 'トイレ等の立ち座りは可能'), c('waist', 'トイレ等は腰を軽く支える')] },
  ],
  behavior: [
    { id: 'face', label: '表情', chips: [c('calm', '穏やか'), c('smile', '笑顔が多い'), c('flat', '乏しい'), c('sleepy', '眠そう')] },
    { id: 'act', label: '活動', multi: true, chips: [c('rec', '集団レク'), c('craft', '創作'), c('song', '歌'), c('brain', '脳トレ'), c('garden', '園芸'), c('stroll', '散歩')] },
    { id: 'part', label: '参加', chips: [c('eager', '意欲的'), c('pace', '本人のペース'), c('prompt', '声かけで'), c('low', '意欲が低め'), c('look', '見学')] },
    { id: 'talk', label: '他の方と', chips: [c('good', '交流良好'), c('greet', '挨拶に笑顔'), c('few', '会話は少なめ'), c('none', 'ほとんどなし')] },
    { id: 'walk', label: '歩行', chips: MOVE_LEVELS },
    { id: 'cart', label: '歩行車', chips: MOVE_LEVELS },
    { id: 'wheel', label: '車椅子自走', chips: MOVE_LEVELS },
    { id: 'trans', label: '移乗', chips: MOVE_LEVELS },
    { id: 'risk', label: '注意する事', multi: true, chips: [c('none', '危険行為なし'), c('rise', '急な立ち上がり'), c('start', '急な動き出し'), c('back', '後方確認なし'), c('brake', 'ブレーキ忘れ'), c('knee', '膝折れ')] },
    { id: 'ask', label: '訴え', multi: true, chips: [c('home', '帰宅願望'), c('toilet', 'トイレが頻回'), c('lie', '横になりたい')] },
    { id: 'did', label: '対応', multi: true, chips: [c('settle', '声かけで落ち着く'), c('call', 'こまめに声かけ'), c('near', '近くで見守り'), c('go', '付き添い'), c('rest', '静養を取り入れる')] },
  ],
  meal: [
    { id: 'amt', label: '昼食の量', chips: [c('10', '10割'), c('8-9', '8〜9割'), c('7', '7割'), c('5-6', '5〜6割'), c('low', '半分より少ない'), c('refuse', '拒食')] },
    { id: 'how', label: '食べ方', chips: [c('self', '自分で'), c('prompt', '声かけで'), c('part', '一部介助'), c('full', '全介助')] },
    { id: 'mood', label: '様子', multi: true, chips: [c('calm', '穏やか'), c('pace', '自分のペース'), c('chat', '会話を楽しむ'), c('slow', '時間がかかる'), c('fast', '急いで食べる')] },
    { id: 'choke', label: 'むせ', chips: [c('none', 'なし'), c('some', '時々あり')] },
    { id: 'water', label: '水分', chips: [c('good', '良好'), c('prompt', '促して摂取'), c('refuse', '拒む')] },
    { id: 'after', label: '食後', chips: [c('calm', '落ち着いている'), c('sleepy', '眠そう')] },
  ],
}

/** 昼食の記録から作る言葉（'amt.m10s8'・片方だけなら 'amt.m10s-'・拒食は 'amt.refuse'） */
export function mealPick(meal: { main_amount: number | null; side_amount: number | null; status: string | null } | null | undefined): string | null {
  if (meal === null || meal === undefined) return null
  if (meal.status === 'refused') return 'amt.refuse'
  if (meal.status !== 'eaten') return null
  if (meal.main_amount === null && meal.side_amount === null) return null
  return `amt.m${meal.main_amount ?? '-'}s${meal.side_amount ?? '-'}`
}
const MEAL_RE = /^amt\.m(10|\d|-)s(10|\d|-)$/
function mealAmounts(pick: string): { m: number | null; s: number | null } | null {
  const x = MEAL_RE.exec(pick)
  if (x === null || (x[1] === '-' && x[2] === '-')) return null
  return { m: x[1] === '-' ? null : Number(x[1]), s: x[2] === '-' ? null : Number(x[2]) }
}
/** 記録から入れた昼食の量のボタンの文 */
export function mealPickLabel(pick: string): string {
  if (pick === 'amt.refuse') return '拒食'
  const a = mealAmounts(pick)
  if (a === null) return ''
  return [a.m === null ? '' : `主食${a.m}`, a.s === null ? '' : `副食${a.s}`].filter((x) => x !== '').join('・')
}

/** 活動の記録（項目の名前と度合い）から、行動観察の言葉を作る。体操・休息・自由入力の項目は使わない */
const ACT_OF: Record<string, string> = { 脳トレ: 'act.brain', 歌: 'act.song', 創作: 'act.craft', 園芸: 'act.garden', 散歩: 'act.stroll' }
export function activityPicks(list: readonly { label: string; participation: string }[]): string[] {
  const out: string[] = []
  for (const a of list) {
    const p = ACT_OF[a.label]
    if (p !== undefined && (a.participation === 'full' || a.participation === 'partial') && !out.includes(p)) out.push(p)
  }
  return out
}

/** 活動の記録の「体操」から、体操の項目の言葉を作る（参加・一部だけ） */
export function exercisePicks(list: readonly { label: string; participation: string }[]): string[] {
  return list.some((a) => a.label === '体操' && (a.participation === 'full' || a.participation === 'partial')) ? ['what.group'] : []
}

// ── 職員が登録した言葉（0079） ──

/** 登録した言葉の1つ。label＝ボタンの言葉・texts＝押した時に出る文（1〜3通り） */
export interface CarePhrase {
  id: number
  kind: CareKind
  label: string
  texts: string[]
  rev: number
}
/** ボタンの言葉・出る文1つの長さと、文の通りの数の上限（DB の check と同じ） */
export const CARE_LABEL_MAX = 20
export const CARE_PHRASE_MAX = 100
export const CARE_PHRASE_WAYS = 3

export const phrasePick = (id: number): string => `x.${id}`
const isPhrasePick = (pick: string): boolean => /^x\.[1-9]\d{0,15}$/.test(pick)

/** 登録の前にそろえる（前後の空白を外す・空の言い方と同じ言い方は落とす） */
export function cleanPhrase(label: string, texts: readonly string[]): { label: string; texts: string[] } {
  const t = texts.map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x !== '')
  return { label: label.replace(/\s+/g, ' ').trim(), texts: [...new Set(t)] }
}
/** 登録の検査。だめな時は理由の文（list＝今ある登録・selfId＝直している行） */
export function carePhraseError(p: { label: string; texts: readonly string[] }, kind: CareKind, list: readonly CarePhrase[], selfId: number | null): string | null {
  const { label, texts } = cleanPhrase(p.label, p.texts)
  if (label === '') return 'ボタンの言葉を入れてください。'
  if ([...label].length > CARE_LABEL_MAX) return `ボタンの言葉は ${CARE_LABEL_MAX} 字までです。`
  if (texts.length === 0) return '押した時に出る文を入れてください。'
  if (texts.length > CARE_PHRASE_WAYS || texts.some((t) => [...t].length > CARE_PHRASE_MAX)) return `出る文は1つ ${CARE_PHRASE_MAX} 字まで、${CARE_PHRASE_WAYS} 通りまでです。`
  if (list.some((x) => x.kind === kind && x.id !== selfId && x.label === label)) return `「${label}」はもう登録してあります。`
  return null
}

/** 知っている言葉か（保存した値・前回の値の検査。知らない言葉は捨てる）。登録した言葉は番号の形だけを見る（外した登録は文に出ない） */
export function isCarePick(kind: CareKind, pick: string): boolean {
  if (isPhrasePick(pick)) return true
  if (kind === 'meal' && mealAmounts(pick) !== null) return true
  const i = pick.indexOf('.')
  const g = CARE_GROUPS[kind].find((x) => x.id === pick.slice(0, i))
  return i > 0 && g !== undefined && g.chips.some((x) => x.id === pick.slice(i + 1))
}

/** 言葉を押した: もう選んであれば外す。1つだけの組は入れ替え、両立しない組は外す */
export function toggleCarePick(kind: CareKind, picks: readonly string[], pick: string): string[] {
  if (picks.includes(pick)) return picks.filter((p) => p !== pick)
  if (isPhrasePick(pick)) return [...picks, pick]
  const gid = pick.slice(0, pick.indexOf('.'))
  const g = CARE_GROUPS[kind].find((x) => x.id === gid)
  if (g === undefined) return [...picks]
  const drop = new Set<string>([...(g.not ?? []), ...(g.multi ? [] : [gid])])
  let kept = picks.filter((p) => !drop.has(p.slice(0, p.indexOf('.'))))
  // 「危険行為なし」と、ほかの注意する事は両立しない
  if (kind === 'behavior' && gid === 'risk') kept = kept.filter((p) => (pick === 'risk.none' ? !p.startsWith('risk.') : p !== 'risk.none'))
  return [...kept, pick]
}

// ── 言い回し ──

/** 続く形・逆接の形・言い切りの形 */
type Form = readonly [string, string, string]
/** 1 = 良い事・-1 = 注意する事・0 = どちらでもない */
type Tone = 1 | 0 | -1
interface Clause {
  tone: Tone
  v: readonly Form[]
}
/** 1つのまとまり。文字の配列＝それだけで1文 */
type Block = readonly Clause[] | { raw: readonly string[] }

/** 「〜られ／〜され／〜し」で終わる語幹 */
const I = (s: string): Form => [s, `${s}たが`, `${s}た`]
/** 「〜て／〜で」で終わる語幹（〜ており） */
const T = (s: string): Form => [`${s}おり`, `${s}いたが`, `${s}いた`]
/** 「〜だ」 */
const D = (s: string): Form => [`${s}で`, `${s}だったが`, `${s}だった`]
/** 「〜がある」 */
const A = (s: string): Form => [`${s}があり`, `${s}があったが`, `${s}があった`]
/** 「〜は見られない」 */
const X = (s: string): Form => [`${s}は見られず`, `${s}は見られなかったが`, `${s}は見られなかった`]
/** 「〜はない」 */
const Z = (s: string): Form => [`${s}はなく`, `${s}はなかったが`, `${s}はなかった`]
/** 「〜を行う」 */
const O = (s: string): Form => [`${s}を行い`, `${s}を行ったが`, `${s}を行った`]
/** 「〜できる」 */
const K = (s: string): Form => [`${s}でき`, `${s}できたが`, `${s}できた`]
/** 「〜が多い／〜が少ない」（い の前まで） */
const Y = (s: string): Form => [`${s}く`, `${s}かったが`, `${s}かった`]
const cl = (tone: Tone, ...v: Form[]): Clause => ({ tone, v })

/** 並べる: 2つは「AやB」（全部を挙げる時は「AとB」）・3つ以上は「・」 */
function join(words: readonly string[], two = 'や'): string {
  return words.length === 2 ? words.join(two) : words.join('・')
}

type Has = (pick: string) => boolean
type One = (group: string) => string | null

function care(rows: readonly [string, string][], one: One): Clause[] {
  const say: Record<string, (s: string) => Clause> = {
    self: (s) => cl(1, I(`${s}はご自身で行われ`), I(`${s}はご自身で取り組まれ`), I(`${s}はご自分の力で行われ`)),
    prompt: (s) => cl(0, I(`${s}は声かけにて可能な範囲で取り組まれ`), I(`${s}は声をかけながら、できる範囲をご自身で行われ`), I(`${s}は声かけにより、可能な部分に取り組まれ`)),
    part: (s) => cl(0, O(`${s}は一部介助`), I(`${s}は一部を介助し`), I(`${s}は部分的に介助し`)),
    full: (s) => cl(0, I(`${s}は全介助にて対応し`), O(`${s}は全介助`)),
  }
  return byLevel(rows, one, ['self', 'prompt', 'part', 'full'], say)
}
function motion(rows: readonly [string, string][], one: One): Clause[] {
  const say: Record<string, (s: string) => Clause> = {
    ok: (s) => cl(1, T(`${s}は安定して`), D(`${s}は良好`), Z(`${s}に不安定さ`)),
    shaky: (s) => cl(-1, I(`${s}にやや不安定さが見られ`), A(`${s}にやや不安定さ`), D(`${s}はやや不安定`)),
    assist: (s) => cl(0, O(`${s}は介助`), I(`${s}は介助を要し`), I(`${s}は介助にて対応し`)),
  }
  return byLevel(rows, one, ['ok', 'shaky', 'assist'], say)
}
/** 同じ程度の項目を1つにまとめる（「移乗動作や立位保持は安定しており」） */
function byLevel(rows: readonly [string, string][], one: One, levels: readonly string[], say: Record<string, (s: string) => Clause>): Clause[] {
  const out: Clause[] = []
  for (const lv of levels) {
    const words = rows.filter(([g]) => one(g) === lv).map(([, w]) => w)
    if (words.length > 0) out.push(say[lv](join(words)))
  }
  return out
}
function words(group: string, table: readonly [string, string][], has: Has): string[] {
  return table.filter(([id]) => has(`${group}.${id}`)).map(([, w]) => w)
}
const TIRED = cl(-1, A('疲労の訴え'), I('疲れたとの訴えが聞かれ'))

function bathBlocks(has: Has, one: One): Block[] {
  const call: Clause[] = []
  if (has('call.smooth')) call.push(cl(1, I('入浴の声かけにスムーズに応じられ'), I('声かけにすぐに応じられ、入浴され')))
  if (has('call.slow')) call.push(cl(0, I('何度か声をかけ、入浴され'), I('入浴の声かけを重ね、応じられ')))
  if (has('call.refuse')) call.push(cl(0, I('はじめは入浴を拒まれたものの、声かけを続けて入浴され'), I('入浴の声かけに拒否が聞かれたものの、声かけを続けることで入浴され')))
  const wash = care([['dress', '着脱'], ['wash', '洗身'], ['hair', '洗髪']], one)
  const spot = words('spot', [['back', '背部'], ['toe', '足先'], ['hip', '臀部'], ['lower', '下半身'], ['reach', '手の届かない所']], has)
  if (spot.length > 0) wash.push(cl(0, I(`${join(spot, 'と')}を介助し`), O(`${join(spot, 'と')}の介助`)))
  const mv = motion([['go', '浴室への移動'], ['trans', '移乗動作'], ['rise', '立ち上がり'], ['hold', '立位保持'], ['step', '浴槽の跨ぎ動作']], one)
  const lean = words('note', [['left', '左への傾き'], ['right', '右への傾き'], ['knee', '膝折れ'], ['sway', 'ふらつき']], has)
  if (lean.length > 0) mv.push(cl(-1, I(`${join(lean)}が見られ`), A(join(lean))))
  if (has('note.sudden')) mv.push(cl(-1, I('急な立ち上がりが見られ'), A('急に立ち上がられること')))
  const mood: Clause[] = []
  const fun = words('mood', [['song', '歌を歌われ'], ['talk', '会話を楽しまれ']], has)
  if (has('mood.relax')) mood.push(cl(1, I('湯船ではリラックスして過ごされ'), I('湯船につかり、ゆったりと過ごされ')))
  if (fun.length > 0) mood.push(cl(1, I(`${mood.length > 0 ? '' : '湯船では'}${fun.join('、')}`)))
  const end: Clause[] = []
  if (has('skin.ok')) end.push(cl(1, X('皮膚トラブル'), D('皮膚状態は良好'), Z('皮膚状態に問題')))
  if (has('skin.same')) end.push(cl(1, X('皮膚状態の悪化'), Z('皮膚状態に悪化')))
  if (has('skin.dry')) end.push(cl(-1, I('皮膚に乾燥が見られ'), A('皮膚に乾燥')))
  if (has('skin.red')) end.push(cl(-1, I('皮膚に赤みが見られ'), A('皮膚に赤み')))
  if (has('after.fine')) end.push(cl(1, Z('入浴後も変わり'), X('入浴後も様子に変わり')))
  if (has('after.tired')) end.push(cl(-1, A('入浴後は疲労感'), I('入浴後は疲れた様子が見られ')))
  const out: Block[] = [call, wash, mv, mood, end]
  if (has('after.tired')) out.push({ raw: ['静養を取り入れながら様子を観察した', '静養していただき、様子を観察した'] })
  return out
}

function exerciseBlocks(has: Has, one: One): Block[] {
  const out: Block[] = []
  if (has('no.refuse')) out.push([cl(-1, D('体操への参加を促すも拒否があり、実施は困難'), I('体操への参加をお勧めしたが拒否が聞かれ、参加されなかっ'))])
  if (has('no.sleepy')) out.push([cl(-1, D('眠気が強く、体操への参加は困難'), D('傾眠が見られ、体操の実施は困難'))])
  const what = words('what', [['group', '集団体操'], ['stick', '棒体操'], ['ball', 'ボール体操'], ['band', 'セラバンド体操'], ['leg', '下肢筋力訓練'], ['kick', 'キッキング']], has)
  if (what.length > 0) out.push({ raw: [`${what.join('・')}を実施`, `${what.join('・')}を行った`, `${what.join('・')}に参加された`] })
  const w: Clause[] = []
  if (has('will.eager')) w.push(cl(1, I('意欲的に取り組まれ'), I('積極的に取り組まれ'), I('意欲を持って取り組まれ')))
  if (has('will.fun')) w.push(cl(1, I('楽しみながら取り組まれ'), I('楽しそうに身体を動かされ')))
  if (has('will.prompt')) w.push(cl(0, I('声かけにより動き出され'), I('はじめに声かけを行うと動き出され')))
  if (has('will.part')) w.push(cl(0, I('できる範囲での運動を促すと、部分的に参加され'), I('促しにより、部分的に取り組まれ')))
  if (has('move.watch')) w.push(cl(1, I('職員の動きを見ながら運動され'), I('職員の動きに合わせて身体を動かされ')))
  if (has('move.big')) w.push(cl(1, K('しっかりと大きく身体を動かすことが'), I('身体を大きく動かされ')))
  if (has('move.focus')) w.push(cl(1, K('最後まで集中して取り組むことが'), I('最後まで集中して取り組まれ')))
  if (has('move.smooth')) w.push(cl(1, D('動きもスムーズ'), D('動きはスムーズ')))
  if (has('move.para')) w.push(cl(1, K('麻痺側もできる範囲で動かすことが'), I('麻痺側もできる範囲で動かされ')))
  if (has('move.small')) w.push(cl(-1, D('身体の動かし方は小さめ'), D('動かす幅は小さめ')))
  out.push(w)
  out.push(motion([['walk', '歩行'], ['wheel', '車椅子自走']], one))
  const no = words('say', [['nopain', '痛み'], ['nobreath', '息苦しさ']], has)
  const say: Clause[] = no.length > 0 ? [cl(1, Z(`${join(no)}の訴え`), [`${join(no)}の訴えは聞かれず`, `${join(no)}の訴えは聞かれなかったが`, `${join(no)}の訴えは聞かれなかった`])] : []
  if (has('say.tired')) say.push(TIRED)
  out.push(say)
  return out
}

function standBlocks(has: Has, one: One): Block[] {
  const out: Block[] = []
  const n = one('n')
  if (has('no.refuse')) out.push([cl(-1, D('起立訓練を促すも拒否があり、実施は困難'), D('起立訓練は拒否が聞かれ、実施は困難'))])
  if (has('no.sleepy')) out.push([cl(-1, D('眠気が強く、起立訓練の実施は困難'), D('傾眠が見られ、起立訓練の実施は困難'))])
  if (n !== null) out.push({ raw: [`起立訓練を${n}回実施`, `起立訓練${n}回を実施した`, `起立訓練を${n}回行った`] })
  const top = n === null ? '起立訓練では、' : ''
  const rail = has('hand.rail')
  const table = has('hand.table')
  const hand = rail && table ? ['手すりやテーブルに手を添え、', '手すりやテーブルを支えにして、'] : rail ? ['手すりをつかみ、', '手すりを持ち、'] : table ? ['テーブルに手を置き、', 'テーブルに手を添え、'] : ['']
  const rise: Record<string, readonly Form[]> = {
    smooth: [I('スムーズに立ち上がられ'), K('スムーズに立ち上がることが')],
    slow: [K('ご自身のペースでゆっくりと立ち上がることが'), I('ご自身のペースでゆっくりと立ち上がられ')],
    back: [I('後方から軽く支えながら立ち上がられ'), I('後方からの軽い支えで立ち上がられ')],
    waist: [I('腰を軽く支えながら立ち上がられ'), I('腰への軽い支えで立ち上がられ')],
    assist: [I('介助にて立ち上がられ'), I('介助を受けながら立ち上がられ')],
  }
  const r = one('rise')
  const b: Clause[] = []
  const forms = r !== null ? rise[r] : rail || table ? [I('立ち上がられ')] : []
  if (forms.length > 0) {
    const all = hand.flatMap((h) => forms.map(([x, y, z]): Form => [`${top}${h}${x}`, `${top}${h}${y}`, `${top}${h}${z}`]))
    b.push(cl(r === 'smooth' || r === 'slow' ? 1 : 0, ...all))
  }
  for (const m of motion([['hold', '立位保持']], one)) b.push(b.length === 0 && top !== '' ? { tone: m.tone, v: m.v.map(([x, y, z]): Form => [top + x, top + y, top + z]) } : m)
  out.push(b)
  const say: Clause[] = []
  if (has('say.nopain')) say.push(cl(1, Z('痛みの訴え'), ['痛みの訴えは聞かれず', '痛みの訴えは聞かれなかったが', '痛みの訴えは聞かれなかった']))
  if (has('say.tired')) say.push(TIRED)
  out.push(say)
  if (has('daily.ok')) out.push([cl(1, D('トイレなどの動作時の立ち座りは可能'), K('トイレなどの動作時は立ち座りが'))])
  if (has('daily.waist')) out.push([cl(0, D('トイレなどの動作時は、腰を軽く支える程度で立ち座りが可能'), K('トイレなどの動作時は、腰を軽く支えることで立ち座りが'))])
  return out
}

function behaviorBlocks(has: Has, one: One): Block[] {
  const a: Clause[] = []
  if (has('face.calm')) a.push(cl(1, I('穏やかな表情で過ごされ'), I('穏やかに過ごされ'), D('表情は穏やか')))
  if (has('face.smile')) a.push(cl(1, I('笑顔が多く見られ'), I('表情が明るく、笑顔が多く見られ')))
  if (has('face.flat')) a.push(cl(-1, Y('表情の変化は少な'), [`表情は乏しく`, `表情は乏しかったが`, `表情は乏しかった`]))
  if (has('face.sleepy')) a.push(cl(-1, I('眠そうな様子が見られ'), I('うとうとされる様子が見られ')))
  const act = words('act', [['rec', '集団レク'], ['craft', '創作活動'], ['song', '歌の活動'], ['brain', '脳トレ'], ['garden', '園芸'], ['stroll', '散歩']], has)
  const s = act.length > 0 ? join(act) : '活動'
  const p = one('part')
  if (p === 'eager') a.push(cl(1, I(`${s}に意欲的に参加され`), I(`${s}には積極的に参加され`), I(`${s}に意欲を持って取り組まれ`)))
  else if (p === 'pace') a.push(cl(1, I(`${s}にはご本人のペースで参加され`), I(`${s}にご自身のペースで取り組まれ`)))
  else if (p === 'prompt') a.push(cl(1, I(`${s}には声かけにて参加され`), I(`声かけにより${s}に参加され`)))
  else if (p === 'low') a.push(cl(-1, I(`${s}への意欲の低下が見られ`), D(`${s}への意欲は低め`)))
  else if (p === 'look') a.push(cl(0, I(`${s}は見学され`), I(`${s}は見学にて過ごされ`)))
  else if (act.length > 0) a.push(cl(1, I(`${s}に参加され`), I(`${s}に取り組まれ`)))
  const b: Clause[] = []
  if (has('talk.good')) b.push(cl(1, D('他の利用者様との交流も良好'), I('他の利用者様と会話を交わされ、良好に交流され'), D('他者との交流は良好')))
  if (has('talk.greet')) b.push(cl(1, I('他の利用者様からの挨拶に笑顔で応えられ'), I('挨拶には笑顔で返され')))
  if (has('talk.few')) b.push(cl(-1, D('他の利用者様との会話は少なめ'), Y('他者との会話は少な')))
  if (has('talk.none')) b.push(cl(-1, [`他の利用者様との会話はほとんど見られず`, `他の利用者様との会話はほとんど見られなかったが`, `他の利用者様との会話はほとんど見られなかった`], [`他者との交流はほとんどなく`, `他者との交流はほとんどなかったが`, `他者との交流はほとんどなかった`]))
  const m = motion([['walk', '歩行'], ['cart', '歩行車での移動'], ['wheel', '車椅子自走'], ['trans', '移乗動作']], one)
  if (has('risk.none')) m.push(cl(1, X('危険な行為'), [`危険につながる行為はなく`, `危険につながる行為はなかったが`, `危険につながる行為はなかった`]))
  const risk = words('risk', [['rise', '急な立ち上がり'], ['start', '急な動き出し'], ['back', '後方を確認せずに動かれること'], ['brake', 'ブレーキのかけ忘れ'], ['knee', '膝折れ']], has)
  if (risk.length > 0) m.push(cl(-1, A(join(risk)), I(`${join(risk)}が見られ`)))
  const k: Clause[] = []
  const ask = words('ask', [['home', '帰宅の希望'], ['toilet', '頻回なトイレの訴え'], ['lie', '横になりたいとの訴え']], has)
  if (ask.length > 0) k.push(cl(-1, A(join(ask)), I(`${join(ask)}が聞かれ`)))
  if (has('did.settle')) k.push(cl(1, I('声かけにて落ち着かれ'), I('声をおかけすると落ち着かれ')))
  const did = words('did', [['call', 'こまめな声かけ'], ['near', '近くでの見守り'], ['go', '職員の付き添い'], ['rest', '静養']], has)
  const d: Clause[] = did.length > 0 ? [cl(0, O(join(did, 'と')), I(`${join(did, 'と')}にて対応し`))] : []
  return [a, b, m, k, d]
}

function mealBlocks(has: Has, one: One, picks: readonly string[]): Block[] {
  const a: Clause[] = []
  const rec = picks.map(mealAmounts).find((x) => x !== null) ?? null
  const eat = (s: string, tone: Tone) => cl(tone, I(`昼食は${s}を摂取され`), I(`昼食を${s}摂取され`), I(`昼食は${s}を召し上がられ`))
  if (rec !== null) {
    const { m, s } = rec
    const low = Math.min(m ?? 10, s ?? 10) < 7
    if (m === 10 && s === 10) a.push(cl(1, I('昼食は10割（全量）を摂取され'), I('昼食を全量（10割）摂取され'), I('昼食は10割、完食され')))
    else if (m === 0 && s === 0) a.push(cl(-1, ['昼食は召し上がらず', '昼食は召し上がらなかったが', '昼食は召し上がらなかった']))
    else if (m === s) a.push(eat(`${m}割`, low ? -1 : 1))
    else {
      const t = [m === null ? '' : `主食${m}割`, s === null ? '' : `副食${s}割`].filter((x) => x !== '').join('・')
      a.push(cl(low ? -1 : 1, I(`昼食は${t}を摂取され`), I(`昼食は${t}を召し上がられ`)))
    }
  } else if (has('amt.10')) a.push(cl(1, I('昼食は10割（全量）を摂取され'), I('昼食を全量（10割）摂取され'), I('昼食は10割、完食され')))
  else if (has('amt.8-9')) a.push(eat('8〜9割', 1))
  else if (has('amt.7')) a.push(eat('7割', 1))
  else if (has('amt.5-6')) a.push(eat('5〜6割', -1))
  else if (has('amt.low')) a.push(cl(-1, D('昼食の摂取量は半分より少なめ'), D('昼食の摂取は半分に満たない量')))
  else if (has('amt.refuse')) a.push(cl(-1, I('昼食は拒まれ'), I('昼食をお勧めしたが、拒否が聞かれ')))
  const how = one('how')
  if (how === 'self') a.push(cl(1, I('ご自身で食べられ'), I('ご自身の力で食べ進められ')))
  if (how === 'prompt') a.push(cl(0, I('声かけにより食べ進められ'), ['声をかけながら食べていただき', '声をかけながら食べていただいたが', '声をかけながら食べていただいた']))
  if (how === 'part') a.push(cl(0, O('食事は一部介助'), I('食事の一部を介助し')))
  if (how === 'full') a.push(cl(0, O('食事は全介助'), I('食事は全介助にて対応し')))
  const b: Clause[] = []
  if (has('mood.calm')) b.push(cl(1, D('食事中の様子は穏やか'), I('食事中も穏やかに過ごされ')))
  if (has('mood.pace')) b.push(cl(1, I('ご自身のペースで食事を進められ'), I('ご自身のペースで食べられ')))
  if (has('mood.chat')) b.push(cl(1, I('周りの方との会話を楽しまれ'), I('会話を楽しみながら過ごされ')))
  if (has('mood.slow')) b.push(cl(-1, D('食べ終わるまでに時間が必要'), I('食事に時間を要し')))
  if (has('mood.fast')) b.push(cl(-1, I('急いで食べられる様子が見られ'), A('急いで食べられること')))
  const e: Clause[] = []
  if (has('choke.none')) e.push(cl(1, X('むせ込み'), Z('むせ込み')))
  if (has('choke.some')) e.push(cl(-1, I('時々むせ込みが見られ'), A('時折むせ込み')))
  if (has('water.good')) e.push(cl(1, D('水分の摂取は良好'), K('水分も良好に摂取')))
  if (has('water.prompt')) e.push(cl(0, I('水分は促しにより摂取され'), I('水分は声かけにて摂取され')))
  if (has('water.refuse')) e.push(cl(-1, I('水分をお勧めしたが、拒否が聞かれ'), I('水分の促しには拒否が聞かれ')))
  const f: Clause[] = []
  if (has('after.calm')) f.push(cl(1, I('食後も落ち着いて過ごされ'), I('食後は落ち着いた様子で過ごされ')))
  if (has('after.sleepy')) f.push(cl(-1, I('食後は眠そうな様子が見られ'), I('食後はうとうとされる様子が見られ')))
  return [a, b, e, f]
}

/** 小さな混ぜ合わせ（同じ番号・同じ言葉なら同じ値＝言葉を足しても、ほかの言葉の言い回しは変わらない） */
function mix(seed: number, key: string): number {
  let x = (seed + 1) >>> 0
  for (let i = 0; i < key.length; i++) x = Math.imul(x ^ key.charCodeAt(i), 0x01000193) >>> 0
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0
  return (x ^ (x >>> 13)) >>> 0
}
const pick = <T,>(list: readonly T[], seed: number, key: string): T => list[mix(seed, key) % list.length]

/** 手で打った文の終わりをそろえる（空なら ''。句点が無ければ付ける） */
function closeText(t: string): string {
  const s = t.replace(/\s+/g, ' ').trim()
  return s === '' ? '' : /[。！？!?）」]$/.test(s) ? s : `${s}。`
}

/** 言葉から文を作る。言葉も手で打つ文も無ければ ''。phrases＝登録した言葉（決まった言葉の文の後ろ・手で打った文の前に置く） */
export function composeCareText(kind: CareKind, picks: readonly string[], seed: number, free = '', phrases: readonly CarePhrase[] = []): string {
  const set = new Set(picks.filter((p) => isCarePick(kind, p)))
  const has: Has = (p) => set.has(p)
  const one: One = (g) => {
    const hit = [...set].find((p) => p.startsWith(`${g}.`))
    return hit === undefined ? null : hit.slice(g.length + 1)
  }
  const blocks =
    kind === 'bath' ? bathBlocks(has, one)
      : kind === 'exercise' ? exerciseBlocks(has, one)
        : kind === 'stand' ? standBlocks(has, one)
          : kind === 'behavior' ? behaviorBlocks(has, one)
            : mealBlocks(has, one, [...set])
  let out = ''
  for (const b of blocks) {
    if ('raw' in b) {
      out += `${pick(b.raw, seed, b.raw[0])}。`
      continue
    }
    // 1文に2つまで（長い文にしない）
    for (let k = 0; k < b.length; k += 2) {
      const x = b[k]
      const y = b[k + 1]
      const fx = pick(x.v, seed, x.v[0][2])
      if (y === undefined) {
        out += `${fx[2]}。`
        continue
      }
      const fy = pick(y.v, seed, y.v[0][2])
      out += `${x.tone * y.tone < 0 ? fx[1] : fx[0]}、${fy[2]}。`
    }
  }
  for (const x of phrases) {
    if (x.kind === kind && x.texts.length > 0 && set.has(phrasePick(x.id))) out += closeText(pick(x.texts, seed, phrasePick(x.id)))
  }
  return out + closeText(free)
}

/** 初めの番号: 人と日で変わる（同じ日に同じ言葉を選んだ方どうしも、同じ文になりにくくする） */
export function baseSeed(residentId: number, day: string): number {
  return (Math.imul(residentId, 31) + Number(day.replace(/-/g, ''))) % 1000
}

/** 前回・今の文と違う言い回しになる番号を選ぶ（言い回しが1つしか無い時は from のまま） */
export function pickSeed(kind: CareKind, picks: readonly string[], from: number, avoid: readonly (string | null | undefined)[], free = '', phrases: readonly CarePhrase[] = []): number {
  for (let k = 0; k < 24; k++) {
    const t = composeCareText(kind, picks, from + k, free, phrases)
    if (!avoid.includes(t)) return from + k
  }
  return from
}

// ── 保存の形 ──

/** 保存する選択（picks 列）。v は形の版。manual＝文を手で直した（言葉から作った文ではない） */
export interface CareChoice {
  v: 1
  p: string[]
  s: number
  f: string
  manual: boolean
}
/** 受信した選択の検査（形が違えば空の選択。知らない言葉は捨てる＝受信値を信じない） */
export function readCareChoice(kind: CareKind, raw: unknown): CareChoice {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const p = Array.isArray(r.p) ? r.p.filter((x): x is string => typeof x === 'string' && isCarePick(kind, x)) : []
  const s = typeof r.s === 'number' && Number.isSafeInteger(r.s) && r.s >= 0 ? r.s : 0
  return { v: 1, p: [...new Set(p)], s, f: typeof r.f === 'string' ? r.f.slice(0, CARE_FREE_MAX) : '', manual: r.manual === true }
}

/** 個別記録の1行（daycare_care_records・削除済みは持たない） */
export interface DaycareCareRecord {
  id: number
  resident_id: number
  day: string
  kind: CareKind
  body: string
  choice: CareChoice
  recorded_by: number | null
  rev: number
}
export function careKindOf(v: unknown): CareKind | null {
  return typeof v === 'string' && (CARE_KINDS as readonly string[]).includes(v) ? (v as CareKind) : null
}
export function careRecordOf(list: readonly DaycareCareRecord[], residentId: number, day: string, kind: CareKind): DaycareCareRecord | null {
  return list.find((r) => r.resident_id === residentId && r.day === day && r.kind === kind) ?? null
}
/** 項目ごとの前回（day より前でいちばん新しい日の行） */
export function previousCare(list: readonly DaycareCareRecord[], residentId: number, day: string): Partial<Record<CareKind, DaycareCareRecord>> {
  const out: Partial<Record<CareKind, DaycareCareRecord>> = {}
  for (const r of list) {
    if (r.resident_id !== residentId || r.day >= day) continue
    const cur = out[r.kind]
    if (cur === undefined || r.day > cur.day) out[r.kind] = r
  }
  return out
}

/**
 * 前回の選択を今日の下書きに移す時の言葉。日ごとに変わる事実（昼食の量・参加した活動）は前回から写さず、今日の記録（today）を使う。
 * 手で打った文（いつもと違う事）は写さない（呼ぶ側も free を空にする）。登録から外した言葉も写さない
 */
export function carryPicks(kind: CareKind, prev: readonly string[], today: readonly string[], phrases: readonly CarePhrase[] = []): string[] {
  const daily = kind === 'meal' ? 'amt.' : kind === 'behavior' ? 'act.' : null
  const live = (p: string) => !isPhrasePick(p) || phrases.some((x) => x.kind === kind && phrasePick(x.id) === p)
  const kept = prev.filter((p) => isCarePick(kind, p) && live(p) && (daily === null || !p.startsWith(daily)))
  return [...new Set([...today, ...kept])]
}

/** 文の検査（保存の前）。空・長すぎは理由の文 */
export function careBodyError(text: string): string | null {
  const t = text.trim()
  if (t === '') return '言葉を選ぶか、文を入れてください。'
  if ([...t].length > CARE_BODY_MAX) return `文は ${CARE_BODY_MAX} 字までです（いま ${[...t].length} 字）。`
  return null
}

// ── 画面の下書き ──

/** 書きかけの1項目。text＝手で直した文（null＝言葉から作る文） */
export interface CareDraft {
  p: string[]
  s: number
  f: string
  text: string | null
  /** 書き始めた時に画面が読んでいた行（保存の時の照合の基準） */
  base: DaycareCareRecord | null
}
export function draftText(kind: CareKind, d: Pick<CareDraft, 'p' | 's' | 'f' | 'text'>, phrases: readonly CarePhrase[] = []): string {
  return d.text ?? composeCareText(kind, d.p, d.s, d.f, phrases)
}
/** 保存してある行から下書きを始める（手で直した文・今の言い回しや今の登録と違う文は、文のまま持つ＝開いただけで文を変えない） */
export function draftOfRow(row: DaycareCareRecord, phrases: readonly CarePhrase[] = []): CareDraft {
  const { p, s, f, manual } = row.choice
  return { p: [...p], s, f, text: manual || composeCareText(row.kind, p, s, f, phrases) !== row.body ? row.body : null, base: row }
}
/** 保存していない文があるか（空・保存した文と同じなら無い） */
export function isDraftDirty(kind: CareKind, d: CareDraft, phrases: readonly CarePhrase[] = []): boolean {
  const t = draftText(kind, d, phrases).trim()
  return t !== '' && t !== (d.base?.body ?? '')
}
export function choiceOfDraft(d: CareDraft): CareChoice {
  return { v: 1, p: d.p, s: d.s, f: d.text === null ? d.f : '', manual: d.text !== null }
}
