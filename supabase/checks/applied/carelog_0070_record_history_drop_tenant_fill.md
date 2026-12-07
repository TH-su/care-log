# carelog_0070_record_history_drop_tenant_fill（supabase/migrations/0070_record_history_drop_tenant_fill.sql）

## 2026-12-07 09:43（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0070_record_history_drop_tenant_fill・本文はファイルの全文。流した後に、注記（-- の行）だけを足した＝SQL は流した本文と同じ）
- 確かめの結果: ok（流す前後で比べた物: 変更の記録の行数 41,167 → 2,039（消えたのは条件に合う 39,128 行だけ）・条件に合う行の残り 0。流した後に表を詰め直した（vacuum full・execute_sql で流した）＝表の大きさ 107MiB → 4MiB、データベースの全体 353MB → 247MB）
- 戻す SQL: supabase/rollback/0070_back.sql（2026-12-07 3:00 の毎晩の控えから消した行だけを戻す手順）
