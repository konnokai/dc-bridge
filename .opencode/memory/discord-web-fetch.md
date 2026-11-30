---
name: discord-web-fetch
description: web_fetch 的 URL 正規化、HTML 抽取與 Obscura JavaScript 渲染；Firecrawl 後備與抓取安全邊界
---

`web_fetch`（`src/mcp-web-search-safe.js`）的 URL 正規化搬到 `src/core/web-content.mjs`。

- `normalizeWebFetchUrl(input)` 回 `{ url, expectText }`，不再是字串。
  - Google Docs/Slides 改成 `export?format=txt`；Sheets 改成 `export?format=csv` 並保留 `gid`。
  - `/d/e/...` 已發佈文件不改寫；一般網址不改寫。
  - 只有真的改寫 Google 文件才 `expectText=true`，避免 `https://example.com` 這種沒結尾斜線
    的網址被誤判成 Google export（Opus review blocker，已補測試並 live 驗證）。
- HTML：讀 og:title、og:description、site_name、image，正文優先 `main`/`article`，最多 50000 字；
  純文字回 `text` 欄位；抓不到正文時明講「只拿到標題/登入頁」。
- `fetchVerdict`（`src/core/fetch-verdict.mjs`）依 `expectText` 判斷登入頁。
- `src/safe-fetch.js` 會按 `Content-Encoding` 解壓正文（gzip/x-gzip/deflate/br）；
  不支援的編碼回 `null`，呼叫端必須明確回「無法解析」，不能把壓縮過的字節當正文。
  - bilibili 即使不送 `Accept-Encoding` 也會回 `content-encoding: gzip`，是這次修復的觸發案例。
  - 多層編碼（如 `gzip, gzip`）改 fail-closed：中間解壓器壞掉會變 uncaught exception 弄掛 MCP server，所以直接當不支援。
  - 解壓失敗時一起 destroy `res` 與解壓器，避免 socket 卡住。
  - 空正文／204／尾端截斷用 `finishFlush: Z_SYNC_FLUSH` 寬鬆處理，不會整個失敗。
  - 錯誤訊息只放白名單編碼名稱（gzip/x-gzip/deflate/br/zstd/compress/identity）或「未知」，
    去重、最多 3 個，關掉 header prompt injection。
  - deflate 只支援 zlib 包裝，不支援 raw deflate；zstd 不支援（伺服器很少回）。
- `src/core/fetch-verdict.mjs` 新增 `looksBinary()`，二進位內容回 `isError`「無法解析正文」。
- X／Twitter 貼文：先 `twitterStatusId(url)`，走 `fetchTwitterPost`（FxEmbed），不抓轉址頁；詳見 [[discord-twitter-post]]。
- Threads／Instagram／Facebook 貼文的 ebfix 與 Firecrawl fallback 見 [[discord-social-post-fetch]]。
- 文件同步：`docs/guides/DISCORD.md`。
- preset dc-chat 規則：群友丟 URL 問內容先 `view_message`，預覽沒正文才 `web_fetch`（commit 696d78c）。避免模型看到 URL 就直接 web_fetch 原網址。

### JavaScript 頁面渲染（2026-11-30）

- `web_fetch` 仍先用 `safeFetch` 直接抓。設定 `webSearch.obscuraContainer` 後，一般 HTML 2xx 頁面會再交給 Docker 裡的 Obscura；只有渲染文字比直接抓取正文長時才採用，否則保留直接結果。這包含已有部分文字的 SPA shell，不只「只有標題」的頁面。
- 非 HTML、錯誤狀態與 Google export (`expectText`) 不走 Obscura。普通 HTML 的 Obscura 失敗或結果較短時不再轉 Firecrawl；Firecrawl 保留給 shell 頁的後備。這避免短的導覽列蓋掉正文。
- 渲染結果若像機器人驗證頁會被拒絕，不能當成功正文。`scripts/test-discord-obscura.mjs`、`scripts/test-discord-web-fetch-render.mjs` 與 `scripts/test-audit-security-mcp.mjs` 覆蓋渲染命令、驗證頁、錯誤狀態及直抓正文保留。
- Obscura 以 `docker exec` 啟動，不開 CDP/MCP HTTP 服務。用 `--wait-until load` 避免 `networkidle0` 被長輪詢卡住；每個 MCP 程序最多同時渲染 2 頁，V8 heap 設 192 MB，排隊最多等 5 秒。這些限制不是跨程序的全域限制。
- 所有 HTML 2xx 都會多一次瀏覽器請求，會增加延遲與目標站負擔。不要改成所有網址只走 Obscura：API、CSV、純文字與 PDF 不適合走 HTML 渲染；直抓也保留更嚴格的逐跳 URL 檢查及失敗後備。
- Obscura 自己執行頁面 JS、解析 DNS、跟隨轉址與載入子資源，因此 SSRF 邊界由容器內的 Obscura guard 承擔；2026-11-30 實測私有網段與 metadata 位址會被擋。DSH 使用者須有 Docker 權限，這等同主機 root 權限；容器不開對外埠。詳見 `deploy/obscura/README.md`。
- 2026-11-30 部署 `8bb476e` 後，以 MCP stdio 實測 JS 幹員頁回 `source: "obscura"` 並讀到「桃金娘」。部署紀錄見 [[discord-deploy]]。

### 403／機器人驗證後備（2026-11-30）

- 設定 `webSearch.flaresolverrURL` 後，只有直接 `safeFetch` 被 `fetchVerdict` 判定為驗證頁、403 或 503 時，才呼叫 FlareSolverr。它使用 `/v1` 的 `request.get`，`maxTimeout` 為 40 秒、客戶端中止時間為 50 秒；成功結果仍經 `fetchVerdict` 檢查，再以 `source: "flaresolverr"` 回傳。失敗或仍是驗證頁時保留原本的錯誤。
- 不可相信 FlareSolverr 的 `solution.status`：上游固定回 200。只接受 JSON `status: "ok"` 且訊息為 `Challenge solved!` 或 `Challenge not detected!`；另拒絕標題明顯是 403／404／禁止存取／服務不可用等錯誤頁。正文最多 200,000 字；3 MB 限制只檢查 `Content-Length`，之後仍用 `response.json()`，不是串流硬上限。
- 呼叫 FlareSolverr 前，目標 URL 必須是 `https:443`；回傳的最終 URL 再用 `validateFetchUrl` 驗證，且不把假的 `statusCode` 傳給模型。這只檢查主文件的最終 URL；瀏覽器載入的子資源仍不經 `safeFetch`，頁面 JS 也可能把私有資源寫進 DOM，SSRF 風險仍在（見 [[discord-security-baseline]]）。
- HTTP 200 的驗證頁不交給 Obscura；`verdict.isError` 時不設定 `renderReason`。Obscura 排隊超過 5 秒回錯，不再無限等待。
- 離線測試在 `scripts/test-discord-flaresolverr.mjs` 與 `scripts/test-discord-web-fetch-render.mjs`；`scripts/test-audit-security-mcp.mjs` 保護 MCP 錯誤語意。
- 2026-11-30 實測：9to5Mac 的直抓只得到被截斷的導覽列，Obscura 可讀到正文；AppleInsider 的直抓與 Obscura 都被 Cloudflare 擋住，FlareSolverr 則取得文章 HTML。Cult of Mac 原本可正常讀取，不需新增替代來源。
- 2026-11-30 部署 `f0b0e92` 後，以 MCP stdio 實測 AppleInsider 使用 FlareSolverr、9to5Mac 使用 Obscura，兩者都回到正文。`npm run test:discord`、`npm run test:audit` 與 FlareSolverr／web-fetch 測試通過；部署見 [[discord-deploy]]。

測試：`scripts/test-discord-web-content.mjs`（離線）、`scripts/test-audit-security-mcp.mjs`。
相關：[[discord-message-preview]]、[[discord-security-baseline]]。
