// 12:30 の自動の入浴の決まりの表（段1b・見直し5回目の後・2026-12-24）。正解はサーバー（移行 0077 の private.care_auto_bath_on）。
//
// 画面（src/lib/daycare.ts の noAutoBath・comesAfterAutoBath）は、同じ決まりを端末の値から当てている。片方だけに条件を足すと、
// 入浴していないのに「済」が残る（反証4回目・5回目）。そのため、同じ表を両方の試験で全部の組み合わせに当てる:
//   ・tests/daycare-auto-contract.mjs の AU44 … 使い捨ての Postgres で、サーバーが本当にこの表のとおりに入れるか
//   ・tests/daycare-todo.test.mjs … 画面の〔休み〕→〔元に戻す〕の後が、サーバーの決まりより多く「済」を作らないか
// 相手は、その曜日の予定に入浴の印がある方1人。個人情報は置かない（値だけ）。

/** その日の承認済みの変更（s＝来る時刻）。plan: 'unread' は、その曜日の予定の時刻が読めない方（「追加」はこの時だけ当たる） */
export const BATH_CHANGES = {
  none: null,
  absent: { k: 'absent' },
  early: { k: 'time', s: '10:30', e: '15:00' },
  edge: { k: 'time', s: '12:30', e: '15:30' },
  late: { k: 'time', s: '13:30', e: '16:00' },
  extraEarly: { k: 'extra', s: '10:30', e: '15:00', plan: 'unread' },
  extraLate: { k: 'extra', s: '13:30', e: '16:00', plan: 'unread' },
}

/** 12:30 の時点の出欠の行。none＝行なし・auto＝自動の到着のまま・person＝人が入れた／確かめた到着・rest＝休み */
export const BATH_ARRIVALS = ['none', 'auto', 'person', 'rest']

/** サーバーが 12:30 に入れるか（入れる区分は、休業日なら visit・それ以外は full） */
export function serverGivesBath(change, arrival, closed) {
  if (arrival === 'rest') return false
  if (arrival === 'person') return true
  if (change === 'absent') return false
  if (change === 'late' || change === 'extraLate') return closed
  return true
}
