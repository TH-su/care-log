// メニューの「デイ」の札「未n」（2026-12-31）: 今日 到着した方のうち、バイタルが未入力の人数を全画面で読む。
// 数え方は純関数（src/lib/daycareNavBadge.ts＝バイタル・食事の画面の「バイタル n」の札と同じ）。
//
// 速さを落とさないための決まり:
// ・起動から少し待って（NAV_BADGE_FIRST_MS）手すきの時に初めて読む。以後は5分ごと・画面が見える状態に戻った時（前に読んでから1分以上）・
//   この端末がデイの測定／到着／〔未測定〕を書いた直後だけ。隠れている間・圏外・日中の外（7:00〜19:00 の外）は読まない
// ・1回に読むのは、まず今日の到着（1本）。到着が0人ならそこで終わり（デイが休みの日は測定を読まない）。いれば測定（1本）と〔未測定〕の印（1本）
// ・変更の購読（Realtime）は足さない。ほかの端末の入力は次の読み直しで入る
// ・読めない・権限が無い時は静かに何も出さない（null）。端末（localStorage 等）に何も残さない・console に出さない
// db.ts は App.tsx と同じく引数で受け取る（最初の部品に db.ts を巻き込まない）
import { useEffect, useState } from 'react'
import { isoDate } from '../lib/format'
import {
  NAV_BADGE_EVERY_MS,
  NAV_BADGE_FIRST_MS,
  NAV_BADGE_MIN_GAP_MS,
  NAV_BADGE_CLOCK_MS,
  navBadgeHours,
  navBadgeWriteWait,
} from '../lib/daycareNavBadge'
import type { KeyedVital } from '../lib/daycare'
import type { DaycareVitalUnmeasured } from '../lib/daycareProgress'

type Db = typeof import('../lib/db')
/** 数え方の部品（初めて読む時にだけ読み込む＝最初に読み込む部品を大きくしない） */
type Count = typeof import('../lib/daycareNavCount')

/** 札の数を変える書込の表（この端末の書込の知らせ＝db.subscribeLocalWrites の表の名前） */
const BADGE_TABLES: readonly string[] = ['vitals', 'daycare_attendance', 'daycare_vital_unmeasured']

interface Snapshot {
  day: string
  arrived: number[]
  live: KeyedVital[]
  keys: string[]
  unmeasured: DaycareVitalUnmeasured[]
}

/** バイタルが未入力の人数（null＝出さない）。enabled＝読んでよい時（ログイン済みで名簿が読めた後・古い版で止まっていない） */
export function useDaycareNavBadge(db: Db, enabled: boolean): number | null {
  const [count, setCount] = useState<number | null>(null)

  useEffect(() => {
    if (!enabled) {
      setCount(null)
      return undefined
    }
    let alive = true
    let busy = false
    let again = false
    let lastAt = 0
    /** 最初の読み取りの時刻が来た（それより前は、画面に戻った時・書込の後も読みに行かない） */
    let started = false
    let snap: Snapshot | null = null
    let calc: Count | null = null
    let writeTimer: number | null = null
    let idle: number | null = null
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }

    const nowDay = (): { day: string; inHours: boolean } => {
      const d = new Date()
      return { day: isoDate(d), inHours: navBadgeHours(d.getHours() * 60 + d.getMinutes()) }
    }
    /** 読んだ控え（メモリだけ）にこの端末の送信待ちを重ねて数え直す */
    const recount = () => {
      if (!alive) return
      const now = nowDay()
      if (calc === null || snap === null || snap.day !== now.day || !now.inHours || snap.arrived.length === 0) {
        setCount(null)
        return
      }
      const s = snap
      setCount(
        calc.navVitalBlankPeople({
          day: s.day,
          arrived: s.arrived,
          live: s.live,
          keys: s.keys,
          unmeasured: s.unmeasured,
          pendingOf: (key, residentId) => db.pendingRow('vitals', { routine: false, clientKey: key, residentId, day: s.day, kind: 'observation' }),
        }),
      )
    }
    /** 札を消す（読んだ控えも捨てる） */
    const clear = () => {
      snap = null
      if (alive) setCount(null)
    }
    const read = async () => {
      if (!alive) return
      const now = nowDay()
      if (!now.inHours) {
        snap = null
        setCount(null)
        return
      }
      // 圏外になったら札を消す（古い数を出し続けない・2026-12-31 反証レビュー）。電波が戻った時に読み直す
      if (navigator.onLine === false) {
        clear()
        return
      }
      if (document.visibilityState !== 'visible') return
      if (busy) {
        again = true
        return
      }
      busy = true
      lastAt = Date.now()
      try {
        if (calc === null) calc = await import('../lib/daycareNavCount')
        const arrived = calc.arrivedResidentIds(await db.fetchDaycareAttendance(now.day))
        if (arrived.length === 0) {
          snap = { day: now.day, arrived, live: [], keys: [], unmeasured: [] }
        } else {
          const [dv, um] = await Promise.all([db.fetchDaycareVitalsForBadge(now.day), db.fetchDaycareVitalUnmeasured(now.day)])
          snap = { day: now.day, arrived, live: dv.live, keys: dv.keys, unmeasured: um.rows }
        }
        recount()
      } catch {
        // 読めない・権限が無い時は静かに札を消す（誤りを画面に出さない。次の読み直しでまた読む）
        snap = null
        if (alive) setCount(null)
      } finally {
        busy = false
        if (again && alive) {
          again = false
          void read()
        }
      }
    }

    const first = window.setTimeout(() => {
      started = true
      if (typeof w.requestIdleCallback === 'function') idle = w.requestIdleCallback(() => void read(), { timeout: 3_000 })
      else void read()
    }, NAV_BADGE_FIRST_MS)
    const timer = window.setInterval(() => void read(), NAV_BADGE_EVERY_MS)
    const onVis = () => {
      if (document.visibilityState === 'visible' && started && Date.now() - lastAt >= NAV_BADGE_MIN_GAP_MS) void read()
    }
    document.addEventListener('visibilitychange', onVis)
    const offWrites = db.subscribeLocalWrites((table) => {
      // 最初の読み取りの前（起動の直後）は読みに行かない（最初の読み取りが新しい値を読む）
      if (!BADGE_TABLES.includes(table) || !started) return
      // 読み直しは、前の読み取りから下限（15秒）が過ぎた時に1回だけ（入力が続く間に読み続けない・2026-12-31 反証レビュー）。
      // 待っている読み直しがあれば足さない（入力のたびに先へ延ばさない）。送信待ちに積んだ値は、読んだ控えに重ねてすぐ数え直す
      recount()
      if (writeTimer !== null) return
      writeTimer = window.setTimeout(() => {
        writeTimer = null
        void read()
      }, navBadgeWriteWait(Date.now(), lastAt))
    })
    // 時間外になった・日が替わった時は札を消す（通信しない。5分ごとの読み直しを待たない）
    const clock = window.setInterval(() => {
      const now = nowDay()
      if (!now.inHours || (snap !== null && snap.day !== now.day)) clear()
    }, NAV_BADGE_CLOCK_MS)
    const onOffline = () => clear()
    const onOnline = () => {
      if (started) void read()
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      alive = false
      window.clearTimeout(first)
      window.clearInterval(timer)
      window.clearInterval(clock)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      if (idle !== null) w.cancelIdleCallback?.(idle)
      if (writeTimer !== null) window.clearTimeout(writeTimer)
      document.removeEventListener('visibilitychange', onVis)
      offWrites()
    }
  }, [db, enabled])

  return count
}
