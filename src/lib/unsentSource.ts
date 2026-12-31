// 送信待ちが24時間以上残っている事を事務所へ知らせるための、数え方の置き場（2027-01-01 代表者の決定・care-backend 統合 0296）。
// 数えて送るのは care-tools の部品 su-unsent-beat.js（右上の丸の部品 su-appnav.js が読む）の1か所だけで、この画面からは送らない。
// 渡すのは1件ずつの時刻と、読めない控えの有無だけ（氏名・記録・種類・行の番号は渡さない）。
// 部品が送るのは、端末の印（意味のない乱数）・アプリの種類（cl）・件数・いちばん古い日（日付だけ）の4つだけ。
import { queueUnsentTimes } from './db'

interface UnsentSource {
  app: 'cl'
  list: () => { ats: number[]; bad: boolean }
}

export function placeUnsentSource(): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as { SUUnsentSource?: UnsentSource }
  w.SUUnsentSource = { app: 'cl', list: queueUnsentTimes }
}
