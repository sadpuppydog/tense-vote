# 英文時態辯論大賽｜手機作答

老師控制台與學生手機作答頁（不含影片）。部署在 Render，學生用自己的網路就能作答。

- 老師控制台：`/host/?key=<HOST_KEY>`
- 學生作答頁：`/vote/`（控制台的 QR 碼）
- 題目與答案：`questions.json`
- 部署設定：`render.yaml`（免費方案，啟動 `node tools/vote-server.mjs`，自動產生 `HOST_KEY`）

詳細步驟見 `雲端部署說明.txt`。
