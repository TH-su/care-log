// デイ1人の画面のバイタルの入力（2026-12-31 本人の指示「バイタルはこの画面でも入力できるように」）。
//
// 並び・桁がそろうと次の欄へ進む動き・範囲と血圧の上下逆の止め方・送り先のキー（人・日・回）は、バイタル・食事の表と同じ
// （純関数は daycare.ts・daycareProgress.ts、保存は既存の saveVitalEdits）。表と違うのは、画面のテンキーでなく端末の数字キーを使うこと。
//
// 規律:
//   ・送り先（人・日・回）は欄に入った時に固定する。人・日を移ったら部品ごと作り直す（親が key で分ける）
//   ・血圧の上は下と組で送る。上だけで組を離れた時は上だけ送る。上下逆・範囲外は保存せず、入れた値と理由を残す
//   ・送れなかった値は消さない（〔もう一度保存〕）。氏名・値を localStorage・console に出さない
//   ・再測定（2回目）・未測定の印は一覧で行う（この画面はいちばん新しい回を直す）

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DbError,
  discardPendingRow,
  fetchRecentVitals,
  isQueuePersisted,
  pendingRow,
  saveVitalEdits,
} from '../lib/db'
import type { CellConflict, CellEditInput, VitalCellField, VitalTarget } from '../lib/db'
import {
  DAYCARE_VITAL_LABEL,
  DAYCARE_VITAL_UNIT,
  DC_BULK_VITAL_ORDER,
  LEVEL_WORD,
  bpPairError,
  keypadAppend,
  keypadComplete,
  keypadValue,
  nextBulkVitalField,
  nowHm,
  overlayPendingMine,
  previousVitalOf,
  vitalRangeError,
} from '../lib/daycare'
import type { DaycareVitalField, DaycareVitalSlot, KeyedVital } from '../lib/daycare'
import { daycareVitalSlotsWithPending, vitalShownValue } from '../lib/daycareProgress'
import { addDays, todayIso } from '../lib/format'
import { registerUnsaved } from '../lib/leaveGuard'
import { LEVEL_MARK } from '../lib/types'
import type { Level } from '../lib/types'
import { SlotStatus, fmtVal } from './DaycareVitalSlotStatus'
import type { SlotState } from './DaycareVitalSlotStatus'

const MSG_NO_RECORDER = '記録者が選ばれていません。上の「記録者」で選んでから〔もう一度保存〕を押してください。'

type Values = Partial<Record<DaycareVitalField, number | null>>
/** 入れたがまだ載っていない値（送り先の回は入れた時のもの） */
type Drafts = Partial<Record<DaycareVitalField, { v: number; slot: DaycareVitalSlot }>>
/** 保存できない値（範囲外・上下逆・読めない）。入れた文字と理由を残す */
type Bad = Partial<Record<DaycareVitalField, { text: string; why: string }>>
interface Editing {
  field: DaycareVitalField
  text: string
  slot: DaycareVitalSlot
}

const isBp = (f: DaycareVitalField) => f === 'sys_bp' || f === 'dia_bp'

/** 打った文字列を、表のテンキーと同じ決まりで畳む（全角も読む・桁を超えた分は入れない） */
function foldTyped(field: DaycareVitalField, raw: string): string {
  let out = ''
  for (const c of raw.normalize('NFKC')) out = keypadAppend(field, out, c === ',' || c === '。' || c === '、' ? '.' : c)
  return out
}

export interface DaycareVitalsInputProps {
  residentId: number
  name: string
  day: string
  actorId: number | null
  /** その日のデイの測定（生きている行）と、取り消した行も含むキー */
  live: readonly KeyedVital[]
  keys: readonly string[]
  /** 送信待ちが動いた回数（出し直しの合図） */
  queueTick: number
  levelOf: (field: DaycareVitalField, v: number | null) => Level
  /** サーバーに書けた行（親が一覧と控えを直す） */
  onSaved: (row: KeyedVital) => void
  /** 保存の前（開所の写しを作る） */
  onBeforeSave: () => void
  onReload: () => void
  /** この部品が閉じた後に保存できなかった時の知らせ */
  notify: (text: string) => void
}

export function DaycareVitalsInput({
  residentId,
  name,
  day,
  actorId,
  live,
  keys,
  queueTick,
  levelOf,
  onSaved,
  onBeforeSave,
  onReload,
  notify,
}: DaycareVitalsInputProps) {
  const [editing, setEditingState] = useState<Editing | null>(null)
  const [drafts, setDraftsState] = useState<Drafts>({})
  const [bad, setBadState] = useState<Bad>({})
  const [slotStates, setSlotStates] = useState<Record<string, SlotState>>({})
  const [prev, setPrev] = useState<ReturnType<typeof previousVitalOf>>({})
  const editingRef = useRef<Editing | null>(null)
  const draftsRef = useRef<Drafts>({})
  const badRef = useRef<Bad>({})
  const inputs = useRef<Partial<Record<DaycareVitalField, HTMLInputElement | null>>>({})
  const alive = useRef(true)
  /** 保存は1つずつ送る（前の保存が書いた値を基準にする＝自分の値どうしで食い違いにしない） */
  const chain = useRef<Promise<void>>(Promise.resolve())
  /** この部品が書いた行（親の一覧に入る前に、次の保存の基準に使う） */
  const wrote = useRef(new Map<string, KeyedVital>())
  const liveRef = useRef(live)
  liveRef.current = live
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  const actorRef = useRef(actorId)
  actorRef.current = actorId

  const setEditing = (e: Editing | null) => {
    editingRef.current = e
    setEditingState(e)
  }
  const setDraft = (f: DaycareVitalField, d: { v: number; slot: DaycareVitalSlot } | null) => {
    const next = { ...draftsRef.current }
    if (d === null) delete next[f]
    else next[f] = d
    draftsRef.current = next
    setDraftsState(next)
  }
  const setBad = (f: DaycareVitalField, b: { text: string; why: string } | null) => {
    const next = { ...badRef.current }
    if (b === null) delete next[f]
    else next[f] = b
    badRef.current = next
    setBadState(next)
  }
  const setSlotState = (key: string, st: SlotState | null) =>
    setSlotStates((p) => {
      const next = { ...p }
      if (st === null) delete next[key]
      else next[key] = st
      return next
    })

  useEffect(() => {
    let on = true
    fetchRecentVitals([residentId], addDays(day, -14), day)
      .then((rows) => on && setPrev(previousVitalOf(rows, residentId, day)))
      .catch(() => undefined)
    return () => {
      on = false
    }
  }, [residentId, day])

  const targetOf = (slot: DaycareVitalSlot): VitalTarget => ({ routine: false, clientKey: slot.key, residentId, day, kind: 'observation' })
  const slots = useMemo(
    () =>
      daycareVitalSlotsWithPending(live, keys, residentId, day, [], (key) =>
        pendingRow('vitals', { routine: false, clientKey: key, residentId, day, kind: 'observation' }) !== null,
      ),
    // queueTick: 送信待ちが増減した時に並びを作り直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, keys, residentId, day, queueTick],
  )
  const savedOf = (slot: DaycareVitalSlot, f: DaycareVitalField) => vitalShownValue(pendingRow('vitals', targetOf(slot)), slot.vital, f)
  /** その欄の回: 値のあるいちばん新しい回（血圧は上下を同じ回にそろえる）。まだ無ければ最初の回 */
  const slotFor = (f: DaycareVitalField): DaycareVitalSlot => {
    const group: DaycareVitalField[] = isBp(f) ? ['sys_bp', 'dia_bp'] : [f]
    for (let i = slots.length - 1; i >= 0; i -= 1) if (group.some((g) => savedOf(slots[i], g).v !== null)) return slots[i]
    return slots[0]
  }
  const currentOf = (f: DaycareVitalField, slot: DaycareVitalSlot): number | null => draftsRef.current[f]?.v ?? savedOf(slot, f).v

  const send = (slot: DaycareVitalSlot, edits: Values, rebase?: Record<string, unknown>) => {
    if (alive.current) setSlotState(slot.key, { kind: 'saving' })
    chain.current = chain.current.then(() => sendNow(slot, edits, rebase))
  }
  const sendNow = async (slot: DaycareVitalSlot, edits: Values, rebase?: Record<string, unknown>) => {
    const actor = actorRef.current
    const fail = (text: string) => {
      if (alive.current) setSlotState(slot.key, { kind: 'error', text })
      else notify(`${name}さんのバイタルを保存できませんでした。もう一度入れてください。`)
    }
    if (actor === null) return fail(MSG_NO_RECORDER)
    const server = wrote.current.get(slot.key) ?? liveRef.current.find((x) => x.client_key === slot.key) ?? slot.vital
    const body: Record<string, { value: unknown; base?: unknown }> = {}
    for (const [f, v] of Object.entries(edits)) {
      body[f] = { value: v, base: rebase !== undefined && f in rebase ? rebase[f] : (server?.[f as DaycareVitalField] ?? null) }
    }
    /** 載った（サーバーか送信待ち）欄の控えを外す。送っている間に打ち直した欄は残す */
    const settle = () => {
      for (const [f, v] of Object.entries(edits)) {
        const fld = f as DaycareVitalField
        if (draftsRef.current[fld]?.v === v) setDraft(fld, null)
      }
    }
    onBeforeSave()
    try {
      const r = await saveVitalEdits(targetOf(slot), body as CellEditInput<VitalCellField>, {
        // 測定時刻は今日の測定だけいまの時刻で埋める（表と同じ）
        fill: day === todayIso() ? { measured_at: nowHm(), recorded_by: actor } : { recorded_by: actor },
        editedBy: actor,
        rebase: rebase !== undefined,
      })
      if (r !== 'queued' && r.row !== null) {
        const row: KeyedVital = { ...r.row, client_key: slot.key }
        wrote.current.set(slot.key, row)
        onSaved(row)
      }
      settle()
      if (r === 'queued') return setSlotState(slot.key, { kind: 'queued', persisted: isQueuePersisted() })
      const cs = r.conflicts.length > 0 ? r.conflicts : r.held === true ? (pendingRow('vitals', targetOf(slot))?.conflicts ?? []) : []
      setSlotState(slot.key, cs.length > 0 ? { kind: 'conflict', conflicts: cs } : r.held === true ? { kind: 'held' } : { kind: 'saved' })
    } catch (e) {
      fail(e instanceof DbError ? e.message : '保存できませんでした。通信状態を確認して〔もう一度保存〕を押してください。')
    }
  }
  // 親の一覧が新しくなったら、そちらを基準にする
  useEffect(() => {
    wrote.current.clear()
  }, [live])

  /** 欄を確定する。true＝次へ進んでよい（空のままも進む）／false＝止めた */
  const commit = (e: Editing): boolean => {
    const { field: f, text, slot } = e
    setEditing(null)
    if (text === '') return true
    const v = keypadValue(f, text)
    const why = v === null ? `${DAYCARE_VITAL_LABEL[f]}を読み取れませんでした。入れ直してください。` : vitalRangeError(f, v)
    if (v === null || why !== null) {
      setBad(f, { text, why: why ?? '' })
      return false
    }
    setBad(f, null)
    if (f === 'sys_bp') {
      const dia = currentOf('dia_bp', slot)
      setDraft('sys_bp', { v, slot })
      // 下がまだ・前の下と逆になる時は、下を入れるまで持つ（測り直しで上から入れられるように）
      if (dia !== null && bpPairError(v, dia) === null) {
        setBad('dia_bp', null)
        send(slot, { sys_bp: v, dia_bp: dia })
      }
      return true
    }
    if (f === 'dia_bp') {
      const sys = currentOf('sys_bp', slot)
      const pairErr = bpPairError(sys, v)
      if (pairErr !== null) {
        setBad('dia_bp', { text, why: pairErr })
        return false
      }
      setDraft('dia_bp', { v, slot })
      send(slot, sys === null ? { dia_bp: v } : { sys_bp: sys, dia_bp: v })
      return true
    }
    setDraft(f, { v, slot })
    send(slot, { [f]: v })
    return true
  }
  /** 血圧の組を離れた時: 持っている上だけを送る。前の下と逆・下が止まっている時は送らずに理由を出す */
  const leaveBp = () => {
    const held = draftsRef.current.sys_bp
    if (held === undefined || draftsRef.current.dia_bp !== undefined || badRef.current.dia_bp !== undefined) return
    const saved = savedOf(held.slot, 'dia_bp').v
    const pairErr = bpPairError(held.v, saved)
    if (pairErr !== null) {
      setDraft('sys_bp', null)
      setBad('sys_bp', { text: String(held.v), why: pairErr })
      return
    }
    if (saved === null) send(held.slot, { sys_bp: held.v })
  }

  const onType = (f: DaycareVitalField, raw: string) => {
    const cur = editingRef.current
    if (cur === null || cur.field !== f) return
    const text = foldTyped(f, raw)
    const grew = text.length > cur.text.length
    const next = { ...cur, text }
    setEditing(next)
    if (badRef.current[f] !== undefined) setBad(f, null)
    if (grew && keypadComplete(f, text)) goNext(next)
  }
  /** 確定して次の欄へ（止めた時はその欄に残る）。体温の次は欄を離れる */
  const goNext = (e: Editing) => {
    if (!commit(e)) {
      setEditing({ ...e, text: '' })
      return
    }
    const nf = nextBulkVitalField(e.field)
    if (nf === null) inputs.current[e.field]?.blur()
    else inputs.current[nf]?.focus()
  }
  const onBlur = (f: DaycareVitalField, to: EventTarget | null) => {
    const cur = editingRef.current
    if (cur !== null && cur.field === f) commit(cur)
    if (isBp(f) && to !== inputs.current.sys_bp && to !== inputs.current.dia_bp) leaveBp()
  }

  // 人・日を移る・画面を閉じる時: 打ちかけを確定して送る（iOS は欄を離れた知らせが来ないことがある）
  const flushRef = useRef<() => void>(() => undefined)
  flushRef.current = () => {
    const cur = editingRef.current
    if (cur !== null) commit(cur)
    leaveBp()
  }
  useEffect(() => {
    alive.current = true
    const off = registerUnsaved(
      () => (editingRef.current?.text ?? '') !== '' || Object.keys(draftsRef.current).length > 0 || Object.keys(badRef.current).length > 0,
    )
    return () => {
      off()
      flushRef.current()
      alive.current = false
      // 範囲外・上下逆のまま移った時は、黙って捨てずに知らせる
      const left = DC_BULK_VITAL_ORDER.filter((f) => badRef.current[f] !== undefined).map((f) => DAYCARE_VITAL_LABEL[f])
      if (left.length > 0) notifyRef.current(`${name}さんの${left.join('・')}は保存していません（入れた値を確かめてください）`)
    }
  }, [])

  const retry = () => {
    const by = new Map<string, { slot: DaycareVitalSlot; edits: Values }>()
    for (const [f, d] of Object.entries(draftsRef.current)) {
      const g = by.get(d.slot.key) ?? { slot: d.slot, edits: {} }
      g.edits[f as DaycareVitalField] = d.v
      by.set(d.slot.key, g)
    }
    for (const g of by.values()) send(g.slot, g.edits)
  }
  const resolveTake = async (slot: DaycareVitalSlot, cs: CellConflict[]) => {
    const p = pendingRow('vitals', targetOf(slot))
    await discardPendingRow('vitals', targetOf(slot), cs.map((c) => c.field), p?.vers)
    setSlotState(slot.key, null)
    onReload()
  }
  const resolveMine = (slot: DaycareVitalSlot, cs0: CellConflict[]) => {
    const edits: Values = {}
    const base: Record<string, unknown> = {}
    for (const c of overlayPendingMine(cs0, pendingRow('vitals', targetOf(slot))?.values ?? null)) {
      edits[c.field as DaycareVitalField] = c.mine == null ? null : Number(c.mine)
      base[c.field] = c.server
    }
    const pairErr = bpPairError(edits.sys_bp ?? currentOf('sys_bp', slot), edits.dia_bp ?? currentOf('dia_bp', slot))
    if (pairErr !== null) return setSlotState(slot.key, { kind: 'error', text: pairErr })
    send(slot, edits, base)
  }

  const field = (f: DaycareVitalField) => {
    const slot = slotFor(f)
    const v = drafts[f]?.v ?? savedOf(slot, f).v
    const on = editing?.field === f
    const b = bad[f]
    const lv = b === undefined ? levelOf(f, v) : null
    const p = prev[f]
    return (
      <span key={f} className="flex flex-col">
        <input
          ref={(el) => {
            inputs.current[f] = el
          }}
          type="text"
          inputMode={f === 'temp' ? 'decimal' : 'numeric'}
          enterKeyHint="next"
          autoComplete="off"
          aria-label={`${DAYCARE_VITAL_LABEL[f]}（${DAYCARE_VITAL_UNIT[f]}）`}
          aria-invalid={b !== undefined}
          aria-describedby={`dvi-prev-${f}${b !== undefined ? ` dvi-bad-${f}` : ''}`}
          // 欄に入ると空から打てる（今の値は薄く残す）。何も打たずに離れれば今の値のまま
          value={on ? editing.text : (b?.text ?? (v === null ? '' : fmtVal(f, v)))}
          placeholder={on && v !== null ? fmtVal(f, v) : ''}
          onFocus={() => setEditing({ field: f, text: '', slot: drafts[f]?.slot ?? (f === 'dia_bp' ? (draftsRef.current.sys_bp?.slot ?? slot) : slot) })}
          onChange={(e) => onType(f, e.target.value)}
          onBlur={(e) => onBlur(f, e.relatedTarget)}
          onKeyDown={(e) => {
            const cur = editingRef.current
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || cur === null) return
            e.preventDefault()
            goNext(cur)
          }}
          className={`min-h-tap w-16 rounded border px-2 text-center font-num text-lg font-bold text-ink placeholder:font-normal placeholder:text-ink3 ${
            b !== undefined ? 'border-danger bg-danger-bg' : 'border-border-strong bg-surface'
          }`}
        />
        <span id={`dvi-prev-${f}`} className="whitespace-nowrap text-center text-xs leading-tight text-ink2">
          {lv !== null ? (
            <span className="block font-bold text-ink">
              {LEVEL_MARK[lv]} {LEVEL_WORD[lv]}
            </span>
          ) : null}
          {p !== undefined ? `前回${fmtVal(f, p.value)}` : '前回—'}
        </span>
      </span>
    )
  }
  const word = 'flex min-h-tap items-center whitespace-nowrap text-sm text-ink2'
  const used = slots.filter((s) => slotStates[s.key] !== undefined || pendingRow('vitals', targetOf(s)) !== null)
  const failed = Object.values(slotStates).some((s) => s.kind === 'error') && Object.keys(drafts).length > 0

  return (
    <>
      <div role="group" aria-label="バイタルの入力" className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <span className="flex items-start gap-1">
          <span className={word}>血圧</span>
          {field('sys_bp')}
          <span aria-hidden="true" className={word}>
            /
          </span>
          {field('dia_bp')}
        </span>
        {DC_BULK_VITAL_ORDER.filter((f) => !isBp(f)).map((f) => (
          <span key={f} className="flex items-start gap-1">
            <span className={word}>{DAYCARE_VITAL_LABEL[f]}</span>
            {field(f)}
          </span>
        ))}
      </div>
      {slots.length > 1 ? <p className="text-sm text-ink2">再測定あり（いちばん新しい値を出しています）</p> : null}
      {DC_BULK_VITAL_ORDER.map((f) =>
        bad[f] === undefined ? null : (
          <p key={f} id={`dvi-bad-${f}`} role="alert" className="w-full rounded border border-danger bg-danger-bg p-2 text-sm text-ink">
            <span aria-hidden="true">▲ </span>
            {bad[f]?.why}（保存していません）
          </p>
        ),
      )}
      {used.map((s) => (
        <SlotStatus
          key={s.key}
          st={slotStates[s.key]}
          pend={pendingRow('vitals', targetOf(s))?.state ?? null}
          onTake={(cs) => void resolveTake(s, cs)}
          onMine={(cs) => resolveMine(s, cs)}
        />
      ))}
      {failed ? (
        <button type="button" onClick={retry} className="min-h-tap rounded border border-primary bg-surface px-3 text-base text-primary">
          もう一度保存
        </button>
      ) : null}
    </>
  )
}
