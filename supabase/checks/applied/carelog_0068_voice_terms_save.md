# carelog_0068_voice_terms_save（supabase/migrations/0068_voice_terms_save.sql）

## 2026-11-29 06:45（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0068_voice_terms_save・本文はファイルの begin〜commit の間と同じ）。続けて notify pgrst, 'reload schema'
- 確かめの結果: ok（流す前後で比べた物: 流す前は public.voice_terms_save が無く、private.office_writable()・private.my_tenant() があることを確かめた。流した後は関数がある・security definer・search_path=""・authenticated だけが呼べて anon は呼べない。app_settings の守りの数（3）と指紋（5ff6e628…）・authenticated が app_settings へ直接 insert・update できないことは流す前と同じ。言い換え表の行は 0 件のまま。ファイル末尾の確かめの行が ok）
- 戻す SQL: supabase/rollback/0068_back.sql

## 2026-11-29 06:47（日本時間）
- 流した道具: apply_migration（流した時の名前: carelog_0068_voice_terms_save）
- 確かめの結果: ok（この回の確かめは上の「2026-11-29 06:45」の塊に書いた。上の見出しが移行の一覧の時刻（06:47）と2分違っていたため、care-backend の毎朝の点検が「この回の見出しが無い」と赤にしていた。この塊で流した回の見出しを足す・前の塊は書き換えない・2026-12-03）
- 戻す SQL: supabase/rollback/0068_back.sql
