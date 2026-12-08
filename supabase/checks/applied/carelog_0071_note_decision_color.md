# carelog_0071_note_decision_color（supabase/migrations/0071_note_decision_color.sql）

## 2026-12-08 10:49（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0071_note_decision_color・本文はファイルの begin から notify pgrst までの全文。先頭の注記の段と末尾の確かめの select は外し、確かめは流した後に execute_sql で別に流した＝SQL の中身は同じ）
- 確かめの結果: ok（流す前後で比べた物: 3関数（apply_note_edits・timeline_chunk・notes_lock_guard）の本文の指紋が、流す前は 0058・0033 の当てた後の値、流した後は手元の試験 DB に 0001〜0071 を当てた値と3つとも一致・申し送りの3列（color_hex・decision・decision_keep）と形の確かめ notes_color_hex_check と索引 notes_decision_idx がある・関数を呼べるのは今までどおり authenticated だけ・既存の申し送りの行数は変わらず、印・自由な色の付いた行は0）
- 戻す SQL: supabase/rollback/0071_back.sql（3関数を 0058・0033 の本文に戻してから索引と3列を外す）
