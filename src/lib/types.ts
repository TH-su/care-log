// 型・定数・しきい値の正本（凍結契約）。
// ビルダーはこのファイルを変更しない。変更が必要になったら実装せずチーフへ差し戻す。
// （2026-10-16 A8: しきい値の数値だけを vitalThresholds.ts へ移した＝親の指示で判定関数の中身を差し替え。型と値は同じ）

import { diaBpLevelBy, pulseLevelBy, spo2LevelBy, sysBpLevelBy, tempLevelBy, vitalThresholds } from './vitalThresholds.ts'

// routine=定時1回/日 ・ recheck=再検枠 ・ observation=発熱者（経過観察） ・ symptom=他症状者
// （observation / symptom は現行スプシの申し送りシート上部2ブロックに対応。1人1日複数行を許す）
export type VitalKind = 'routine' | 'recheck' | 'observation' | 'symptom'
export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack'
export type MealStatus = 'eaten' | 'out' | 'hospital' | 'refused'
export type Shift = 'day' | 'daycare' | 'night'
export type Importance = 'normal' | 'important' | 'critical'
export type OutingKind = 'outing' | 'overnight'

export interface Resident {
  id: number
  source_id: string
  name: string
  kana: string | null
  room: string | null
  gender: string | null
  care_level: string | null
  active: boolean
  needs_review: boolean
  /**
   * 申し送りでの表示名（2026-09-01 指示）。同姓の入居者を見分けるための表示専用の別名。
   * 空（null）＝マスタの氏名（name）をそのまま出す。
   * ★申し送りを扱う画面**だけ**で使う。バイタル・食事・カルテ・外出外泊はマスタの氏名のまま。
   * ★マスタ同期（gasClient.applyResidents）はこの列に触れないので、同期で消えない。
   */
  note_alias: string | null
}

/** 申し送りでの表示名の最大文字数（長い別名は行の幅を壊すので上限を置く） */
export const NOTE_ALIAS_MAX = 30

/**
 * 氏名を突き合わせる時のキー。空白（半角・全角）を除いて比べる。
 * 姓と名の間が半角空白か全角空白か、という違いだけで別人と扱わないため。
 */
export function nameKey(s: string): string {
  return s.replace(/[\s\u3000]/g, '')
}

/**
 * 申し送りでの表示名。設定が無ければマスタの氏名を返す。
 * **申し送りを扱う画面だけがこれを呼ぶ**（呼ばない画面はマスタの氏名のまま）。
 */
export function noteDisplayName(r: Resident): string {
  const alias = r.note_alias === null ? '' : r.note_alias.trim()
  return alias === '' ? r.name : alias
}

/** 表示名を設定してあるか（マスタの氏名と違う名前で出している行か） */
export function hasNoteAlias(r: Resident): boolean {
  return noteDisplayName(r) !== r.name
}

export type NoteAliasCheck =
  | { ok: true; value: string | null }
  | { ok: false; message: string }

/**
 * 申し送りでの表示名の検証（保存前に必ず通す）。
 *
 * 空にした時は null を返す＝マスタの氏名に戻す（空文字を保存しない。null と空の区別・原則12）。
 *
 * ★**他の方のマスタ氏名・他の方の表示名と同じ名前は弾く。**
 *   取り違えを防ぐための機能なのに、別人と同じ表示にできてしまうと逆効果になるため。
 *   比較は nameKey（空白を除く）で行う。
 *
 * @param raw    入力された文字
 * @param selfId 設定しようとしている利用者のID（自分自身は突き合わせから外す）
 * @param others 突き合わせ相手（**退居された方も含めた全員**を渡す。過去の記録に残るため）
 */
export function validateNoteAlias(
  raw: string,
  selfId: number,
  others: Resident[],
): NoteAliasCheck {
  const value = raw.trim()
  if (value === '') return { ok: true, value: null }
  if (value.length > NOTE_ALIAS_MAX) {
    return { ok: false, message: `表示名は${NOTE_ALIAS_MAX}文字までにしてください。` }
  }
  const key = nameKey(value)
  if (key === '') return { ok: false, message: '空白だけの表示名は使えません。' }
  for (const o of others) {
    if (o.id === selfId) continue
    if (nameKey(o.name) === key) {
      return {
        ok: false,
        message: '別の利用者のお名前と同じ表示名は使えません（取り違えのもとになります）。',
      }
    }
    const alias = o.note_alias === null ? '' : o.note_alias.trim()
    if (alias !== '' && nameKey(alias) === key) {
      return {
        ok: false,
        message: '別の利用者の表示名と同じ表示名は使えません（取り違えのもとになります）。',
      }
    }
  }
  return { ok: true, value }
}

export interface Staff {
  id: number
  name: string
  active: boolean
  /** 入職順（シフト作成アプリの職員の一覧の order・0035）。空はシフトの名簿に居ない職員。旧サーバー・旧経路では省略 */
  hire_order?: number | null
  /** 入職日（職員マスタの入職日・0036・YYYY-MM-DD）。選ぶ欄はこの順。空は職員マスタで結べない職員。旧サーバー・旧経路では省略 */
  hire_date?: string | null
  /** 入職日を設定画面で手で入れた（0037）。名簿の同期はこの行の入職日を上書きしない */
  hire_date_manual?: boolean
  /** 同じ入職日の中の順（0038）。名簿の同期が職員マスタの職員No を書く。空は末尾 */
  master_no?: number | null
  /** true = 設定画面で手で入れた順（名簿の同期で上書きしない・0038） */
  master_no_manual?: boolean
}

export interface Vital {
  id: number
  resident_id: number
  measured_on: string
  kind: VitalKind
  measured_at: string | null
  temp: number | null
  sys_bp: number | null
  dia_bp: number | null
  pulse: number | null
  spo2: number | null
  note: string | null
  /** 他症状者ブロックの「症状」欄（kind='symptom' で使う） */
  symptom: string | null
  recorded_by: number | null
  rev: number
}

export interface Meal {
  id: number
  resident_id: number
  meal_on: string
  meal_slot: MealSlot
  main_amount: number | null
  side_amount: number | null
  status: MealStatus | null
  note: string | null
  recorded_by: number | null
  rev: number
}

export interface FluidIntake {
  id: number
  resident_id: number
  taken_on: string
  taken_at: string | null
  amount_ml: number
  kind: string | null
  recorded_by: number | null
  rev: number
}

export interface Note {
  id: number
  note_on: string
  shift: Shift
  facility: string | null
  category: string | null
  resident_id: number | null
  role_tags: string[]
  importance: Importance
  body: string
  occurred_at: string | null
  ongoing: boolean
  ended_at: string | null
  /**
   * 継続を終了した職員（2026-10-10 F08 で追加・省略可）。列を返さない経路（タイムラインの RPC・申し送りの保存の応答）では
   * 付かない＝分からない（null は「終了した職員なし」）
   */
  ended_by?: number | null
  reporter_id: number | null
  /**
   * 一覧に無い記入者の名前（0058・2026-11-07 本人指示・省略可）。職員（reporter_id）が無い時だけ使う。
   * 列を返さない旧サーバー・経路では付かない
   */
  reporter_name?: string | null
  /** 行の色。null=既定（白）。生の色コードでなくトークン名を持つ（ダークモードでも読める色へ解決する） */
  color: NoteColor | null
  /** 日勤の「↓16時以降の記録」より後に書かれた行（現行スプシの区切りを再現する） */
  after16: boolean
  /**
   * 分類（2026-10-15 本人回答・0032 で追加・省略可）。NOTE_CATEGORIES の値だけを、その並びで持つ（空＝分類なし）。
   * 列を返さない経路（タイムラインの RPC timeline_chunk）では付かない＝分からない（[] は「分類なし」）。
   * 新規登録で省くと送らない（サーバーの既定値 '{}'）
   */
  categories?: NoteCategory[]
  /**
   * 自由に選んだ行の色（#rrggbb の小文字・0071・2026-12-08 本人指示・省略可）。ある時は color より優先して塗る。
   * 列を返さない経路では付かない＝分からない
   */
  color_hex?: string | null
  /** 「指示・決定事項」の印（0071・2026-12-08 本人指示・省略可）。印の付いた行が「指示・決定事項」の窓に出る */
  decision?: boolean
  /** 指示・決定事項の保護（0071・省略可）。保護した行は窓の表示の期限（直近1週間）を過ぎても出し続ける */
  decision_keep?: boolean
  /**
   * 「事務連絡」の印（0072・2026-12-09 本人指示・省略可）。事務所から長く知らせたい情報だけに付ける。
   * 印の付いた行は、印を外すまで「事務連絡」の窓に出る（期限なし）。列を返さない経路では付かない＝分からない
   */
  office_notice?: boolean
  rev: number
  read_count?: number
  my_read?: boolean
}

/**
 * 申し送りの分類の7値（2026-10-15 本人回答・2026-10-20「予定」を追加）。並びは画面・印刷・保存の並び。
 * 値は文字そのもの（職種タグと同じ）。サーバーの notes_categories_check（0039）と同じ7値。増やす時は移行で check を同時に直す
 */
export const NOTE_CATEGORIES = ['体調', '食事', '薬', '支援調整', '消耗品', '家族', '予定'] as const
export type NoteCategory = (typeof NOTE_CATEGORIES)[number]

/**
 * 事務所が使う「予定」の分類（2026-10-20 本人指示）。付けると行がピンク（color 'pink'）になり、
 * 同じ方の記録でも1つの行にまとめない。付け外しできるのは事務・管理者のログインだけ（画面で止める）
 */
export const SCHEDULE_CATEGORY: NoteCategory = '予定'

/** 記録の内容の分類（〔全て〕が付け外しする6つ。「予定」は含めない＝2026-10-20 本人回答） */
export const CONTENT_CATEGORIES: readonly NoteCategory[] = NOTE_CATEGORIES.filter((c) => c !== SCHEDULE_CATEGORY)

/** 申し送り行の色。既定は用途に紐づくが、記入者が後から変更できる（現行スプシの手動着色に相当） */
export type NoteColor = 'pink' | 'yellow' | 'blue' | 'green' | 'orange'

export const NOTE_COLOR_LABEL: Record<NoteColor, string> = {
  pink: '予定',
  yellow: '全体連絡',
  blue: '医療・受診',
  green: '完了・確認済み',
  orange: '要注意',
}

/** 出勤者（現行スプシ申し送りシート上部の「施設長／出勤者」欄） */
export interface Attendance {
  day: string
  staff_id: number
  role: 'manager' | 'staff'
  sort: number
}

export interface Outing {
  id: number
  resident_id: number
  kind: OutingKind
  start_on: string
  start_at: string | null
  end_on: string | null
  end_at: string | null
  companion: string | null
  note: string | null
  recorded_by: number | null
  rev: number
}

// ── デイの入浴記録（2026-09-26 追加・契約改訂は代表承認済み・0012_bath_records.sql） ──

/**
 * 入浴の区分。full=全身浴 / shower=シャワー浴 / partial=部分浴・清拭 / cancel=中止 /
 * visit=訪問介護で入浴（デイの休業日に訪問介護へ振り替えて入浴した。デイの入浴介助加算の対象外・0016・2026-09-27 代表指示）
 */
export type BathResult = 'full' | 'shower' | 'partial' | 'cancel' | 'visit'
/** 中止の理由。condition=体調不良 / refusal=本人の拒否 / facility=事業所の都合 / other=その他（備考必須） */
export type BathCancelReason = 'condition' | 'refusal' | 'facility' | 'other'
  | 'absent' // 欠席（デイの到着・在席の画面が欠席を記録した時だけ付く・0041。2026-10-22 代表承認・入浴の画面の選択肢には出さない）

/** 入浴記録（1人1日1件。bath_on は JST の業務日付） */
export interface BathRecord {
  id: number
  resident_id: number
  bath_on: string
  result: BathResult
  /** result='cancel' の時だけ値を持つ（それ以外は null） */
  cancel_reason: BathCancelReason | null
  note: string | null
  recorded_by: number | null
  rev: number
  /**
   * 自動で入った記録（0015 の cron が 12:30 に予定者を「全身浴」で作る。デイの休業日は「訪問介護で入浴」＝0016・recorded_by は null）。
   * 職員が画面で直すと false になる（記入者つき）。0015 未適用の DB の行は無い（false として扱う）
   */
  auto: boolean
}

/** 画面のボタンの並び（左→右） */
export const BATH_RESULTS: readonly BathResult[] = ['full', 'shower', 'partial', 'visit', 'cancel']
export const BATH_RESULT_LABEL: Record<BathResult, string> = {
  full: '全身浴',
  shower: 'シャワー浴',
  partial: '部分浴・清拭',
  visit: '訪問介護で入浴',
  cancel: '中止',
}
/** 月次表・印刷の1文字（白黒でも区別できるよう文字で持つ） */
export const BATH_RESULT_MARK: Record<BathResult, string> = {
  full: '全',
  shower: 'シ',
  partial: '部',
  visit: '訪',
  cancel: '中',
}
export const BATH_CANCEL_REASONS: readonly BathCancelReason[] = ['condition', 'refusal', 'facility', 'other']
export const BATH_CANCEL_REASON_LABEL: Record<BathCancelReason, string> = {
  condition: '体調不良',
  refusal: '本人の拒否',
  facility: '事業所の都合',
  other: 'その他',
  absent: '欠席',
}
/**
 * 受信値と保存前の検証で照合する中止の理由（画面の選択肢 BATH_CANCEL_REASONS ＋ 欠席 absent）。2026-10-22 デイ段階1（0041）。
 * 入浴の画面の理由の選択肢は BATH_CANCEL_REASONS のまま変えない（欠席はデイの到着・在席の画面からだけ付く）
 */
export const BATH_CANCEL_REASONS_KNOWN: readonly BathCancelReason[] = [...BATH_CANCEL_REASONS, 'absent']

// ── 服薬介助の実施チェック（2026-09-26 追加・契約改訂は代表承認済み・0013_med_admin.sql） ──
// 薬の名前は持たない（処方の正本は入居者マスタで自由記述）。頓服だけ、使った薬を自由記述で残す。

/** 服薬の時間帯。morning=朝 / noon=昼 / evening=夕 / bedtime=眠前 */
export type MedSlot = 'morning' | 'noon' | 'evening' | 'bedtime'
/** 記録の時間帯（時間帯＋頓服 prn） */
export type MedAdminSlot = MedSlot | 'prn'
/**
 * 実施の状態。taken=服用済み / partial=一部残し / refused=拒否（再度の声かけ後も）/ absent=不在（外出・入院）/
 * stopped=医師指示で中止 / dropped=落薬 / wrong=誤薬。頓服は taken のみ
 */
export type MedStatus = 'taken' | 'partial' | 'refused' | 'absent' | 'stopped' | 'dropped' | 'wrong'

/** 入居者ごとの服薬の時間帯の設定（1人1件） */
export interface MedSlotsSetting {
  id: number
  resident_id: number
  /** 服薬のある時間帯（MED_SLOTS の順にそろえて持つ。空＝服薬なし） */
  slots: MedSlot[]
  note: string | null
  rev: number
}

/** 与薬の記録（1人1日1時間帯1件。頓服は何件でも。admin_on は JST の業務日付） */
export interface MedAdmin {
  id: number
  resident_id: number
  admin_on: string
  slot: MedAdminSlot
  status: MedStatus
  /** 頓服の使用時刻（ISO 8601）。頓服以外は null */
  given_at: string | null
  /** 頓服の薬（自由記述）・理由・効果（効果は後から追記）。頓服以外は null */
  prn_drug: string | null
  prn_reason: string | null
  prn_effect: string | null
  note: string | null
  recorded_by: number | null
  rev: number
  /** 記録した時刻（サーバーの created_at。時間帯の記録の「いつ記録したか」に使う） */
  created_at: string | null
  /**
   * 自動で入った記録（0015 の cron が朝 8:50・昼 13:00・夕 18:20 に「服用済み」で作る・recorded_by は null）。
   * 職員が画面で状態を変えると false になる（記入者つき）
   */
  auto: boolean
}

/** 月次表・印刷で自動の記録に添える印（「全*」「済*」。凡例は「*＝自動」） */
export const AUTO_MARK = '*'

/** 表の列の並び（左→右） */
export const MED_SLOTS: readonly MedSlot[] = ['morning', 'noon', 'evening', 'bedtime']
export const MED_ADMIN_SLOTS: readonly MedAdminSlot[] = ['morning', 'noon', 'evening', 'bedtime', 'prn']
export const MED_SLOT_LABEL: Record<MedAdminSlot, string> = {
  morning: '朝',
  noon: '昼',
  evening: '夕',
  bedtime: '眠前',
  prn: '頓服',
}
/** 状態の小窓の並び（上→下） */
export const MED_STATUSES: readonly MedStatus[] = ['taken', 'partial', 'refused', 'absent', 'stopped', 'dropped', 'wrong']
export const MED_STATUS_LABEL: Record<MedStatus, string> = {
  taken: '服用済み',
  partial: '一部残し',
  refused: '拒否（再度の声かけ後も）',
  absent: '不在（外出・入院）',
  stopped: '医師指示で中止',
  dropped: '落薬',
  wrong: '誤薬',
}
/** 表・月次表・印刷の1文字（白黒でも区別できるよう文字で持つ） */
export const MED_STATUS_MARK: Record<MedStatus, string> = {
  taken: '済',
  partial: '残',
  refused: '拒',
  absent: '不',
  stopped: '止',
  dropped: '落',
  wrong: '誤',
}

/**
 * 種類ごとの入力解禁（2026-09-26 追加）。app_settings の input_enabled_<種類> を読む。
 * 既存の native_input_enabled（切替日D）とは別の旗で、種類ごとに開始日を決められる。
 */
export type InputKind = 'bath' | 'med' | 'incident'
  | 'daycare' // デイ（せせらぎ）の到着・在席・バイタル・欠席（app_settings.input_enabled_daycare・0041。2026-10-22 追加）
  | 'daycare_activity' // デイの活動・レクだけ（app_settings.input_enabled_daycare_activity・0044。2026-10-22 段階2b 追加）
  | 'daycare_training' // デイの個別機能訓練だけ（app_settings.input_enabled_daycare_training・0046。2026-10-23 段階3 追加）
export const INPUT_KINDS: readonly InputKind[] = ['bath', 'med', 'incident']

// ── 事故・ヒヤリハット（2026-09-26 追加・契約改訂は代表承認済み・0014_incidents.sql） ──
// 熊本市の「事故報告書（事業者→熊本市）」の欄と選択肢に合わせる（並び・文言は様式どおり。変える時は様式を確かめる）。
// 列で持つのは一覧・集計・絞り込みに使う項目だけ。様式の残りの欄は detail（jsonb・下の IncidentDetail）に持つ。
// 身体拘束の記録はここでは扱わない。

/** 区分。accident=事故 / nearmiss=ヒヤリハット */
export type IncidentKind = 'accident' | 'nearmiss'
export const INCIDENT_KINDS: readonly IncidentKind[] = ['accident', 'nearmiss']
export const INCIDENT_KIND_LABEL: Record<IncidentKind, string> = { accident: '事故', nearmiss: 'ヒヤリハット' }

/** 事業所（様式の「サービス種別」）。facility=入所（住宅型）/ visit=訪問 / daycare=通所 */
export type IncidentOffice = 'facility' | 'visit' | 'daycare'
export const INCIDENT_OFFICES: readonly IncidentOffice[] = ['facility', 'visit', 'daycare']
export const INCIDENT_OFFICE_LABEL: Record<IncidentOffice, string> = { facility: '入所', visit: '訪問', daycare: '通所' }

/** 発生場所（様式の並び） */
export type IncidentPlace =
  | 'room_private'
  | 'room_shared'
  | 'toilet'
  | 'hallway'
  | 'common'
  | 'bathroom'
  | 'training'
  | 'premises'
  | 'offsite'
  | 'other'
export const INCIDENT_PLACES: readonly IncidentPlace[] = [
  'room_private',
  'room_shared',
  'toilet',
  'hallway',
  'common',
  'bathroom',
  'training',
  'premises',
  'offsite',
  'other',
]
export const INCIDENT_PLACE_LABEL: Record<IncidentPlace, string> = {
  room_private: '居室（個室）',
  room_shared: '居室（多床室）',
  toilet: 'トイレ',
  hallway: '廊下',
  common: '食堂等共用部',
  bathroom: '浴室・脱衣室',
  training: '機能訓練室',
  premises: '施設敷地内の建物外',
  offsite: '敷地外',
  other: 'その他',
}

/** 事故の種別（様式の並び・複数選択可） */
export type IncidentType = 'fall' | 'fall_from' | 'aspiration' | 'pica' | 'med_error' | 'medical' | 'unknown' | 'other'
export const INCIDENT_TYPES: readonly IncidentType[] = [
  'fall',
  'fall_from',
  'aspiration',
  'pica',
  'med_error',
  'medical',
  'unknown',
  'other',
]
export const INCIDENT_TYPE_LABEL: Record<IncidentType, string> = {
  fall: '転倒',
  fall_from: '転落',
  aspiration: '誤嚥・窒息',
  pica: '異食',
  med_error: '誤薬、与薬もれ等',
  medical: '医療処置関連（チューブ抜去等）',
  unknown: '不明',
  other: 'その他',
}

/** 事故状況の程度 */
export type IncidentSeverity = 'treated' | 'hospitalized' | 'death' | 'other'
export const INCIDENT_SEVERITIES: readonly IncidentSeverity[] = ['treated', 'hospitalized', 'death', 'other']
export const INCIDENT_SEVERITY_LABEL: Record<IncidentSeverity, string> = {
  treated: '受診(外来･往診)、自施設で応急処置',
  hospitalized: '入院',
  death: '死亡',
  other: 'その他',
}

/** 状態。open=対応中 / closed=完了 */
export type IncidentStatus = 'open' | 'closed'
export const INCIDENT_STATUSES: readonly IncidentStatus[] = ['open', 'closed']
export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = { open: '対応中', closed: '完了' }

/** 報告区分。first=第1報 / nth=第＿報（report_no に数） / final=最終報告 */
export type IncidentReportStage = 'first' | 'nth' | 'final'
export const INCIDENT_REPORT_STAGES: readonly IncidentReportStage[] = ['first', 'nth', 'final']
export const INCIDENT_REPORT_STAGE_LABEL: Record<IncidentReportStage, string> = {
  first: '第1報',
  nth: '第＿報',
  final: '最終報告',
}

/** 受診方法（複数選択可） */
export type IncidentVisitMethod = 'in_house' | 'outpatient' | 'ambulance' | 'other'
export const INCIDENT_VISIT_METHODS: readonly IncidentVisitMethod[] = ['in_house', 'outpatient', 'ambulance', 'other']
export const INCIDENT_VISIT_METHOD_LABEL: Record<IncidentVisitMethod, string> = {
  in_house: '施設内の医師(配置医含む)が対応',
  outpatient: '受診(外来･往診)',
  ambulance: '救急搬送',
  other: 'その他',
}

/** 診断内容（複数選択可。骨折は部位を添える） */
export type IncidentDiagnosisKind = 'cut' | 'bruise' | 'fracture' | 'other'
export const INCIDENT_DIAGNOSIS_KINDS: readonly IncidentDiagnosisKind[] = ['cut', 'bruise', 'fracture', 'other']
export const INCIDENT_DIAGNOSIS_KIND_LABEL: Record<IncidentDiagnosisKind, string> = {
  cut: '切傷・擦過傷',
  bruise: '打撲・捻挫・脱臼',
  fracture: '骨折',
  other: 'その他',
}

/** 報告した家族等の続柄（複数選択可） */
export type IncidentFamilyRelation = 'spouse' | 'child' | 'other'
export const INCIDENT_FAMILY_RELATIONS: readonly IncidentFamilyRelation[] = ['spouse', 'child', 'other']
export const INCIDENT_FAMILY_RELATION_LABEL: Record<IncidentFamilyRelation, string> = {
  spouse: '配偶者',
  child: '子、子の配偶者',
  other: 'その他',
}

/** 対象者の性別 */
export type IncidentGender = 'male' | 'female'
export const INCIDENT_GENDERS: readonly IncidentGender[] = ['male', 'female']
export const INCIDENT_GENDER_LABEL: Record<IncidentGender, string> = { male: '男性', female: '女性' }

/** 対象者の住所 */
export type IncidentAddressKind = 'office' | 'other'
export const INCIDENT_ADDRESS_KINDS: readonly IncidentAddressKind[] = ['office', 'other']
export const INCIDENT_ADDRESS_KIND_LABEL: Record<IncidentAddressKind, string> = { office: '事業所所在地', other: 'その他' }

/** 要介護度（様式の並び） */
export type IncidentCareLevel =
  | 'support1'
  | 'support2'
  | 'care1'
  | 'care2'
  | 'care3'
  | 'care4'
  | 'care5'
  | 'independent'
export const INCIDENT_CARE_LEVELS: readonly IncidentCareLevel[] = [
  'support1',
  'support2',
  'care1',
  'care2',
  'care3',
  'care4',
  'care5',
  'independent',
]
export const INCIDENT_CARE_LEVEL_LABEL: Record<IncidentCareLevel, string> = {
  support1: '要支援1',
  support2: '要支援2',
  care1: '要介護1',
  care2: '要介護2',
  care3: '要介護3',
  care4: '要介護4',
  care5: '要介護5',
  independent: '自立',
}

/** 認知症高齢者の日常生活自立度（様式の並び） */
export type IncidentDementiaLevel = 'I' | 'IIa' | 'IIb' | 'IIIa' | 'IIIb' | 'IV' | 'M'
export const INCIDENT_DEMENTIA_LEVELS: readonly IncidentDementiaLevel[] = ['I', 'IIa', 'IIb', 'IIIa', 'IIIb', 'IV', 'M']
export const INCIDENT_DEMENTIA_LEVEL_LABEL: Record<IncidentDementiaLevel, string> = {
  I: 'Ⅰ',
  IIa: 'Ⅱa',
  IIb: 'Ⅱb',
  IIIa: 'Ⅲa',
  IIIb: 'Ⅲb',
  IV: 'Ⅳ',
  M: 'M',
}

/**
 * 様式の残りの欄（incidents.detail・jsonb）。キーは平らに持つ（入れ子にしない＝欄ごとに差分を取れる）。
 * 文字の欄は空＝null。選択肢の欄は上の定数のキーだけ（受信値は incident.ts の normalizeIncidentDetail で照合する）。
 * subject_name（氏名）は記録時点の写し。アプリは送らず（画面でも直せない・2026-09-26 チーフ裁定）、サーバーのトリガが
 * 名簿の氏名を入れる／前の写しを残す（氏名を送信待ち＝端末の保存領域に置かないため・0014）
 */
export interface IncidentDetail {
  // 1 事故状況
  severity_other: string | null
  death_on: string | null
  // 3 対象者
  subject_name: string | null
  subject_age: number | null
  subject_gender: IncidentGender | null
  service_start_on: string | null
  insurer: string | null
  address_kind: IncidentAddressKind | null
  address_other: string | null
  care_level: IncidentCareLevel | null
  dementia_level: IncidentDementiaLevel | null
  // 4 事故の概要
  type_other: string | null
  situation: string | null
  special_notes: string | null
  // 5 事故発生時の対応
  response: string | null
  visit_methods: IncidentVisitMethod[]
  visit_method_other: string | null
  hospital_name: string | null
  hospital_phone: string | null
  diagnosis_name: string | null
  diagnosis_kinds: IncidentDiagnosisKind[]
  fracture_site: string | null
  diagnosis_other: string | null
  treatment: string | null
  // 6 事故発生後の状況
  after_status: string | null
  family_relations: IncidentFamilyRelation[]
  family_relation_other: string | null
  family_reported_on: string | null
  agency_municipality: boolean
  agency_municipality_name: string | null
  agency_police: boolean
  agency_police_name: string | null
  agency_other: boolean
  agency_other_name: string | null
  followup: string | null
  // 7〜9
  cause: string | null
  prevention: string | null
  other_notes: string | null
}

/** 事故・ヒヤリハットの記録（1行＝1件。occurred_on は JST の発生日） */
export interface Incident {
  id: number
  kind: IncidentKind
  /** 対象者（ヒヤリハットでは null＝対象者なしも可） */
  resident_id: number | null
  occurred_on: string
  /** 発生日時（ISO 8601） */
  occurred_at: string
  office: IncidentOffice | null
  place: IncidentPlace | null
  place_other: string | null
  types: IncidentType[]
  severity: IncidentSeverity | null
  status: IncidentStatus
  /** 完了にした日時（ISO 8601）。完了の時だけ値を持ち、対応中に戻したら null（委員会集計の「月末時点で未完了」の判定に使う） */
  closed_at: string | null
  report_stage: IncidentReportStage | null
  report_no: number | null
  submitted_on: string | null
  /** 市への報告が必要（人が判断して付ける） */
  city_report_needed: boolean
  city_reported_on: string | null
  reporter_id: number | null
  confirmer_id: number | null
  confirmed_at: string | null
  /** 一覧の取得（detail を持ち出さない列）では空の既定値 */
  detail: IncidentDetail
  rev: number
}

export interface ImportDay {
  source: string
  day: string
  imported_at: string
  src_rows: number
  inserted: number
  updated: number
  skipped: number
  native_skip: number
  unmatched: number
}

export interface TimelineChunk {
  from: string
  to: string
  notes: Note[]
  vitals: Vital[]
  meals: Meal[]
  fluids: FluidIntake[]
  outings: Outing[]
  importDays: ImportDay[]
  pinned: Note[]
}

export interface DayData {
  day: string
  notes: Note[]
  vitals: Vital[]
  meals: Meal[]
  fluids: FluidIntake[]
  outings: Outing[]
  importDay: ImportDay | null
  pinned: Note[]
}

// ── しきい値（現行スプシの条件付き書式の凡例を定数化。値の変更は本人承認が必要） ──
// 数値の正本は vitalThresholds.ts（A8・2026-10-16）。ここは「いまの基準値」（既定値か app_settings の上書き）で判定するだけ
export type Level = 'danger-high' | 'warn-high' | 'warn-low' | 'danger-low' | null

export function tempLevel(v: number | null): Level {
  return tempLevelBy(v, vitalThresholds())
}
export function sysBpLevel(v: number | null): Level {
  return sysBpLevelBy(v, vitalThresholds())
}
export function diaBpLevel(v: number | null): Level {
  return diaBpLevelBy(v, vitalThresholds())
}
export function pulseLevel(v: number | null): Level {
  return pulseLevelBy(v, vitalThresholds())
}
export function spo2Level(v: number | null): Level {
  return spo2LevelBy(v, vitalThresholds())
}

// 色だけに頼らない記号（↑↑=危険高値 ↑=注意高値 ↓=注意低値 ↓↓=危険低値）
export const LEVEL_MARK: Record<Exclude<Level, null>, string> = {
  'danger-high': '↑↑',
  'warn-high': '↑',
  'warn-low': '↓',
  'danger-low': '↓↓',
}

export function vitalHasAlert(v: Vital): boolean {
  return !!(
    tempLevel(v.temp) ||
    sysBpLevel(v.sys_bp) ||
    diaBpLevel(v.dia_bp) ||
    pulseLevel(v.pulse) ||
    spo2Level(v.spo2)
  )
}

// 食事の低摂取判定（仮置き: 主+副の合計が6以下。★本人確認事項。値の正本は vitalThresholds.ts の lowIntakeMax）
export function isLowIntake(m: Meal): boolean {
  if (m.status && m.status !== 'eaten') return false
  if (m.main_amount == null && m.side_amount == null) return false
  return (m.main_amount ?? 0) + (m.side_amount ?? 0) <= vitalThresholds().lowIntakeMax
}

// バイタル入力の許容範囲（DB の check 制約と一致させる）
export const VITAL_RANGE: Record<'temp' | 'sys_bp' | 'dia_bp' | 'pulse' | 'spo2', [number, number]> = {
  temp: [30, 45],
  sys_bp: [40, 300],
  dia_bp: [20, 200],
  pulse: [20, 250],
  spo2: [50, 100],
}

// ── localStorage キー（dev-principles 原則11: UI状態のみ。氏名・記録本文を保存しない。
//    例外は sendQueue / sendQueue2 / draftNote（データ保護レイヤー・保持規則は docs/design/ui-design.md §6.5）と
//    staffId（数値のみ・staff スナップショットと照合して復元） ──
export const LS = {
  view: 'cl_view',
  recordTab: 'cl_recordTab',
  vitalsFloor: 'cl_vitalsFloor',
  karteRange: 'cl_karteRange',
  /** カルテの利用者一覧の並び（'room' 居室順／'kana' 五十音順・2026-11-07） */
  karteListOrder: 'cl_karteListOrder',
  mode: 'cl_mode',
  staffId: 'cl_staffId',
  sendQueue: 'cl_sendQueue',
  /**
   * バイタル・食事（2026-09-29 から申し送りの変更・取り消しも）の送信待ち（2026-09-23 フェーズ2' 第3段 #1）。cl_sendQueue は HEAD の形（{ ops }）のまま退避 op だけを持ち、
   * バイタル・食事はこちらへ分ける（旧ビルドへ戻しても、旧ビルドはこのキーに触れないので消えない）
   */
  sendQueue2: 'cl_sendQueue2',
  draftNote: 'cl_draftNote',
  gasUrl: 'cl_gasUrl',
  gasToken: 'cl_gasToken',
  /**
   * 職員名簿の接続先（2026-08-29 追加）。
   * 利用者名簿は入居者マスタGAS、職員名簿はシフト連携GASと**別のGAS**が持っているため、
   * 1つのURLに両方を問い合わせても職員名簿は永久に取得できなかった。
   * 未設定なら利用者名簿と同じ接続先へ問い合わせる（従来の挙動のまま＝既存端末を壊さない）。
   */
  staffGasUrl: 'cl_staffGasUrl',
  staffGasToken: 'cl_staffGasToken',
  /** 表示倍率（75〜200 の 5 刻み。ボタンは 100/125/150/200、枠のピンチでボタン以外の値にもなる・読み書きは lib/zoom.ts）。
   *  スプシと同じ文字サイズを既定にしつつ、端末ごとに拡大できる */
  zoom: 'cl_zoom',
  /**
   * 倍率を一度だけ 100% に戻した印（2026-10-31 本人裁定・日報の文字を 16px 基準にした時）。
   * 値は '1' だけ。印が付いた端末では二度と戻さない（読み書きは lib/zoom.ts の readZoom）。UI 状態のみ
   */
  zoomReset: 'cl_zoom_reset_20261031',
  /** 一覧に横並びする日数（1/4/7/11） */
  sheetDays: 'cl_sheetDays',
  /**
   * 日報の上部の操作（前後日・日付・表示・倍率）を開いているか（'1'＝開いた形／'0'＝畳んだ形・2026-09-29）。
   * 畳めるのは狭い画面か1行に収まらない時だけ。端末ごとの UI 状態（業務データは持たない）。未設定＝畳める時は畳む
   */
  dailyBarOpen: 'cl_dailyBarOpen',
  /** バイタル一覧・食事一覧の上部の操作を開いているか（'1'／'0'・画面ごとに別・dailyBarOpen と同じ扱い） */
  vitalsBarOpen: 'cl_vitalsBarOpen',
  mealsBarOpen: 'cl_mealsBarOpen',
  /** 食事一覧の表の下の記号の説明を画面で開いているか（'1'＝開く／'0'・未設定＝畳む。2026-11-01 本人裁定。紙は常に全文） */
  mealsLegendOpen: 'cl_mealsLegendOpen',
  /** 一覧で表示中のフロア（1/2/all） */
  sheetFloor: 'cl_sheetFloor',
  /**
   * 日報のインライン下書き（2026-09-02 追加。データ保護レイヤー＝draftNote と同じ例外扱い）。
   * 実際のキーは `${dailyDraft}:${YYYY-MM-DD}`（日ごと）。
   * 保持するのは 利用者ID（数値）・記入者ID・色・未送信の文字だけで、**氏名は持たない**。
   * 保存済み・送信待ちに退避した行は持たない（二重登録を作らない）。
   * 2026-09-29: 同じ端末の別タブで食い合わないようタブごとに分けて持ち（src/lib/noteDrafts.ts）、24時間では消さない
   * （古い書きかけは「〇日前の書きかけ」と出して残し、利用者が行を削除した時だけ消す）。
   * 以前は React state だけだったため、対象・記入者・色を選んで本文を打つ前に
   * リロードすると跡形もなく消えていた（保存経路の監査で判明）。
   */
  dailyDraft: 'cl_dailyDraft',
  /**
   * 与薬チェックで表示中の階（2026-09-26 追加・UI状態のみ）。値は階の数字（'1' '2' …）・'other'（居室未設定）・'all'（全）。
   * 他の一覧の階（cl_vitalsFloor・cl_sheetFloor）とは既定と選べる値が違うため、別のキーにする（既存の画面の値を書き換えない）
   */
  medFloor: 'cl_medFloor',
  /**
   * デイのバイタル一括の絞り込み（2026-10-22 デイ段階1・UI 状態のみ）。値は 'present'（在席の方）・'planned'（予定の方全員）・
   * 'all'（予定＋記録のある方）。利用者・日付・入力値は保存しない
   */
  dcVitalsFilter: 'cl_dcVitalsFilter',
  /**
   * デイの機能訓練の画面で、居宅訪問の期限の一覧を開いているか（'1'＝開く／'0'＝閉じる・2026-10-23 デイ段階3b・UI 状態のみ）。
   * 利用者・期限・記録は保存しない
   */
  dcTrainingDueOpen: 'cl_dcTrainingDueOpen',
  /**
   * デイの「確かめること」（段1b・サーバーの旗 daycare_day_todo_enabled）が、この端末で最後に入っていたか（'1'／無し・2026-12-23）。
   * 画面を開いた最初の1回から読めない時に、使っている施設でだけ「当日の変更を読めません」と出すため。利用者・日付・記録は保存しない
   */
  daycareDayTodoOn: 'cl_daycareDayTodoOn',
  /** デイの機能訓練の画面で、計画の見直しの期限の一覧を開いているか（'1'／'0'・2026-10-23 デイ段階3c・UI 状態のみ） */
  dcTrainingReviewOpen: 'cl_dcTrainingReviewOpen',
} as const

/**
 * 表示倍率の選択肢（%）。スプシ実測が 10〜11pt ≒ 13px なので 100% = 13px 基準。
 *
 * 200% を置いてあるのは文字を大きくするためだけではない。行高が 22px×2 = 44px になり、
 * 連続した行でもタップ領域が 44px 以上になる（介護現場要件）。
 * 22px ピッチのまま全行に 44px を配ることは幾何学的に不可能（隣の行から奪うことになる）なので、
 * 「スプシと同じ密度（100%）」と「手袋でも押せる密度（200%）」を職員が選べる形にした。
 */
// ボタンに並べる値。ピンチではこの間の 5% 刻みと 75% にもなる（lib/zoom.ts・2026-09-29）＝倍率をこの4つに
// 限った前提で書かない（値の照合・計算は lib/zoom.ts の範囲で行う）
export const ZOOM_STEPS = [100, 125, 150, 200] as const
export type Zoom = (typeof ZOOM_STEPS)[number]

/** 一覧の横並び日数（スプシ実測: バイタル4日・食事11日） */
export const SHEET_DAYS = [1, 4, 7, 11] as const
export type SheetDays = (typeof SHEET_DAYS)[number]

// ── 表示ラベル ──
export const SHIFT_LABEL: Record<Shift, string> = { day: '日勤', daycare: 'デイ', night: '夜勤' }
export const IMPORTANCE_LABEL: Record<Importance, string> = {
  normal: '通常',
  important: '▲ 重要',
  critical: '‼ 最重要',
}
export const MEAL_SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: '朝',
  lunch: '昼',
  dinner: '夕',
  snack: '間食',
}
export const MEAL_STATUS_LABEL: Record<MealStatus, string> = {
  eaten: '喫食',
  out: '外出',
  hospital: '入院',
  refused: '拒食',
}
export const OUTING_KIND_LABEL: Record<OutingKind, string> = { outing: '外出', overnight: '外泊' }

// 職種タグの語彙（初期値。★運用開始時に本人確認）
export const ROLE_TAGS = ['介護', '看護', 'デイ', '厨房', 'ケアマネ', '事務'] as const

// ── デイ（せせらぎ）の記録 段階1（2026-10-22 追加・代表承認・0041_daycare_stage1.sql） ──
// 到着・在席・帰宅・欠席（daycare_attendance）と、その日の予定の写し（daycare_days）・予定の読み口（RPC daycare_plan）。
// デイのバイタルは新しい種類を足さず、既存の vitals の kind 'observation' のまま冪等キー client_key を
// 'dc:<業務日>:<利用者id>:<回>' の形にして見分ける（DAYCARE_VITAL_KEY_PREFIX・組み立ては src/lib/daycare.ts）。

/**
 * 欠席の理由。condition=体調不良 / hospital=受診・入院 / wish=本人の希望 / family=ご家族の都合 / other=その他 /
 * later=理由は後で（0047・今日の画面の〔休み〕の1タップ。選択肢には出さず、行から後で選び直す）
 */
export type DaycareAbsentReason = 'condition' | 'hospital' | 'wish' | 'family' | 'other' | 'later'
/** 欠席の理由の並び（画面の選択肢の5つ。「後で」は選択肢に出さない） */
export const DAYCARE_ABSENT_REASONS: readonly DaycareAbsentReason[] = ['condition', 'hospital', 'wish', 'family', 'other']
/** 読み書きで受け付ける理由（DB の check と同じ6つ・0047） */
export const DAYCARE_ABSENT_REASON_VALUES: readonly DaycareAbsentReason[] = [...DAYCARE_ABSENT_REASONS, 'later']
export const DAYCARE_ABSENT_REASON_LABEL: Record<DaycareAbsentReason, string> = {
  condition: '体調不良',
  hospital: '受診・入院',
  wish: '本人の希望',
  family: 'ご家族の都合',
  other: 'その他',
  later: '理由は後で',
}

/** 到着・帰宅・欠席（1人1日1件。day は JST の業務日付）。状態は保存せず列から導く（daycare.ts の attendanceState） */
export interface DaycareAttendance {
  id: number
  resident_id: number
  day: string
  /** 到着（＝在席）の時刻 'HH:MM'（秒は持たない） */
  arrived_at: string | null
  /** 帰宅の時刻 'HH:MM' */
  left_at: string | null
  absent: boolean
  absent_reason: DaycareAbsentReason | null
  note: string | null
  recorded_by: number | null
  rev: number
  /** 定時の処理が入れた到着（0047。列が無い DB・読まない経路では無い＝false 扱い） */
  arrived_auto?: boolean
  /** 予定の時刻のまま入れた帰宅（0047 の定時の処理と、段1b の〔予定の時刻で入れる〕。人がその方の時刻を直すと外れる） */
  left_auto?: boolean
  /** 入れた後に職員が直した行か（段1b・edited_by の有無だけ。誰かは持たない）。読まない経路では無い */
  edited?: boolean
}

/** その日の予定の写しの状態。kv=予定あり / none=写しはあるがその日の予定なし / unknown=予定を読めなかった */
export type DaycarePlanSource = 'kv' | 'none' | 'unknown'

/**
 * 予定と名簿の照合（RPC daycare_plan がサーバーで行う・氏名は端末へ送らない）。
 * mid=利用者No と氏名が一致 / name=利用者No の無い記録を氏名で1人に絞れた / mismatch=利用者No は合うが氏名が違う /
 * external=外部利用者（段階1〜3は対象外） / absent_roster=名簿の在籍者に居ない / ambiguous=氏名で絞れない
 */
export type DaycarePlanMatch = 'mid' | 'name' | 'mismatch' | 'external' | 'absent_roster' | 'ambiguous'

/** RPC daycare_plan の1行（予定1件ごとに1行）。sched_id が null の1行だけ＝その日の予定なし */
export interface DaycarePlanRow {
  sched_id: string | null
  event_id: string | null
  /** 照合できた在籍者（mid・name の時だけ） */
  resident_id: number | null
  match: DaycarePlanMatch | null
  /** 同じ人の記録が週間計画に2つ以上ある（後勝ちにせず「予定 要確認」に倒す） */
  dup: boolean
  external: boolean
  hospitalized: boolean
  start_time: string | null
  end_time: string | null
  bathing: boolean
  /**
   * 12:30 の自動の入浴（0016 の cron）がこの予定から行を作る相手（利用者No だけで在籍者と結ぶ＝cron と同じ規則・氏名は見ない）。
   * 氏名が食い違う予定（mismatch）でも入る。欠席の時の入浴の扱い（入浴の予定があるか）に使う
   */
  bath_resident_id: number | null
  plan_rev: number | null
  updated_at: string | null
}

/** その日の予定の写し（開所の最初のタップで作る・氏名を持たない） */
export interface DaycareDay {
  id: number
  day: string
  plan_source: DaycarePlanSource
  plan_rev: number | null
  plan_updated_at: string | null
  plan_rows: DaycarePlanRow[]
  opened_by: number | null
  created_at: string | null
  rev: number
}

/** デイの測定の冪等キーの頭（'dc:<業務日>:<利用者id>:<回>'） */
export const DAYCARE_VITAL_KEY_PREFIX = 'dc:'
