# carelog_0074_daycare_past_office_again（supabase/migrations/0074_daycare_past_office_again.sql）

## 2026-12-16 21:24（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0074_daycare_past_office_again・本文はファイルの set local lock_timeout から2つ目の関数の comment までの全文。begin・commit は道具が包むので外し、notify pgrst は流した後に execute_sql で別に流した＝SQL の中身は同じ）
- 確かめの結果: ok（流す前後で比べた物: 2関数（daycare_training_day_guard・daycare_contact_day_guard）の本文の指紋が、流す前は 0073 の当てた後の値、流した後は 0073 を当てる前の本番の値（0046・0061 の本文）と2つとも一致・実行の権限・security definer・search_path は流す前と同じ・守りのトリガは2つずつ残っている・private.daycare_auto_attendance_at は 0073 のまま）
- 戻す SQL: supabase/rollback/0074_back.sql（2関数を 0073 の本文に戻す。手元の試験 DB で、戻した後の指紋が 0073 の当てた後の値と2つとも一致することを確かめた）
