# carelog_0073_daycare_open_input（supabase/migrations/0073_daycare_open_input.sql）

## 2026-12-16 20:54（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0073_daycare_open_input・本文はファイルの set local lock_timeout から3つ目の関数の comment までの全文。begin・commit は道具が包むので外し、notify pgrst は流した後に execute_sql で別に流した＝SQL の中身は同じ）
- 確かめの結果: ok（流す前後で比べた物: 3関数（daycare_training_day_guard・daycare_contact_day_guard・private.daycare_auto_attendance_at）の本文の指紋が、流す前は 0046・0061・0052 の本文の値、流した後は手元の試験 DB に 0001〜0073 を当てた値と3つとも一致・実行の権限・security definer・search_path は流す前と同じ・守りのトリガは2つずつ残っている）
- 続けて行ったこと: 旗 auto_enabled_daycare_attendance を false から true にした（execute_sql・20:55）。旗 auto_enabled_daycare_leave と設定 auto_daycare_arrive_time は行を足していない（帰宅は切・到着は 9:00）
- 戻す SQL: supabase/rollback/0073_back.sql（先に旗 auto_enabled_daycare_attendance を false に戻してから、3関数を当てる前の本文に戻す。手元の試験 DB で、戻した後の指紋が流す前の本番の値と3つとも一致することを確かめた）
