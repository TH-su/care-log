# carelog_0069_record_history_skip_tenant_fill（supabase/migrations/0069_record_history_skip_tenant_fill.sql）

## 2026-12-07 09:43（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0069_record_history_skip_tenant_fill・本文はファイルの全文。流した後に、注記（-- の行）だけを足した＝SQL は流した本文と同じ）
- 確かめの結果: ok（流す前後で比べた物: 関数 record_history_capture の本文の指紋（流す前は 0052 の本文と同じ・流した後は 0069 の本文）・security definer・search_path・anon と authenticated の実行の権限（前後とも無し）・この関数を呼ぶトリガの数（前後とも 20））
- 戻す SQL: supabase/rollback/0069_back.sql（本文の指紋が流す前の本番と一致することを確かめた）
