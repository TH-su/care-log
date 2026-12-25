# carelog_0076_daycare_day_state（supabase/migrations/0076_daycare_day_state.sql）

## 2026-12-25 18:13（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0076_daycare_day_state・begin と commit、先頭の説明の文、本番に無い制約を外す保険の1行（drop constraint if exists）を除いた本文）
- 確かめの結果: ok（流す前後で比べた物: デイの予定・自動の到着・自動の入浴の関数の本文の指紋・security definer・search_path・説明・返す形・アプリから呼べるか。流す前の25本は手元の 0075 の形と一致、流した後の32本は手元で当てた形と一致・daycare_days の足した3列と制約1つが手元と一致・ポリシーは変わらない・旗は切）
- 戻す SQL: supabase/rollback/0076_back.sql（0077 を先に戻してから、足した関数7本を外す。列と旗の行は残す）
