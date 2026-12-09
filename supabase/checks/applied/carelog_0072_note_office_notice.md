# carelog_0072_note_office_notice（supabase/migrations/0072_note_office_notice.sql）

## 2026-12-09 09:21（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0072_note_office_notice・本文はファイルの begin から notify pgrst までの全文。先頭の注記の段と末尾の確かめの select は外し、確かめは流した後に execute_sql で別に流した＝SQL の中身は同じ）
- 確かめの結果: ok（流す前後で比べた物: 2関数（apply_note_edits・notes_lock_guard）の本文の指紋が、流す前は 0071 の当てた後の値、流した後は手元の試験 DB に 0001〜0072 を当てた値と2つとも一致・申し送りの列 office_notice と索引 notes_office_notice_idx がある・関数を呼べるのは今までどおり authenticated だけ・印の付いた行は0）
- 戻す SQL: supabase/rollback/0072_back.sql（2関数を 0071 の本文に戻してから索引と列を外す）
