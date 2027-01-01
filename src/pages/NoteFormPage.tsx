// 申し送りフォーム（docs/design/ui-design.md §6「入力UX・申し送りフォーム」／§6.5「下書きの保持規則」）。
// 勤務帯（現在時刻から自動初期値）・対象（利用者 or スタッフ全体）・職種タグ・重要度・継続フラグ（期限日付き）・
// 本文・記入者（操作者を初期値）を1画面で受け、登録後は8秒のUndo（deleteNote＝登録した本文のままの時だけ取り消す）で取り消せるようにする。
//
// この画面の規律:
//   - supabase へは触れず db.ts の関数だけを呼ぶ（contracts.md §共通規律）
//   - 入力封鎖中（native_input_enabled=false）は導線を隠さずディセーブル＋理由文。
//     送信直前にもフラグを取り直す（ui-design.md §0.5 の二重ガード。最終強制は RLS/DB 側）
//   - 下書き cl_draftNote は「データ保護レイヤー」。タブごとに1件・送信成功／明示破棄で即削除（ui-design.md §6.5）。
//     2026-09-29（本人承認 M3・L1）: 期限は設けない＝24時間の期限で黙って消すのはやめた（古い書きかけは「〇日前の
//     書きかけ」と出して戻す。詳細は concurrent-entry.md §9・noteDrafts.ts。2026-10-10 F42 で設計文書もこれにそろえた）
//     送信できずキューへ退避した場合は「端末に残せたことを観測できた時」だけ消す（保全ゲートの後ろ）
//   - 個人情報を console・UI状態キー（cl_view 等）に出さない。コード・placeholder に実名を書かない
//   - 破壊的操作（下書きの破棄・登録の取り消し）は確認ダイアログ or Undo を挟む

import { applyRich, richKeyKind, RichText, RichTools } from '../components/RichText'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ConfirmDialog,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  ResidentPickerModal,
  SectionCard,
  SegmentPicker,
  StaffPickerModal,
  useToast,
} from '../components/ui'
import { touchActivity } from '../lib/actor'
import {
  DbError,
  fetchAllStaff,
  fetchAttendanceForDay,
  fetchResidents,
  fetchStaff,
  FORBIDDEN_REASON,
  getNativeInputGate,
  subscribeMastersChanged,
  fetchNotesForTargetDay,
  joinNotePresence,
  insertNote,
  isQueuePersisted,
  deleteNote,
  isNoteRpcMissing,
  noteDeleted,
  fetchVoiceInputSettings,
} from '../lib/db'
import { reporterLabel } from '../lib/reporterName'
import { addDays, fmtDayLabel, fmtTimeHM, todayIso } from '../lib/format'
import { useRetryWhenOnline } from '../lib/autoDay'
import { fmtRecordTime, noteIsNextMorning, noteTimeFor } from '../lib/nextMorning'
import { appendPhrase, NOTE_PHRASE_CATEGORIES, PHRASE_BLANK } from '../lib/notePhrases'
import { insertDictation } from '../lib/voiceText'
import { VOICE_LIVE_MSG, VoiceInputButton, voiceActiveNow } from '../components/VoiceInputButton'
import { VOICE_PENDING_MS } from '../components/VoiceInsertButton'
import {
  adoptDraftRows,
  DRAFT_TAB_ID,
  draftAgeLabel,
  goneMarksFor,
  legacyDraftId,
  markDraftsGone,
  newDraftId,
  parseDraftFile,
  unionDraftRows,
  writeTabRows,
} from '../lib/noteDrafts'
import type { DraftFile, DraftOrigin, DraftRow } from '../lib/noteDrafts'
import { IMPORTANCE_LABEL, LS, noteDisplayName, ROLE_TAGS, SHIFT_LABEL } from '../lib/types'
import { reporterPrimary } from '../lib/reporterPick'
import type { PresenceHere } from '../lib/db'
import { presenceOnDay, presenceWhoNames } from '../lib/presence'
import type { Attendance, Importance, Note, Resident, Shift, Staff } from '../lib/types'

// ── 定数 ──────────────────────────────────────────────

/** 入力封鎖中（切替日D前）の理由文。ui-design.md §0.5 の定型文をそのまま使う */
const BLOCKED_REASON = '現在はスプレッドシートで記録する期間です（アプリ入力の開始日は施設で決定します）'

/** 送信待ちにしたのに端末へ残せなかった時の案内（下書き・入力欄はどちらも消さない） */
const NOT_PERSISTED_REASON =
  '送信できませんでした。この端末にも保存できていません（保存領域の空きが不足している可能性があります）。入力はこの画面に残していますので、電波が戻るまでこの画面を閉じないでください。長引く場合は本文を控えてから管理者に連絡してください。'

/** 取り消しを送信待ちに退避した時の案内（入力内容はフォームへ戻したうえで出す） */
/** 取り消しを送信待ちにしたが、サーバー側の更新（0017）待ちで送れない時の案内 */
const MSG_UNDO_WAITING_SERVER =
  'サーバー側の更新待ちのため、取り消しをこの端末に保存しました（送信待ち）。更新されると自動で取り消します（それまではタイムラインに残ります）。入力内容はフォームに戻しました。'

const MSG_UNDO_QUEUED =
  '通信できないため、取り消しを送信待ちにしました。電波が戻ると自動で取り消します（それまではタイムラインに残ります）。入力内容はフォームに戻しました。'

/** 継続フラグを入れたときの既定の期限日（記録日から何日後か）。変更・空欄化できる */
const ONGOING_DEFAULT_DAYS = 7

const SHIFTS: Shift[] = ['day', 'daycare', 'night']
const IMPORTANCES: Importance[] = ['normal', 'important', 'critical']
const SHIFT_OPTIONS = SHIFTS.map((v) => ({ value: v, label: SHIFT_LABEL[v] }))
const IMPORTANCE_OPTIONS = IMPORTANCES.map((v) => ({ value: v, label: IMPORTANCE_LABEL[v] }))

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 定型句で最後に選んだ場面（UI状態・値は場面 id だけ）。凍結の types.ts の LS には足さず、ここに置く。
 * 本文・対象などの業務データは入れない（それは下書き cl_draftNote の役目）
 */
const PHRASE_CAT_KEY = 'cl_notePhraseCat'

/** 定型句の「1つ戻す」で覚えておく本文の数（古いものから捨てる） */
const PHRASE_UNDO_MAX = 20

// ── 入力状態 ──────────────────────────────────────────

interface FormState {
  noteOn: string
  shift: Shift
  /** 対象を選んだか。residentId=null は「スタッフへ（全体）」＝有効な選択のため、未選択と区別する */
  targetPicked: boolean
  residentId: number | null
  roleTags: string[]
  importance: Importance
  ongoing: boolean
  /** 継続の期限日（YYYY-MM-DD）。'' は期限を決めない＝終了操作まで継続 */
  endedOn: string
  body: string
  reporterId: number | null
  /**
   * 一覧に無い記入者の名前（2026-11-07 本人指示・0058）。職員（reporterId）を選んだ時は空。
   * 氏名なので端末の控えには残さない（saveDraft が外す・再読み込みすると消える）
   */
  reporterName?: string | null
}

type ErrorKey = 'noteOn' | 'residentId' | 'body' | 'endedOn' | 'reporterId'
type Errors = Partial<Record<ErrorKey, string>>

// ── 小さなヘルパ（純関数・この画面専用）────────────────────

/**
 * 勤務帯の自動初期値。
 * ※仮定: 9:00〜16:59 を日勤、それ以外を夜勤とする。「デイ」は時間帯ではなく事業所区分のため自動選択しない
 *   （現行スプシに時刻→勤務帯の定義が無いための仮置き。運用値は本人確認事項）。
 */
function autoShift(d: Date): Shift {
  const h = d.getHours()
  return h >= 9 && h < 17 ? 'day' : 'night'
}

/** 日報の「↓16時以降の記録」の区切り（16:00 以降・F35） */
const AFTER16_FROM = '16:00'

/**
 * 日報のどの欄に載るか（16時以降か）。日勤の申し送りで、時刻が 16:00 以降なら「日勤申し送り（16時以降）」の欄
 * （F35・2026-10-10 本人回答「日報の『↓16時以降』の定義にそろえる」）。以前はフォームから登録すると常に 16時以降でない
 * 扱いで、16時台の日勤の申し送りが日報の区切りより上に並び、同じ時間帯の記録が2か所に分かれていた。
 * 時刻が空（過去日）の時は決めない（false＝従来どおり）
 */
function noteAfter16(shift: Shift, occurredAt: string | null): boolean {
  return shift === 'day' && occurredAt !== null && occurredAt >= AFTER16_FROM
}

/**
 * 継続の期限日（YYYY-MM-DD）→ notes.ended_at（timestamptz）。
 * その日いっぱい有効にしたいので端末ローカル（＝JST運用）の 23:59:59 に置く。
 * 壊れた値は null（＝期限なし）にフォールバックし、画面は壊さない。
 */
function endOfDayStamp(iso: string): string | null {
  if (!ISO_DATE_RE.test(iso)) return null
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y, m - 1, d, 23, 59, 59)
  if (Number.isNaN(dt.getTime())) return null
  return dt.toISOString()
}

function isShift(v: unknown): v is Shift {
  return typeof v === 'string' && (SHIFTS as string[]).includes(v)
}

function isImportance(v: unknown): v is Importance {
  return typeof v === 'string' && (IMPORTANCES as string[]).includes(v)
}

/** 正の安全整数だけを受け入れる（不正値は null。壊れた値で起動不能にしない） */
function posInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null
}

function isoDateOr(v: unknown, fallback: string): string {
  return typeof v === 'string' && ISO_DATE_RE.test(v) ? v : fallback
}

function defaultForm(reporterId: number | null, now: Date): FormState {
  return {
    noteOn: todayIso(),
    shift: autoShift(now),
    targetPicked: false,
    residentId: null,
    roleTags: [],
    importance: 'normal',
    ongoing: false,
    endedOn: '',
    body: '',
    reporterId,
  }
}

/** db.ts が投げるエラーは画面にそのまま出せる日本語。それ以外は定型文に落とす（技術的な文言を出さない） */
function errText(err: unknown): string {
  if (err instanceof DbError) return err.message
  return '登録できませんでした（原因不明のエラー）。画面を再読み込みして、もう一度お試しください。入力内容は消えていません。'
}

// ── 下書き（cl_draftNote・データ保護レイヤー）──────────────
// 本文・対象は業務データのため UI状態キー（cl_view 等）とは別レイヤーで扱う（ui-design.md §6.5）。
// 保存・読取・削除はすべて try/catch で囲み、localStorage が使えない環境でも入力を続けられるようにする。

// 2026-09-29（申し送りを消さない作り替え M3・L1）: 同じ端末の別のタブで食い合わないよう、タブごとに分けて持つ
// （src/lib/noteDrafts.ts）。読み込みは全タブの和集合（いちばん新しい書きかけを戻す）、消すのは自分のタブの分だけ。
// 24時間で黙って消すのはやめ、古い書きかけは「〇日前の書きかけ」と出して戻す（破棄した時だけ消える）。
// 旧版が読む中身（v:1・トップレベルのフォームの値）も書き続ける（旧版へ戻しても「期限切れ」で消されにくいよう savedAt は今）

/** 控えの形式の版（旧版と同じ 1 のまま。タブごとの分は tabs・gone に足した） */
const DRAFT_VERSION = 1

/** このタブの書きかけの行の印（復元した書きかけにも新しい印を振る） */
let draftDid = newDraftId()
/** 復元した（引き継いだ）書きかけの元の行（noteDrafts.ts の DraftRow.from） */
let draftFrom: DraftOrigin[] | undefined

/** 最後に書いた中身（中身が同じ間は時刻を進めない＝「〇日前の書きかけ」を保つ） */
let lastDraft: { json: string; at: number } | null = null


/** 控えの1行の中身（フォームの値）を検める。本文の無い書きかけは戻さない */
function readForm(_kind: string, x: unknown): FormState | null {
  if (x === null || typeof x !== 'object') return null
  const rec = x as Record<string, unknown>
  const body = typeof rec.body === 'string' ? rec.body : ''
  if (body.trim() === '') return null
  const noteOn = isoDateOr(rec.noteOn, todayIso())
  const tags = Array.isArray(rec.roleTags)
    ? rec.roleTags.filter(
        (t): t is string => typeof t === 'string' && (ROLE_TAGS as readonly string[]).includes(t),
      )
    : []
  return {
    noteOn,
    shift: isShift(rec.shift) ? rec.shift : autoShift(new Date()),
    targetPicked: rec.targetPicked === true,
    residentId: posInt(rec.residentId),
    roleTags: Array.from(new Set(tags)),
    importance: isImportance(rec.importance) ? rec.importance : 'normal',
    ongoing: rec.ongoing === true,
    endedOn: isoDateOr(rec.endedOn, ''),
    body,
    reporterId: posInt(rec.reporterId),
  }
}

/** 旧版の控え（tabs の無い v:1。トップレベルにフォームの値）を1行へ読み替える */
function legacyForm(o: Record<string, unknown>): DraftRow<FormState>[] {
  const f = readForm('form', o)
  if (f === null) return []
  const at = typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : 0
  return [{ did: legacyDraftId('form', 0, f), at, kind: 'form', data: f }]
}

/**
 * 別の版の控え（v が 1 以外の数）を最後の読み込みで見たか（F30）。見た時は控えへ書かない
 * （上書きすると、同じ端末の新しい版のタブ・旧ビルドへ戻した後の書きかけが消える。入力は画面に残る）
 */
let draftForeign = false

/** 控えを読む（無い・読めない＝null。壊れた原文は従来どおり消す。別の版の控えは消さずに null＝書き込みも止める・F30） */
function readDraftFile(): DraftFile<FormState> | null {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(LS.draftNote)
  } catch {
    return null
  }
  draftForeign = false
  if (raw === null || raw === '') return null
  try {
    const o: unknown = JSON.parse(raw)
    if (o === null || typeof o !== 'object' || Array.isArray(o)) {
      window.localStorage.removeItem(LS.draftNote)
      return null
    }
    const v = (o as Record<string, unknown>).v
    if (typeof v === 'number' && v !== DRAFT_VERSION) {
      // 別の版の書きかけ。読めないので戻さないが、消しも上書きもしない（その版のタブが戻せるように）
      draftForeign = true
      return null
    }
    return parseDraftFile(o as Record<string, unknown>, readForm, legacyForm)
  } catch {
    try {
      window.localStorage.removeItem(LS.draftNote)
    } catch {
      // 消せなくても次回の読取で弾かれる
    }
    return null
  }
}

/**
 * 控えを書く（自分のタブの分を rows にする。前に書いた行が無くなったら印を付けて他のタブから復活させない）。
 * gone＝ほかに印を付ける行（送信できた・破棄した書きかけ）
 */
function writeDraftFile(rows: DraftRow<FormState>[], gone: readonly DraftOrigin[] = []): void {
  const now = Date.now()
  const file = readDraftFile()
  // 別の版の控えがある間は書かない（消さない・上書きしない。入力は画面に残る・F30）
  if (draftForeign) return
  const keep = new Set(rows.map((r) => r.did))
  const removed = (file?.tabs[DRAFT_TAB_ID]?.rows ?? []).filter((r) => !keep.has(r.did))
  const drop = [...goneMarksFor(removed, now), ...gone]
  const next = writeTabRows(markDraftsGone(file, drop, now), DRAFT_TAB_ID, rows, now)
  const union = unionDraftRows(next)
  try {
    if (union.length === 0 && Object.keys(next.gone).length === 0) {
      window.localStorage.removeItem(LS.draftNote)
      return
    }
    const newest = union.length > 0 ? union[union.length - 1].data : null
    window.localStorage.setItem(
      LS.draftNote,
      JSON.stringify({ v: DRAFT_VERSION, savedAt: now, ...(newest ?? {}), tabs: next.tabs, gone: next.gone }),
    )
  } catch {
    // 保存できなくても入力は続けられる（下書きが無いだけ）
  }
}

/**
 * このタブの書きかけを消す（送信できた・破棄した・本文を空にした）。他のタブの書きかけは残す。
 * 控えに無い（まだ書いていない）時は何もしない
 */
function clearDraft(): void {
  const file = readDraftFile()
  if (file === null) return
  const mine = file.tabs[DRAFT_TAB_ID]?.rows.length ?? 0
  if (mine === 0 && draftFrom === undefined) return
  // 自分の行と、引き継いだ元の行の「引き継いだ時の版」に印を付ける（元のタブがその後に直した入力は外さない）
  writeDraftFile([], goneMarksFor([{ did: draftDid, at: Date.now(), kind: 'form', data: null, from: draftFrom }], Date.now()))
  draftDid = newDraftId() // 次の書きかけは別の行
  draftFrom = undefined
  lastDraft = null
}

function saveDraft(f0: FormState): void {
  // 一覧に無い記入者の名前は氏名なので控えに残さない（2026-11-07）
  const { reporterName: _omit, ...f } = f0
  void _omit
  const json = JSON.stringify(f)
  const at = lastDraft !== null && lastDraft.json === json ? lastDraft.at : Date.now()
  lastDraft = { json, at }
  writeDraftFile([{ did: draftDid, at, kind: 'form', data: f, ...(draftFrom !== undefined ? { from: draftFrom } : {}) }])
}

/**
 * 端末に残った書きかけのうち、いちばん新しいものを戻す（全タブの和集合）。期限では消さない（L1）。
 * 戻した書きかけは、このタブの書きかけとして引き継ぐ（新しい行の印・元をたどれる）。at＝最後に直した時刻（「〇日前の書きかけ」用）
 */
function loadDraft(): { form: FormState; at: number } | null {
  const file = readDraftFile()
  if (file === null) return null
  const rows = unionDraftRows(file)
  const newest = rows.length > 0 ? rows[rows.length - 1] : null
  if (newest === null) return null
  // このタブの行として引き継ぐ（新しい印。元の行の印は共有しない＝元のタブが後から直した入力を消さない）
  const [row] = adoptDraftRows([newest])
  draftDid = row.did
  draftFrom = row.from
  lastDraft = { json: JSON.stringify(row.data), at: row.at }
  return { form: row.data, at: row.at }
}

// ── 定型句の場面（cl_notePhraseCat・UI状態）──────────────────
// 既知の場面 id とだけ照合する。不正・未知・読めない時は先頭の場面（壊れた値で画面を止めない）

function loadPhraseCat(): string {
  const first = NOTE_PHRASE_CATEGORIES[0]?.id ?? ''
  try {
    const raw = window.localStorage.getItem(PHRASE_CAT_KEY)
    return NOTE_PHRASE_CATEGORIES.some((c) => c.id === raw) ? (raw as string) : first
  } catch {
    return first
  }
}

function savePhraseCat(id: string): void {
  try {
    window.localStorage.setItem(PHRASE_CAT_KEY, id)
  } catch {
    // 保存できなくても定型句は使える（次に開いた時が先頭の場面になるだけ）
  }
}

// ── 本体 ──────────────────────────────────────────────

type Phase = 'loading' | 'error' | 'ready'

export function NoteFormPage() {
  const uid = useId()
  const { toast, show } = useToast()

  const [phase, setPhase] = useState<Phase>('loading')
  const [residents, setResidents] = useState<Resident[]>([])
  const [staff, setStaff] = useState<Staff[]>([])
  /** 入力解禁フラグ。観測できるまでは false（安全側＝封鎖）に倒す */
  const [enabled, setEnabled] = useState(false)
  /** フラグを観測できなかった（通信エラー等）。理由文ではなく再確認を促す */
  const [gateUnknown, setGateUnknown] = useState(false)
  /** このアカウントは記録アプリを使えない（許可リストに無い・無効。F61）。封鎖・通信エラーとは別の理由文を出す */
  const [forbidden, setForbidden] = useState(false)
  /**
   * 名前を引く表に使う、在籍を問わない全員（F48。null＝まだ読めていない＝在籍者だけで引く）。
   * 「この方の記録」の退職した記入者の名前が空になっていた。記入者を選ぶ候補は在籍者（staff）のまま
   */
  const [allStaff, setAllStaff] = useState<Staff[] | null>(null)
  const [reload, setReload] = useState(0)
  /**
   * この画面を開いてから、本文を打った・対象を選んだか（F21・2026-10-10 本人回答「操作している時だけ」）。
   * 戻した書きかけだけでは「書いています」を配らない（前の職員の書きかけを、開いただけで他の端末へ出さない）
   */
  const [touched, setTouched] = useState(false)
  /** 日付が変わった時に、入力中だったので記録日を今日へ切り替えなかった（F18。帯で知らせる） */
  const [dayRolled, setDayRolled] = useState(false)

  const [form, setForm] = useState<FormState>(() => defaultForm(null, new Date()))
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  /**
   * 選んだ対象の「その日の記録」。null＝まだ引いていない／引けなかった。
   * 二重に書くのを防ぐための参考表示なので、引けなくてもフォームは使える（安全側）。
   */
  const [sameDayNotes, setSameDayNotes] = useState<Note[] | null>(null)
  const [sameDayLoading, setSameDayLoading] = useState(false)
  /** いま同じ日の申し送りを開いている他の職員（Presence。DBには書かない） */
  const [othersHere, setOthersHere] = useState<PresenceHere[]>([])
  const [saving, setSaving] = useState(false)

  const [residentPicker, setResidentPicker] = useState(false)
  const [staffPicker, setStaffPicker] = useState(false)
  /**
   * 記入者を選ぶ窓に先に出す、記録日の出勤者（日報の出勤者の欄・2026-11-07 代表者の決定）。窓を開いた時に記録日の分を読む。
   * 読めない・まだ読んでいない時は空（窓は今までどおり全職員）。ほかの日の分は使わない（day で確かめる）
   */
  const [pickAttendance, setPickAttendance] = useState<{ day: string; rows: Attendance[] } | null>(null)
  useEffect(() => {
    if (!staffPicker || !ISO_DATE_RE.test(form.noteOn) || form.shift === 'night') return
    let alive = true
    const day = form.noteOn
    fetchAttendanceForDay(day)
      .then((rows) => {
        if (alive) setPickAttendance({ day, rows })
      })
      .catch(() => {
        // 読めない時は全職員から選ぶ窓のまま（書くのを止めない）
      })
    return () => {
      alive = false
    }
  }, [staffPicker, form.noteOn, form.shift])
  const [restorePrompt, setRestorePrompt] = useState(false)
  /** 戻した書きかけが1日以上前なら「〇日前の書きかけ」（L1。黙って消さずに出す） */
  const [restoreAge, setRestoreAge] = useState<string | null>(null)

  /** 定型句: 選んでいる場面の id（最後に選んだ場面を復元） */
  const [phraseCat, setPhraseCat] = useState<string>(loadPhraseCat)
  /**
   * 定型句を入れる前の本文（「1つ戻す」用・この画面の中だけ・最大 PHRASE_UNDO_MAX 件）。
   * 本文欄に手で入力した時点で空にする＝差し込んだ直後（手入力する前）だけ戻せる
   */
  const [phraseUndo, setPhraseUndo] = useState<string[]>([])
  /** 本文を書き換えた後に本文欄へ置く選択範囲（描画の後で setSelectionRange する） */
  const [bodySel, setBodySel] = useState<{ start: number; end: number } | null>(null)

  // 初期化（既定値・下書き復元）は最初の読込成功時に1回だけ行い、再試行で入力を巻き戻さない
  const initedRef = useRef(false)
  const targetBtnRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const endedRef = useRef<HTMLInputElement>(null)
  const reporterBtnRef = useRef<HTMLButtonElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)

  const ids = useMemo(
    () => ({
      date: `${uid}-date`,
      shift: `${uid}-shift`,
      target: `${uid}-target`,
      tags: `${uid}-tags`,
      importance: `${uid}-importance`,
      body: `${uid}-body`,
      bodyHint: `${uid}-body-hint`,
      phraseHint: `${uid}-phrase-hint`,
      ongoing: `${uid}-ongoing`,
      ended: `${uid}-ended`,
      endedHint: `${uid}-ended-hint`,
      reporter: `${uid}-reporter`,
      blocked: `${uid}-blocked`,
      err: (k: ErrorKey) => `${uid}-err-${k}`,
    }),
    [uid],
  )

  // ── 読み込み（利用者・職員・入力解禁フラグ）────────────
  // 入力解禁フラグは §0.5 のとおり画面を開くたびに取り直す（前提情報は毎回実測する）
  useEffect(() => {
    let alive = true
    setPhase('loading')
    void (async () => {
      try {
        const [rs, st] = await Promise.all([fetchResidents(), fetchStaff()])
        if (!alive) return
        const safeR = Array.isArray(rs) ? rs.filter((r) => r != null && typeof r.id === 'number') : []
        const safeS = Array.isArray(st) ? st.filter((s) => s != null && typeof s.id === 'number') : []
        setResidents(safeR)
        setStaff(safeS)

        let gate = false
        let unknown = false
        let denied = false
        try {
          // 「false を観測した（＝スプシ期間）」と「観測できなかった（＝通信エラー）」を区別する。
          // 後者は封鎖の理由文ではなく、再確認できる案内を出す（observed で分ける）
          const g = await getNativeInputGate()
          gate = g.value === true
          unknown = !g.observed
          denied = g.forbidden === true
        } catch {
          unknown = true // 取得できない間は封鎖のまま（安全側）
        }
        if (!alive) return
        setEnabled(gate)
        setGateUnknown(unknown)
        setForbidden(denied)

        if (!initedRef.current) {
          initedRef.current = true
          // 記入者は空欄で始める（本人が選ぶまで操作者を入れない・2026-09-29 本人裁定）
          const base = defaultForm(null, new Date())
          const saved = loadDraft()
          const draft = saved?.form ?? null
          if (saved) setRestoreAge(draftAgeLabel(saved.at, Date.now()))
          if (draft) {
            // 下書きの参照先が今のマスタに無い場合は選び直させる（誤帰属の記録を作らない）
            const residentOk =
              draft.residentId === null || safeR.some((r) => r.id === draft.residentId)
            const reporterOk =
              draft.reporterId !== null && safeS.some((s) => s.id === draft.reporterId && s.active)
            setForm({
              ...draft,
              targetPicked: draft.targetPicked && residentOk,
              residentId: residentOk ? draft.residentId : null,
              // 名簿に無い（退職・削除された）職員は、操作者に置き換えず空にする（本人が選び直す・2026-09-29 本人裁定）
              reporterId: reporterOk ? draft.reporterId : null,
            })
            setRestorePrompt(true)
          } else {
            setForm(base)
          }
          setPhraseUndo([]) // 本文を onChange を通らずに置いた＝定型句の「1つ戻す」は使えなくする
        }
        setPhase('ready')
      } catch {
        if (alive) setPhase('error')
      }
    })()
    return () => {
      alive = false
    }
  }, [reload])

  useRetryWhenOnline(phase === 'error', () => setReload((n) => n + 1))

  // ── 下書きの保存（本文が空になったら削除）────────────────
  useEffect(() => {
    if (phase !== 'ready' || !initedRef.current) return
    if (form.body.trim() === '') clearDraft()
    else saveDraft(form)
  }, [form, phase])

  const residentById = useMemo(() => {
    const m = new Map<number, Resident>()
    for (const r of residents) m.set(r.id, r)
    return m
  }, [residents])

  // 名前を引く表は在籍を問わない一覧から作る（F48。退職した職員が書いた「この方の記録」の記入者名を空にしない）。
  // 読めない間は在籍者だけ（従来どおり）。在籍者は新しく読んだ方を優先する
  const staffById = useMemo(() => {
    const m = new Map<number, Staff>()
    for (const s of allStaff ?? []) m.set(s.id, s)
    for (const s of staff) m.set(s.id, s)
    return m
  }, [allStaff, staff])

  // 名前の表を読む（開いた時と、名簿が変わった合図＝マスタ同期の後に。読めなくても画面は止めない・F48/F47）。
  // 名簿が変わった合図では、記入者を選ぶ候補（在籍者）も取り直す（失敗したら今の候補のまま＝入力中の画面を消さない）
  useEffect(() => {
    let alive = true
    const loadAll = () => {
      void fetchAllStaff()
        .then((list) => {
          if (alive && Array.isArray(list)) setAllStaff(list.filter((s) => s != null && typeof s.id === 'number'))
        })
        .catch(() => undefined)
    }
    loadAll()
    const off = subscribeMastersChanged(() => {
      loadAll()
      void fetchStaff()
        .then((st) => {
          if (alive && Array.isArray(st)) setStaff(st.filter((s) => s != null && typeof s.id === 'number'))
        })
        .catch(() => undefined)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  /**
   * 日付が変わった（F18・2026-10-10）。入力中（対象・本文）でなければ記録日を今日へ切り替える（勤務帯は今の時刻の既定に）。
   * 入力中なら切り替えずに帯で知らせる（打っている内容の日付を勝手に変えない）。1分ごとと画面に戻った時に見直す。
   * 前の夜に開いたままのフォームで、翌朝の記録が前日の記録日のまま（時刻も空で）登録されていたため（F34 の1台の場合も同じ）
   */
  const formRef = useRef(form)
  formRef.current = form
  const lastTodayRef = useRef(todayIso())
  useEffect(() => {
    if (phase !== 'ready') return
    const check = () => {
      const today = todayIso()
      if (today === lastTodayRef.current) return
      const was = lastTodayRef.current
      lastTodayRef.current = today
      const f = formRef.current
      // 前の今日を記録日にしていた時だけ（自分で過去日を選んでいた時は触らない）
      if (f.noteOn !== was) return
      if (!f.targetPicked && f.body.trim() === '') {
        setForm((cur) => (cur.noteOn === was ? { ...cur, noteOn: today, shift: autoShift(new Date()) } : cur))
        setDayRolled(false)
        return
      }
      setDayRolled(true)
    }
    check()
    const timer = window.setInterval(check, 60_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [phase])

  /** 入力の更新。同時に該当フィールドのエラー表示と送信エラーを消す（インライン検証） */
  const update = useCallback((patch: Partial<FormState>, clear?: ErrorKey) => {
    setForm((f) => ({ ...f, ...patch }))
    setFormError(null)
    if (!clear) return
    setErrors((e) => {
      if (e[clear] === undefined) return e
      const next = { ...e }
      delete next[clear]
      return next
    })
  }, [])

  const toggleTag = useCallback((tag: string) => {
    setFormError(null)
    setForm((f) => ({
      ...f,
      roleTags: f.roleTags.includes(tag)
        ? f.roleTags.filter((t) => t !== tag)
        : [...f.roleTags, tag],
    }))
  }, [])

  const toggleOngoing = useCallback(() => {
    setFormError(null)
    setForm((f) =>
      f.ongoing
        ? { ...f, ongoing: false }
        : {
            ...f,
            ongoing: true,
            // 期限は未入力のままにせず既定を置く（空欄にすれば「期限なし」にできる）
            endedOn: f.endedOn === '' ? addDays(f.noteOn, ONGOING_DEFAULT_DAYS) : f.endedOn,
          },
    )
  }, [])

  // ── 定型句（本文の末尾に差し込む・2026-09-26 追加）────────────
  // 変えるのは本文だけ。重要度・職種タグ・継続・対象・記録日には触れない

  const pickPhraseCat = useCallback((id: string) => {
    setPhraseCat(id)
    savePhraseCat(id)
  }, [])

  /**
   * 文ボタン: 本文の末尾に差し込む。本文欄へフォーカスを移すのは「＿」のある文だけ（そこへ打ち込むため）。
   * 「＿」の無い文ではフォーカスを移さない（スマホでキーボードが開いて文ボタンを隠し、続けて押せなくなるため）
   */
  const insertPhrase = useCallback(
    (phrase: string) => {
      const toBlank = phrase.includes(PHRASE_BLANK)
      // 本文欄へのフォーカスは押した操作の中で行う（描画の後だと端末によってはキーボードが開かない）
      if (toBlank) bodyRef.current?.focus()
      const next = appendPhrase(form.body, phrase)
      const prev = form.body
      setPhraseUndo((s) => [...s, prev].slice(-PHRASE_UNDO_MAX))
      update({ body: next.body }, 'body')
      setTouched(true) // 本文に手を入れた（「書いています」を配る・F21）
      if (toBlank) setBodySel({ start: next.selStart, end: next.selEnd })
    },
    [form.body, update],
  )

  /**
   * 直前の定型句を入れる前の本文に戻す。
   * 最後の1つを戻してボタンが消える時だけ本文欄へフォーカスを移し、最後にカーソルを置く
   * （押したボタンが消えてフォーカスの行き場が無くなるのを防ぐ。ボタンが残る時は移さない）
   */
  const undoPhrase = useCallback(() => {
    if (phraseUndo.length === 0) return
    const prev = phraseUndo[phraseUndo.length - 1]
    const vanishes = phraseUndo.length === 1
    if (vanishes) bodyRef.current?.focus()
    setPhraseUndo(phraseUndo.slice(0, -1))
    update({ body: prev }, 'body')
    if (vanishes) setBodySel({ start: prev.length, end: prev.length })
  }, [phraseUndo, update])

  /**
   * 音声入力の確定した文を、本文のカーソルの位置へ入れる（2026-11-28）。
   * 確定は描画を待たずに続けて届くことがあるので、最後に入れた本文とカーソルを voiceLast に同期で持ち、
   * 描画がまだ追いついていない間はそこへ続けて入れる（古い本文から作り直して前の文を消さない）。
   * 描画が追いついた後は本文欄のカーソル（本文欄から離れても残っている selectionStart）を使う。
   * 手入力と同じく定型句の「1つ戻す」は使えなくする（戻すと話した分まで消えるため）
   */
  const voiceLast = useRef<{ base: string; body: string; caret: number; at: number } | null>(null)
  const formBodyNow = useRef(form.body)
  formBodyNow.current = form.body
  const insertVoice = useCallback(
    (text: string) => {
      const el = bodyRef.current
      const pending = voiceLast.current
      let cur: string
      let s: number
      let e: number
      // 控えを使うのは入れてから短い間だけ（他の端末の直しで本文が戻った時に、消された文を戻さない）
      if (pending !== null && formBodyNow.current === pending.base && pending.base !== pending.body && Date.now() - pending.at < VOICE_PENDING_MS) {
        // まだ描画されていない前の文がある（描画が追いつくと formBodyNow が入れた後の本文になる。その後に手で打っても base とは違う）
        cur = pending.body
        s = pending.caret
        e = pending.caret
      } else {
        cur = formBodyNow.current
        const live = el !== null && el.value === cur
        s = live ? el.selectionStart : cur.length
        e = live ? el.selectionEnd : cur.length
      }
      const next = insertDictation(cur, s, e, text)
      voiceLast.current = { base: formBodyNow.current, body: next.body, caret: next.caret, at: Date.now() }
      setPhraseUndo((p) => (p.length === 0 ? p : []))
      update({ body: next.body }, 'body')
      setTouched(true)
      // カーソルだけを入れた文の後ろへ動かす（本文欄へフォーカスは移さない＝iPad でキーボードを開かない）
      requestAnimationFrame(() => {
        const t = bodyRef.current
        if (t && t.value === next.body) {
          try {
            t.setSelectionRange(next.caret, next.caret)
          } catch {
            // 位置を置けなくても文は入っている
          }
        }
      })
    },
    [update],
  )

  // 本文を書き換えた描画の後に、選択範囲（最初の「＿」か末尾）を置く。
  // bodySel はフォーカスを移す時（「＿」のある文・最後の1つを戻した時）だけ設定される
  useEffect(() => {
    if (bodySel === null) return
    const el = bodyRef.current
    if (!el) return
    el.focus()
    try {
      el.setSelectionRange(bodySel.start, bodySel.end)
    } catch {
      // 選択範囲を置けなくても本文は入っている（カーソル位置が変わらないだけ）
    }
  }, [bodySel])

  /** 書きかけを破棄する（確認1回のあとに実行・§6.5） */
  const discardDraft = useCallback(() => {
    setRestorePrompt(false)
    clearDraft()
    setErrors({})
    setFormError(null)
    setForm(defaultForm(null, new Date())) // 記入者は空欄に戻す（2026-09-29 本人裁定）
    setPhraseUndo([]) // 破棄した本文へ「1つ戻す」で戻れないようにする
    setTouched(false)
    show('書きかけを破棄しました')
  }, [show])

  /** 入力解禁フラグだけを取り直す（フラグを観測できなかった時の再確認） */
  const refreshGate = useCallback(async () => {
    try {
      const g = await getNativeInputGate()
      setEnabled(g.value === true)
      setGateUnknown(!g.observed) // まだ観測できない＝案内を出したまま再確認できるようにする
      setForbidden(g.forbidden === true) // 許可リストに無い（F61）
    } catch {
      setEnabled(false)
      setGateUnknown(true)
    }
  }, [])

  // ── 検証 ────────────────────────────────────────────
  const validate = useCallback((f: FormState): Errors => {
    const e: Errors = {}
    const today = todayIso()
    if (!ISO_DATE_RE.test(f.noteOn)) {
      e.noteOn = '記録日が入っていません。日付を選んでください。'
    } else if (f.noteOn > today) {
      e.noteOn = '記録日が未来の日付です。今日以前の日付を選んでください。'
    }
    if (!f.targetPicked) {
      e.residentId = '対象が選ばれていません。利用者を選ぶか「スタッフへ（全体）」を選んでください。'
    }
    if (f.body.trim() === '') {
      e.body = '本文が空です。申し送りの内容を入力してください。'
    }
    if (f.ongoing && f.endedOn !== '' && f.endedOn < f.noteOn) {
      e.endedOn = '期限日が記録日より前になっています。記録日以降の日付を選んでください。'
    }
    // 夜勤は記入者の欄を出さない（スプレッドシートと同じ見た目・2026-11-07 本人指示）
    if (f.reporterId === null && (f.reporterName ?? null) === null && f.shift !== 'night') {
      e.reporterId = '記入者が選ばれていません。記入者を選んでください。'
    }
    return e
  }, [])

  /** 登録の取り消し（8秒Undo）。論理削除のうえ、入力内容をフォームへ戻す */
  const undoInsert = useCallback(
    async (note: Note, snapshot: FormState) => {
      try {
        // 取り消したのは登録した本人（この画面で選んだ記入者）。端末の既定の操作者ではなく
        // その記入者を「最後に書き換えた職員」として変更の記録に残す
        // 取り消すのは登録した本文のままの時だけ（2026-09-29。ほかの端末が直していたら取り消さない＝直した本文を消さない）
        // 見た行＝登録した行（F09。登録の後に他の端末が重要度・対象などを直していたら取り消さない）
        const res = await deleteNote({ id: note.id }, note, {
          editedBy: note.reporter_id,
          meta: { note_on: note.note_on, shift: note.shift, resident_id: note.resident_id, after16: note.after16 },
        })
        if (res !== 'queued' && !noteDeleted(res)) {
          setFormError(
            '取り消せませんでした（ほかの端末が同じ記録を更新しています）。取り消しは端末に残し、申送の「送れていない申し送り」から選べるようにしました。',
          )
          return
        }
        setForm(snapshot)
        setPhraseUndo([]) // 取り消しで戻した本文に対して「1つ戻す」を残さない
        setErrors({})
        if (res === 'queued') {
          // 取り消しはキューへ退避済み。サーバー上の記録はまだ残っているので「取り消しました」とは言わない。
          // サーバー側の更新（0017）待ちの時は、通信断ではなくその旨を伝える（修正依頼2）
          show(isNoteRpcMissing() ? MSG_UNDO_WAITING_SERVER : MSG_UNDO_QUEUED)
          return
        }
        show('登録を取り消しました。入力内容をフォームに戻しました。')
      } catch (err) {
        setFormError(errText(err))
      }
    },
    [show],
  )

  const handleSubmit = useCallback(
    async (ev: FormEvent<HTMLFormElement>) => {
      ev.preventDefault()
      if (saving) return
      if (voiceActiveNow()) {
        setFormError(VOICE_LIVE_MSG)
        return
      }
      const found = validate(form)
      const keys = Object.keys(found) as ErrorKey[]
      if (keys.length > 0) {
        setErrors(found)
        setFormError('入力に不足があります。赤い印の項目を確認してください。')
        const focusMap: Record<ErrorKey, HTMLElement | null> = {
          noteOn: dateRef.current,
          residentId: targetBtnRef.current,
          body: bodyRef.current,
          endedOn: endedRef.current,
          reporterId: reporterBtnRef.current,
        }
        focusMap[keys[0]]?.focus()
        return
      }

      setSaving(true)
      setErrors({})
      setFormError(null)
      try {
        // 二重ガード: 送信直前にフラグを取り直す。取り直せない時は直前に観測した値のまま進める
        // （観測済みの解禁をオフラインで取り消さない。最終強制は RLS/DB 側）
        let gate = enabled
        let denied = false
        try {
          const g = await getNativeInputGate()
          if (g.observed) {
            gate = g.value === true
            setGateUnknown(false)
          }
          // 許可リストに無い・無効なアカウント（F61）。封鎖の理由文ではなく、その旨を出す
          denied = g.forbidden === true
          setForbidden(denied)
          // 観測できなかった時は、直前に観測した値のまま進める（案内は出し直さない）
        } catch {
          // 取り直せなかっただけなので、観測済みの値のまま進める（案内は出し直さない）
        }
        if (denied) {
          setEnabled(false)
          setFormError(FORBIDDEN_REASON)
          return
        }
        setEnabled(gate)
        if (!gate) {
          setFormError(BLOCKED_REASON)
          return
        }

        const now = new Date()
        // 記録日が今日のとき（と、前日の夜勤の続きを夜勤明けより前に書いた時）だけ現在時刻を入れる（F34。前日の分は
        // 画面で「翌」を付けて夜の記録の後ろに並べる）。規則は nextMorning.ts（日報と同じ関数）
        const occurredAt = noteTimeFor(form.noteOn, form.shift, now)
        const payload: Omit<Note, 'id' | 'rev' | 'read_count' | 'my_read'> = {
          note_on: form.noteOn,
          shift: form.shift,
          facility: null,
          category: null,
          resident_id: form.residentId,
          role_tags: [...form.roleTags],
          importance: form.importance,
          body: form.body.trim(),
          // 過去日に誤った時刻を残さない（記録日が今日・前日の夜勤の続きの時だけ今の時刻・F34）
          occurred_at: occurredAt,
          ongoing: form.ongoing,
          ended_at: form.ongoing && form.endedOn !== '' ? endOfDayStamp(form.endedOn) : null,
          // 夜勤は記入者を入れない（欄を出さない・2026-11-07 本人指示）
          reporter_id: form.shift === 'night' ? null : form.reporterId,
          // 一覧に無い記入者の名前（0058）。職員を選んだ時・夜勤は送らない
          ...(form.shift !== 'night' && form.reporterId === null && (form.reporterName ?? null) !== null
            ? { reporter_name: form.reporterName }
            : {}),
          // 色はシート画面で扱う項目。この入力画面では既定のまま送る
          color: null,
          // 日勤の 16:00 以降の申し送りは、日報の「↓16時以降の記録」の欄に載せる（F35。日報で書いた時と同じ欄になる）
          after16: noteAfter16(form.shift, occurredAt),
        }

        const snapshot = form
        const res = await insertNote(payload)
        touchActivity()
        if (res === 'queued' && !isQueuePersisted()) {
          // 送信待ちにはなったが、端末に残せたことを観測できていない（保存領域の不足など）。
          // 下書きも入力欄もそのまま残す（消去は保全ゲートの後ろ・multi-device-sync 原則8）
          setFormError(NOT_PERSISTED_REASON)
          return
        }
        clearDraft() // 送信済み（端末に残せた退避を含む）＝下書きの役目は終わり（§6.5）
        // 続けて書けるように、日付・勤務帯は残し、対象と内容を初期化する。記入者は空欄に戻す（前の記入者を
        // 引き継がない＝勝手に入らない・2026-09-29 本人裁定）
        setForm({
          ...defaultForm(null, now),
          noteOn: form.noteOn,
          shift: form.shift,
        })
        setPhraseUndo([]) // 定型句の「1つ戻す」も初期化（登録した本文へ戻せないようにする）
        if (res === 'queued') {
          show(
            '送信できませんでしたが、端末に保存しました。電波が戻ると自動で送信します（ヘッダの「未送信」で確認できます）。',
          )
          return
        }
        show('登録しました', () => {
          void undoInsert(res, snapshot)
        })
      } catch (err) {
        setFormError(errText(err))
      } finally {
        setSaving(false)
      }
    },
    [enabled, form, saving, show, undoInsert, validate],
  )

  // ── 3状態 ───────────────────────────────────────────

  /**
   * 対象と記録日が決まったら、その日その方の記録を引いて出す。
   * 同じ出来事を別の職員が二重に書くのを、書く前に気づけるようにするため。
   * 引けなくてもフォームは使える（参考表示なので、失敗しても入力を止めない）。
   */
  useEffect(() => {
    if (!form.targetPicked || !ISO_DATE_RE.test(form.noteOn)) {
      setSameDayNotes(null)
      return
    }
    let alive = true
    setSameDayLoading(true)
    void (async () => {
      try {
        const rows = await fetchNotesForTargetDay(form.residentId, form.noteOn)
        if (alive) setSameDayNotes(rows)
      } catch {
        if (alive) setSameDayNotes(null) // 参考表示なので、失敗しても何も出さないだけ
      } finally {
        if (alive) setSameDayLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [form.targetPicked, form.residentId, form.noteOn])

  /**
   * いまどこを書いているかを配り、他の人の居場所を受け取る（Presence）。
   * 参加（受け取り）は画面にいる間ずっと1本。記録者を選んでいなくても受け取る。
   * 配るのは書いている間（対象を選んだ・本文を打ち始めた）だけで、開いただけでは配らない
   * （相手の画面に「書いています」を出し続けない・2026-09-23）。記録者が未選択なら staffId=null（相手には「別の端末」）。
   */
  // 2026-10-10（F21）: この画面を開いてから本文を打った・対象を選んだ時だけ（戻した書きかけだけでは配らない）
  const composing = touched && (form.targetPicked || form.body.trim() !== '')
  const hereNow = (): PresenceHere | null =>
    composing
      ? { staffId: form.reporterId, day: form.noteOn, residentId: form.targetPicked ? form.residentId : null }
      : null
  const presenceRef = useRef<ReturnType<typeof joinNotePresence> | null>(null)
  useEffect(() => {
    const p = joinNotePresence(null, setOthersHere)
    presenceRef.current = p
    return () => {
      presenceRef.current = null
      setOthersHere([])
      p.stop()
    }
    // 参加は画面にいる間に1回。居場所の変化は下の effect が update で伝える
  }, [])

  useEffect(() => {
    presenceRef.current?.update(hereNow())
    // hereNow は下の値だけから作る（打鍵のたびには配らない＝本文は「空かどうか」だけを見る）
  }, [composing, form.reporterId, form.noteOn, form.targetPicked, form.residentId])

  /** この画面で開いている日の申し送りを書いている他の端末だけ（別の日を書いている人は出さない） */
  const othersOnDay = presenceOnDay(othersHere, form.noteOn)

  // ★ここから下は早期 return がある。Hook はすべてこの上に置くこと（規則違反で画面が落ちる）
  if (phase === 'loading') {
    return <LoadingBlock label="申し送りフォームを準備しています…" />
  }

  if (phase === 'error') {
    return (
      <ErrorBlock
        message="申し送りフォームを開けませんでした（通信エラー）。電波状態を確認して、再試行してください。入力内容は消えていません。"
        onRetry={() => setReload((n) => n + 1)}
      />
    )
  }

  if (residents.length === 0 && staff.length === 0) {
    return (
      <EmptyBlock
        message="利用者・職員の一覧がまだありません。設定タブでマスタ同期を実行してから記入してください。"
        actionLabel="もう一度読み込む"
        onAction={() => setReload((n) => n + 1)}
      />
    )
  }

  // 対象は「申し送りでの表示名」で出す（2026-09-01 指示。設定が無い方はマスタの氏名）
  const targetResident = form.residentId === null ? undefined : residentById.get(form.residentId)
  const targetText = !form.targetPicked
    ? '未選択'
    : form.residentId === null
      ? 'スタッフへ（全体）'
      : targetResident
        ? noteDisplayName(targetResident)
        : `利用者ID ${form.residentId}`
  const reporterText =
    form.reporterId === null
      ? (form.reporterName ?? null) !== null
        ? `${form.reporterName}（一覧に無い名前）`
        : '未選択'
      : (staffById.get(form.reporterId)?.name ?? `職員ID ${form.reporterId}`)
  const dayLabel = ISO_DATE_RE.test(form.noteOn) ? fmtDayLabel(form.noteOn) : ''
  const inputsDisabled = !enabled || saving
  /** 定型句で開いている場面（phraseCat は読込時に照合済み。念のため見つからなければ先頭） */
  const phraseCatNow =
    NOTE_PHRASE_CATEGORIES.find((c) => c.id === phraseCat) ?? NOTE_PHRASE_CATEGORIES[0]

  const fieldError = (key: ErrorKey) =>
    errors[key] ? (
      <p id={ids.err(key)} role="alert" className="mt-1 text-sm text-danger">
        <span aria-hidden="true">▲ </span>
        {errors[key]}
      </p>
    ) : null

  // 封鎖中・送信中は fieldset で無効化される。無効であることを色でも示す（disabled: はトークン色のみ）
  const labelClass = 'block text-sm font-bold text-ink2'
  const boxClass =
    'min-h-tap w-full rounded-md border border-border bg-surface px-3 text-base text-ink disabled:bg-surface2 disabled:text-ink3'
  const pickerBtnClass =
    'flex min-h-tap w-full items-center justify-between gap-gap rounded-md border border-border-strong bg-surface px-3 text-left text-base text-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3'

  return (
    <div className="mx-auto w-full max-w-2xl">
      {/* 許可リストに無い・無効なアカウント（F61）。封鎖・通信エラーとは別に、ログインし直す・管理者へ連絡する案内を出す */}
      {forbidden && (
        <p id={ids.blocked} className="mb-4 rounded-md border border-danger bg-danger-bg p-3 text-base text-ink">
          <span aria-hidden="true" className="mr-2">
            ▲
          </span>
          {FORBIDDEN_REASON}
        </p>
      )}
      {/* 入力封鎖（§0.5）: 隠さずディセーブル＋理由文。シェル側の案内と二重で示す */}
      {!enabled && !gateUnknown && !forbidden && (
        <p
          id={ids.blocked}
          className="mb-4 rounded-md border border-border bg-info-bg p-3 text-base text-ink"
        >
          <span aria-hidden="true" className="mr-2 font-heavy">
            i
          </span>
          {BLOCKED_REASON}
        </p>
      )}
      {gateUnknown && !forbidden && (
        <div className="mb-4 rounded-md border border-warn bg-warn-bg p-3">
          <p id={ids.blocked} className="text-base text-ink">
            <span aria-hidden="true" className="mr-2">
              ▲
            </span>
            入力できるかどうかを確認できませんでした（通信エラー）。電波状態を確認して、もう一度確認してください。入力内容は消えていません。
          </p>
          <button
            type="button"
            onClick={() => void refreshGate()}
            className="mt-3 min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary"
          >
            もう一度確認する
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        {/* min-w-0: fieldset は既定で中身の最小幅より狭くならない（文字200%・狭い画面で画面の外へはみ出していた）。
            form-fit: 選択ボタンが入らない時だけ折り返し、スマホの幅では日付の欄の余白を詰める（sheet.css） */}
        <fieldset disabled={inputsDisabled} className="form-fit min-w-0 space-y-4">
          {/* ── いつ・どの勤務帯・だれに ── */}
          <SectionCard title="いつ・だれに">
            <div className="space-y-4">
              <div>
                <label htmlFor={ids.date} className={labelClass}>
                  記録日
                </label>
                {/* 幅が足りない時だけ曜日つきの日付を次の行へ送る（広い画面では今までどおり1行・同じ幅）。
                    入力欄は基準の幅 0 から残りいっぱいに伸び、日付が読める最小の幅（9文字ぶん・画面より広くはしない）を持つ */}
                <div className="mt-1 flex flex-wrap items-center gap-gap">
                  <input
                    id={ids.date}
                    ref={dateRef}
                    type="date"
                    value={form.noteOn}
                    max={todayIso()}
                    onChange={(e) => update({ noteOn: e.target.value }, 'noteOn')}
                    aria-invalid={errors.noteOn ? true : undefined}
                    aria-describedby={errors.noteOn ? ids.err('noteOn') : undefined}
                    style={{ flex: '1 1 0%', minWidth: 'min(100%, 9em)' }}
                    className={`tabular ${boxClass}`}
                  />
                  <span className="shrink-0 text-base text-ink2">{dayLabel}</span>
                </div>
                {fieldError('noteOn')}
                {/* 日付が変わった時に入力中だった（F18）。記録日は勝手に変えず、知らせて選んでもらう */}
                {dayRolled && form.noteOn !== todayIso() && (
                  <div className="mt-2 rounded-md border border-warn bg-warn-bg p-3">
                    <p className="text-sm text-ink">
                      <span aria-hidden="true" className="mr-1">
                        ▲
                      </span>
                      日付が変わりました（記録日は {dayLabel} のままです）。今日の記録なら、記録日を今日にしてから登録してください。
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        update({ noteOn: todayIso() }, 'noteOn')
                        setDayRolled(false)
                      }}
                      className="mt-2 min-h-tap rounded-md border border-primary bg-surface px-4 text-base font-bold text-primary disabled:border-border disabled:bg-surface2 disabled:text-ink3"
                    >
                      記録日を今日にする
                    </button>
                  </div>
                )}
              </div>

              <div>
                <p id={ids.shift} className={labelClass}>
                  勤務帯
                </p>
                <div className="mt-1">
                  <SegmentPicker
                    options={SHIFT_OPTIONS}
                    value={form.shift}
                    onChange={(v) => isShift(v) && update({ shift: v })}
                    ariaLabel="勤務帯"
                  />
                </div>
              </div>

              <div>
                <p id={ids.target} className={labelClass}>
                  対象
                </p>
                <button
                  type="button"
                  ref={targetBtnRef}
                  onClick={() => setResidentPicker(true)}
                  aria-label={`対象: ${targetText}。押すと選び直せます`}
                  aria-invalid={errors.residentId ? true : undefined}
                  aria-describedby={errors.residentId ? ids.err('residentId') : undefined}
                  className={`mt-1 ${pickerBtnClass}`}
                >
                  <span className={form.targetPicked ? 'font-bold' : 'text-ink3'}>
                    {form.targetPicked && form.residentId === null && (
                      <span aria-hidden="true" className="mr-1">
                        ⓘ
                      </span>
                    )}
                    {targetText}
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-link">
                    選ぶ
                  </span>
                </button>
                {fieldError('residentId')}

                {/* いま同じところを書いている人（Presence・2026-09-05 追加）。
                    現場では「他者がいつ記載しているか把握できない」ために同じ出来事を
                    二人が書いてしまう。打鍵中の文字は配らず、居場所だけを知らせる */}
                {othersOnDay.length > 0 && (
                  <p aria-live="polite" className="mt-2 rounded-md border border-warn bg-warn-bg p-3 text-sm text-ink">
                    <span aria-hidden="true" className="mr-1">▲</span>
                    {(() => {
                      const sameTarget = othersOnDay.filter(
                        (o) => form.targetPicked && o.residentId === form.residentId,
                      )
                      // 同じ職員は1つにまとめ、記録する職員を選んでいない端末は「別の端末（2台）」のように台数でまとめる（2026-09-23）
                      const names = (list: PresenceHere[]) =>
                        // 記入者と同じ職員の別の端末は「あなたの別の端末」と出す（F26）
                        presenceWhoNames(list, (id) => staffById.get(id)?.name ?? null, null, form.reporterId).join('・')
                      if (sameTarget.length > 0) {
                        const n = names(sameTarget)
                        return `${n === '' ? `他 ${sameTarget.length} 名` : n}が、いま${targetText}の申し送りを書いています。同じ内容にならないか確かめてください。`
                      }
                      const n = names(othersOnDay)
                      return `${n === '' ? `他 ${othersOnDay.length} 名` : n}が、いま${dayLabel}の申し送りを書いています。`
                    })()}
                  </p>
                )}

                {/* 本日この方の記録（二重記入を書く前に気づくための参考表示・2026-09-05 追加）。
                    読むだけで、ここから編集・削除はできない（このフォームの役目は新規登録） */}
                {form.targetPicked && (
                  <div
                    aria-live="polite"
                    className="mt-2 rounded-md border border-border bg-surface2 p-3"
                  >
                    <p className="text-sm font-bold text-ink2">
                      {dayLabel}の{targetText}の記録
                      {sameDayNotes !== null ? `（${sameDayNotes.length}件）` : ''}
                    </p>
                    {sameDayLoading && sameDayNotes === null ? (
                      <p className="mt-1 text-sm text-ink3">読み込んでいます…</p>
                    ) : sameDayNotes === null ? (
                      <p className="mt-1 text-sm text-ink3">
                        既存の記録を読み込めませんでした（通信エラー）。このまま登録できます。
                      </p>
                    ) : sameDayNotes.length === 0 ? (
                      <p className="mt-1 text-sm text-ink3">まだ記録はありません。</p>
                    ) : (
                      <ul className="mt-1 space-y-1">
                        {sameDayNotes.map((n) => (
                          <li key={n.id} className="text-sm text-ink">
                            <span className="text-ink2">
                              {SHIFT_LABEL[n.shift] ?? ''}
                              {/* 夜勤明けに前日の夜勤の欄へ書いた申し送りは「翌2:00」（F34） */}
                              {fmtTimeHM(n.occurred_at) ? ` ${fmtRecordTime(n.occurred_at, noteIsNextMorning(n))}` : ''}
                            </span>
                            <span className="ml-2"><RichText text={n.body} /></span>
                            {(n.reporter_id !== null || (n.reporter_name ?? null) !== null) && (
                              <span className="ml-2 text-ink2">
                                {n.reporter_id !== null ? (staffById.get(n.reporter_id)?.name ?? '') : reporterLabel(n, () => null)}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          </SectionCard>

          {/* ── 内容 ── */}
          <SectionCard title="内容">
            <div className="space-y-4">
              <div>
                <p id={ids.tags} className={labelClass}>
                  職種タグ（複数選べます）
                </p>
                <div role="group" aria-labelledby={ids.tags} className="mt-1 flex flex-wrap gap-gap">
                  {ROLE_TAGS.map((tag) => {
                    const on = form.roleTags.includes(tag)
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleTag(tag)}
                        className={
                          on
                            ? 'min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3'
                            : 'min-h-tap rounded border border-border bg-surface px-4 text-base text-ink disabled:bg-surface2 disabled:text-ink3'
                        }
                      >
                        <span aria-hidden="true" className={on ? 'mr-1' : 'mr-1 invisible'}>
                          ✓
                        </span>
                        {tag}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div>
                <p id={ids.importance} className={labelClass}>
                  重要度
                </p>
                <div className="mt-1">
                  <SegmentPicker
                    options={IMPORTANCE_OPTIONS}
                    value={form.importance}
                    onChange={(v) => isImportance(v) && update({ importance: v })}
                    ariaLabel="重要度"
                  />
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-end justify-between gap-gap">
                  <label htmlFor={ids.body} className={labelClass}>
                    本文
                  </label>
                  {/* 〔太字〕〔斜体〕: 選んだ文字に **太字**・__斜体__ の印を付ける（2026-12-08 本人指示）。⌘/Ctrl+B・I でも同じ */}
                  <RichTools
                    areaRef={bodyRef}
                    onChange={(v) => {
                      setPhraseUndo((s) => (s.length === 0 ? s : []))
                      voiceLast.current = null
                      update({ body: v }, 'body')
                      setTouched(true)
                    }}
                  />
                </div>
                <textarea
                  id={ids.body}
                  ref={bodyRef}
                  value={form.body}
                  onKeyDown={(e) => {
                    const rk = e.nativeEvent.isComposing ? null : richKeyKind(e)
                    if (rk === null) return
                    e.preventDefault()
                    applyRich(e.currentTarget, rk, (v) => {
                      setPhraseUndo((s) => (s.length === 0 ? s : []))
                      voiceLast.current = null
                      update({ body: v }, 'body')
                      setTouched(true)
                    })
                  }}
                  onChange={(e) => {
                    // 手で入力したら定型句の「1つ戻す」は使えなくする（戻すと手入力まで消えるため・2026-09-26 裁定）。
                    // 定型句の差し込み・1つ戻すは onChange を通らない（insertPhrase / undoPhrase が update を直接呼ぶ）
                    setPhraseUndo((s) => (s.length === 0 ? s : []))
                    voiceLast.current = null // 手で直したら、前に音声で入れた控えは使わない（消した文が次の音声で戻らないように）
                    update({ body: e.target.value }, 'body')
                    setTouched(true) // 本文を打った（「書いています」を配る・F21）
                  }}
                  rows={6}
                  aria-invalid={errors.body ? true : undefined}
                  aria-describedby={
                    errors.body ? `${ids.bodyHint} ${ids.err('body')}` : ids.bodyHint
                  }
                  className="mt-1 w-full rounded-md border border-border bg-surface p-3 text-lg text-ink disabled:bg-surface2 disabled:text-ink3"
                />
                <p id={ids.bodyHint} className="mt-1 text-sm text-ink2">
                  引き継ぎたい事実と、次に必要な対応を書きます。
                </p>
                <VoiceInputButton onText={insertVoice} disabled={inputsDisabled} targetLabel="本文" loadSettings={fetchVoiceInputSettings} />
                {fieldError('body')}
              </div>

              {/* 定型句（2026-09-26 追加）: 場面ボタン → その場面の文ボタン。文を押すと本文の最後に入る。
                  封鎖中・送信中は外側の fieldset で押せなくなる。
                  role="group" は使わない（sheet.css の .form-fit [role='group'] > button が最小幅を「文字ぶん」にするため、
                  長い文が文字200%・幅375pxで画面からはみ出す）。まとまりは入れ子の fieldset と読み上げ用の legend で示す */}
              <div>
                <p className={labelClass}>定型句</p>
                <p id={ids.phraseHint} className="mt-1 text-sm text-ink2">
                  場面を選び、文を押すと本文の最後に入ります。破線の枠の文は、入れた後に「＿」の所を書き直してください。
                </p>
                <fieldset aria-describedby={ids.phraseHint} className="mt-2 min-w-0">
                  <legend className="sr-only">定型句の場面</legend>
                  <div className="flex flex-wrap gap-gap">
                    {NOTE_PHRASE_CATEGORIES.map((c) => {
                      const on = c.id === phraseCatNow.id
                      return (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => pickPhraseCat(c.id)}
                          className={
                            on
                              ? 'min-h-tap max-w-full rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3'
                              : 'min-h-tap max-w-full rounded border border-border bg-surface px-4 text-base text-ink disabled:bg-surface2 disabled:text-ink3'
                          }
                        >
                          <span aria-hidden="true" className={on ? 'mr-1' : 'mr-1 invisible'}>
                            ✓
                          </span>
                          {c.label}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
                <fieldset className="mt-3 min-w-0 rounded-md border border-border bg-surface2 p-3">
                  <legend className="sr-only">「{phraseCatNow.label}」の定型句</legend>
                  <div className="flex flex-wrap gap-gap">
                    {phraseCatNow.phrases.map((p) => {
                      // 「＿」のある文は枠を破線にし、読み上げにも一言足す（色だけに頼らない）
                      const blank = p.includes(PHRASE_BLANK)
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => insertPhrase(p)}
                          className={`min-h-tap max-w-full rounded-md border bg-surface px-3 py-2 text-left text-base text-ink disabled:bg-surface2 disabled:text-ink3 ${
                            blank ? 'border-dashed border-border-strong' : 'border-border'
                          }`}
                        >
                          {p}
                          {blank && <span className="sr-only">（書き足す所があります）</span>}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
                {/* 下に出す＝出た時に上の文ボタンの位置がずれない（続けて押す指の先を動かさない） */}
                {phraseUndo.length > 0 && (
                  <button
                    type="button"
                    onClick={undoPhrase}
                    className="mt-3 min-h-tap rounded-md border border-border-strong bg-surface px-4 text-base text-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3"
                  >
                    <span aria-hidden="true" className="mr-1">
                      ↶
                    </span>
                    1つ戻す
                  </button>
                )}
              </div>
            </div>
          </SectionCard>

          {/* ── 継続・記入者 ── */}
          <SectionCard title="継続・記入者">
            <div className="space-y-4">
              <div>
                <p id={ids.ongoing} className={labelClass}>
                  継続（期限日まで毎日ピン留めして再掲します）
                </p>
                <button
                  type="button"
                  aria-pressed={form.ongoing}
                  aria-labelledby={ids.ongoing}
                  onClick={toggleOngoing}
                  className={
                    form.ongoing
                      ? 'mt-1 min-h-tap rounded-md border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3'
                      : 'mt-1 min-h-tap rounded-md border border-border bg-surface px-4 text-base text-ink disabled:bg-surface2 disabled:text-ink3'
                  }
                >
                  <span aria-hidden="true" className={form.ongoing ? 'mr-1' : 'mr-1 invisible'}>
                    ✓
                  </span>
                  継続にする
                </button>
              </div>

              {form.ongoing && (
                <div>
                  <label htmlFor={ids.ended} className={labelClass}>
                    継続の期限日
                  </label>
                  <input
                    id={ids.ended}
                    ref={endedRef}
                    type="date"
                    value={form.endedOn}
                    min={ISO_DATE_RE.test(form.noteOn) ? form.noteOn : undefined}
                    onChange={(e) => update({ endedOn: e.target.value }, 'endedOn')}
                    aria-invalid={errors.endedOn ? true : undefined}
                    aria-describedby={
                      errors.endedOn ? `${ids.endedHint} ${ids.err('endedOn')}` : ids.endedHint
                    }
                    className={`tabular mt-1 ${boxClass}`}
                  />
                  <p id={ids.endedHint} className="mt-1 text-sm text-ink2">
                    空にすると、タイムラインのピン留めで「継続を終了」を押すまで継続して表示されます。
                  </p>
                  {fieldError('endedOn')}
                </div>
              )}

              {/* 夜勤は記入者の欄を出さない（スプレッドシートと同じ見た目・2026-11-07 本人指示） */}
              {form.shift !== 'night' && (
              <div>
                <p id={ids.reporter} className={labelClass}>
                  記入者
                </p>
                <button
                  type="button"
                  ref={reporterBtnRef}
                  onClick={() => setStaffPicker(true)}
                  aria-label={`記入者: ${reporterText}。押すと選び直せます`}
                  aria-invalid={errors.reporterId ? true : undefined}
                  aria-describedby={errors.reporterId ? ids.err('reporterId') : undefined}
                  className={`mt-1 ${pickerBtnClass}`}
                >
                  <span className={form.reporterId === null && (form.reporterName ?? null) === null ? 'text-ink3' : 'font-bold'}>
                    {reporterText}
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-link">
                    選ぶ
                  </span>
                </button>
                {fieldError('reporterId')}
              </div>
              )}
            </div>
          </SectionCard>

          {formError && (
            <p role="alert" className="rounded-md border border-danger bg-danger-bg p-3 text-base text-ink">
              <span aria-hidden="true">▲ </span>
              {formError}
            </p>
          )}

          <button
            type="submit"
            aria-describedby={enabled ? undefined : ids.blocked}
            className="min-h-tap w-full rounded-md border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3"
          >
            {saving ? '登録しています…' : '登録する'}
          </button>
          <p className="text-sm text-ink2">
            登録のあと8秒間は「元に戻す」で取り消せます。登録の直後なら、Mac は Command＋Z、Windows は Ctrl＋Z でも戻せます（入力欄の中では文字の取り消しになります）。
          </p>
        </fieldset>
      </form>

      <ResidentPickerModal
        open={residentPicker}
        residents={residents}
        allowAll
        useNoteAlias
        onPick={(id) => {
          update({ targetPicked: true, residentId: id }, 'residentId')
          setTouched(true) // 対象を選んだ（「書いています」を配る・F21）
          setResidentPicker(false)
        }}
        onClose={() => setResidentPicker(false)}
      />

      <StaffPickerModal
        open={staffPicker}
        staff={staff}
        title="記入者を選ぶ"
        // 日勤・デイは記録日の出勤者を先に出す（夜勤・出勤者0人・読めない時は全員・2026-11-07 代表者の決定）
        primary={
          pickAttendance !== null && pickAttendance.day === form.noteOn
            ? reporterPrimary(form.shift, staff, pickAttendance.rows, form.noteOn)
            : null
        }
        onPick={(id) => {
          update({ reporterId: id, reporterName: null }, 'reporterId')
          setStaffPicker(false)
        }}
        // 一覧に無い名前を書く（応援・実習生など・2026-11-07 本人指示）
        onFreeName={(name) => {
          update({ reporterId: null, reporterName: name }, 'reporterId')
          setStaffPicker(false)
        }}
        onClose={() => setStaffPicker(false)}
      />

      {/* 書きかけの復元（§6.5）。破棄は取り消せないので確認を1回はさむ＝このダイアログ */}
      <ConfirmDialog
        open={restorePrompt}
        title={restoreAge === null ? '書きかけを復元しました' : `${restoreAge}を復元しました`}
        body="前回の入力が残っていたので画面に戻しました。このまま続けるときは「キャンセル」、消してよいときは「破棄する」を押してください。破棄した書きかけは元に戻せません。"
        confirmLabel="破棄する"
        danger
        onConfirm={discardDraft}
        onCancel={() => setRestorePrompt(false)}
      />

      {toast}
    </div>
  )
}
