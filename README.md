# 英文時態辯論大賽｜手機作答

影片播放器、老師控制台與學生手機作答頁。部署在 Render，學生用自己的網路就能作答。

- 影片播放器：`/`（播放 `Tense-Debate-Platform.mp4`，720p 網路版；影片自動帶全班投票、公布答案、片尾公布冠軍）

- 老師控制台：`/host/`
- 學生作答頁：`/vote/`（控制台的 QR 碼）
- 題目與答案：`questions.json`
- 排行榜：學生第一次打開會輸入暱稱；每題公布答案時答對加 1 分，同分並列。控制台按「🏆 公布排行榜」，大螢幕與每支手機都會顯示冠軍與名次；「清空分數」要連按兩次，用於新的一場。
- 部署設定：`render.yaml`（免費方案，啟動 `node tools/vote-server.mjs`）

詳細步驟見 `雲端部署說明.txt`。

## 兩種部署（擇一或並存）

| 主機 | 設定檔 | 網址 |
|---|---|---|
| Render（免費，閒置會休眠） | `render.yaml` | https://tense-vote.onrender.com |
| Cloudflare Workers（免費，不休眠；單檔上限 25 MB，所以只有控制台與作答頁，沒有影片播放器） | `wrangler.jsonc`、`cloudflare/worker.mjs` | https://tense-vote.<你的子網域>.workers.dev |

兩者共用 `tools/vote-core.mjs` 的投票邏輯，網頁（`host/`、`vote/`）完全相同。

### Cloudflare 部署步驟
1. 到 https://dash.cloudflare.com 註冊／登入（免費方案即可）。
2. Workers & Pages → Create → Import a repository → 連結 GitHub，選 `sadpuppydog/tense-vote`。
3. 建置指令留空，部署指令用預設的 `npx wrangler deploy`，按 Deploy。
4. 完成後網址是 `https://tense-vote.<子網域>.workers.dev`，老師控制台在 `/host/`。
之後推到 GitHub 的 `main`，Render 與 Cloudflare 都會自動更新。

選用：在 Render（或 Cloudflare）設定環境變數 `TEACHER_KEY`，播放器與控制台就會要求輸入一次老師密碼（瀏覽器會記住）；不設定就不需要密碼。
