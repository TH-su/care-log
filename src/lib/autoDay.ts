// 開いたまま日付をまたいだ画面を、今日へ進める（2026-12-23）。
// バイタルのシート・食事のシート・外出の開始日は、前の日のまま残り、翌朝の値を前の日の欄へ入れるおそれがあった
// （一括入力・入浴・服薬には前からある動き。こちらは日が横に並ぶ表なので、触っている最中に列がずれないよう、しばらく触っていない時だけ進める）。
import { useEffect, useRef, useState } from 'react'
import { todayIso } from './format'

/** 日付を見直す間隔 */
export const AUTO_DAY_CHECK_MS = 60_000
/** 最後に触ってからこの時間たつまでは、日を動かさない（夜勤の入力の最中に列がずれないように） */
export const AUTO_DAY_IDLE_MS = 3 * 60_000
/** 帯を出すのも、最後に触ってからこの時間たった時だけ（打っている最中に出すと表が下がり、別の行を押すため） */
export const HELD_IDLE_MS = 4_000

/**
 * 今日へ進めてよいか。進めるのは「開いた時・前に進めた時の今日」を出したままの時だけ
 * （人が選んだ過去の日・電波が無い間・入力や保存が残っている間・触った直後は動かさない）
 */
export function autoDayAction(p: {
  shown: string
  autoDay: string
  today: string
  quiet: boolean
  online: boolean
  idleMs: number
}): 'none' | 'switch' {
  if (p.shown !== p.autoDay || p.shown >= p.today) return 'none'
  if (!p.quiet || !p.online || p.idleMs < AUTO_DAY_IDLE_MS) return 'none'
  return 'switch'
}

/** 文字を打つ欄に焦点があるか（表のセルの打ちかけは、確定するまでセルの中だけにある＝画面の控えには出ない） */
function isTyping(): boolean {
  const el = document.activeElement
  return el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
}

export interface AutoDayState {
  /** 日付が変わったのに、前の日を出したままにしている（〔今日を開く〕の帯を出す） */
  held: boolean
  /** 自動で今日へ進めた（知らせの帯を出す） */
  moved: boolean
  /** 進めた知らせを閉じる */
  dismiss: () => void
  /** 前の日のまま入れる（帯をしまう。次に日付が変わるまで出さない） */
  keep: () => void
}

/** 表示中の日 shown を、日付が変わったら setDay で今日へ進める。isQuiet は「進めて失う・取り違える入力が無いか」 */
export function useAutoDay(shown: string, setDay: (day: string) => void, isQuiet: () => boolean): AutoDayState {
  const autoDayRef = useRef(todayIso())
  const touchedRef = useRef(Date.now())
  const [heldDay, setHeldDay] = useState<string | null>(null)
  const [movedDay, setMovedDay] = useState<string | null>(null)
  const keptRef = useRef('')
  const ref = useRef({ shown, setDay, isQuiet })
  ref.current = { shown, setDay, isQuiet }
  // 人が今日へ戻した時は、そこからまた見張る
  if (shown === todayIso()) autoDayRef.current = shown
  useEffect(() => {
    const touch = () => {
      touchedRef.current = Date.now()
    }
    let retry: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      clearTimeout(retry)
      const cur = ref.current
      const today = todayIso()
      const act = autoDayAction({
        shown: cur.shown,
        autoDay: autoDayRef.current,
        today,
        quiet: !isTyping() && cur.isQuiet(),
        online: navigator.onLine !== false,
        idleMs: Date.now() - touchedRef.current,
      })
      if (act !== 'switch') {
        const want = cur.shown === autoDayRef.current && cur.shown < today && keptRef.current !== `${cur.shown}|${today}`
        if (want && Date.now() - touchedRef.current < HELD_IDLE_MS) {
          retry = setTimeout(check, 1_000) // 手が止まるのを待って出す（出ている帯は消さない）
          return
        }
        setHeldDay(want ? cur.shown : null)
        return
      }
      autoDayRef.current = today
      setHeldDay(null)
      setMovedDay(today)
      cur.setDay(today)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') check()
    }
    const timer = setInterval(check, AUTO_DAY_CHECK_MS)
    window.addEventListener('pointerdown', touch, true)
    window.addEventListener('keydown', touch, true)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      clearTimeout(retry)
      window.removeEventListener('pointerdown', touch, true)
      window.removeEventListener('keydown', touch, true)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return {
    held: heldDay !== null && heldDay === shown && shown < todayIso(),
    moved: movedDay !== null && movedDay === shown,
    dismiss: () => setMovedDay(null),
    keep: () => {
      keptRef.current = `${shown}|${todayIso()}`
      setHeldDay(null)
    },
  }
}

/** 読み込みに失敗した画面を、電波が戻った時に1回だけ読み直す（「再試行」を押すまでエラーのままだった・2026-12-23） */
export function useRetryWhenOnline(failed: boolean, retry: () => void): void {
  const ref = useRef(retry)
  ref.current = retry
  useEffect(() => {
    if (!failed) return
    const go = () => ref.current()
    window.addEventListener('online', go, { once: true })
    return () => window.removeEventListener('online', go)
  }, [failed])
}
