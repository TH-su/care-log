// 止まっている送信待ち（競合・拒否で自動では送らない退避 op）を、設定画面の「送れていない記録」に出すための言葉
// （F02・F37・2026-10-10）。db.ts の listStoppedOps が返す中身（表・種類・中身の写し）を、何の記録の・誰の・
// どの日の・どんな値かの文へ直す。いまの行（fetchQueuedOpTarget）と並べて見せる時も同じ言葉で出す。
//
// 規律: 読むだけ（保存先・サーバーへ書かない）。氏名は送信待ちに持たない契約なので、呼び出し側が名簿から引いて渡す。
// 内部の列名・コードは画面に出さない（知らない列は「ほか n 項目」とだけ出す）。console に出さない

import {
  BATH_CANCEL_REASON_LABEL,
  BATH_RESULT_LABEL,
  DAYCARE_ABSENT_REASON_LABEL,
  INCIDENT_KIND_LABEL,
  INCIDENT_PLACE_LABEL,
  INCIDENT_SEVERITY_LABEL,
  INCIDENT_STATUS_LABEL,
  INCIDENT_TYPE_LABEL,
  MED_SLOT_LABEL,
  MED_STATUS_LABEL,
  OUTING_KIND_LABEL,
} from './types'
import { daycareChangedSince, daycareFixRefused } from './daycare'
import { ACTIVITY_PARTICIPATION_LABEL } from './daycareActivity'
import { STAFFING_ROLE_LABEL, TRAINING_CANCEL_REASON_LABEL, TRAINING_RESULT_LABEL } from './daycareTraining'
import { EXPLAINED_TO_LABEL, HOME_VISIT_PURPOSE_LABEL } from './daycareHomeVisit'

/** listStoppedOps の1件のうち、言葉にするのに使う分（db.ts の StoppedOp と同じ形） */
export interface StoppedOpLike {
  table: string
  kind: string
  state: 'conflict' | 'rejected'
  payload: Record<string, unknown>
  errCode: string | null
}

/** 表の呼び名 */
export const STOPPED_TABLE_LABEL: Record<string, string> = {
  fluid_intake: '水分',
  outings: '外出・外泊',
  bath_records: '入浴（デイ）',
  med_slots: '服薬の時間帯',
  med_admin: '与薬',
  incidents: '事故・ヒヤリハット',
  notes: '申し送り',
  note_reads: '申し送りの既読',
  attendance: '申送の出勤者',
  residents: '申し送りでの表示名',
  daycare_attendance: 'デイの到着・欠席',
  daycare_activity_log: 'デイの活動',
  daycare_training_sessions: 'デイの機能訓練',
  daycare_staffing: 'デイの配置',
  daycare_home_visits: 'デイの居宅訪問',
}

/** 取り消し（deleted_at を付ける修正）か */
export function isStoppedDelete(op: Pick<StoppedOpLike, 'kind' | 'payload'>): boolean {
  return op.kind === 'update' && Object.prototype.hasOwnProperty.call(op.payload, 'deleted_at') && op.payload.deleted_at !== null
}

/** 〔いまの記録とくらべる〕の後、〔この端末の内容で直す〕を出しても直せない件か（取り下げだけを出す） */
export function stoppedOpCannotFix(op: Pick<StoppedOpLike, 'table' | 'kind' | 'payload'>, row: Record<string, unknown> | null | undefined): boolean {
  if (op.table !== 'daycare_attendance' || op.kind !== 'update' || row === null || row === undefined) return false
  return daycareChangedSince(op.payload, row) || daycareFixRefused(op.payload, row)
}

/** 「与薬の追加」「入浴（デイ）の取り消し」などの見出し */
export function stoppedOpTitle(op: Pick<StoppedOpLike, 'table' | 'kind' | 'payload'>): string {
  const t = STOPPED_TABLE_LABEL[op.table] ?? 'その他の記録'
  switch (op.kind) {
    case 'insert':
      return `${t}の追加`
    case 'update':
      return isStoppedDelete(op) ? `${t}の取り消し` : `${t}の修正`
    case 'read':
      return '申し送りの既読'
    case 'attendance':
      return '申送の出勤者'
    case 'alias':
      return '申し送りでの表示名の変更'
  }
  return t
}

/** 止まった理由（記号と文字。色だけに頼らない） */
export function stoppedOpReason(op: Pick<StoppedOpLike, 'state' | 'errCode'>): string {
  if (op.state === 'conflict') return '▲ 他の端末で先に記録・変更されたため止まっています'
  return `▲ サーバーに受け付けられずに止まっています${op.errCode ? `（${op.errCode}）` : ''}`
}

/** 記録の日付になる列（表ごとに1つ） */
const DAY_FIELDS: readonly string[] = ['bath_on', 'admin_on', 'taken_on', 'start_on', 'occurred_on', 'note_on', 'day', 'visited_on']

/** 値の言葉（ラベル付きの欄） */
type FieldFmt = { label: string; fmt: (v: unknown) => string | null }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)
const labelOf =
  (map: Record<string, string>) =>
  (v: unknown): string | null =>
    typeof v === 'string' ? (map[v] ?? null) : null
const hm = (v: unknown): string | null => {
  if (typeof v !== 'string' || v === '') return null
  const m = /^(\d{1,2}):(\d{2})/.exec(v)
  if (m) return `${Number(m[1])}:${m[2]}`
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 日付の欄（'YYYY-MM-DD' → 'm/d'） */
const md = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(v)
  return m ? `${Number(m[1])}/${Number(m[2])}` : null
}

/** 表ごとに見せる欄（ここに無い列は「ほか n 項目」とだけ数える） */
const FIELDS: Record<string, Record<string, FieldFmt>> = {
  fluid_intake: {
    amount_ml: { label: '量', fmt: (v) => (typeof v === 'number' ? `${v}ml` : null) },
    taken_at: { label: '時刻', fmt: hm },
    kind: { label: '種類', fmt: text },
  },
  outings: {
    kind: { label: '区分', fmt: labelOf(OUTING_KIND_LABEL) },
    start_at: { label: '出発', fmt: hm },
    end_on: { label: '帰着日', fmt: text },
    end_at: { label: '帰着時刻', fmt: hm },
    companion: { label: '同行', fmt: text },
    note: { label: '備考', fmt: text },
  },
  daycare_attendance: {
    arrived_at: { label: '到着', fmt: hm },
    left_at: { label: '帰宅', fmt: hm },
    absent: { label: '欠席', fmt: (v) => (v === true ? '欠席' : v === false ? '欠席でない' : null) },
    absent_reason: { label: '欠席の理由', fmt: labelOf(DAYCARE_ABSENT_REASON_LABEL) },
    note: { label: '備考', fmt: text },
  },
  daycare_activity_log: {
    label: { label: '項目', fmt: text },
    participation: { label: '参加', fmt: labelOf(ACTIVITY_PARTICIPATION_LABEL) },
    note: { label: '備考', fmt: text },
  },
  daycare_training_sessions: {
    result: { label: '結果', fmt: labelOf(TRAINING_RESULT_LABEL) },
    started_at: { label: '開始', fmt: hm },
    duration_min: { label: '時間', fmt: (v) => (typeof v === 'number' ? `${v}分` : null) },
    program: { label: '内容', fmt: text },
    cancel_reason: { label: '中止の理由', fmt: labelOf(TRAINING_CANCEL_REASON_LABEL) },
    cancel_note: { label: '中止の一言', fmt: text },
    note: { label: '備考', fmt: text },
  },
  daycare_home_visits: {
    purpose: { label: '目的', fmt: labelOf(HOME_VISIT_PURPOSE_LABEL) },
    life_status: { label: '生活の状況', fmt: text },
    explained_to: { label: '説明した相手', fmt: labelOf(EXPLAINED_TO_LABEL) },
    explained_on: { label: '説明した日', fmt: md },
    explanation: { label: '説明の内容', fmt: text },
    plan_revised: { label: '計画の見直し', fmt: (v) => (v === true ? '見直した' : v === false ? '見直していない' : null) },
  },
  daycare_staffing: {
    role: { label: '役割', fmt: labelOf(STAFFING_ROLE_LABEL) },
    from_time: { label: 'から', fmt: hm },
    to_time: { label: 'まで', fmt: hm },
  },
  bath_records: {
    result: { label: '入浴', fmt: labelOf(BATH_RESULT_LABEL) },
    cancel_reason: { label: '中止の理由', fmt: labelOf(BATH_CANCEL_REASON_LABEL) },
    note: { label: '備考', fmt: text },
  },
  med_admin: {
    slot: { label: '時間帯', fmt: labelOf(MED_SLOT_LABEL) },
    status: { label: '状態', fmt: labelOf(MED_STATUS_LABEL) },
    prn_drug: { label: '頓服の薬', fmt: text },
    prn_reason: { label: '頓服の理由', fmt: text },
    prn_effect: { label: '頓服の効果', fmt: text },
    note: { label: '備考', fmt: text },
  },
  med_slots: {
    slots: {
      label: '時間帯',
      fmt: (v) =>
        Array.isArray(v) ? (v.length === 0 ? '服薬なし' : v.map((s) => MED_SLOT_LABEL[s as keyof typeof MED_SLOT_LABEL] ?? '?').join('・')) : null,
    },
    note: { label: '備考', fmt: text },
  },
  incidents: {
    kind: { label: '区分', fmt: labelOf(INCIDENT_KIND_LABEL) },
    occurred_at: { label: '発生', fmt: hm },
    place: { label: '場所', fmt: labelOf(INCIDENT_PLACE_LABEL) },
    types: {
      label: '種別',
      fmt: (v) =>
        Array.isArray(v) ? (v.length === 0 ? 'なし' : v.map((t) => INCIDENT_TYPE_LABEL[t as keyof typeof INCIDENT_TYPE_LABEL] ?? '?').join('・')) : null,
    },
    severity: { label: '程度', fmt: labelOf(INCIDENT_SEVERITY_LABEL) },
    status: { label: '対応', fmt: labelOf(INCIDENT_STATUS_LABEL) },
  },
  residents: {
    note_alias: { label: '表示名', fmt: (v) => text(v) ?? '（外す）' },
  },
}

/**
 * 事故の詳細（detail）のうち、取り下げる前に中身を見せる文の欄（F37: 事故の追記＝原因・再発防止策などが見えないまま
 * 取り下げさせない）。対象者の氏名の写し（subject_name）は出さない（送信待ちに氏名を持たない契約の側の値）
 */
const INCIDENT_DETAIL_TEXT: ReadonlyArray<[string, string]> = [
  ['situation', '発生時の状況'],
  ['response', '発生時の対応'],
  ['treatment', '処置'],
  ['after_status', '発生後の状況'],
  ['followup', 'その後の対応'],
  ['cause', '原因'],
  ['prevention', '再発防止策'],
  ['special_notes', '特記事項'],
  ['other_notes', 'その他'],
]

/**
 * 職員の番号の欄（表ごと・欄の呼び名）。氏名は呼び出し側が渡す staffName で引く（渡されない・引けない時は「職員ID n」）。
 * 指導員・補助を〔いまの記録とくらべる〕に出さないと、違いが見えないまま〔この端末の内容で直す〕で相手の指導員を
 * 書き換えてしまう（段階3a の直しの確認の反証 中2）
 */
const STAFF_FIELDS: Record<string, Record<string, string>> = {
  daycare_training_sessions: { instructor_id: '指導員', assisted_by: '補助' },
  daycare_staffing: { staff_id: '職員' },
  daycare_home_visits: { visitor_id: '訪問した職員' },
}

/** 言葉にしない列（行の印・記入者・版など） */
const HIDDEN = new Set([
  'id',
  'rev',
  'client_key',
  'resident_id',
  'recorded_by',
  'edited_by',
  'reporter_id',
  // 一覧に無い記入者の名前（0058）。氏名なので言葉にしない
  'reporter_name',
  'confirmer_id',
  'auto',
  'deleted_at',
  'base',
  'created_at',
  'updated_at',
  ...DAY_FIELDS,
])

export interface StoppedOpLine {
  label: string
  value: string
}

/**
 * 中身の要約（対象・日付・値）。residentName は利用者の表示名（分からなければ「利用者ID n」などを返す関数）。
 * row を渡すと、その行（いまの記録）の同じ欄を同じ言葉で出す（くらべて見せる時）。
 * staffName は職員の氏名（指導員・補助など。渡さなければ「職員ID n」と出す）
 */
export function stoppedOpLines(
  op: Pick<StoppedOpLike, 'table' | 'kind' | 'payload'>,
  residentName: (id: number) => string,
  row?: Record<string, unknown> | null,
  staffName?: (id: number) => string,
): StoppedOpLine[] {
  const src = row ?? op.payload
  const out: StoppedOpLine[] = []
  const rid = typeof op.payload.resident_id === 'number' ? op.payload.resident_id : typeof src.resident_id === 'number' ? src.resident_id : null
  if (rid !== null) out.push({ label: '対象', value: residentName(rid) })
  else if (op.table === 'residents' && typeof op.payload.id === 'number') out.push({ label: '対象', value: residentName(op.payload.id) })
  for (const f of DAY_FIELDS) {
    // いまの記録を並べる時は、その行の日付を先に読む（訪問日を直す送信待ちで、相手の行の日付まで
    // この端末の値に見せない＝段階3b の反証 軽1。追加の送信待ちは自然キーなので、どちらを読んでも同じ）
    const d = row !== undefined && row !== null ? (src[f] ?? op.payload[f]) : (op.payload[f] ?? src[f])
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const [, m, dd] = d.split('-')
      out.push({ label: '日付', value: `${Number(m)}/${Number(dd)}` })
      break
    }
  }
  if (row === undefined && isStoppedDelete(op)) out.push({ label: '操作', value: 'この記録を取り消す' })
  if (row !== undefined && row !== null && typeof row.deleted_at === 'string' && row.deleted_at !== '') {
    out.push({ label: '状態', value: '取り消されています' })
  } else if (stoppedOpCannotFix(op, row)) {
    // 送ろうとした欄だけを並べると、何に変わったために直せないのかが分からない（休みに変わった時は、時刻の欄が両方とも「未入力」になる）。
    // 休みの印・理由だけの修正が残るのは、押した時に休みだった方なので、いま休みでなければ「休みではなくなっています」。
    // 残りは時刻の並び（到着の無い帰宅・帰宅が到着より前）なので、いまの到着と帰宅を両方出す
    const restOnly = Object.prototype.hasOwnProperty.call(op.payload, 'absent') || Object.prototype.hasOwnProperty.call(op.payload, 'absent_reason')
    out.push({
      label: '状態',
      value:
        row?.absent === true
          ? '休みになっています'
          : restOnly
            ? '休みではなくなっています'
            : `到着 ${hm(row?.arrived_at) ?? 'なし'}・帰宅 ${hm(row?.left_at) ?? 'なし'}`,
    })
  }
  const fields = FIELDS[op.table] ?? {}
  let hidden = 0
  // 並べる欄は「この端末が送ろうとした欄」にそろえる（いまの記録も同じ欄だけ出す＝くらべやすくする）
  for (const k of Object.keys(op.payload)) {
    if (HIDDEN.has(k)) continue
    if (op.table === 'incidents' && k === 'detail') {
      // 事故の詳細: この端末が送ろうとした文の欄を、同じ欄の値で出す（いまの記録も同じ欄）。それ以外の欄は数だけ
      const mineD = op.payload.detail !== null && typeof op.payload.detail === 'object' ? (op.payload.detail as Record<string, unknown>) : {}
      const srcD = src.detail !== null && typeof src.detail === 'object' ? (src.detail as Record<string, unknown>) : {}
      const shown = new Set<string>()
      for (const [dk, label] of INCIDENT_DETAIL_TEXT) {
        if (!Object.prototype.hasOwnProperty.call(mineD, dk)) continue
        shown.add(dk)
        out.push({ label, value: text(srcD[dk]) ?? '未入力' })
      }
      hidden += Object.keys(mineD).filter((dk) => !shown.has(dk) && dk !== 'subject_name').length
      continue
    }
    const sf = STAFF_FIELDS[op.table]?.[k]
    if (sf !== undefined) {
      const v = src[k] ?? null
      out.push({ label: sf, value: typeof v === 'number' ? (staffName?.(v) ?? `職員ID ${v}`) : 'なし' })
      continue
    }
    const ff = fields[k]
    if (ff === undefined) {
      hidden += 1
      continue
    }
    const v = ff.fmt(src[k] ?? null)
    out.push({ label: ff.label, value: v ?? '未入力' })
  }
  if (op.table === 'residents' && row === undefined && Object.prototype.hasOwnProperty.call(op.payload, 'base')) {
    out.push({ label: '変更前（この端末が見ていた値）', value: text(op.payload.base) ?? '（なし）' })
  }
  if (hidden > 0) out.push({ label: 'ほか', value: `${hidden}項目` })
  return out
}

/**
 * いまの行と並べてから送り直す（くらべて選ぶ）種類か。update（取り消しを含む）・表示名・自然キーで止まった追加
 * （入浴・与薬・服薬の時間帯）の conflict は、見せた版を resendQueuedOp に渡さないと送られない
 */
export function stoppedOpNeedsCompare(op: Pick<StoppedOpLike, 'table' | 'kind' | 'state'>): boolean {
  if (op.state !== 'conflict') return false
  if (op.kind === 'update' || op.kind === 'alias') return true
  return (
    op.kind === 'insert' &&
    (op.table === 'bath_records' ||
      op.table === 'med_admin' ||
      op.table === 'med_slots' ||
      op.table === 'daycare_attendance' ||
      op.table === 'daycare_activity_log' ||
      op.table === 'daycare_training_sessions' ||
      op.table === 'daycare_staffing' ||
      op.table === 'daycare_home_visits')
  )
}
