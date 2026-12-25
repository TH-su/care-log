// デイの過去の日の書き込みを、現場（field）のログインで断る決まりの表（2026-12-24・本人指示「押しても断られるボタンの直し」）。
// 正解はサーバー: 出欠＝移行 0042・0043（到着・帰宅の時刻が変わる時だけ）／機能訓練と配置＝0046・0074（過去の日は全部）。
//
// 画面（src/lib/stoppedOps.ts の stoppedOpStuck）は、設定の「送れていない記録」で、押しても必ず断られるボタンを出さないために、同じ決まりを
// 端末の値から当てている。片方だけに条件を足すと、断られるボタンが残る・送れる件のボタンが消える。そのため、同じ表を両方の試験に当てる:
//   ・tests/daycare-contract.mjs の PD1 … 使い捨ての Postgres で、サーバーが本当にこの表のとおりに断るか（事務所・役割なしはどれも通る）
//   ・tests/daycare-todo.test.mjs … 画面の判定が、この表と1件も違わないか
// day: -1＝前の日・0＝今日。before: null＝追加。send: 送る中身（追加の時は、対象・日・冪等キーを除いた分）。個人情報は置かない（値だけ）。

const A = (over = {}) => ({ arrived_at: null, left_at: null, absent: false, absent_reason: null, note: null, ...over })
const REST = A({ absent: true, absent_reason: 'later' })
const S = (over = {}) => ({ started_at: '10:00', duration_min: 20, program: '立ち上がり', result: 'done', cancel_reason: null, cancel_note: null, instructor_id: 1, note: null, ...over })
const F = (over = {}) => ({ staff_id: 1, role: 'trainer', from_time: '09:00', to_time: '12:00', ...over })
const DEAD = { deleted_at: '2026-12-24T00:00:00Z' }

const at = (name, day, before, send, refused) => ({ table: 'daycare_attendance', name, day, before, send, refused })
const tr = (name, day, before, send, refused) => ({ table: 'daycare_training_sessions', name, day, before, send, refused })
const st = (name, day, before, send, refused) => ({ table: 'daycare_staffing', name, day, before, send, refused })

export const PAST_DAY_CASES = [
  // 出欠の追加
  at('前の日の到着を追加', -1, null, A({ arrived_at: '09:30' }), true),
  at('前の日の到着と帰宅を追加', -1, null, A({ arrived_at: '09:30', left_at: '15:30' }), true),
  at('前の日の休みを追加（時刻なし）', -1, null, REST, false),
  at('今日の到着を追加', 0, null, A({ arrived_at: '09:30' }), false),
  // 出欠の修正: 時刻が変わる
  at('前の日の帰宅を入れる', -1, A({ arrived_at: '09:00' }), { left_at: '15:30' }, true),
  at('前の日の到着の時刻を直す', -1, A({ arrived_at: '09:00' }), { arrived_at: '10:15' }, true),
  at('前の日の帰宅を取り消す', -1, A({ arrived_at: '09:00', left_at: '15:30' }), { left_at: null }, true),
  at('前の日の、時刻の入った方を休みにする', -1, A({ arrived_at: '09:00' }), { absent: true, absent_reason: 'later', arrived_at: null, left_at: null }, true),
  at('前の日の休みを、到着に直す', -1, REST, { absent: false, absent_reason: null, arrived_at: '09:00', left_at: null }, true),
  at('前の日の、時刻の入った行を取り消す', -1, A({ arrived_at: '09:00' }), DEAD, true),
  // 出欠の修正: 時刻が変わらない
  at('前の日の備考だけを直す', -1, A({ arrived_at: '09:00', left_at: '15:30' }), { note: '見本' }, false),
  at('前の日の時刻が同じままの修正', -1, A({ arrived_at: '09:00', left_at: '15:30' }), { arrived_at: '09:00', left_at: '15:30', note: '見本' }, false),
  at('前の日の、時刻の無い方を休みにする', -1, A(), { absent: true, absent_reason: 'family', arrived_at: null, left_at: null }, false),
  at('前の日の休みの理由だけを直す', -1, REST, { absent_reason: 'condition' }, false),
  at('前の日の休みを取り消す（時刻は入れない）', -1, REST, { absent: false, absent_reason: null }, false),
  at('前の日の休みの行を取り消す', -1, REST, DEAD, false),
  // 出欠の今日の分は、どれも通る
  at('今日の帰宅を入れる', 0, A({ arrived_at: '09:00' }), { left_at: '15:30' }, false),
  at('今日の、時刻の入った行を取り消す', 0, A({ arrived_at: '09:00' }), DEAD, false),
  // 機能訓練と配置: 過去の日は、何を直しても断る
  tr('前の日の機能訓練を追加', -1, null, S(), true),
  tr('今日の機能訓練を追加', 0, null, S(), false),
  tr('前の日の機能訓練の備考だけを直す', -1, S(), { note: '見本' }, true),
  tr('前の日の機能訓練を取り消す', -1, S(), DEAD, true),
  tr('今日の機能訓練を直す', 0, S(), { duration_min: 30 }, false),
  st('前の日の配置を追加', -1, null, F(), true),
  st('今日の配置を追加', 0, null, F(), false),
  st('前の日の配置を取り消す', -1, F(), DEAD, true),
  st('今日の配置を取り消す', 0, F(), DEAD, false),
]

// ── 機能訓練の、変えた欄だけの修正を、いまの行に重ねた時（0046 の check: 中止と、時間・理由の両向き） ──
// tests/daycare-training-contract.mjs の TF1（サーバーが 23514 で断るか）と、tests/daycare-todo.test.mjs（画面の trainingFixRefused）が同じ表を読む

/** いまの行（ほかの端末が変えた後） */
export const TRAINING_ROWS = {
  done: S(),
  cancel: S({ result: 'cancelled', duration_min: null, cancel_reason: 'condition' }),
  other: S({ result: 'cancelled', duration_min: null, cancel_reason: 'other', cancel_note: '見本の一言' }),
}
/** この端末が送ろうとした修正 */
export const TRAINING_PATCHES = {
  minutes: { duration_min: 30 },
  reason: { cancel_reason: 'time' },
  word: { cancel_note: '見本の別の一言' },
  wordOff: { cancel_note: null },
  note: { note: '見本' },
  start: { started_at: '11:00' },
  toCancel: { result: 'cancelled', duration_min: null, cancel_reason: 'condition', cancel_note: null },
  toDone: { result: 'done', duration_min: 20, cancel_reason: null, cancel_note: null },
}
/** 断られる組み合わせ（行/修正）。ほかの組み合わせは全部通る */
export const TRAINING_REFUSED = ['done/reason', 'cancel/minutes', 'other/minutes', 'other/wordOff']
