// 「指示・決定事項」（0071・2026-12-08 本人指示）。
//   DecisionRailButton … 日報の枠の左に置く縦長の黄色・黒枠のボタン〔指示・決定事項〕（太字）。日報の枠は中だけがスクロールするので、
//                        枠の外に置いたこのボタンはスクロールしても同じ位置に残る（画面だけ・印刷しない）
//   DecisionDialog     … 印の付いた申し送りだけを、直近1週間（今日と前の6日）の分と保護した分について、新しい順に日付つきで出す窓。
//                        〔保護〕を押した行は、1週間を過ぎても窓に出し続ける（もう一度押すと保護を外す）
//   DecisionToggle     … 日報の分類の窓に置く印のボタン（付けた行が窓に出る）
// 読むのは fetchDecisionNotes（範囲つき・部分索引）だけ。保護は申し送りの欄の変更（saveNoteEdits・apply_note_edits）で送る＝
// 圏外の時は送信待ちに残り、他の端末の変更と食い違えば競合として止まる（黙って上書きしない）。端末には何も残さない。
// 「事務連絡」（0072・2026-12-09 本人指示）も同じ部品で描く（kind="office"）。
//   OfficeRailButton … 〔指示・決定事項〕の下に置く縦長の緑・黒枠のボタン〔事務連絡〕
//   OfficeToggle     … 分類の窓の〔指示・決定事項〕の下に置く印のボタン（事務所から長く知らせたいことだけに付ける）
//   DecisionDialog kind="office" … 印の付いた申し送りを、印を外すまで（期限なし）新しい順に出す窓。保護は無く、
//                    〔印を外す〕で窓から外す（押した直後は〔元に戻す〕で戻せる）。読むのは fetchOfficeNotices だけ
// 個人情報: 画面に出すのは日報と同じ（対象の表示名・本文・記入者）。console に出さない。

import { RichText } from './RichText'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DECISION_ROWS, fetchDecisionNotes, fetchOfficeNotices, OFFICE_NOTICE_ROWS, saveNoteEdits } from '../lib/db'
import { decisionSince, decisionUntil, pickDecisionRows, pickOfficeRows } from '../lib/decision'
import { fmtDayLabel, todayIso } from '../lib/format'
import type { Note } from '../lib/types'
import { ModalShell } from './ui'

// ══════════════════════════════════════════════════════════════
// DecisionRailButton
// ══════════════════════════════════════════════════════════════

export function DecisionRailButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label="指示・決定事項（直近1週間と保護した分）を開く"
      className="dsheet-decision-rail print:hidden"
    >
      <span aria-hidden="true">指示・決定事項</span>
    </button>
  )
}

export function OfficeRailButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label="事務連絡（印を外すまで出る事務所からのお知らせ）を開く"
      className="dsheet-office-rail print:hidden"
    >
      <span aria-hidden="true">事務連絡</span>
    </button>
  )
}

// ══════════════════════════════════════════════════════════════
// DecisionToggle
// ══════════════════════════════════════════════════════════════

export function DecisionToggle({
  value,
  disabled,
  label = '',
  onChange,
}: {
  value: boolean
  disabled: boolean
  label?: string
  onChange: (v: boolean) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-gap">
      <button
        type="button"
        aria-pressed={value}
        disabled={disabled}
        onClick={() => onChange(!value)}
        aria-label={value ? `${label}指示・決定事項の印を外す` : `${label}指示・決定事項の印を付ける`}
        className={`dsheet-decision-toggle min-h-tap shrink-0 rounded-md px-3 text-base font-bold disabled:opacity-50${
          value ? ' is-on' : ''
        }`}
      >
        <span aria-hidden="true">{value ? '✓ ' : ''}</span>指示・決定事項
      </button>
      <span className="text-sm text-ink2">印を付けると、左の〔指示・決定事項〕に1週間出ます</span>
    </div>
  )
}

export function OfficeToggle({
  value,
  disabled,
  label = '',
  onChange,
}: {
  value: boolean
  disabled: boolean
  label?: string
  onChange: (v: boolean) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-gap">
      <button
        type="button"
        aria-pressed={value}
        disabled={disabled}
        onClick={() => onChange(!value)}
        aria-label={value ? `${label}事務連絡の印を外す` : `${label}事務連絡の印を付ける`}
        className={`dsheet-office-toggle min-h-tap shrink-0 rounded-md px-3 text-base font-bold disabled:opacity-50${value ? ' is-on' : ''}`}
      >
        <span aria-hidden="true">{value ? '✓ ' : ''}</span>事務連絡
      </button>
      <span className="text-sm text-ink2">事務所から長く知らせたいことだけに付けます。左の〔事務連絡〕に印を外すまで出ます</span>
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// DecisionDialog
// ══════════════════════════════════════════════════════════════

type Phase = 'loading' | 'ready' | 'error'

export interface DecisionDialogProps {
  /** 窓の種類（既定＝指示・決定事項。office＝事務連絡・0072） */
  kind?: 'decision' | 'office'
  open: boolean
  onClose: () => void
  /** 対象の表示名（null＝スタッフへ（全体）） */
  targetLabel: (residentId: number | null) => string
  /** 日付を押した時にその日の日報へ移る */
  onPickDay: (day: string) => void
  /** 〔リンク〕を押した時にその記事の行へ移る（2026-12-08 本人指示）。省略＝〔リンク〕を出さない */
  onJumpNote?: (note: Note) => void
  /** 読み取り・保存（既定は db.ts。開発用の見本だけが架空の関数を渡す。省略時は kind に合う読み取り） */
  load?: (since: string) => Promise<Note[]>
  save?: typeof saveNoteEdits
  /** 〔過去分〕を押した時（検索画面をこの窓の印を選んだ状態で開く・2026-12-09 本人指示）。省略＝〔過去分〕を出さない */
  onPast?: () => void
}

export function DecisionDialog({
  kind = 'decision',
  open,
  onClose,
  targetLabel,
  onPickDay,
  onJumpNote,
  load: loadArg,
  save = saveNoteEdits,
  onPast,
}: DecisionDialogProps) {
  const office = kind === 'office'
  const loadRows = loadArg ?? (office ? fetchOfficeNotices : fetchDecisionNotes)
  const rowCap = office ? OFFICE_NOTICE_ROWS : DECISION_ROWS
  const title = office ? '事務連絡' : '指示・決定事項'
  const [phase, setPhase] = useState<Phase>('loading')
  const [rows, setRows] = useState<Note[]>([])
  /** 読んだ数が上限に届いた（古い分が出ていないかもしれない） */
  const [full, setFull] = useState(false)
  const [today, setToday] = useState(todayIso)
  /** 行ごとの一言（保護の送信の結果） */
  const [msg, setMsg] = useState<Record<number, { tone: 'ok' | 'warn' | 'danger'; text: string }>>({})
  const [busy, setBusy] = useState<Record<number, boolean>>({})
  /** 開き直した・閉じた後に届いた古い応答を捨てる世代 */
  const genRef = useRef(0)

  const load = useCallback(async () => {
    const gen = ++genRef.current
    const t = todayIso()
    setToday(t)
    setPhase('loading')
    try {
      const got = await loadRows(decisionSince(t))
      if (gen !== genRef.current) return
      setRows(office ? pickOfficeRows(got) : pickDecisionRows(got, decisionSince(t)))
      setFull(got.length >= rowCap)
      setMsg({})
      setPhase('ready')
    } catch {
      if (gen !== genRef.current) return
      setPhase('error')
    }
  }, [loadRows, office, rowCap])

  useEffect(() => {
    if (open) void load()
    else genRef.current += 1
  }, [open, load])

  const toggleKeep = useCallback(
    async (n: Note) => {
      const next = !(n.decision_keep === true)
      setBusy((b) => ({ ...b, [n.id]: true }))
      try {
        const res = await save(
          { id: n.id },
          { decision_keep: { value: next, base: n.decision_keep === true } },
          { meta: { note_on: n.note_on, shift: n.shift, resident_id: n.resident_id, after16: n.after16 } },
        )
        if (res === 'queued') {
          setRows((rs) => rs.map((r) => (r.id === n.id ? { ...r, decision_keep: next } : r)))
          setMsg((m) => ({ ...m, [n.id]: { tone: 'warn', text: '▲ 通信できないため送信待ちです。つながると自動で送ります' } }))
        } else if (res.conflicts.length > 0 || res.held === true) {
          setMsg((m) => ({ ...m, [n.id]: { tone: 'warn', text: '▲ 他の端末で先に変更されていました。日報のこの行で〔くらべて選ぶ〕を押してください' } }))
        } else {
          const keep = res.row?.decision_keep ?? next
          setRows((rs) => rs.map((r) => (r.id === n.id ? { ...r, ...(res.row ?? {}), decision_keep: keep } : r)))
          setMsg((m) => ({ ...m, [n.id]: { tone: 'ok', text: keep ? '✓ 保護しました（1週間を過ぎても出ます）' : '✓ 保護を外しました' } }))
        }
      } catch (e) {
        const text = e instanceof Error && e.message ? e.message : '保存できませんでした'
        setMsg((m) => ({ ...m, [n.id]: { tone: 'danger', text: `▲ ${text}` } }))
      } finally {
        setBusy((b) => ({ ...b, [n.id]: false }))
      }
    },
    [save],
  )

  // 事務連絡の〔印を外す〕〔元に戻す〕（0072）。外した行は窓を開き直すまで残し、〔元に戻す〕で付け直せる
  const toggleOffice = useCallback(
    async (n: Note) => {
      const next = !(n.office_notice === true)
      setBusy((b) => ({ ...b, [n.id]: true }))
      try {
        const res = await save(
          { id: n.id },
          { office_notice: { value: next, base: n.office_notice === true } },
          { meta: { note_on: n.note_on, shift: n.shift, resident_id: n.resident_id, after16: n.after16 } },
        )
        if (res === 'queued') {
          setRows((rs) => rs.map((r) => (r.id === n.id ? { ...r, office_notice: next } : r)))
          setMsg((m) => ({ ...m, [n.id]: { tone: 'warn', text: '▲ 通信できないため送信待ちです。つながると自動で送ります' } }))
        } else if (res.conflicts.length > 0 || res.held === true) {
          setMsg((m) => ({ ...m, [n.id]: { tone: 'warn', text: '▲ 他の端末で先に変更されていました。日報のこの行で〔くらべて選ぶ〕を押してください' } }))
        } else {
          const on = res.row?.office_notice ?? next
          setRows((rs) => rs.map((r) => (r.id === n.id ? { ...r, ...(res.row ?? {}), office_notice: on } : r)))
          setMsg((m) => ({ ...m, [n.id]: { tone: 'ok', text: on ? '✓ 事務連絡に戻しました' : '✓ 印を外しました（次に開いた時から出ません）' } }))
        }
      } catch (e) {
        const text = e instanceof Error && e.message ? e.message : '保存できませんでした'
        setMsg((m) => ({ ...m, [n.id]: { tone: 'danger', text: `▲ ${text}` } }))
      } finally {
        setBusy((b) => ({ ...b, [n.id]: false }))
      }
    },
    [save],
  )

  // 日付ごとにまとめる（新しい日が上）
  const groups: Array<{ day: string; notes: Note[] }> = []
  for (const n of rows) {
    const g = groups[groups.length - 1]
    if (g && g.day === n.note_on) g.notes.push(n)
    else groups.push({ day: n.note_on, notes: [n] })
  }
  const since = decisionSince(today)

  // 窓は body の直下に描く（日報の枠の中に描くと、外の覆いが見出しの帯や左の列に届かず、外を押しても閉じない所がある）
  if (!open) return null
  return createPortal(
    <ModalShell open={open} onClose={onClose} label={title} wide>
      {/* 見出しの帯の上の角も窓と同じ丸みにする（窓の下の角と合わせる・2026-12-09 本人指示） */}
      <div
        className={`flex flex-wrap items-center justify-between gap-gap rounded-t-lg border-b-2 border-ink ${
          office ? 'dsheet-office-head' : 'dsheet-decision-head'
        } px-3 py-2`}
      >
        {/* 幅の狭い端末では、題が1字ずつ縦に折れないよう、ボタンを次の行へ送る（〔過去分〕を足した時・2026-12-09） */}
        <h2 className="min-w-[12em] flex-1 text-lg font-bold">
          {title}
          <span className="ml-2 text-sm font-normal">
            {office ? '印を外すまで出ます' : `${fmtDayLabel(since)}〜${fmtDayLabel(today)}と保護した分`}
          </span>
        </h2>
        {onPast ? (
          <button
            type="button"
            onClick={onPast}
            title={`${title}の過去分を検索画面で見る`}
            className="min-h-tap shrink-0 rounded border border-ink bg-surface px-3 text-base text-ink"
          >
            過去分
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void load()}
          className="min-h-tap shrink-0 rounded border border-ink bg-surface px-3 text-base text-ink"
        >
          最新にする
        </button>
        <button type="button" aria-label="閉じる" onClick={onClose} className="min-h-tap min-w-tap shrink-0 rounded text-base">
          <span aria-hidden="true">✕</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {phase === 'loading' ? (
          <p className="text-base text-ink2" role="status">
            読み込んでいます…
          </p>
        ) : phase === 'error' ? (
          <div className="space-y-2">
            <p className="text-base text-danger" role="alert">
              <span aria-hidden="true">▲ </span>読み込めませんでした。通信を確かめてから〔最新にする〕を押してください。
            </p>
          </div>
        ) : rows.length === 0 ? (
          <p className="text-base text-ink2">
            {office
              ? '事務連絡はありません。日報の申し送りの〔分類〕の窓で〔事務連絡〕を押すと、印を外すまでここに出ます。'
              : '直近1週間の指示・決定事項はありません。日報の申し送りの〔分類〕の窓で〔指示・決定事項〕を押すと、ここに出ます。'}
          </p>
        ) : (
          <>
          {full ? (
            <p className="mb-2 text-base text-ink2" role="status">
              <span aria-hidden="true">▲ </span>多いため新しい{rowCap}件だけを出しています。
              {office ? '要らなくなった事務連絡は印を外してください。' : '要らなくなった保護は外してください。'}
            </p>
          ) : null}
          <ol className="space-y-3">
            {groups.map((g) => (
              <li key={g.day}>
                <h3 className="mb-1 flex flex-wrap items-center gap-gap">
                  <button
                    type="button"
                    onClick={() => {
                      onPickDay(g.day)
                      onClose()
                    }}
                    className="min-h-0 rounded border-2 border-ink bg-surface px-3 py-0.5 text-base font-bold text-ink"
                    aria-label={`${fmtDayLabel(g.day)}の日報を開く`}
                  >
                    {fmtDayLabel(g.day)}
                  </button>
                  {!office && g.day < since ? <span className="text-sm text-ink2">（保護した分）</span> : null}
                </h3>
                <ul className="space-y-2">
                  {g.notes.map((n) => {
                    const keep = !office && n.decision_keep === true
                    const offOn = n.office_notice === true
                    const m = msg[n.id]
                    return (
                      <li
                        key={n.id}
                        className={`rounded-md border p-2${keep ? ' border-2 border-ink' : ' border-border-strong'}${office && !offOn ? ' opacity-60' : ''}`}
                      >
                        {/* 1行目: 入居者（大きく太字）・右端に表示の期限と〔保護〕。本文は2行目に窓の右端まで（2026-12-08 本人指示・記入者は出さない） */}
                        {/* 幅の狭い端末では、名前が1字ずつ縦に折れないよう、期限とボタンを次の行へ送る（2026-12-09 本人指示） */}
                        <div className="flex flex-wrap items-center gap-gap">
                          <p className="min-w-[8em] flex-1 break-words text-lg font-bold text-ink">{targetLabel(n.resident_id)}</p>
                          <span className="shrink-0 text-sm text-ink2">
                            {office
                              ? offOn
                                ? '印を外すまで表示'
                                : '印を外しました'
                              : keep
                                ? '保護中（期限なし）'
                                : `${fmtDayLabel(decisionUntil(n.note_on))}まで表示`}
                          </span>
                          {onJumpNote ? (
                            // 〔リンク〕: 窓を閉じて、日報のその記事の行へ移る（〔保護〕の左・2026-12-08 本人指示）
                            <button
                              type="button"
                              aria-label={`${fmtDayLabel(n.note_on)}・${targetLabel(n.resident_id)}の記事へ移る`}
                              onClick={() => {
                                onClose()
                                onJumpNote(n)
                              }}
                              className="h-7 min-h-0 shrink-0 rounded-md border-2 border-ink bg-surface px-2 text-sm font-bold leading-none text-ink"
                            >
                              リンク
                            </button>
                          ) : null}
                          {office ? (
                            <button
                              type="button"
                              aria-label={`${fmtDayLabel(n.note_on)}・${targetLabel(n.resident_id)}の事務連絡の${offOn ? '印を外す' : '印を元に戻す'}`}
                              disabled={busy[n.id] === true}
                              onClick={() => void toggleOffice(n)}
                              className="dsheet-office-off h-7 min-h-0 shrink-0 rounded-md px-2 text-sm font-bold leading-none disabled:opacity-50"
                            >
                              {offOn ? '印を外す' : '元に戻す'}
                            </button>
                          ) : (
                          <button
                            type="button"
                            aria-pressed={keep}
                            aria-label={`${fmtDayLabel(n.note_on)}・${targetLabel(n.resident_id)}の指示・決定事項を${keep ? '保護中（押すと外す）' : '保護する'}`}
                            disabled={busy[n.id] === true}
                            onClick={() => void toggleKeep(n)}
                            className={`dsheet-decision-keep h-7 min-h-0 shrink-0 rounded-md px-2 text-sm font-bold leading-none disabled:opacity-50${
                              keep ? ' is-on' : ''
                            }`}
                          >
                            <span aria-hidden="true">{keep ? '🔒 ' : ''}</span>
                            {keep ? '保護中' : '保護'}
                          </button>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap break-words text-base text-ink"><RichText text={n.body} /></p>
                        {m ? (
                          <p
                            role="status"
                            className={`mt-1 text-sm ${m.tone === 'ok' ? 'text-ok' : m.tone === 'warn' ? 'text-warn' : 'text-danger'}`}
                          >
                            {m.text}
                          </p>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
          </ol>
          </>
        )}
      </div>
    </ModalShell>,
    document.body,
  )
}
