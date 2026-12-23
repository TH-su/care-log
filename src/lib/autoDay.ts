// 開いたまま日付をまたいだ画面を、今日へ進める（2026-12-23）。
// バイタルのシート・食事のシート・外出の開始日は、前の日のまま残り、翌朝の値を前の日の欄へ入れるおそれがあった
// （一括入力・入浴・服薬には前からある動き。こちらは日が横に並ぶ表なので、触っている最中に列がずれないよう、しばらく触っていない時だけ進める）。
import { useEffect, useRef } from 'react'
import { todayIso } from './format'

/** 日付を見直す間隔 */
export const AUTO_DAY_CHECK_MS = 60_000
/** 最後に触ってからこの時間たつまでは、日を動かさない（夜勤の入力の最中に列がずれないように） */
export const AUTO_DAY_IDLE_MS = 3 * 60_000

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

/** 表示中の日 shown を、日付が変わったら setDay で今日へ進める。isQuiet は「進めて失う・取り違える入力が無いか」 */
export function useAutoDay(shown: string, setDay: (day: string) => void, isQuiet: () => boolean): void {
  const autoDayRef = useRef(todayIso())
  const touchedRef = useRef(Date.now())
  const ref = useRef({ shown, setDay, isQuiet })
  ref.current = { shown, setDay, isQuiet }
  // 人が今日へ戻した時は、そこからまた見張る
  if (shown === todayIso()) autoDayRef.current = shown
  useEffect(() => {
    const touch = () => {
      touchedRef.current = Date.now()
    }
    const check = () => {
      const cur = ref.current
      const today = todayIso()
      const act = autoDayAction({
        shown: cur.shown,
        autoDay: autoDayRef.current,
        today,
        quiet: cur.isQuiet(),
        online: navigator.onLine !== false,
        idleMs: Date.now() - touchedRef.current,
      })
      if (act !== 'switch') return
      autoDayRef.current = today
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
      window.removeEventListener('pointerdown', touch, true)
      window.removeEventListener('keydown', touch, true)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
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
