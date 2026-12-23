// デイ利用表の当日の変更・承認待ち・出欠を確かめた印を、デイの画面が引くための小さな部品（2026-12-23・段1b・本人指示）。
//
//   const dayState = useDaycareDayState(day, reloadKey)
//   dayState.state    … null＝まだ読めていない。一覧（buildDaycareBoard）へは dayState.state?.changes を渡す
//   dayState.failed   … 旗が入っている施設で、いまの内容を読めなかった（前に読めた内容があれば出したまま）
//   dayState.unread   … 当日の変更が分からない（読めない・週間計画が崩れている）。画面は DaycareChangesUnreadNote を出す
//   dayState.setCheck … 出欠を確かめた印を、押した後すぐに画面へ入れる
//
// 週間計画の変更は画面の知らせ（Realtime）では届かないので、開いた時・画面が前に戻った時・前に出ている間は5分ごとに読み直す。
// 画面を移った時に前の画面で読んだ内容で先に描けるよう、最後の1日分だけを画面のメモリに置く（端末には残さない・氏名は持たない）。
// 旗が切・関数が無い DB では DAYCARE_STATE_OFF（今までどおり）。
// 端末に残すのは「この端末で旗が入っていたか」の印だけ（1か無し）。画面を開いた最初の1回から読めない時に、使っている施設では
// 知らせを出し、まだ使っていない施設では何も出さないため。

import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchDaycareDayState } from '../lib/db'
import type { DaycareDayState } from '../lib/daycareChanges'
import { todayIso } from '../lib/format'
import { LS } from '../lib/types'

/** 前に出ている間に読み直す間隔（承認が今日の画面に出るまでの最長の時間・仮置き） */
export const DAYCARE_STATE_REFRESH_MS = 5 * 60 * 1000

let last: { day: string; state: DaycareDayState } | null = null
/** この端末で、旗が入っているのを最後に見たか（切の施設で、読めない知らせを出さない） */
function wasOn(): boolean {
  try {
    return window.localStorage.getItem(LS.daycareDayTodoOn) === '1'
  } catch {
    return seenOn
  }
}
function rememberOn(on: boolean): void {
  seenOn = on
  try {
    if (on) window.localStorage.setItem(LS.daycareDayTodoOn, '1')
    else window.localStorage.removeItem(LS.daycareDayTodoOn)
  } catch {
    // 端末に残せない時は、画面を開いている間だけ覚える（seenOn）
  }
}
let seenOn = false

export interface DaycareDayStateView {
  state: DaycareDayState | null
  failed: boolean
  unread: boolean
  refresh: () => Promise<void>
  setCheck: (check: { at: string; by: number | null }) => void
}

export function useDaycareDayState(day: string, reloadKey: unknown = 0): DaycareDayStateView {
  const [view, setView] = useState<{ day: string; state: DaycareDayState | null; failed: boolean }>(() => ({
    day,
    state: last !== null && last.day === day ? last.state : null,
    failed: false,
  }))
  const seqRef = useRef(0)
  const dayRef = useRef(day)
  dayRef.current = day

  const refresh = useCallback(async () => {
    const target = dayRef.current
    const my = ++seqRef.current
    try {
      const state = await fetchDaycareDayState(target)
      rememberOn(state.on)
      if (my !== seqRef.current) return
      last = { day: target, state }
      setView({ day: target, state, failed: false })
    } catch {
      if (my !== seqRef.current) return
      setView((prev) => ({ day: target, state: prev.day === target ? prev.state : null, failed: wasOn() }))
    }
  }, [])

  useEffect(() => {
    void refresh()
    return () => {
      // 日を替えた・画面を閉じた後に届いた応答は捨てる
      seqRef.current += 1
    }
  }, [day, reloadKey, refresh])

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible'
    const onVis = () => {
      if (visible()) void refresh()
    }
    const t = window.setInterval(onVis, DAYCARE_STATE_REFRESH_MS)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refresh])

  const setCheck = useCallback((check: { at: string; by: number | null }) => {
    setView((prev) => {
      if (prev.state === null) return prev
      const state = { ...prev.state, check }
      last = { day: prev.day, state }
      return { ...prev, state }
    })
    // 押す前に出した読み取りが遅れて届いて、印を消さないように、読み直す（前の応答は捨てられる）
    void refresh()
  }, [refresh])

  // 日を替えた直後の1回は、前の日の内容を返さない
  const own = view.day === day
  const state = own ? view.state : last !== null && last.day === day ? last.state : null
  const failed = own && view.failed
  return {
    state,
    failed,
    // 過ぎた日の「控えが無い」（この仕組みを使い始める前の日）は、読めないのとは別（知らせない）
    unread: failed || (state !== null && state.on && state.changes === null && day >= todayIso()),
    refresh,
    setCheck,
  }
}
