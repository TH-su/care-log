// デイの今日の画面の「確かめること」（2026-12-23・段1b・本人指示）。
//
// カードの一覧の上に、直す所がある時だけ出す（何も無い日は1行も出さない＝iPad 横で30名が1画面に入る決まりを守る）:
// ・承認が遅れた休み・追加・時間の変更、来所だけの方 … 1人1行。ボタンを1回押して直す（最初の3件・残りは〔ほか n件〕で開く）。
//   押して済んだ行は、少しの間その場に「済んだ」と残す（すぐ詰めると、続けて押した指が次の方のボタンに当たる）
// ・〔今日の出欠を確かめた〕 … 1日1回。押した人と時刻が残る（済んだら画面の下に出す）
// ・承認待ちの申し出の数 … ほかに出す物がある時だけ添える（承認は事務所がデイ利用表で行う・数は画面の下のボタンにいつも出る）
// ・帰りの抜け … 〔予定の時刻で入れる〕で一覧を確かめてから、まとめて入れる
//
// 何を出すかの判定は daycareTodo.ts（純関数）。書き込みは DaycareAttendanceOps（今日の画面のカードと同じ道）。
// 氏名・記録を localStorage・console に出さない。色だけで意味を伝えない。押す所は 44px 以上。

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ConfirmDialog, ModalShell } from './ui'
import { hmShort } from './DaycareAttendanceOps'
import type { RowMsg } from './DaycareAttendanceOps'
import { checkDaycareAttendance, DbError } from '../lib/db'
import type { DaycareBoardRow } from '../lib/daycare'
import type { DaycareChangeKind, DaycareDayState } from '../lib/daycareChanges'
import type { DaycareLeavePlan, DaycareTodo, DaycareTodoAction } from '../lib/daycareTodo'

/** 初めに出す行の数。1件だけ隠れる時は、そのまま全部出す */
const SHOWN = 3
/** 済んだ行を残す時間（最後に押してから）と、行が詰まった直後に押しても動かない時間 */
const DONE_MS = 2000
const SETTLE_MS = 500
/** 行の文。せまい画面・大きい文字では、ボタンの上に1行まるごと使う（枠の外へはみ出さない） */
const TEXT = 'min-w-[min(14rem,100%)] flex-1 text-base text-ink'
const ROW = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1.5'
const BTN = 'min-h-tap rounded border border-border-strong bg-surface px-3 text-base text-ink disabled:border-border disabled:text-ink3'
const BTN_FIRST = 'min-h-tap rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3'

const KIND_WORD: Record<DaycareChangeKind, string> = { absent: '休み', extra: '追加', time: '時間の変更' }

/** その方に何が起きているか（1文） */
function todoText(t: DaycareTodo, row: DaycareBoardRow): string {
  const start = hmShort(t.start)
  const arrived = hmShort(row.attendance?.arrived_at ?? null)
  switch (t.kind) {
    case 'absentPresent':
      return `休みの承認があります。${arrived} の到着が入ったままです。`
    case 'absentMissing':
      return '休みの承認があります。まだ休みの記録がありません。'
    case 'restButComing':
      return `${start} に来る予定に変わりました。休みの記録が入ったままです。`
    case 'arriveTime':
      return t.actions.includes('unleave')
        ? `来る時刻が ${start} に変わりました。${arrived} の到着と ${hmShort(row.attendance?.left_at ?? null)} の帰りが入ったままです。`
        : `来る時刻が ${start} に変わりました。${arrived} の到着が入ったままです。`
    case 'noArrival':
      return `${start} に来る予定ですが、到着の記録がありません。`
    case 'leaveTime':
      return `帰る時刻が ${hmShort(t.end)} に変わりました。${hmShort(row.attendance?.left_at ?? null)} の帰りが入ったままです。`
    case 'bathEarly':
      return `来る時刻が ${start} に変わりました。来る前の 12:30 に、入浴が「済」で入っています。`
    case 'bathCancelled':
      return '来ていますが、入浴が「入浴していない（欠席）」のままです。'
    case 'onlyArrival':
      return `${arrived} の到着だけで、ほかの記録がありません。`
  }
}

function actionLabel(a: DaycareTodoAction, t: DaycareTodo, row: DaycareBoardRow, pastDay: boolean): string {
  switch (a) {
    case 'rest':
      return '休みにする'
    case 'came':
      return pastDay ? '到着の時刻を入れる' : '今の時刻で到着'
    case 'here':
      return row.state === 'left' || pastDay ? '来ていました' : '来ています'
    case 'unrest':
      return '休みを取り消す'
    case 'keepRest':
      return '休みのままにする'
    case 'arriveAt':
      return `${hmShort(t.start)} の到着にする`
    case 'unarrive':
      return '到着を取り消す'
    case 'keepTime':
      return `${hmShort(row.attendance?.arrived_at ?? null)} のままにする`
    case 'leaveAt':
      return `${hmShort(t.end)} の帰りにする`
    case 'unleave':
      return '帰りを取り消す'
    case 'keepLeave':
      return `${hmShort(row.attendance?.left_at ?? null)} のままにする`
    case 'bathBack':
      return '入浴を予定に戻す'
  }
}

/** 済んだ行に出す言葉（送信待ち・他の端末と重なった時は、その方の知らせの文を出す） */
function doneText(a: DaycareTodoAction): string {
  switch (a) {
    case 'rest':
      return '休みにしました'
    case 'came':
    case 'arriveAt':
      return '到着を入れました'
    case 'here':
      return '到着を確かめました'
    case 'unrest':
      return '休みを取り消しました'
    case 'keepRest':
      return '休みのままにしました'
    case 'unarrive':
      return '到着を取り消しました'
    case 'keepTime':
    case 'keepLeave':
      return '時刻を確かめました'
    case 'leaveAt':
      return '帰りの時刻を直しました'
    case 'unleave':
      return '帰りを取り消しました'
    case 'bathBack':
      return '入浴を予定に戻しました'
  }
}

export type DaycareTodoHandler = (row: DaycareBoardRow, action: DaycareTodoAction, todo: DaycareTodo) => void

interface PressedTodo {
  /** その方の番号と種類（同じ方に次の知らせが出た時は、済んだものとして扱う） */
  key: string
  residentId: number
  name: string | undefined
  action: DaycareTodoAction
  /** 押した行の並びの位置と高さ（済んだ行を同じ所に同じ高さで残す） */
  index: number
  height: number
  /** 保存が始まったのを見たか（保存の後も行が残っていれば、入らなかった） */
  sent: boolean
}

const keyOfTodo = (t: DaycareTodo) => `${t.residentId}:${t.kind}`

export interface DaycareTodoRowsProps {
  todos: readonly DaycareTodo[]
  rowOf: (residentId: number) => DaycareBoardRow | undefined
  /** 氏名（1人の画面では画面の上に出ているので渡さない） */
  nameOf?: (residentId: number) => string
  pastDay: boolean
  busy: ReadonlySet<number>
  disabled: boolean
  msgs?: ReadonlyMap<number, RowMsg>
  onTodo: DaycareTodoHandler
}

/**
 * 1人1行の並び（今日の画面の帯と、1人の画面で使う）。済んだ行の残し方・押した後のフォーカスもここで持つ。
 * children には、並びの中身（行の配列）を受け取って包む関数を渡す（1行も無い時は空の配列）
 */
export function DaycareTodoRows({ todos, rowOf, nameOf, pastDay, busy, disabled, msgs, onTodo, children }: DaycareTodoRowsProps & { children: (rows: ReactNode[]) => ReactNode }) {
  const pressed = useRef(new Map<number, PressedTodo>())
  const [done, setDone] = useState<PressedTodo[]>([])
  const timer = useRef<number | null>(null)
  /** 行が詰まった直後で、押しても動かない間か */
  const settling = useRef(false)
  /** いま出ている行（押した行の高さと、次にフォーカスを送る行） */
  const rowsRef = useRef(new Map<string, HTMLDivElement>())

  const holdDone = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    settling.current = false
    timer.current = window.setTimeout(() => {
      settling.current = true
      timer.current = window.setTimeout(() => {
        timer.current = null
        settling.current = false
      }, SETTLE_MS)
      setDone([])
    }, DONE_MS)
  }
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  // 押した行が並びから消えたら「済んだ行」にして残し、フォーカスが外れていれば次の行へ送る。
  // 描く前に差し替える（1こまでも詰めない）。入浴の記録を続けて直している間に行が先に消えることもあるので、保存中でも見る
  useLayoutEffect(() => {
    if (pressed.current.size === 0) return
    const keys = new Set(todos.map(keyOfTodo))
    const gone: PressedTodo[] = []
    for (const [id, pr] of [...pressed.current]) {
      const saving = busy.has(id)
      if (keys.has(pr.key)) {
        if (saving) pr.sent = true
        else if (pr.sent) pressed.current.delete(id) // 保存できなかった（理由は行に出ている）
        continue
      }
      pressed.current.delete(id)
      if (pr.sent || saving) gone.push(pr) // 押したが確かめの窓でやめた後に、他の端末で済んだ行は残さない
    }
    if (gone.length === 0) return
    setDone((prev) => [...prev.filter((d) => !gone.some((g) => g.residentId === d.residentId)), ...gone])
    holdDone()
    const at = document.activeElement
    if (at === null || at === document.body) {
      const next = todos[Math.min(gone[0].index, todos.length - 1)]
      const from = next === undefined ? document.querySelector('[data-daycare-todo]') : rowsRef.current.get(keyOfTodo(next))
      from?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    }
  })

  const press = (t: DaycareTodo, row: DaycareBoardRow, action: DaycareTodoAction, index: number) => {
    if (settling.current) return
    pressed.current.set(t.residentId, {
      key: keyOfTodo(t),
      residentId: t.residentId,
      name: nameOf?.(t.residentId),
      action,
      index,
      height: rowsRef.current.get(keyOfTodo(t))?.offsetHeight ?? 0,
      sent: false,
    })
    if (done.length > 0) holdDone()
    onTodo(row, action, t)
  }

  // 並び: いま直す行に、済んだ行を元の位置へ差し込む
  const slots: ({ todo: DaycareTodo } | { done: PressedTodo })[] = todos.map((todo) => ({ todo }))
  for (const d of [...done].sort((a, b) => a.index - b.index)) slots.splice(Math.min(d.index, slots.length), 0, { done: d })

  const rows: ReactNode[] = []
  slots.forEach((s, index) => {
    if ('done' in s) {
      const d = s.done
      rows.push(
        <div key={`d${d.key}`} className={`${ROW} text-base text-ink2`} style={d.height > 0 ? { minHeight: d.height } : undefined}>
          <p className={TEXT}>
            <span aria-hidden="true">✓ </span>
            {d.name !== undefined ? <b className="mr-2">{d.name}さん</b> : null}
            {msgs?.get(d.residentId)?.text ?? doneText(d.action)}
          </p>
        </div>,
      )
      return
    }
    const t = s.todo
    const row = rowOf(t.residentId)
    if (row === undefined) return
    const name = nameOf?.(t.residentId)
    const msg = msgs?.get(t.residentId)
    const key = keyOfTodo(t)
    rows.push(
      <div
        key={`t${key}`}
        ref={(el) => {
          if (el === null) rowsRef.current.delete(key)
          else rowsRef.current.set(key, el)
        }}
        className={ROW}
      >
        <p className={TEXT}>
          <span aria-hidden="true">▲ </span>
          {name !== undefined ? <b className="mr-2">{name}さん</b> : null}
          {todoText(t, row)}
          {msg !== undefined && (msg.tone === 'warn' || msg.tone === 'danger') ? <span className="mt-1 block text-sm text-danger">{msg.text}</span> : null}
        </p>
        <div className="flex flex-wrap gap-gap">
          {t.actions.map((a, i) => {
            const label = actionLabel(a, t, row, pastDay)
            return (
              <button
                key={a}
                type="button"
                disabled={disabled || busy.has(t.residentId)}
                aria-label={name === undefined ? undefined : `${name}さん：${label}`}
                onClick={() => press(t, row, a, index)}
                className={i === 0 ? BTN_FIRST : BTN}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>,
    )
  })
  return <>{children(rows)}</>
}

/** 当日の変更を読めない時の1行（デイの一覧を出す画面で共通）。承認済みの休み・追加・時間の変更が、一覧に入っていないかもしれない */
export function DaycareChangesUnreadNote({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="status" className={`${ROW} rounded-lg border border-warn bg-warn-bg`}>
      <p className={TEXT}>
        <span aria-hidden="true">▲ </span>当日の変更（休み・追加・時間の変更）の新しい内容を読めません。前に読めた内容か、週間計画の予定で出しています。
      </p>
      <button type="button" onClick={onRetry} className={BTN}>
        読み直す
      </button>
    </div>
  )
}

export interface DaycareTodoPanelProps {
  day: string
  pastDay: boolean
  /** 過ぎた日の到着・帰宅の時刻を直せる（事務所・管理者） */
  canFixTimes: boolean
  state: DaycareDayState
  /** いまの内容を読めなかった（前に読めた内容で出している・知らせの1行は画面が出す） */
  failed: boolean
  rows: readonly DaycareBoardRow[]
  todos: readonly DaycareTodo[]
  leave: DaycareLeavePlan
  /** 出欠の確かめをまだ誰も押していない */
  checkNeeded: boolean
  /** サーバーに届かず、控えで開いている */
  offline: boolean
  canWrite: boolean
  actorId: number | null
  nameOf: (id: number) => string
  busy: ReadonlySet<number>
  msgs: ReadonlyMap<number, RowMsg>
  onTodo: DaycareTodoHandler
  leaveAll: (list: readonly { row: DaycareBoardRow; end: string }[]) => Promise<void>
  onChecked: (check: { at: string; by: number | null }) => void
  /** 画面の下の知らせ */
  show: (msg: string) => void
}

export function DaycareTodoPanel(p: DaycareTodoPanelProps) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [checkErr, setCheckErr] = useState<string | null>(null)
  useEffect(() => {
    setOpen(false)
    setAsking(false)
    setLeaveOpen(false)
    setCheckErr(null)
  }, [p.day])

  const rowOf = new Map(p.rows.map((r) => [r.residentId, r]))
  // 当日の変更の控えが無い過ぎた日（この仕組みを使い始める前の日）は、帰りの抜けを数えない
  const leaveCount = p.pastDay && p.state.changes === null ? 0 : p.leave.due.length + p.leave.hold.length + p.leave.manual.length
  /** 当日の変更が分からない間は、違う時刻で入れてしまうので、まとめて入れない */
  const leaveBlocked = p.offline || p.failed || p.state.changes === null
  const pending = p.state.pending?.length ?? 0
  const locked = p.pastDay && !p.canFixTimes
  const some = p.todos.length > SHOWN + 1
  const shown = open || !some ? p.todos : p.todos.slice(0, SHOWN)

  const check = async () => {
    setAsking(false)
    if (p.actorId === null) {
      setCheckErr('記録者が選ばれていません。上の「記録者」で選んでから押してください。')
      return
    }
    setSending(true)
    setCheckErr(null)
    try {
      p.onChecked(await checkDaycareAttendance(p.day, p.actorId))
      p.show('出欠を確かめたと残しました')
    } catch (e) {
      setCheckErr(e instanceof DbError ? e.message : '保存できませんでした。もう一度押してください。')
    } finally {
      setSending(false)
    }
  }
  const attendanceLeft = p.todos.filter((t) => t.kind !== 'bathEarly' && t.kind !== 'bathCancelled' && t.kind !== 'onlyArrival').length

  /** 人の行（済んだ行を含む）の下に続く行 */
  const lines: ReactNode[] = []
  if (locked && p.todos.length > 0) {
    lines.push(
      <p key="locked" className="px-3 py-2 text-base text-ink">
        <span aria-hidden="true">▲ </span>確かめる方が {p.todos.length}名います（過去の日は事務所のログインで直します）。
      </p>,
    )
  } else if (some) {
    lines.push(
      <div key="more" className="px-3 py-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="min-h-tap text-base font-bold text-primary underline">
          {open ? '3件だけ出す' : `ほか ${p.todos.length - SHOWN}件を出す`}
        </button>
      </div>,
    )
  }
  if (p.checkNeeded && !locked) {
    lines.push(
      <div key="check" className={ROW}>
        <p className={TEXT}>
          来ている方と休みの方が、下の一覧と合っているか確かめてください。
          {checkErr !== null ? (
            <span role="alert" className="mt-1 block text-sm text-danger">
              {checkErr}
            </span>
          ) : null}
        </p>
        <button
          type="button"
          disabled={!p.canWrite || sending}
          onClick={() => (attendanceLeft > 0 ? setAsking(true) : void check())}
          // 直す行が残っている間は、行のボタンが先（塗りは、直す行が無くなってから）
          className={
            p.todos.length > 0
              ? BTN_FIRST
              : 'min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3'
          }
        >
          {p.pastDay ? 'この日の出欠を確かめた' : '今日の出欠を確かめた'}
        </button>
      </div>,
    )
  }
  if (leaveCount > 0) {
    lines.push(
      <div key="leave" className={ROW}>
        <p className={TEXT}>
          <span aria-hidden="true">▲ </span>
          <b>帰り 未 {leaveCount}名</b>
          <span className="ml-2">
            {locked
              ? '（過去の日は事務所のログインで入れます）'
              : leaveBlocked
                ? '（当日の変更が分からないため、まとめて入れられません。カードを押して1人ずつ入れてください）'
                : p.leave.due.length === 0
                  ? '（予定の時刻では入れられません。カードを押して入れてください）'
                  : '帰りの時刻が入っていません。'}
          </span>
        </p>
        {locked || leaveBlocked || p.leave.due.length === 0 ? null : (
          <button type="button" disabled={!p.canWrite} onClick={() => setLeaveOpen(true)} className={BTN_FIRST}>
            予定の時刻で入れる
          </button>
        )}
      </div>,
    )
  }
  // 承認待ちだけの日は帯を出さない（30名が1画面に入る高さを保つ。数は画面の下の〔当日の変更〕に出る）
  if (pending > 0 && (lines.length > 0 || p.todos.length > 0)) {
    lines.push(
      <p key="pending" className="px-3 py-2 text-base text-ink">
        承認待ちの申し出が {pending}件あります。事務所がデイ利用表で承認すると、この画面に入ります。
      </p>,
    )
  }
  const names = (ids: readonly number[]) => ids.map((id) => `${p.nameOf(id)}さん`).join('、')

  return (
    <>
      <DaycareTodoRows
        // 日を替えたら、済んだ行を持ち越さない
        key={p.day}
        todos={locked ? [] : shown}
        rowOf={(id) => rowOf.get(id)}
        nameOf={p.nameOf}
        pastDay={p.pastDay}
        busy={p.busy}
        disabled={!p.canWrite}
        msgs={p.msgs}
        onTodo={p.onTodo}
      >
        {(rows) =>
          rows.length + lines.length > 0 ? (
            <section aria-label="確かめること" data-daycare-todo="" className="divide-y divide-border rounded-lg border border-border-strong bg-surface">
              {p.todos.length > 0 && !locked ? <h2 className="px-3 py-1 text-base font-bold text-ink">確かめること {p.todos.length}件</h2> : null}
              {rows}
              {lines}
            </section>
          ) : null
        }
      </DaycareTodoRows>

      <ConfirmDialog
        open={asking}
        title="出欠を確かめましたか"
        body={`まだ直していない方が ${attendanceLeft}名います。このまま「確かめた」と残しますか。`}
        confirmLabel="確かめたと残す"
        onConfirm={() => void check()}
        onCancel={() => setAsking(false)}
      />

      <ModalShell open={leaveOpen} label="帰りを予定の時刻で入れる" onClose={() => setLeaveOpen(false)}>
        <div className="overflow-y-auto p-4">
          <h2 className="text-lg font-bold text-ink">帰りを予定の時刻で入れる</h2>
          <p className="mt-1 text-base text-ink2">違う方は、入れた後にカードを押して直してください。</p>
          {p.leave.hold.length > 0 ? <p className="mt-2 text-base text-ink">先に出欠を確かめる方（ここでは入れません）: {names(p.leave.hold)}</p> : null}
          {p.leave.noRecord.length > 0 ? (
            <p className="mt-2 text-base text-ink">
              <span aria-hidden="true">▲ </span>
              到着だけで、ほかの記録がまだ無い方が {p.leave.noRecord.length}名います（表の「記録なし」）。来ていない方がいれば、キャンセルして先に休みにしてください。
            </p>
          ) : null}
          {p.leave.manual.length > 0 ? <p className="mt-2 text-base text-ink">1人ずつ入れる方（予定の時刻が無い・到着の方が遅い）: {names(p.leave.manual)}</p> : null}
          <table className="mt-3 w-full text-base text-ink">
            <thead>
              <tr className="border-b border-border-strong text-left text-sm text-ink2">
                <th scope="col" className="py-1 font-normal">氏名</th>
                <th scope="col" className="py-1 text-right font-normal">到着</th>
                <th scope="col" className="py-1 text-right font-normal">帰り</th>
              </tr>
            </thead>
            <tbody>
              {p.leave.due.map((d) => (
                <tr key={d.residentId} className="border-b border-border">
                  <th scope="row" className="py-1.5 text-left font-normal">
                    {p.nameOf(d.residentId)}
                    {p.leave.noRecord.includes(d.residentId) ? <span className="ml-2 text-sm text-ink2">記録なし</span> : null}
                  </th>
                  <td className="py-1.5 text-right font-num text-ink2">{hmShort(rowOf.get(d.residentId)?.attendance?.arrived_at ?? null)}</td>
                  <td className="py-1.5 text-right font-num font-bold">{hmShort(d.end)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap justify-end gap-gap border-t border-border p-4">
          <button type="button" onClick={() => setLeaveOpen(false)} className="min-h-tap rounded border border-border-strong px-4 text-base text-ink">
            キャンセル
          </button>
          <button
            type="button"
            onClick={() => {
              setLeaveOpen(false)
              void p.leaveAll(p.leave.due.flatMap((d) => {
                const row = rowOf.get(d.residentId)
                return row === undefined ? [] : [{ row, end: d.end }]
              }))
            }}
            className="min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink"
          >
            {p.leave.due.length}名の帰りを入れる
          </button>
        </div>
      </ModalShell>
    </>
  )
}

/** 画面の下の〔当日の変更 n件〕と、押すと出る一覧（読むだけ・変更と承認はデイ利用表で行う） */
export function DaycareChangesButton({ state, nameOf }: { state: DaycareDayState; nameOf: (id: number) => string }) {
  const [open, setOpen] = useState(false)
  const items = [
    ...(state.changes ?? []).map((c) => ({ ...c, pending: false })),
    ...(state.pending ?? []).map((c) => ({ ...c, pending: true })),
  ]
  const waiting = state.pending?.length ?? 0
  // 承認待ちを読めない時は、0件と同じに見せない
  const pendingUnread = state.pending === null ? <p className="text-base text-ink">承認待ちの申し出は読めませんでした。</p> : null
  if (items.length === 0) return pendingUnread
  const time = (c: { start_time: string | null; end_time: string | null }) =>
    c.start_time === null ? '' : `${hmShort(c.start_time)}〜${hmShort(c.end_time)}`
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="min-h-tap rounded border border-primary px-4 text-base font-bold text-primary">
        当日の変更 {items.length}件{waiting > 0 ? `（うち承認待ち ${waiting}件）` : ''}
      </button>
      {pendingUnread}
      <ModalShell open={open} label="当日の変更" onClose={() => setOpen(false)}>
        <div className="overflow-y-auto p-4">
          <h2 className="text-lg font-bold text-ink">当日の変更（デイ利用表）</h2>
          <ul className="mt-2 divide-y divide-border">
            {items.map((c, i) => (
              <li key={`${c.sched_id}:${i}`} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-base text-ink">
                <span>{c.resident_id === null ? '名簿と照合できない方' : `${nameOf(c.resident_id)}さん`}</span>
                <span>
                  {KIND_WORD[c.kind]}
                  {time(c) !== '' ? <span className="ml-2 font-num">{time(c)}</span> : null}
                  {c.pending ? <b className="ml-2">承認待ち</b> : null}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-ink2">変更の申し出と承認は、デイ利用表の「当日の変更」で行います。</p>
        </div>
        <div className="flex justify-end border-t border-border p-4">
          <button type="button" onClick={() => setOpen(false)} className="min-h-tap rounded border border-border-strong px-4 text-base text-ink">
            閉じる
          </button>
        </div>
      </ModalShell>
    </>
  )
}
