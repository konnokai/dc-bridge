# Discord ↔ DeepSeek Harness 橋接（聊天模式）

把 Discord 的訊息接進本機 DSH：使用者在 Discord 傳訊息 → 橋接建立／沿用一個 DSH 會話 → agent 的回覆、
提問與工具審批送回同一個頻道。

只做聊天。沒有語音、黑名單學習、主動開話題、QQ 版那種十頁控制台；表情包、reactions、群友記憶、黑話學習與小型控制台見下文。

## 架構

```
Discord 訊息 ──► src/discord-bridge.js ──► DSH Web API（127.0.0.1:3080/api）
                        ▲                              │
                        └──── turn/end、提問、審批 ────┘
```

- Discord 側：`discord.js` 14（Gateway，`messageCreate`）。
- DSH 側：直接使用 `src/dsh-client.js`（Cookie 鑄造、斜線 RPC、`/api/remote.mux` 事件流）。
- QQ / SnowLuma 程式碼與測試已移除；這個 repo 只有 Discord 橋接。**不要同時對同一個 Discord
  頻道跑兩個實例**（橋接有單一實例鎖，第二個會直接退出）。

## 前置條件

1. 執行中的 DSH Web（預設 `http://127.0.0.1:3080`），而且**跟橋接同一台機器**——橋接要用
   `~/.dsh/.credentials.yaml` 的簽名金鑰在本機鑄造 Cookie。DSH 用 `--host <LAN IP>` 啟動、只監聽
   那個網卡時，`dsh.baseUrl` 直接寫那個 IP 也可以：本機網卡 IP 同樣算「本機」。
2. Node.js ≥ 26.0（交易域用內建 `node:sqlite`）。
3. 一個 Discord 應用程式與 bot token。
4. （選用）`ffmpeg`：解析度／體積太大的圖片要靠它在本地縮小。沒裝也能跑，只是大圖會被跳過並說明原因。
5. Discord Developer Portal → Bot → **Message Content Intent**。不開也能跑（見下方
   `discord.messageContentIntent`），但頻道裡只有 @bot 的訊息看得到內容。

## 安裝

```powershell
npm install

# 1) 建立 Discord 應用程式
#    https://discord.com/developers/applications → New Application → Bot → Reset Token
#    Privileged Gateway Intents → 勾 Message Content Intent（不想開就跳過，改設定見下）
#    OAuth2 → URL Generator → scopes: bot + applications.commands
#    （slash command 需要 applications.commands；只勾 bot 的話指令叫不出來）
#    bot permissions：見下方「邀請機器人」的 8 個權限（啟動後用 /invite 或控制台產生的連結最省事）
#    用產生的網址把 bot 邀進伺服器

# 2) 填 config.json（沒有就從 config.example.json 複製）
Copy-Item config.example.json config.json
#    把 config.json 的 discord.token 填成 bot token；
#    discord.ownerIds 填你自己的 Discord user id（開啟開發者模式 → 右鍵自己的名字 → 複製使用者 ID）。

# 3) 安裝 DSH 端的 dc-chat preset（含政治開放版 dc-chat-open），然後重啟 DSH
node scripts/setup-dsh.mjs

# 4) 啟動橋接
npm run start:discord
```

想在 Linux 上常駐（DSH 自己也是 pm2 管的話）：

```bash
pm2 start src/discord-bridge.js --name dc-bridge --time
pm2 logs dc-bridge
```

> `DISCORD_TOKEN` 要給**子程序**看到，`.bashrc` 裡必須是 `export DISCORD_TOKEN=...`；
> 只寫 `DISCORD_TOKEN=...` 的話互動 shell 自己看得到、node 看不到。
> pm2 會記住啟動當下的環境；改了 token 用 `pm2 restart dc-bridge --update-env`。

看到 `[discord] 已登入：<bot 名稱>` 就是成功了。

> `setup-dsh.mjs` 安裝 Discord 用的 `dc-chat` / `dc-chat-open` / `dc-learner` / `dc-trader` preset（`plugins/dc-agent-presets`）與
> `mcp-web-search-safe` / `mcp-discord` / `mcp-slang` / `mcp-trade` / `mcp-arknights` / `mcp-prts` 六個 MCP。重跑時會清掉舊版 QQ
> 遺留的 `mcp-snowluma` / `mcp-snowluma-host` 條目與 `qq-agent-presets` / `qq-mode-console` 連結；其他 profile 設定保留。
> 舊 QQ bundle 如果是實體目錄，腳本只印警告、不會遞迴刪除。
>
> `mcp-arknights` 是 stdio，直接抓一圖流的公開統計（`auth.yituliu.cn`）、幹員表與 PRTS 別名，不經過橋接、不需要金鑰；
> 拿到的是全服玩家的專精／模組分布，統計與幹員表快取在行程內（6／24 小時），抓不到時沿用舊快取；
> 別名第一次抓到就寫進 `state/arknights-aliases.json`，之後永久沿用。
>
> `mcp-prts` 是獨立的 Docker container（`ghcr.io/3akhp/prts-mcp:3.2.4`），DSH 連 `http://127.0.0.1:3011/mcp`。
> compose 在 `/root/bot/nadeko-docker/docker-compose.yml`，資料在 `prts-data` volume（掛到 `/data`），restart policy 是 `unless-stopped`。
> 先 `docker compose up -d prts-mcp`，再 `curl http://127.0.0.1:3011/health` 確認回 `{"status":"ok"}`；
> container 的 `IMAGES_ENABLED=true` 決定 `operator_artwork` 在不在。`GITHUB_TOKEN` 放在 container 的環境變數，
> 讓 GitHub API 用 authenticated 額度；沒設會吃 60 次/小時的匿名上限，SQLite 同步會失敗。
> DSH 的 MCP client 連不上會自動重連（預設最多約 2.5 分鐘）；超過才移除工具，要重啟 DSH 才會再連。
>
> 可選：`discord.prts.proxyUrl`／`proxyToken` 指向 `cloudflare/prts-artwork-cache` 的 Worker。
> Worker 用 R2 快取立繪，抓不到就回 502，橋接會 fallback 回直連；部署方式見該目錄的 `README.md`。
> 第一次抓取仍走 Cloudflare → PRTS CDN，R2 只快取成功的那一次。

## 設定（`config.json` 的 `discord` 段）

| 欄位 | 說明 |
| --- | --- |
| `token` | Bot token。留空時讀環境變數 `DISCORD_TOKEN`。**不要提交進 git** |
| `agentPreset` | 預設會話使用的 DSH preset，預設 `dc-chat`；`openPoliticsChannels` 列出的頻道改用 `dc-chat-open`。找不到就直接拒絕建會話（見「安全邊界」） |
| `workspaceTitle` | DSH 介面裡的會話歸組名稱，預設 `Discord 聊天` |
| `ownerIds` | 管理員的 Discord user id（**字串**陣列）。管理命令（含 slash command）與工具審批只認這些人 |
| `allow.guilds` | 允許的伺服器 id |
| `allow.channels` | 允許的頻道 id（討論串用自己的 id，不是母頻道） |
| `allow.users` | 允許私聊的 user id。**不影響伺服器頻道** |
| `deny.guilds` / `deny.channels` / `deny.users` | 黑名單，優先於白名單。`deny.channels` 也擋掉這個頻道底下的討論串。`deny.users` 是**管理員封鎖**（控制台或 `config.json` 編輯）：bot 完全不處理他的訊息，@bot 也一樣。`view_message` 唯讀例外（見工具說明） |
| `deny.self` | 使用者自己用 `/blacklist` 退出的名單。bot 不回他的訊息、不按他的訊息 reaction，只有他 @bot 或回覆 bot 的那一則照常處理。其他訊息仍會當頻道背景（【最近頻道訊息】標 `⊘`）送進模型，但沒叫 bot 的不進批次、不學黑話、不進每日摘要，讀歷史與搜尋也看不到。`⊘` 只代表那則訊息當時的狀態，每批 prompt 另有【黑名單現況】列出這個伺服器裡當下退出的人；解除後就不會再標。他 @bot／回覆 bot 的那一則標 ★ 並寫「可以回」，★ 優先於【黑名單現況】的 ⊘。管理員封鎖的人不能用 `/blacklist` 自己解除。控制台「白名單與媒體」卡片可以直接改這份名單 |
| `allowAllWhenEmpty` | 對應的白名單為空時是否放行，預設 `false`（全擋）。伺服器頻道只看 `guilds` / `channels`，私聊只看 `users` |
| `requireMentionInGuild` | `true`（預設）：頻道裡只有 @bot 或回覆 bot 的訊息送進模型。`false`：頻道裡所有訊息都送進模型，由模型決定要不要說話（見「自由參與」） |
| `requireMentionInChannel` | 單頻道覆寫：`{ "頻道ID": true }` = 該頻道只能 @bot；`false` = 該頻道自由參與；沒列出的頻道跟 `requireMentionInGuild`。值必須是 JSON boolean（`"false"` 字串會被拒絕）。討論串用自己的 id，**不繼承**母頻道的覆寫（跟 `allow.channels` 一樣）；私聊不受影響。沒開 `messageContentIntent` 時一律要 @bot。控制台「設定」可以用 `頻道ID=true` 一行一個編輯 |
| `chattyChannels` | 不限制發言頻率的頻道 ID 陣列（控制台「設定」可編輯）。列在這裡的頻道不看「10 分鐘送了幾則」，`【新訊息】` 前會多一段【參與度】：沒 ★ 也可以接，聊到她、拿她當梗、接著她剛說的話都算，插不上話才跳過。也允許她用 `schedule_followup` 自己排回訪開新話題（跟一般頻道一樣每天最多 6 次）。預設空（全部照一般自由參與規則） |
| `openPoliticsChannels` | 使用政治開放版人格的頻道 ID 陣列（控制台「設定」可編輯）。列在這裡的頻道**開新會話時**改用 `dc-chat-open` preset：只把 `dc-chat` 的「政治不碰」基線換成「政治可以聊」，其他工具面與語氣不變，畫圖仍不畫政治人物（見「政治開放版人格」）。已開著的頻道要 `/reset` 或 `/reload-system-prompt` 後才換；私聊不套用；討論串用自己的 ID，不繼承母頻道。預設空 |
| `batch.debounceMs` | 同一個會話收到訊息後再等多久才送出，期間的新訊息合成一批，預設 20000（500~30000）。有人 @ 或回覆 bot 的那一批改用 8 秒的短等待；這批裡的人在打字就再延一個 10 秒窗口 |
| `batch.maxWaitMs` | 一批從第一則算起最多等多久，預設 30000（1000~120000）；訊息一直進來也不會無限延後 |
| `batch.maxMessages` | 一批最多幾則，滿了立刻送出，預設 20（1~50） |
| `messageContentIntent` | 是否申請 Message Content 特權意圖，預設 `true`。設 `false` 時會強制 `requireMentionInGuild: true`（不然收不到內容） |
| `ackMessage` | 收到訊息後的立即回覆，預設空字串（關閉） |
| `maxMessageChars` | 單則訊息上限，200 ~ 2000，預設 2000 |
| `questionTimeoutMs` | 等提問／審批回答的時間，預設 300000（5 分鐘） |
| `autoCompactTokens` | 一輪結束時 context（上一次請求的 totalTokens）超過這個數，橋接就透過 DSH 的 `commands/execute` 替會話執行 `/compact`，預設 80000；`0` = 關閉（context 會一路長到模型窗口上限，才靠溢位復原壓一次）。這是唯一一層自動壓縮：preset 把 DSH 自己的自動壓縮關掉了 |
| `ttftTimeoutMs` | 模型多久沒吐出第一個 token 就取消這一輪，預設 30000（5~120 秒）；`0` = 關閉。已經開始呼叫工具就不受這個限制。`hedge` 備援也用它當最後上限 |
| `typing` | 送出「正在輸入」提示，預設 `true` |
| `sendDelayMs` | 連續送出的間隔，預設 300 毫秒 |
| `sessionDir` | 會話工作目錄，預設 `<repo>/state/discord-agents` |
| `media.enabled` | 是否把 Discord 圖片與影片（附件、貼圖、連結預覽圖）送進模型，預設 `true` |
| `media.maxBytes` | 單一附件下載上限，預設 20MB（Discord 免費帳號 2026-08 起的上傳額度）。boost 伺服器可以傳到 50／100MB，要收更大的再往上調（上限 64MB）；超過就不抓 |
| `media.maxModelBytes` | 送進模型的單張上限，預設 1MB；超過用 ffmpeg 縮圖 |
| `media.maxLongEdge` | 縮圖後的長邊上限，預設 1280（256 ~ 2048） |
| `media.maxCount` | 一則訊息與整批各最多處理幾張，預設 4（1 ~ 8）；影片抽格後算 1 張 |
| `media.timeoutMs` | 單張縮圖／影片抽格的 ffmpeg 逾時，預設 25000 |
| `media.maxVideoSeconds` | 影片只看前面幾秒，預設 60（5 ~ 120；6 格抽樣的上限就是 120 秒） |
| `tts.enabled` | 模型可以用 `send_voice` 送語音訊息，預設 `false`。不開就不會連出去 |
| `tts.baseUrl` | mlx 的後端網址（只收 `http(s)`），例如 `http://192.168.98.105:8100`；尾端的 `/` 會拿掉 |
| `tts.model` | mlx 的模型名稱，預設 `mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16`。換成 CustomVoice 模型時才能填 `voice` |
| `tts.accent` | mlx 每次合成自動接在 `instruct` 後面的口音提示，預設「標準台灣華語，咬字清楚，不要用粵語」。VoiceDesign 只給情緒時可能挑到粵語腔；留空 = 不補 |
| `tts.refAudio` | 選用：Base 模型的參考音檔路徑，**在 TTS 主機上**（不是橋接這台），要絕對路徑，例如 `/Users/konnokai/tts-server/refs/voice.wav`。要跟 `tts.refText` 一起填才會啟用聲音複製 |
| `tts.refText` | 參考音檔的逐字稿，要跟音檔內容一字不差；橋接會自動轉簡體。填了 `refAudio` 就不能留空 |
| `tts.timeoutMs` | 背景等後端合成的上限，預設 60000（5 ~ 90 秒）。150 字大約要 45 秒，再長就調高 `maxChars`／這裡；超過就送【語音失敗】 |
| `tts.maxChars` | 一句話最多幾個字，預設 150（1 ~ 1000）。超過就截斷，工具回覆會說只唸了前面多少字 |
| `tts.cooldownSec` | 同一頻道兩則語音的最短間隔，預設 30 秒（0 = 不限制） |
| `tts.maxPerTurn` | 一輪最多幾則語音，預設 1（1 ~ 5）。也一起佔「一輪 5 則」的名額 |
| `tts.channels` | 開放語音的頻道 ID；空陣列 = 全部頻道 |
| `prts.proxyUrl` | 選用：Cloudflare Worker 的網址（例如 `https://prts-artwork-cache.<account>.workers.dev`）。留空就直連 PRTS |
| `prts.proxyToken` | 選用：Worker 的 `PRTS_PROXY_TOKEN`，要跟 Worker secret 一樣；`proxyUrl` 有值時才生效 |
| `videoLinks.enabled` | 群友貼 YouTube 這類連結時，`view_message` 用 yt-dlp 附字幕逐字稿、標題章節並抽幾格畫面，預設 `false` |
| `videoLinks.ytDlpPath` | yt-dlp 的位置；留空就用 `YTDLP_PATH` 環境變數或 PATH 裡的 `yt-dlp` |
| `context.enabled` | 抓最近幾則頻道訊息一起送進 prompt，預設 `true`。自由參與時只在會話的第一批帶（之後模型本來就看得到每一則）；有人用 `/blacklist` 退出後，下一批會再帶一次，把他們的訊息補進來 |
| `context.messages` | 抓幾則，預設 12（0 = 關閉，上限 50） |
| `context.maxChars` | 上下文區塊的字數上限，預設 3000 |
| `security.blockSensitive` | 回覆含本機路徑／憑證／已知令牌時整條攔截，預設 `true`。擋下時工具錯誤會寫出命中的種類與片段（已知令牌只說「已知令牌」，不回報原文），模型改掉那一段就能重送 |
| `queue.max` | DSH 連不上時每個會話最多排幾批，預設 50 |
| `queue.retryMs` | 恢復後的重試間隔，預設 10000 |
| `emoji.enabled` | `search_emojis`、【常用表情】／【本伺服器表情】與 `:名稱:` 代換的總開關，預設 `true` |
| `emoji.dir` | 表情目錄位置，預設 `state/discord-emoji/` |
| `emoji.maxCandidates` | `search_emojis` 一次最多回幾個表情，預設 12（3~30） |
| `emoji.maxChars` | `search_emojis` 結果與【常用表情】的字數上限，預設 600（【本伺服器表情】另計，上限 2500 字） |
| `reactions.enabled` | 對「沒叫 bot」的頻道訊息偶爾加 reaction，預設 `false` |
| `reactions.probability` | 命中後實際加 reaction 的機率，預設 0.15 |
| `reactions.cooldownMs` | 同一頻道兩次 reaction 的最短間隔，預設 10 分鐘 |
| `reactions.maxPerHour` | 全域每小時上限，預設 10 |
| `reactions.minKeywordScore` | 訊息與表情目錄的最低關鍵字分數，預設 2（1 = 更積極） |
| `memory.enabled` | 群友記憶開關，預設 `false`（要在 `config.json` 明確打開） |
| `memory.maxFacts` | 每個人最多記幾條，滿了丟最舊的，預設 20（5~50） |
| `memory.maxChars` | 注入區塊的字數上限，預設 800（200~3000） |
| `memory.profiles` | 每天用背景會話把每個人的事實歸納成一句側寫，預設 `false`（多一次模型呼叫） |
| `memes.enabled` | 梗圖庫開關，預設 `true`（見「梗圖庫」）；設 `false` 就不能存、不能用 `meme:` 送 |
| `memes.max` | 每批 prompt 帶的梗圖數，預設 8（0~20） |
| `notes.enabled` | 頻道筆記開關，預設 `false`（會保存頻道文字；每天摘要會另外花 token） |
| `notes.injectMax` | 每批最多注入幾條事件筆記（不含每日摘要），預設 8（1~20） |
| `notes.maxChars` | 事件筆記注入區塊的字數上限，預設 600（100~3000）；摘要另外固定帶 1 條，不佔這個預算 |
| `notes.dailySummary.enabled` | 每天自動產生頻道摘要，預設 `false`（另開背景模型會話） |
| `notes.dailySummary.hour` | 幾點之後才做當天摘要，預設 4（bridge 主機時區，0~23） |
| `knowledge.enabled` | 群知識開關，預設 `false`（會保存頻道文字並注入 prompt） |
| `knowledge.maxChars` | 聊天時每批最多帶多少字的知識，預設 2500（300~4000）；`always` 另外算，合計 600 字 |
| `knowledge.toolMaxChars` | 工具觸發（生圖）時附加的知識上限，預設 3000（300~6000） |
| `historyArchive.enabled` | 歷史歸檔開關，預設 `false`。開了才會把頻道訊息 embed 後存進 Qdrant，並註冊 `recall_history` |
| `historyArchive.baseUrl` | Qdrant 位址，預設 `http://127.0.0.1:6333` |
| `historyArchive.embedUrl` | oMLX（或任何 OpenAI 相容）的 `/v1` 位址；`enabled: true` 時必填 |
| `historyArchive.embedModel` | embedding 模型，預設 `bge-m3-mlx-fp16`（1024 維） |
| `historyArchive.apiKey` | embedding 服務的 API key，沒有就留空 |
| `historyArchive.collection` | Qdrant 集合名稱，預設 `dc_history`；不能用別的服務的集合 |
| `historyArchive.retentionDays` | 保留幾天，預設 360（1~3650）；每天清一次 |
| `historyArchive.flushMs` / `batch` | 幾毫秒或累積幾則送一批，預設 60000／32 |
| `followup.enabled` | 回訪開關，預設 `false`（時間到了會多一個模型回合）。`chattyChannels` 裡的頻道靠它自己開新話題，關掉就只剩被動接話 |
| `ceobe.enabled` | 小刻食堂（餅）投遞開關，預設 `false`。打開後橋接每 60 秒輪詢一次，把新餅送進 `ceobe.channels` 指定的頻道會話 |
| `ceobe.channels` | 接收餅的頻道與來源：`{ "頻道ID": ["來源 unique_id", ...] }`。控制台「設定」的「小刻食堂（餅）」卡片可以勾選；第一次加入的頻道／來源只從加入後的新餅開始 |
| `sandbox.enabled` | 是否開放 `run_script`（一次性在 Docker 容器裡跑模型寫的程式），預設 `false`。橋接主機要有 Docker，image 要先 pull；見「執行程式」 |
| `sandbox.channels` | 允許執行的頻道 id（字串陣列）。只有這些頻道能跑；預設空（全關） |
| `sandbox.pythonImage` | Python 用的 image，預設 `python:3.12-alpine` |
| `sandbox.nodeImage` | Node 用的 image，預設 `node:24-alpine` |
| `sandbox.timeoutMs` | 單次執行的上限，預設 20000（5~30 秒） |
| `sandbox.maxOutputBytes` | stdout＋stderr 合計的上限，預設 8192（1~64 KB） |
| `sandbox.maxCodeBytes` | 程式碼長度上限，預設 16384（1~64 KB；MCP 工具本身再限制 32K 字元） |
| `slang.enabled` | 黑話學習開關，預設 `false`（會把頻道文字送去模型） |
| `slang.extractMinMessages` | 同一頻道累積幾則才抽一次，預設 20（5~200） |
| `slang.extractCooldownMs` | 兩次抽取的最短間隔，預設 10 分鐘 |
| `slang.maxPerDay` | 每天最多抽幾次，預設 40 |
| `slang.injectMax` | 每則 prompt 最多注入幾條已確認詞（這批訊息講到的優先），預設 8 |
| `slang.maxChars` | 注入區塊的字數上限，預設 1500 |
| `slang.maxCandidates` | 候選上限，預設 200；已確認與已拒絕不裁剪 |
| `slang.learnerPreset` | 學習會話用的 preset，預設 `dc-learner`（沒有工具、短 prompt） |
| `slang.timeoutMs` | 學習回合逾時，預設 90000 |
| `slang.jev.mode` | Jev 自動分流黑話候選的模式，預設 `"off"`。`off`／`shadow`（只記機率）／`reject`（只自動拒絕）／`auto`（也自動確認）。要 Command Code 的 Provider API 額度與 key；沒有的 fork 保持 `off` |
| `slang.jev.confirmAt` | `auto` 模式自動確認的機率門檻（0～1），預設 0.9 |
| `slang.jev.rejectBelow` | `reject`／`auto` 模式自動拒絕的機率門檻（0～1），預設 0.05；`auto` 模式必須低於 `confirmAt`，否則啟動或存檔會被擋下 |
| `trade.enabled` | 模擬股票開關，預設 `false`。開啟後才能查價、下單、看 `/portfolio` 與控制台「股盤」分頁；工具仍可能出現在模型清單，呼叫時會回「沒有開啟」 |
| `trade.allowedGuilds` / `trade.allowedChannels` | 開放交易的伺服器／頻道 id；留空＝不額外限制。下單與排行榜都看這兩份名單 |
| `trade.extraHolidays` | 額外休市日（`YYYY-MM-DD` 陣列），給颱風或臨時停市用；平日休市不會排隊下單或結算 |
| `trade.startingCash` | 新帳戶的起始資金（NT$），預設 1000000；只在第一次建立帳戶時使用 |
| `trade.maxOrderPct` | 單筆買入不得超過帳戶淨值的百分比，預設 30 |
| `trade.fees.twFeeRate` / `twTaxRate` / `twEtfTaxRate` / `minFee` | 台股手續費率、一般股票證交稅率、ETF 證交稅率與最低手續費（元），預設 0.001425／0.003／0.001／0 |
| `trade.settlement.twCheckMinutes` | 19:00 後每幾分鐘檢查一次收盤資料，預設 10 |
| `trade.settlement.twSettleAfter` | 幾點後才開始結算，預設 `19:00`（等收盤價、法人與晚報齊） |
| `trade.bot.enabled` | Bot 交易員開關，預設 `false` |
| `trade.bot.announceChannelId` | Bot 成交／未成交公告頻道 id；留空就不公告 |
| `trade.bot.maxTurnsPerDay` / `maxTradesPerDay` | Bot 每日決策／下單上限，預設 1／1 |
| `trade.bot.minIntervalMin` | 兩次決策最短間隔（分鐘），預設 60 |
| `trade.bot.maxTokensPerDay` | Bot 每日 token 上限，預設 20000 |
| `trade.bot.maxWebSearchesPerTurn` / `maxWebFetchesPerTurn` | Bot 每回合搜尋／抓取上限，預設 3／2。搜尋最多 5（跟所有會話共用的硬上限相同） |
| `trade.bot.review.enabled` | 收盤後要不要跑當日復盤，預設 `true` |
| `trade.bot.review.after` | 復盤幾點後開始，預設 `19:10` |
| `console.enabled` | 是否啟動控制台，預設 `true` |
| `console.host` | 綁定位址，預設 `127.0.0.1`。填 LAN IP（例如 `192.168.1.1`）或 `0.0.0.0` 才能從別台開 |
| `console.port` | 控制台埠，預設 `3110` |
| `console.token` | 控制台 token；留空時自動產生並寫到 `state/discord-console-token` |

> **id 一律寫字串。** Discord 的 snowflake 是 19 位數字，寫成 JSON 數字會在 `JSON.parse` 就先掉精度，
> 橋接會直接報錯而不是幫你轉。

> 另外，模型自己可以用 `ignore_user` 設一份「暫時不理」名單（`state/discord-ignore.json`，1~1440 分鐘）。
> 這份名單 @bot 也不處理，跟 `deny.users`（管理員封鎖）、`deny.self`（本人用 `/blacklist`）分開；控制台看得到。

### 模型想太久（TTFT）

- 從 `turn/start` 開始計時；`ttftTimeoutMs` 內沒收到模型的第一個串流 chunk、完整訊息或 `tool/call`，
  橋接就送 `session/cancel` 取消這一輪。直接叫 bot 的頻道會收到「想太久，先取消」的提示。
- 只要模型開始輸出或呼叫工具，計時器就停：工具跑多久都不會被這個機制取消，讓它把該輪做完。
- 自動壓縮的 `/compact` 不計時。
- 備援在 DSH 的 LLM adapter 層做（`plugins/dsh-llm-hedge`）：主線超過 `afterMs` 還沒吐出第一個
  token，就同時把同一個請求送給備援 provider；第一個 token 先到的那邊勝出，另一邊立刻 abort。
  橋接照常收 stream，不切 provider、也不重送 prompt。
- 備援只影響那一次請求；主線本來就快時完全不會打備援。已經收到第一個 token、或工具已經開始跑，
  就不會再啟動備援。
- `ttftTimeoutMs` 仍是最後上限：主線和備援都卡住時，橋接在 30 秒取消這一輪。
- `hedge` 這條 route 自己宣告 DSH 的重試政策：錯誤碼落在
  `REASONING_LIMIT`、`EMPTY_RESPONSE`、`RATE_LIMIT`、`THROTTLED`、`SERVER`、`TIMEOUT`、`TRANSPORT`
  時最多重試 3 次，同一個 step 裡所有錯誤碼共用這 3 次；不在清單裡的錯誤不走這份 policy（別的 listener
  仍可能接手，例如上下文壓縮）。DSH 的 `dsh-llm-retry` 只讀 route 宣告的 policy，不會去問主線
  provider，所以清單寫死在 `plugins/dsh-llm-hedge/lib/index.js`，換主線也不會跟著變。

`dsh` 段使用這些欄位（`baseUrl`、`provider`、`model`、`reasoningEffort`、`authToken`、`allowRemote`）。
預設是 `commandcode` / `deepseek/deepseek-v4.1-flash`（橋接的內建預設，走 DSH 的
`@mars-sea/dsh-commandcode-provider` 外掛）。實際可用的 provider/model 以 DSH 的
模型目錄為準（DSH 0.3.0 是 `models/catalog`，0.2.x 是 `session/modelCatalog`）——不在 `routableProviders` 裡的組合會讓每個回合在送出訊息前就失敗。
`dsh.authToken` 通常留空，讓橋接用 `~/.dsh/.credentials.yaml` 離線鑄造 Cookie。

要用 tail-latency 備援時，把 `provider` 設成 `hedge`、`model` 設成主線的 model id；備援的
provider/model 與門檻在控制台「供應商」卡片，存在 `config.json` 的 `dsh.hedge`，橋接會推給
DSH 的 `llm-hedge` settings 命名空間。
`hedge` provider 由 `plugins/dsh-llm-hedge` 提供，`npm run setup:discord` 會安裝並掛進 profile。
備援的 provider/model 可以跟主線不同（例如主線 `commandcode`、備援 `opencode-go`），
但兩邊的 model id 要各自填對，不能互借。

橋接把這組設定存在 `config.json` 的 `dsh.hedge`，啟動與每次 DSH 重連都會推給 `llm-hedge` 命名空間
（DSH 重啟後命名空間會回到預設，所以不能只存在 DSH 那邊）：

| 欄位 | 說明 |
| --- | --- |
| `dsh.hedge.enabled` | 開啟備援，預設 `false` |
| `dsh.hedge.afterMs` | 主線多久沒第一個 token 就並行打備援，預設 12000（3000~115000），必須比 `ttftTimeoutMs` 少 5000 以上 |
| `dsh.hedge.primaryProvider` / `primaryModel` | 主線 provider 與 model；`dsh.provider` 要同時設成 `hedge`，`dsh.model` 用這裡的 model id |
| `dsh.hedge.primaryEffort` | 主線思考強度；留空 = 不指定 |
| `dsh.hedge.fallbackProvider` / `fallbackModel` | 備援 provider 與 model |
| `dsh.hedge.fallbackEffort` | 備援思考強度；留空 = 不指定 |

`dsh.hedge` 設定不合法時（例如 `afterMs` 太接近 `ttftTimeoutMs`），橋接啟動會停用備援、
寫一行 log，並保留其他欄位讓控制台修正；不會讓橋接起不來。

聯網搜尋走 `webSearch` 段（`setup-dsh.mjs` 會把 `mcp-web-search-safe` 掛進 profile）：

| 欄位 | 說明 |
| --- | --- |
| `webSearch.provider` | `searxng`（自架）/ `deepseek` / `bing` / `auto`（DeepSeek 優先、Bing 後備） |
| `webSearch.searxngURL` | SearXNG 的 `/search` 端點，例如 `http://192.168.1.1:58918/search` |
| `webSearch.allowPrivate` | 允許 http / 私有位址（自架實例要開，預設 `false`） |
| `webSearch.maxResults` | 單次回傳幾條，預設 8 |
| `webSearch.obscuraContainer` | obscura 容器名稱，例如 `dc-bridge-obscura`；留空 = 不用。HTML 頁面會交給它用無頭瀏覽器渲染，設定在 `deploy/obscura/` |
| `webSearch.flaresolverrURL` | 自架 FlareSolverr 的根網址，例如 `http://127.0.0.1:8191`；403／驗證頁用它過 challenge。留空 = 不用 |
| `webSearch.firecrawlURL` | 自架 Firecrawl 的根網址，例如 `http://127.0.0.1:3002`；obscura 沒設定或失敗時的後備。留空 = 不用。設定在 `deploy/firecrawl/` |
| `webSearch.firecrawlApiKey` | Firecrawl 的 API key；自架預設沒有認證，留空即可 |
| `webSearch.firecrawlApiKeyEnv` | 要從環境變數讀金鑰時的名字，預設 `FIRECRAWL_API_KEY` |

SearXNG 實例必須在 `settings.yml` 的 `search.formats` 裡開啟 `json`，否則只會回 HTML（工具會明確報錯）。

FlareSolverr 是伺服器上的獨立服務，沒有放進這個 repo 的 `deploy/`；`webSearch.flaresolverrURL`
只填端點，綁定與認證由那台機器管理。

GIF 走 GIPHY，設定在 `config.json` 最外層的 `giphy` 段：

| 欄位 | 說明 |
| --- | --- |
| `giphy.apiKey` | GIPHY API key。留空時讀環境變數 `GIPHY_API_KEY`；兩邊都沒有時 `search_gifs` 直接回錯誤 |
| `giphy.rating` | 內容分級：`g` / `pg` / `pg-13` / `r`，預設 `pg` |

GIPHY 免費（beta）key 每小時 100 次 API 呼叫、`q` 最長 50 字、`limit` 最多 50；
`search_gifs` 一輪最多查 3 次，超過回 429。真的被 GIPHY 限流時也回 429，而且接下來 15 分鐘
直接擋掉、不再打 GIPHY（失敗不退回這一輪的名額，避免模型一直重試）。
GIPHY 的 API 條款另外要求：標示 **Powered by GIPHY**、不快取 API 回應或媒體、
不改寫 API 回傳的網址、不代理媒體下載（讓 Discord 直接載 GIPHY 的網址）、
不和別家 GIF 來源混在一起；API 回傳的順序不改，只丟掉網址不是 `giphy.com` https 的項目。
目前只在 bot 簡介放 `Powered by GIPHY` 文字，logo 還沒放（公開或申請 production key 前要補）。

## 用法

- **私聊**：直接把 bot 加好友，訊息全部處理（使用者要在 `allow.users` 裡，或白名單全空且
  `allowAllWhenEmpty: true`）。Discord 要求 bot 與物件至少同一個伺服器才收得到私聊，
  所以先把 bot 邀進你自己的伺服器。
- **頻道**：預設要 @bot 或回覆 bot 的訊息。`requireMentionInGuild: false` 是「自由參與」，見下一節。
  執行中可用 `/mention` 或控制台切換，不用重啟。
- 只 @bot 或只回覆 bot、沒有其他文字或附件也會送進批次（prompt 會標成「[沒有文字，只有叫你]」），不會被當成空訊息丟掉；但不算 urgent，他補下一則時整批才升成 urgent，沒補就照一般 debounce 送。
- **討論串**：視為獨立會話（用自己的 channel id），不會跟母頻道共用上下文。白名單看討論串自己的 id；
  黑名單也看母頻道，母頻道在 `deny.channels` 裡時，底下的討論串一律擋掉。

### 批次與自由參與

同一個會話的訊息不是一則一則送進模型，而是**合成一批**：收到訊息後等 `batch.debounceMs`，
期間的新訊息併進同一批；從第一則算起最多等 `batch.maxWaitMs`，滿 `batch.maxMessages` 則立刻送出。
一批只開一個 DSH 回合。

頻道裡有人 @bot 或回覆 bot 時，這一批不等滿 20 秒：從那一則起改用 8 秒的短等待，
後面補的句子照樣併進同一批，送出後才恢復 20 秒。私聊沒有 @，一律照 debounce 合批。

模型呼叫 `send_message` 送出純文字前，橋接會先看同一個觸發者有沒有還沒進模型的補句：
有就這次不送，把補句回給模型，讓它在同一個回合重新決定怎麼回（一個回合最多攔一次）。
帶圖片或貼圖的訊息不攔；補句裡的圖片照正常批次送，模型才看得到圖。

這批裡已經有訊息的人正在打字時（Discord 的 typing 事件，`GuildMessageTyping`／`DirectMessageTyping`
非特權 intent），送出時間再往後延一個 10 秒窗口，最多延到第一則之後的 `batch.maxWaitMs`。
urgent 的批次只認叫 bot 的那個人，旁人打字不會拖慢回答；送出訊息就清掉他的打字狀態。

只能 @bot 的頻道（`requireMentionInGuild: true` 或單頻道覆寫）也收補句：叫過 bot 的人 60 秒內
沒 @ 的訊息都算同一次對話，收進批次（不標 ★，模型自己決定要不要接），可以連收多則；
他還在打字就再延 10 秒，最多延到 2 分鐘。`deny.self`（自己退出）的人沒有補句窗口，
只有 @bot 那一則照常處理。多個人分別 @bot 時，每個人都各自算。

同一個會話**一次只有一批在 DSH 裡**：模型的回合還沒結束，新送出的批次先壓在橋接，
回合結束（`turn/end`）再送。原因是 DSH 的 queue 模式一個回合只接一則排隊訊息；頻道聊得比模型回得快時
（回合常要 10~35 秒），不壓住的話 DSH 的佇列只會越排越長。

普通批次會合成一筆；`/ask`、`/reload-system-prompt` 這種指令獨佔一輪，照到達順序排在普通批次之間，
不會被合併，也不會因為前面還有回合就直接拒絕。

- 壓住的訊息最多 50 則，超過時丟最舊的閒聊；★ 的訊息一定留著。丟過訊息時，prompt 會多一行
  「略過了較早的 N 則」，日誌的 `已投遞` 也會寫 `略過 N 則`。模型可以用 `read_history` 自己去翻。
- 等了 5 分鐘還沒收到 `turn/end`（事件漏了、回合卡住）就直接放行；DSH 事件流斷線也會放行，`/reset` 則直接清掉。

批次在 prompt 裡長這樣（頻道）：

```
【新訊息】（★ = 有 @你或回覆你，不代表內容在講你；#編號 用來指定要回覆、查看或按 reaction 的訊息）
#f3ab7c 阿華：今天好熱
#9qp2xm ★小明：@你 @阿華 你覺得呢 [引用 #f3ab7c 阿華：今天好熱]
小美 ↪回覆 阿華：+1
```

@bot 的那個 mention 寫成 `@你`，不是刪掉：模型才看得到自己被 @ 在哪。刪掉的話內文只剩
別人被 @ 的名字，模型會以為 ★ 標錯人而跳過（2026-11-19 實際遇過）。

這批沒有人 @ 或回覆 bot 時，標頭換成「這批沒有 ★（沒有人 @你或回覆你）」。
模型看得到的都只有橋接知道的事實：★ 只代表那則 @ 了它或回覆它，不代表內容在講它；
直接叫名字、話題提到它算不算在叫它，由 persona 判斷。

- 每一批在【新訊息】前都有一行【黑名單現況】，列出這個伺服器裡當下 `deny.self` 的成員（頻道才有；
  伺服器暱稱優先，跟作者名稱一致；只列 bot 快取得到的成員，查不到就不列，不會印 id）。
  `⊘` 只代表那則訊息當時的狀態，模型要以這一批的 `⊘` 和【黑名單現況】判斷現在能不能回；
  已退出的人 @bot／回覆 bot 時，那一行會寫「（他本人在叫你，可以回）」。
  這批有人這樣叫 bot 時，【黑名單現況】把同一個人從 ⊘ 名單移到
  「★ 優先於黑名單：…照 ★ 回」，並寫明他其他訊息（包括【最近頻道訊息】標 ⊘ 的）一樣只看不回。

- 新會話（剛建立、`/reset`、`/reload-system-prompt` 之後）的**第一批如果有 ★**，會在【發送】前多一行【開場】，提醒先看話題接不接得上；
  不強制用文字回：★ 接得上就說一句，接不上就按 reaction（persona 規定 ★ 一定要接到，不能跳過）；沒 ★ 的照 persona 工具協議，大多不接。
  第一批沒有 ★ 時不帶這行，而且開場就算用掉了，後面的 ★ 批次也不會再帶。
  只有橋接真的新建 DSH 會話才算：安靜結束（只會重帶頻道上下文）和橋接重啟（沿用 `sessions.json` 的舊會話）都不會再送【開場】。
  `/ask` 先建了會話時，它的提問不帶【開場】也不算用掉，之後第一批公開訊息照上面的規則。
  prompt 送失敗時不算用掉，下一批還會帶（一樣只有 ★ 批次才顯示）。
- 訊息裡的 `<@id>`、`<@!id>`、`<#id>`、`<@&id>` 會換成 `@暱稱`、`#頻道名`、`@身分組名`
  （名字只從這則訊息的 mention 與快取取，不打 API；查不到寫「未知」，不把數字 id 給模型。
  頻道只換同一個伺服器、而且群友看得到的名字，避免洩漏別服或私密頻道）。
  其中 @bot 的那個在【新訊息】寫成 `@你`（見上面的批次範例）；【最近頻道訊息】與歷史查詢
  這類紀錄照常寫 bot 的名字，bot 自己講的話後面另外有「（你）」。
  沒有引用內容的回覆會顯示 `↪回覆 X`；有引用內容時顯示 `[引用 #編號 X：…]`，
  `#編號` 是被引用那則的編號，模型可以拿它呼叫 `view_message` 看全文與附件。
  轉發的訊息會多一段 `[轉發] …`：轉發本身沒有文字與附件，內容在 Discord 內嵌的
  `messageSnapshots` 裡，不讀來源頻道。快照裡的 mention 一律寫「未知」
  （外層訊息沒有快照裡的人，也不拿快照去解析頻道名，免得洩漏來源伺服器的頻道）；
  快照裡 @bot 的那個直接刪掉，不寫 `@你`——那是原作者以前打的，不是轉發的人在叫 bot。
  【最近頻道訊息】、`read_history`、`search_history`、`view_message` 用同一套換法。

- 每批的【現在】後面會多一行發言頻率：「你最近 10 分鐘送了 N 則；這段時間頻道共 M 則」。
  M 少於 3 時不顯示，免得「頻道共 1 則」變噪音。
- 模型上一次送出的訊息收到 reaction 時，下一批 prompt 開頭會出現 `【你的訊息收到的反應】#編號 😂×2、:kekw:×1`（只記表情和次數，不帶按的人）。
  只出現一次，reaction 本身不會觸發模型回合。需要 `GuildMessageReactions`、`DirectMessageReactions` intent
  （非特權，程式啟動時申請）和 `Message`、`Reaction` partial。

- **`requireMentionInGuild: true`（預設）**：只有 @bot 或回覆 bot 的訊息會進批次，所以每一行都有 ★，
  模型照 persona 的規則一定會回。
- **`requireMentionInGuild: false`（自由參與）**：頻道裡允許的訊息全部進批次。沒有 ★ 的是大家在聊，
  persona 規定只有被叫名字、或對方接著 bot 剛說的同一件事才接；只有連結或圖片不接；跳過時不呼叫工具佔位，
  只有記憶、筆記工具可以用。有 ★ 的照樣要回；但如果 bot 在同一個對話串剛答過同一件事、中間已經有別人
  （含 ⊘）講話，他現在又接著問，就只按一個 reaction、不送文字，就算他標 ★、問「你」也一樣。
  - 單頻道可以用 `requireMentionInChannel` 覆寫：`{ "頻道ID": true }` = 這個頻道只能 @bot，
    `false` = 這個頻道自由參與；沒列出的頻道跟 `requireMentionInGuild`。
  - `chattyChannels` 是「這裡是來找 bot 聊天的地方」：不看 10 分鐘發言比例，`【新訊息】` 前會多一段
    【參與度】。沒 ★ 也可以接：叫她名字、聊到她、拿她當梗、有人回她剛貼的圖、問她（問全頻道也
    可以，只要還沒有人接手）。persona 的「只有兩種才接」和「只會附和就跳過」在這些頻道不適用；
    但「接著她上一則的同一件事、中間有別人插話就退出」照舊，⊘ 的人插話也算，就算對方標 ★、問「你」
    也一樣。★、⊘、安全邊界照舊。她也可以在話題收尾時自己排 `schedule_followup`（30~90 分鐘後），
    回來看到話題冷了就直接開一個新的；回訪本身會多一個模型回合，這些頻道跟一般頻道一樣每個會話每天最多排 6 次
    （計數跨重啟累計；日期用 bridge 主機時區）。
    討論串用自己的 id，**不繼承**母頻道的清單。
- **讓位閘門（先影子模式，所有頻道）**：T 回覆的正是 bot 回給他的那一則（轉發不算）、
  中間有別人（含 ⊘）插話、bot 之後也回過插話的人，而且這批最後一則還是 T，就記 log「讓位（影子）」；
  觀察後把 `src/discord-bridge.js` 的 `YIELD_GATE_SHADOW` 改成 `false`，這時才真的不送模型。
  長訊息切成幾段時，回覆任一段都算。★ 本身不擋（回覆 bot 就是 ★）；同批還有別人 @bot 時整批不擋。
  有人叫名字、回訪、系統訊息、bot 沒回過他、超過 5 分鐘，也都不擋。被跳過的批次會在下一批的
  【最近頻道訊息】補帶；跳過的批次比 `context.messages` 長時，較舊的幾則可能看不到。
- **純媒體閘門（先影子模式，只有 chatty）**：整批只有圖片／貼圖、沒有文字、也沒有 ★ 時不送模型。
- 只有批次裡有 ★ 時才會亮「正在輸入」，也只有這時才送 `ackMessage`。
- 提問的回答、非管理員 `/` 的拒絕訊息只認 ★ 的訊息；其餘文字（含 `!xxx`）就是一般聊天。
- 沒有 ★ 的那批出錯（模型不可用、DSH 拒收、回合被中止）只記日誌，不在頻道貼錯誤訊息。
- 暱稱或內文裡的 `★`、`【管理員】` 會被改寫成 `☆`、`[管理員]`，多行訊息的續行會縮排，群友沒辦法偽造標記。
- 每一批都是一個模型回合，**頻道越熱鬧花費越高**；聊得比模型回得快時，上限是「模型連續跑回合」
  （見上面的回合閘門）。先在小頻道試，搭配 `batch.debounceMs` 調整。
- **私聊**：每一則都算在叫 bot，同樣會合批。

### 指令

| 指令 | 誰能用 | 作用 |
| --- | --- | --- |
| `/reset` | bot 擁有者，或該伺服器裡有 Administrator 權限的人 | 停掉 DSH 佇列、歸檔舊會話，下一則訊息開新上下文。伺服器管理員只能重置自己伺服器裡、在白名單上的頻道；私聊只有擁有者能用 |
| `/reload-system-prompt` | bot 擁有者，或該伺服器裡有 Administrator 權限的人 | 排進這個頻道的同一條會話佇列，等目前回合結束後用那個 DSH 會話產生一段對話總結，存進 `state/discord-reload-summaries.json`，再重置會話。排隊期間的新訊息會留在 bridge，重載完成後進新會話；總結會放在新會話第一則 prompt 的開頭。**不會重啟 DSH**，新的 preset 要先由 DSH 重新載入 |
| `/status` | 管理員 | 顯示目前的 session id、會話建立時的實際 preset（改名單後若還沒重置，會多顯示「下次 X」）、通道種類；provider 是 `opencode-go`、`commandcode` 或 `hedge`（用主線 provider）時再加一行訂閱額度（見「訂閱額度」）；生圖 preset 開著時再加一行 Codex 額度 |
| `/invite` | 管理員 | 產生機器人邀請連結（含目前功能所需權限），回覆只有自己看得到 |
| `/console` | 管理員 | 回兩個連結按鈕：DSH 後台（`dsh.baseUrl`）和 bridge 控制台（含控制台 token，點了直接登入；控制台關閉時不列）。回覆只有自己看得到。連結是 `config.json` 裡的位址，通常只有區網或 `--trusted-host` 的電腦打得開；token 會經過 Discord，不要轉貼 |
| `/mention` | 管理員 | 切換 `requireMentionInGuild`（每次都 toggle：要 @bot ↔ 自由參與），立即生效並寫回 `config.json`。**所有伺服器共用**；個別頻道的 `requireMentionInChannel` 優先。沒開 Message Content 意圖時不能切換（一定得 @bot） |
| `/ask text:...` | 管理員 | 把一句話送進這個頻道對應的 DSH 會話，讓模型用它目前的上下文回答，回覆只有自己看得到。前面還有回合時會排進同一條會話佇列，不會直接拒絕；等待期間這個頻道的一般訊息排到問完才送。問題會留在會話上下文裡，之後的對話仍可能提到，這點只能靠提示詞約束。模型這一輪所有 Discord 工具都會被擋下（含讀歷史），這一輪的回答不會公開。額度與一般對話共用 |
| `/memory` | 所有人 | 列出 bot 記下的關於自己的事（群友記憶，所有伺服器共用），回覆只有自己看得到 |
| `/forget` | 所有人 | 刪除 bot 記下的關於自己的全部事（群友記憶、觸發統計與模擬股票帳戶，所有伺服器一起刪）；不影響目前頻道的對話上下文 |
| `/portfolio` | 所有人 | 查自己的模擬股票帳戶（現金、持股、損益、淨值、報酬率、待結算訂單與最近訂單）；未成交的單會附原因，回覆只有自己看得到 |
| `/blacklist` | 所有人 | 切換自己的 `deny.self`：每次執行都會切換（不在名單 → 加入，已在名單 → 移出），立即生效並寫回 `config.json`，所有伺服器共用。加入後 bot 不回你的訊息、不按你訊息的表情；沒在叫 bot 的訊息不進批次、不學黑話、不進每日摘要，但會當成頻道背景進【最近頻道訊息】（標 `⊘`），所以對話上下文不會缺。唯一例外是 @bot 或回覆 bot 的那一則照正常流程處理（那一則 `view_message`、`user_info`、讀歷史與搜尋都看得到，跟一般訊息一樣；伺服器頻道的搜尋 API 認不出回覆對象，那邊只有 @bot 的一則認得）。`view_message` 是例外：只要知道頻道 ID 與訊息 ID，這份名單（和 `deny.users`）裡的訊息照樣讀得到，只有模型自己的不理名單會擋。別人引用你的訊息時，引用內文照常附上。在 `deny.users`（管理員封鎖）裡的人不能自己解除，會回一句請找管理員。私聊仍然全擋。只能改自己，回覆只有自己看得到。別人把你的訊息轉發出去時，轉發的內容不受這份名單影響（`deny.users`、模型不理名單、頻道白名單也一樣管不到快照裡的內容） |
| 其他 `/` 開頭 | 管理員 | 只直接執行橋接支援的 `/compact`；其他 DSH 指令（`/plan`、`/goal`、`/permission`、`/export` 等）只回提示，請到 DSH Web GUI 操作。兩者都**不會送進模型** |

`/reset`、`/reload-system-prompt`、`/status`、`/invite`、`/console`、`/mention`、`/ask`、`/memory`、`/forget`、`/portfolio`、`/blacklist`
都是**已註冊的 Discord slash command**（回覆只有自己看得到）。
只用**全域指令**（不做 per-guild 註冊，否則 `/` 選單會同時出現兩份）；代價是 Discord 端最多要等一小時才生效。
橋接**沒有訊息指令**：`!reset`、`!forget` 這類文字一律當一般聊天送進模型。

- **誰看得到選單**：管理指令（`/reset`、`/reload-system-prompt`、`/status`、`/invite`、`/console`、`/mention`、`/ask`）
  都是 `default_member_permissions: Administrator`（有 Administrator 權限的人看得到）。
  Discord 沒辦法把指令選單只開給某一個人，所以用權限縮小範圍。
  這個欄位**只在伺服器裡生效**；私聊的選單每個人看得到 `/reset`、`/reload-system-prompt`、`/status`、`/forget`、`/portfolio`，能不能執行還是看下一條。
- **誰能執行**：`/reset`、`/reload-system-prompt` 認 `ownerIds`，或那個伺服器裡有 Administrator 權限的人。
  bot 開放給別人管的伺服器時，那邊的 Administrator 可以自己清掉 bot 在自己頻道的上下文，不用找 bot 擁有者。
  其他管理指令執行時只認 `ownerIds`：它們會動到所有伺服器共用的設定（`/mention`）、
  露出擁有者的後台與 token（`/console`）或額度（`/status`），伺服器管理員看得到選單也會被拒絕。

> 私聊只有 `/reset`、`/reload-system-prompt`、`/status`、`/forget`、`/portfolio` 會出現；`/reset`、`/reload-system-prompt`、`/status` 只認 `ownerIds`，其他指令只在伺服器頻道。
> DSH 的斜線指令沒有 Discord slash command 版本：管理員打字送出時，只有 `/compact` 會由橋接用 `commands/execute` 直接執行；其他指令（例如 `/plan`、`/goal`、`/export`）只會回提示，請到 DSH Web GUI 操作。兩者都不會變成使用者訊息。

非管理員對 bot 打 `/` 開頭會被拒絕，不會送進模型；打 `/compact` 會回一句只有管理員能壓縮、可到 DSH Web GUI 的壓縮控制項操作。管理員打的 `/` 開頭也一樣不會進模型：`/compact` 直接執行，其餘只回提示。沒叫 bot 的 `/` 開頭直接丟掉，不回覆也不進模型；只有管理員打的 `/compact` 例外，沒 @ 也會執行。

### 模擬股票

`trade.enabled` 打開後，玩家可以跟 bot 查台股最近收盤價、排隊買賣、看自己的模擬帳戶與排行榜；
Bot 也會用 `dc-trader` preset 在盤中自己決定要不要下一筆單。

- **A 模式**：交易日 09:00–13:30 下單只建立 `pending` 訂單，19:00 後才用當日官方收盤價結算。
  14:50 至次一交易日 09:00 收預約單，排到下一個交易日結算；13:30–14:50 不收單。
  查價顯示的是最近一次收盤價，不是盤中即時價；回覆會標 `asOf`，不要把它當成即時報價。
- **可交易範圍**：台股一般上市／上櫃普通股，官方行情查得到就能下單（不用先補白名單）；
  加上主檔內的國內成分 ETF（0050、00631L 這類；每檔在主檔寫自己的漲跌幅）。
  不開放特別股、TDR、債券 ETF、ETN、國外成分與期貨 ETF、權證、興櫃。ETF 的漲跌幅與稅率
  逐檔不同，所以 ETF 仍要留在主檔；沒設定的 ETF 不開放。美股、匯率、金額下單、
  每日 snapshots、滑價是第二階段。
  查價與下單遇到官方行情有、但不是一般普通股也不在 ETF 主檔的標的，會回「不在可交易範圍」
  並說明原因；查不到的代號才回「查不到這個股票」。
- **可交易清單**：`list_symbols` 不帶參數會回可交易範圍與 ETF 清單；帶代號、名稱或別名
  會查主檔別名與官方行情的一般普通股，查不到就回空清單。下單前先查這份清單，
  不用一支一支試；群友問「有哪些商品」也能直接回答。
- **交易資料**：`state/discord-trade.sqlite`（Node 內建 `node:sqlite`），現金、持倉、訂單、
  現金流水與 Bot 回合都在這裡；控制台「股盤」分頁唯讀，不能改餘額或持倉。
- **下單身分**：只有這一輪明確觸發 bot 的玩家能下單；`place_order` 的 `message` 要填 ★ 那則訊息的
  `#編號`。自由參與、回訪、`/ask`、重連補建都不能下單。
- **取消與未成交原因**：還沒結算的單可以用 `cancel_order` 取消（只限自己的單），但只能在該交易日
  收盤前取消；13:30 收盤後鎖定，不能看完收盤價才決定。要查單筆訂單（含舊單）用 `get_order`，
  填訂單編號。`get_portfolio` 會列出所有待結算訂單、預定結算日與保留額；等超過一個交易日仍拿不到
  收盤資料的單會自動拒絕並退回保留，被拒絕的單也會附原因（收盤漲停、休市、找不到當日收盤資料等），
  不用叫群友乾等。
- **Bot**：`trade.bot.enabled` 打開後，橋接每 5 分鐘檢查一次，盤中、間隔夠、每日次數還沒用完才開一個
  一次性會話。它只能查價、看自己的持股、讀新聞、替自己下一筆單；成交後在 `announceChannelId` 公告。
- **當日復盤**：`trade.bot.review.enabled` 打開後，19:10 後跑一次；收盤價、法人與最近交易日的重大訊息由橋接先抓，
  Bot 只補新聞，輸出 4~8 行、一行一個重點、重點數字用粗體，發到 `announceChannelId`。這一輪不能下單；
  資料 19:40 還缺就照跑並標查不到。模型若還是寫成一整段，橋接送出前會拆成一句一行；
  整段都沒有粗體時才自動把數字加粗。超過單則上限最多分兩則送出，更多內容省略並標註。
  復盤摘要會存進 `daily_reviews`，隔天 09:00 後的第一次決策會帶入當背景。
- **`/forget`**：會把玩家的模擬帳戶、持倉、訂單、現金流水與 `account_guilds` 一起刪除；Bot 帳戶不動。
  每日備份最多保留 7 份，刪除前的資料仍可能留在 `state/backups/discord-trade-*.sqlite`；
  要完全清除，備份檔也要一起刪。

> 這是模擬遊戲，不連接券商、不執行真實交易。報價來源與費率設定的細節見
> `docs/design/PLAN_STOCK.md`。

### 重載 system prompt

改過 `dsh/agent-presets/dc-chat/agent.cordis.yml` 的 persona（或任何會影響 system prompt 的 preset 內容）之後，
新的 preset 要等 DSH 重新載入 profile 或重啟才會生效。`/reload-system-prompt` **不會**自己重啟 DSH；
它會排進這個頻道的同一條會話佇列，不會因為前面還有回合就直接拒絕：

> 重啟 DSH 之後，既有會話在下一個回合就會自己換成新的 system prompt，不用另外 reload。
> 實測 2026-11-09：重啟後第一次發言，`system/message` 用 replace 換掉原本那一則（不是疊加），
> 長度跟著 persona 改動變化。`/reload-system-prompt` 只在想清掉舊對話、換一段乾淨上下文時才需要。


1. 等前面的回合結束，用目前的 DSH 會話產生一段對話總結（這是後台回合，不會貼到頻道，也不會公開）。
2. 把總結存進 `state/discord-reload-summaries.json`。摘要以 600 字為目標，硬上限 1200 字；真的超過才會截斷。
3. 停掉並歸檔舊會話（跟 `/reset` 一樣）。
4. 排隊中的頻道訊息會留在 bridge，重載完成後送進新會話；新會話的第一則一般 prompt 開頭會帶上總結，當成「最近對話的記憶」；同一份只用一次。

排隊期間送來的訊息不會被丟掉。摘要會先寫進檔案，成功後才退役；摘要失敗（模型沒回話、等不到空閒的會話、
事件流斷線、摘要檔寫入失敗）時不會清掉舊會話，排隊的訊息照舊會話處理，可以等一會兒再試。
`/reset` 是立即重置，排隊中的訊息、待用的交接摘要與排隊中的指令會直接丟棄。
清摘要時如果檔案寫入失敗，`/reset` 會回報失敗並保留會話，避免重啟後舊摘要又復活。
控制台「會話」分頁每一列的「重載提示詞」按鈕等於這個指令。

### 政治開放版人格（dc-chat-open）

`openPoliticsChannels` 列出的頻道會改用 `dc-chat-open` preset。它跟 `dc-chat` 是同一份人格與工具面，
差別只有【安全邊界】第 5 條從「政治不碰」換成「政治可以聊」，以及另外三處提到政治的句子跟著改寫：
**畫圖仍然不畫政治人物**；文字創作可以寫政治人物，但不能捏造他們的具體言行或寫成攻擊。
其他安全邊界（主機工具、情色、恐怖圖、不拿群友當素材、被帶歪）全部保留。

- 這是**另一個 preset**，不是執行期開關：DSH 的 preset 在建立會話時決定，之後不能換
  （DSH 的 `agentPreset.select` 只允許在會話還沒跑過任何回合時使用）。所以頻道名單改完，
  已開著的會話要用 `/reset` 或 `/reload-system-prompt` 才會換人格；新會話自動照名單選。
- 安裝或更新 `dsh/agent-presets/dc-chat-open/` 之後要跑 `node scripts/setup-dsh.mjs`
  並重啟 DSH，`agentPresets/list` 才看得到 `dc-chat-open`。橋接在第一次建立那個頻道的會話時才要清單，
  找不到會再重抓一次；還是找不到（或 preset 標記 `broken`）就 fail-closed、拒絕建立會話。
  頻道只會看到一句通用錯誤，preset 名稱與安裝細節只寫 log。
- 名單只看頻道 ID 本身；私聊不套用。討論串有自己的 ID，要另外列進去。
- 控制台的「白名單與媒體」卡片可以直接編輯這份名單，存檔會寫回 `config.json`。
- 回退到沒有 `dc-chat-open` 的版本前，先把這份名單清空；否則那些頻道會因為找不到 preset 而拒絕建會話（fail-closed）。
- `/reload-system-prompt` 的交接摘要原本就不寫政治內容（跟個資、健康、性向同一條），開放頻道也一樣；
  重載後政治話題的上下文不會被帶過去。
- `/status` 顯示會話建立時的**實際** preset；名單改過但還沒重置時，會多顯示「下次 X」。要真的換，用 `/reset` 或 `/reload-system-prompt`。
- `dc-chat-open` 固定以 `dc-chat` 為底；`agentPreset` 改成別的 preset 時，名單上的頻道不會套用 `agentPreset`，啟動時會在 log 警告。

### 忽略某一則訊息

在訊息開頭打 `\//`（畫面上會顯示成 `//`），橋接就整則跳過：不送進模型、不進頻道上下文、不算觸發統計、
不學黑話、不回表情，也不能當提問的答案。只有 `view_message` 例外：知道頻道與訊息 ID 就讀得到。

- Discord 客戶端會攔截 `/` 開頭的訊息並跳出指令選單，所以要打 `\//`，不能只打 `//`。
- 開頭的 `//` 也接受，方便舊訊息或從其他管道送出的內容。
- `\o/`、`\(^o^)/` 這類顏文字不會被跳過：反斜線後面一定要接 `//`。
- 只有附件、沒有文字的訊息沒有地方放標記，照常處理。
- 已經送進會話的內容，事後補標記也收不回。

### 模型自己不理的人（`ignore_user`）

模型遇到有人一直騷擾、洗頻、針對它罵，講不聽時，可以自己把那個人設進「暫時不理」名單，1~1440 分鐘
（最多一天）。跟另外兩份名單分開：

| 名單 | 誰設定 | 存在哪 | @bot 會不會處理 |
| --- | --- | --- | --- |
| `deny.users` | 管理員 | `config.json` | 不會 |
| `deny.self` | 本人用 `/blacklist` | `config.json` | 會（★ 照常，其他只當背景） |
| 模型的不理名單 | 模型用 `ignore_user` | `state/discord-ignore.json` | 不會 |

- 生效期間那個人的新訊息不進來：不進批次、不進頻道上下文、不進每日摘要、不學黑話；
  讀歷史、搜尋、`view_message` 也看不到。@bot 或回覆 bot 一樣不處理，私聊也一樣。
- 已經排進佇列、還沒投遞的那一批不會中途抽掉（入口才判斷）；要完全立即生效就等那批跑完。
- 名單依 user id、所有伺服器共用，跟 `/blacklist` 一樣；最多 200 人，滿了工具回錯誤。
- 只有模型能設，`ownerIds` 裡的管理員不能被設（工具會回錯誤）。控制台「會話」分頁看得到名單、原因與到期時間，
  也可以直接按「解除」。
- 時間到自動失效；模型也可以在名單裡那個人的訊息上用 `minutes=0` 提早解除。
- 檔案壞掉會備份成 `.corrupt-<timestamp>` 再從空的重建；重啟後名單仍然有效。

### 提問與審批

- agent 用 `ask_user_question` 提問 → 問題與選項送到頻道，**只有這一輪叫 bot 的人能回答**
  （頻道要 @bot 或回覆 bot，私聊直接打；回選項文字，或直接打自己的答案）。提問訊息會點名這些人。
  頻道裡沒有人 @bot 的那一輪，算整批有發言的人都能回答。
  其他人（包括管理員）在提問掛著時照常聊天，訊息不會被吃掉，也不能替被問的人回答。
- 沒有觸發者的回合（排程回訪、事件流重連後補建的回合）不會把提問貼到頻道，直接取消並讓模型繼續。
- agent 請求工具審批 → 只有 `ownerIds` 能回「通過 / 同意 / 允許 / 批准 / yes / y / approve / ok」或
  「拒絕 / 不同意 / 不允許 / 駁回 / no / n / reject / deny」。其他人在審批掛著時照常聊天，不會被吃掉。
- 等到 `questionTimeoutMs` 沒人回 → 橋接代替使用者取消，並在頻道說明。

## 邀請機器人

用 `/invite`（管理員）或控制台的「邀請機器人」卡片產生連結。兩邊用的是同一份權限清單：

| 權限 | 用途 |
| --- | --- |
| 查看頻道 | 讀取允許的頻道 |
| 傳送訊息 | 回覆 |
| 在討論串傳送訊息 | 在討論串裡回覆 |
| 讀取訊息歷史 | 頻道上下文、reaction 的語料 |
| 新增反應 | 偶爾加 reaction |
| 使用外部表情 | 送其他伺服器的自訂表情 |
| 建立投票 | `create_poll` |
| 附加檔案 | `send_image` 把生圖上傳到頻道；`send_voice` 的語音訊息也走這個權限 |
| 傳送語音訊息 | `send_voice` 送 Discord 語音訊息；沒有時橋接改送一般 OGG 附件 |
| 嵌入連結 | `search_gifs` 的 GIF 網址要展開才有圖 |

- scope 是 `bot applications.commands`。**`applications.commands` 不能省**，少了它 slash command 不會註冊。
- bitfield 是 `633593575885888`；不含 Administrator、Manage Guild、Manage Messages。
- 2026-10-27 加了「建立投票」，2026-10-30 加了「附加檔案」，2026-10-31 加了「嵌入連結」。之前邀請的 bot 沒有重開連結也通常能發投票（@everyone 預設有這個權限），
  但「附加檔案」不一定有；舊 bot 要重開一次 `/invite` 連結，或由管理員手動給權限。沒有「嵌入連結」時 GIF 只會是一串網址。
- 已經在伺服器裡的 bot 再開一次連結，Discord 會用新權限更新它的身分組，不會重複邀請。
- 頻道層級的權限覆蓋仍可能擋掉；邀請連結只給伺服器層級。

## 控制台

橋接啟動時會印一行：

```
控制台：http://127.0.0.1:3110/?token=<自動產生的 token>
```

頁面分成 12 個分頁。目前在哪一頁記在網址的 `#`（例如 `#usage`），重新整理會停在同一頁；
可以用滑鼠點，也可以在分頁列上用左右方向鍵切換。

- **總覽**（`#overview`）
  - **狀態**：Discord 登入、DSH 位址、preset/模型、事件流最後一幀、會話數、等待中的提問/審批，
    以及觸發對話人數（今天／總計／次數、畫圖次數與最常觸發的人）
  - **訂閱額度**：主線 provider 的額度視窗剩餘百分比與重置時間。`opencode-go` 是 5 小時 / 每週 / 每月，`commandcode` 是每月 / 5 小時 / 每週，另外多一列每月剩餘金額。`hedge` 開啟時備援 provider 另占一張卡（見「訂閱額度」）
  - **Codex 額度**：生圖 preset 有開 `allowImageGen` 時，顯示 5 小時 / 每週剩餘百分比、重置時間與重置券（見「Codex 額度」）
- **花費**（`#usage`）：token 用量與折算金額；24 小時 / 3 天 / 7 天 / 30 天走勢，點會話列展開逐輪明細
- **黑話**（`#slang`）：「黑話詞庫」和「頻道風格」兩張卡片分開列。各自可以按狀態（全部／待確認／已確認／已拒絕）過濾，
  也能搜尋詞、意思、用法（「頻道風格」是頻道、標籤、描述；不分大小寫，跟狀態過濾一起作用，搜尋筆數會反映在狀態計數上），
  每頁 20 筆、可換頁；每筆可確認、拒絕、編輯、刪除。「頻道風格」多一個頻道下拉選單（預設「全部頻道」），
  選項顯示 `#頻道名（筆數）`，橋接查不到頻道名稱時退回頻道 id，有同名頻道時後面補 id；
  頻道和狀態兩個過濾一起作用，換頻道會回到第 1 頁
- **別名**（`#aliases`）：明日方舟幹員別名（PRTS redirect）。按狀態（全部／啟用／已拒絕）過濾、搜尋別名或幹員，
  每頁 20 筆；可單筆或批次拒絕、恢復、刪除，也能手動新增（別名＋幹員正式名稱或 charId，伺服器會解析）。
  不跟 5 秒輪詢：登入後第一次載入、按分頁內的「重新整理」（或右上角重新整理）或操作後才抓。別名由 `mcp-arknights` 自動匯入與補寫，見「幹員別名」
- **對話**（`#triggers`）：誰觸發過對話、各自幾次、畫圖幾次、最後在哪個頻道、最後／第一次時間；可搜尋名稱或 user id，每頁 20 人。
  一次發言只算一次（同一回合不重複算），「畫圖」算送出生成圖片的次數；只記名字、次數與時間，不記內容
- **知識**（`#knowledge`）：群知識的候選與已確認條目；可按狀態過濾、搜尋標題／內容／觸發詞／來源，每頁 20 筆。
  每筆可確認、拒絕、編輯（標題、關鍵字、工具、範圍）、刪除；下面的新增表單貼一則訊息連結就抓原文建檔並直接生效
  （見「群知識」）
- **記憶**（`#memory`）：記了誰、記了哪些事、最後更新時間（唯讀；要刪請當事人用 `/forget`）；可搜尋名稱或 user id，每頁 20 人。
  下面「頻道筆記」卡片列出模型記的事件與每日摘要，可搜尋頻道名稱或 channel id，每頁 20 條；再下面「梗圖」卡片列出梗圖庫，
  可搜尋名稱或梗圖 id，每頁 20 張
- **會話**（`#sessions`）：頻道／伺服器名稱（私聊顯示使用者名稱）、session id、實際 preset、最後活動時間；每列有「重載提示詞」（等於 `/reload-system-prompt`）和「重置」（等於 `/reset`）。
  下面「回訪排程」卡片列出模型排的 `schedule_followup`：會話、內容、剩餘時間、到點時間，可以逐筆「取消」；
  再下面「模型自己不理的人」卡片列出 `ignore_user` 的名單：群友、原因、到期時間，可以逐筆取消
- **回饋**（`#dev-feedback`）：模型用 `submit_feedback` 送出的功能申請與意見，新的排前面。
  每筆有時間、頻道／伺服器、觸發者、當時的 DSH session、原因／需求／預期結果，以及觸發那一輪訊息的 Discord 跳轉連結；
  編輯過會標「已編輯」，從別的頻道改的會一併顯示來源；可以逐筆刪除。
  每筆右側有「複製 prompt」，會把來源、問題、需求、驗收標準與觸發訊息整理成可直接交給 coding agent 的 prompt。
  內容只存在 `state/discord-dev-feedback.json`，不會出現在頻道。
  端點：`GET /api/dev-feedback`、`POST /api/dev-feedback/delete`
- **股盤**（`#trade`）：模擬股票的持股、訂單與排行榜總覽（見「模擬股票」）
- **設定**（`#settings`）
  - **白名單與媒體**：`allow.*` / `deny.*` / `ownerIds` / `media.*` / `requireMentionInGuild`（勾選框）/
    `requireMentionInChannel`（一行一個 `頻道ID=true|false`）/ `chattyChannels` / `openPoliticsChannels`（一行一個頻道 ID）直接編輯，
    存檔後**立即生效**並寫回 `config.json`。`openPoliticsChannels` 只影響新會話，
    已開著的頻道要 `/reset` 或 `/reload-system-prompt` 才會換人格。
    沒開 `messageContentIntent` 時勾選框與頻道覆寫都鎖住（一律要 @bot）；`chattyChannels` 與 `openPoliticsChannels` 不鎖，可以先設定好
  - **功能設定**：`typing`、`sendDelayMs`、`maxMessageChars`、`ackMessage`、`autoCompactTokens`、`ttftTimeoutMs`，
    以及 `media.enabled`／`maxVideoSeconds`、`context.*`、`batch.*`、`tts.enabled`／模型／語氣／參考音／長度與冷卻、
    `security.blockSensitive`、`videoLinks.enabled`、`emoji.*`、`memes.*`、`reactions.*`、`memory.*`、
    `notes.*`（含每日摘要）、`knowledge.*`、`followup.enabled`、`slang.*`。每個功能一區（區名在左），
    欄位在區內自動排成 1～3 欄；存檔後立即生效並寫回
    `config.json`；格式與範圍由 `normalizeDiscordConfig` 驗證，錯誤會直接顯示在卡片上。
    `tts.baseUrl`、`videoLinks.ytDlpPath`、`emoji.dir` 這類會連網址或執行程式的欄位刻意只在 `config.json` 改
  - **小刻食堂（餅）**：`ceobe.enabled` 與每個頻道的來源勾選。先按「載入資料源」取得清單，再新增頻道；
    存檔後立即生效並寫回 `config.json`
  - **供應商**：主模型與備援（provider、model、reasoningEffort、`enabled`、`afterMs`）。
    備援設定存在 `config.json` 的 `dsh.hedge`，橋接啟動與 DSH 重連時推給 DSH 的
    `llm-hedge` settings 命名空間（`plugins/dsh-llm-hedge`）；主模型存回 `config.json` 的 `dsh.*`。
    模型選單可以打字篩選，資料來自 DSH 的 `models/catalog`（0.2.x 退回 `session/modelCatalog`），
    provider 與 model 成對選；目前的設定不在目錄裡時會另外標示。provider 金鑰只顯示「已輸入」／
    「未設定」，輸入新值才替換，清除是另一個按鈕；金鑰直接寫進 DSH 的 `~/.dsh/.credentials.yaml`，
    不會回傳、不會寫進日誌。主模型改了會清掉已套用的紀錄，現有會話下一批生效；備援設定下一輪生效。
    金鑰寫入後 provider 會在下一輪請求重新讀取；出現驗證錯誤時 `pm2 restart dsh`。
    控制台走 LAN 明文 HTTP 時，金鑰區會提示明文傳輸的風險。
  - **執行程式（沙箱）**：`sandbox.enabled` 與 `sandbox.channels`（一行一個頻道 ID），存檔後立即生效並寫回
    `config.json`；image、逾時與輸出上限仍在 `config.json`。image 要先在橋接主機 pull；開啟前先看「執行程式」的邊界
  - **表情目錄**：每個伺服器的表情條目數，可手動更新
  - **邀請機器人**：產生含目前功能權限的邀請連結，可開啟或複製
- **日誌**（`#logs`）：最近 200 行（記憶體 ring buffer，重啟就清空）

不做的事（跟 QQ 版控制台不同）：人格編輯、QQ 版那種模式切換。那些在 Discord 版沒有對應概念，
或需要重啟 DSH 才有意義。

> token 留空時會自動產生，存在 `state/discord-console-token`（重啟沿用）。要換 token 就刪掉那個檔，或直接在
> `config.json` 填 `console.token`。

**從別台開**：把 `console.host` 改成那台機器的 LAN IP（例如 `192.168.1.1`）或 `0.0.0.0`，重啟橋接。

> ⚠️ 綁非 loopback 等於把管理介面放到網路上，token 是唯一的門。請確認防火牆只開放給你的網段，
> 而且 token 夠長（自動產生的有 32 字元）。只用本機的話建議維持 `127.0.0.1`，再用
> `ssh -L 3110:127.0.0.1:3110 192.168.1.1` 轉進去。

## 花費看板

控制台「花費」卡片與 QQ 版共用同一份帳本程式（`src/token-ledger.js`、`src/model-prices.js`），
資料存在 `state/discord-usage.jsonl`。

- **總計是權威值**：來自 DSH `session/follow` 快照的 `tokenUsage` 投影（整條會話日誌，含橋接
  啟動前的歷史），加上基線之後的逐條增量。事件重連重送不會翻倍。
- **逐輪明細**：由 `assistant/message` 的 `usage` 折疊而來；點表格中的會話列可展開。
- **走勢圖**：24 小時 / 3 天 / 7 天 / 30 天。柱子顏色代表當時是高峰（金色，單價 ×2）或
  空閒（藍色）；圖上只畫所選時間窗，視窗外的歷史會另外列出金額。
- **歸屬**：`ch:` / `dm:` 會話按頻道分組；黑話學習會話歸 `internal:黑話學習`。歸屬第一次確定後就記在
  帳本裡：`/reset` 掉的舊會話、橋接重啟後的學習會話都留在原本的分組。從沒歸屬過的 session
  （不是橋接建的）各自顯示成 `未归属:<session 前 8 碼>`（帳本與 QQ 版共用，所以是簡體），不會混進頻道。
- **精度邊界**：投影基線只有累計值、沒有逐時明細，只能整體按快照時刻的峰谷計價；橋接
  執行期間的逐條取樣是精確的。
- **空狀態**：還沒有可歸屬的回合時會明講，不會顯示 NaN。

價目表內建 DeepSeek 官方英文頁的美元價（美元 / 百萬 token；高峰為空閒的 2 倍，中國法定節假日除外）。
要覆蓋時在 `config.json` 加 `pricing`（格式見 `config.example.json` 的 `pricing` 段），
改完重啟橋接。逐輪與基線的歷史金額是讀取時才折算，不用重算；
被淘汰的 `evict` 彙總存的是淘汰當下的金額，改價目表不會重算那部分。
2026-11 之前的人民幣舊帳本會在載入時把 `evict` 金額換成美元。

控制台端點（都要 console token）：`GET /api/usage?range=24h|3d|7d|30d`、
`GET /api/usage/turns?key=ch:<id>`、`POST /api/usage/reset`（清空帳本，不可恢復）。

## 回合紀錄

每個批次有結果時會 append 一行到 `state/discord-turns.jsonl`：模型有沒有送出訊息、被哪個閘門
擋下、這批有誰叫 bot、合併了幾則、用了哪些工具、這一輪的 token 與 TTFT。只記判斷結果與 id，
不記訊息原文或名字。

- `decision`：`sent`（有送出）、`silent`（模型有回但沒送訊息）、`skipped`（被閘門或前置條件擋下）。
- `reason`：只在 `skipped` 有值，固定是 `yield`、`media-only`、`quiet`、`ignored`、`denied`、
  `empty`、`gate`、`ask`、`system` 其中一個。
- 背景／提醒／回訪等內部提示記 `skipped/system`，不混進頻道回覆率；`error`／`aborted` 回合不寫。
- `scope` 是 `batch` 或 `message`：批次有結果的列是 `batch`；進批次前就被擋掉的單則訊息是
  `message`（例如 `ignored`、`empty`）。算 decision 比例時只看 `batch`。
- 檔案超過 20 MB 時輪替成 `discord-turns.jsonl.1`，只留一份舊檔。

## 訂閱額度

控制台預設一張額度卡片；`dsh.provider` 是 `hedge` 且 `dsh.hedge.enabled` 時，
多一張備援 provider 的卡片。`/status` 只加主線那一行。
每個視窗各剩幾 %、多久後重置，跟 Codex 額度一樣從 100% 往下扣。
上面的「花費」是橋接自己按價目表估算的；這裡是對方伺服器算的，用完會被擋的是這個數字。

- **`commandcode`**（bridge 的預設）：每月 / 5 小時 / 每週三個視窗。
  資料來源 `GET https://api.commandcode.ai/alpha/billing/credits`：
  - `windowLimits.fiveHour` / `windowLimits.weekly` 各帶 `used` / `cap`（金額，美元）與 `resetAt`，
    百分比由橋接自己算 `100 - used / cap`；`exceeded` 為 true 時標「已超限」。
  - `credits.monthlyCredits` 只給「扣到剩多少」，**沒有上限**。橋接用方案常數
    `GOAT_MONTHLY_CREDITS = 70` 當分母（`src/core/discord-usage.mjs`），卡片再把剩下的金額
    單獨列成一列「剩餘 $69.85」。官方文件寫「up to $100」是逐模型的最佳情況，實際帳號的
    5 小時 $14、每週 $35、月池 $70 都是公告值的 0.7 倍。**換方案或 Command Code 改額度時要改這個常數。**
  - key 先看環境變數 `COMMANDCODE_API_KEY`，沒有就讀 DSH 的 `~/.dsh/.credentials.yaml` →
    `refs.COMMANDCODE_API_KEY`。只讀這支端點，不帶 `orgId`（多組織帳號可能拿到別的組織，目前只有一個）。
- **`opencode-go`**：5 小時 / 每週 / 每月三個視窗。
  資料來源 `GET https://opencode.ai/zen/go/v1/usage`（跟 opencode.ai 後台的額度頁同一份資料）。
  key 先看環境變數 `OPENCODE_GO_API_KEY`，沒有就讀 DSH 的 `.credentials.yaml` → `refs.OPENCODE_GO_API_KEY`。
- 其他 provider 沒有查詢來源，卡片和 `/status` 那一行都不出現。

共同行為：

- key 只送到上面那兩個固定網址，不跟隨重新導向，不寫日誌、不進錯誤訊息。
- **快取 60 秒**：控制台每 5 秒刷新，但 60 秒內只會真的查一次；查詢失敗也快取 60 秒，不會一直重打。
- **失敗時**：卡片和 `/status` 會寫原因（沒有 key、HTTP 狀態碼、逾時、格式看不懂），不影響聊天。

控制台端點：`GET /api/quota`（回傳帶 `provider`；hedge 開啟時多一個 `fallback` 物件，前端用它畫第二張卡）。

## Codex 額度

生圖的 preset（`dc-chat`／`dc-chat-open`）有開 `generate_image`（`dc-tool-restrict.config.allowImageGen: true`）時，
控制台的「Codex 額度」卡片和 `/status` 會顯示 5 小時與每週剩餘百分比、重置時間、重置券張數。
沒有開生圖的 preset 不查額度，也不排重置 ping；沒有另外的 `config.json` 開關。

- **資料來源**：`codex app-server` 的 `account/rateLimits/read`。app-server 會自己刷新 Codex 的登入 token，
  橋接不讀 `~/.codex/auth.json`，也不跟 Codex CLI 搶刷新。
- **快取 5 分鐘**：控制台每 5 秒刷新，但 5 分鐘內只會真的開一次 app-server；查詢失敗快取 60 秒。
- **5 小時窗口**：OpenAI 的規則是「前一窗口結束後的第一則訊息」才開始新窗口。橋接在
  `primary.resetsAt + 30 秒` 送一則 `codex exec` 的 `test`（模型用最新的 Luna，讀不到模型清單才退回 `gpt-6-luna`；low reasoning、
  ephemeral、關掉 shell／檔案工具）把新窗口打開。只寫 log，不發 Discord。
- **重啟與失敗**：狀態存 `state/discord-codex-reset.json`，同一個重置時間不會重送；失敗 15 分鐘後再試。
  每週額度已滿時跳過，等每週恢復後再處理。
- **失敗時**：卡片和 `/status` 會寫原因（app-server 起不來、逾時、Codex 回錯誤），不影響聊天。
- **額度太低時暫停生圖**：5 小時剩不到 15% 或每週剩不到 5% 時，`generate_image` 直接回錯誤，
  不再開 Codex；額度恢復後（橋接下一次查到）自動再開。判斷結果寫在
  `state/discord-codex-quota.json`，畫圖外掛只認 10 分鐘內的快照；快照過期或不存在就放行。

控制台端點：`GET /api/codex-usage`。

## 表情目錄

自訂表情不是全部塞進 prompt（3~4 個伺服器、幾百個表情會吃掉幾千 token）。做法是：

1. **建目錄**（一次性／有新表情時重跑）：

   ```bash
   npm run build:emojis                    # 所有 bot 所在的伺服器
   node scripts/build-discord-emojis.mjs --guild <id> --force
   node scripts/build-discord-emojis.mjs --limit 3   # 先試 3 個
   ```

   腳本會抓每個 emoji 的圖（Discord CDN）、一次 4~5 張丟給視覺模型，讓它寫
   「外觀、情緒、使用時機、tags」，存到 `state/discord-emoji/<guildId>.json`。
   只重做新的或換圖的（sha256 比對）。

   平時不用手動跑：橋接會監聽 `emojiCreate` / `emojiUpdate` / `emojiDelete`，
   15 秒去抖後自動重掃（hash 快取只會索引變動的那幾個）。控制台「表情目錄」卡片也有
   「更新目錄」按鈕，輸出寫在 `state/emoji-build.log`。

   已離開的伺服器不會留在目錄裡：橋接登入時、被踢出伺服器時會刪掉對應的
   `state/discord-emoji/<guildId>.json`；`npm run build:emojis` 也會清掉不再存在的伺服器目錄。

   建置期間卡片會顯示「更新中…（已完成/總數）」與日誌尾巴，子程序的輸出一併進
   控制台「日誌」與 pm2 log，不用等建置結束才看得到進度。

2. **表情提示**：prompt 附兩段，同一個會話 30 分鐘最多帶一次，內容沒變就不重複帶，壓縮後清掉重帶。
   - 【常用表情】：本伺服器用過的前 5 個＋每天輪替的 3 個冷門表情（含從沒用過的）＋其他伺服器前 4 個
     （名稱＋使用時機）。只挑用過的會鎖在同一組，實測前 8 名佔全站使用 85%。冷門表情按目錄 id 排序、
     用本地日期算起點，同一天同一批。
   - 【本伺服器表情】：本伺服器其餘表情按情緒分組（好笑、無語、困惑…），只列名稱；
     分不到組的不列，已經在【常用表情】的不重複列。上限 2500 字。
   其他表情用 `mcp__discord__search_emojis` 查：當前伺服器 +6 分、名稱命中 +4、
   中文 bigram 關鍵字命中 +2，只回命中關鍵字的，最多 `emoji.maxCandidates` 個、
   受 `emoji.maxChars` 限制；query 留空就列當前伺服器的，並按群友實際使用的次數排序
   （次數存在 `state/discord-emoji-usage.json`，只計伺服器頻道裡出現過的自訂表情、
   同一則訊息同一個表情只算一次）。
   貼圖另外用 `mcp__discord__search_stickers` 查：比對名稱、說明、tags，最多 30 張；
   query 留空或沒有符合的就列出全部（一個伺服器的貼圖不多，列全部比回「沒找到」好）。
   以前兩種混在同一個工具裡，模型想找貼圖卻常只看到表情。

3. **模型輸出 `:名稱:`**，橋接在送出前換成 `<:名稱:id>`（動畫用 `<a:…>`）。目錄裡有的名稱
   都能用，不限當前伺服器；同名時當前伺服器優先。找不到就保留原文，`:名稱:` 會原樣送出，
   不會變成表情。這樣 prompt 不用塞長長的 ID，也不會抄錯。

4. **進來的表情**：群友訊息裡的 `<:名稱:id>`／`<a:名稱:id>` 會換成
   `[表情：名稱（目錄描述）]`，動畫表情會標成 `[表情：名稱（動圖；描述）]`；模型不用先查
   就看得到外觀。目錄沒有的只寫 `[表情：名稱]`。同一則訊息同一個表情只描述一次，描述裡的
   換行與括號會清掉。Unicode emoji 不動，也不另外送圖。

跨伺服器的自訂表情：bot 只要有 `USE_EXTERNAL_EMOJIS` 權限、而且是 emoji 所屬伺服器的成員，
就能送；**觀眾端不需要 Nitro 也看得到**（Nitro 限制的是使用者自己打字）。
用 `/invite` 或控制台產生的連結已包含這個權限（bitfield `633593575885888`）。
貼圖（guild sticker）才是綁伺服器的：`send_sticker` 只送當前伺服器的貼圖，私聊與別服的送不了。

### 表情反應（reaction）

有兩條路：

- **模型自己按**：`mcp__discord__add_reaction`，一輪最多 3 個；按錯或想換一個時用 `mcp__discord__remove_reaction`
  收回同一個表情，一輪最多 3 個（跟按的分開算，只能收回自己按的）。
  persona 規定戰績圖／遊戲結算／抽卡結果／排行榜截圖不要按、也不要回，被 @ 問才簡短回一句。
- **橋接自動按**（下面這段）：不呼叫模型。

自動 reaction 只看「沒有 @ bot、也沒有回覆 bot」的**頻道訊息**；
被叫到的訊息會正常回覆，不會再多加 reaction。

- 條件：訊息與目錄的關鍵字分數 ≥ `reactions.minKeywordScore`、通過 `reactions.probability`、
  該頻道距上次 reaction ≥ `reactions.cooldownMs`、全域每小時 ≤ `reactions.maxPerHour`。
- 指令、bot 自己、非允許頻道、私聊都不觸發。
- **看得到圖片的訊息不自動按**：收到當下就有圖片附件、連結預覽圖或 component media 的訊息（戰績圖、截圖、梗圖）
  先交給模型判斷，避免只憑旁邊的文字亂按。連結預覽常常晚一點才補上，那一種仍可能在補上之前就按了。
- 用的是 bridge 端的關鍵字分數，**不額外呼叫模型**，所以不會燒 token。
- 需要 **Add Reactions** 權限（`1<<6 = 64`）；`/invite` 的連結已包含。
- 只加 reaction，不回訊息；失敗（多半是權限）只記 log，不會吵使用者。

## 畫圖（選用）

大肥魚可以真的生圖，不是用文字形容畫面。這條路要另外裝兩樣東西：

1. DSH profile 裝 [`dsh-generate-image`](https://github.com/zemul/dsh-generate-image)：它把本機 Codex CLI 的 `image_gen` 包成 `generate_image` 工具。
   ```sh
   dsh plugin --profile web add github:zemul/dsh-generate-image
   ```
   `node scripts/setup-dsh.mjs` 會檢查 profile；沒裝就印一行警告，不會自動連網安裝。
2. 本機 Codex CLI 已登入（`codex` 跑一次）。生圖走 Codex 額度，不用另外的 API key。

生圖的 Codex 用 `--ignore-user-config`，所以 `~/.codex/config.toml` 的 `model` 不會生效。外掛會讀 `$CODEX_HOME`（預設 `~/.codex`）的 `models_cache.json`，挑版本號最大的 Luna（2026-11-19 是 `gpt-6-luna`，之後出現 `gpt-6.2-luna` 會自動換；只收 `visibility: list`），再用 `-c model=` 指定；讀不到清單才退回 `gpt-6-luna`。

流程：

- 有人說「畫一張…」「幫我畫…」，persona 叫模型呼叫 `generate_image`。呼叫後工具立刻回「已開始」，
  生圖在背景跑，不佔用會話；同一個會話的其他訊息照常處理。
  要動圖（「畫一張 GIF」「做個動圖」）時同一個呼叫多帶 `animated: true`。
  外掛會先問 Codex 有沒有 `image_generation_animation`，沒有就回錯誤；有的版本才把 prompt 補成
  明確要求短循環動畫，並用 Codex 的 GIF 輸出。CLI 有 feature 不代表帳號能畫：
  後端回 `GIF output is not enabled for this request` 時是這條 Codex OAuth 路不支援 GIF，照實說這次沒畫成、可以先用靜態圖。
  畫自己（「畫一張你的圖」）時 `inputImage` 填 `"self"`；
  畫別的 AI 娘時填角色代號（`glm`、`gpt`、`ernie`、`qwen`、`kimi`、`doubao`、`minimax`、`grok`、`gemini`、`claude`），
  打中文名也可以。一張圖有多個角色時用逗號串起來（`self,claude`），最多 4 個。畫一般插畫時不要填。
- 群友可以帶自己的圖當參考圖。附件在 prompt 裡標成 `[圖 #k7f3ab/1]`（那則訊息的第 1 張），
  要改成圖或畫合照時 `inputImage` 填 `"ref:#k7f3ab/1"`，可以跟角色代號混用
  （`"self,ref:#k7f3ab/1"`）。總共最多 4 張，其中使用者圖最多 2 張。
  外掛在工具呼叫當下才向橋接要圖（`POST /imageRef`），所以「回覆一張圖再叫它畫」、
  「先貼圖、下一句才叫它畫」都行；只拿得到這個頻道看得到的訊息（含轉發進來的內容），
  原作者刪掉就拿不到；橋接重啟後，還沒重新出現在 prompt 裡的舊 `#編號` 會查不到（見下面「#編號」）。
  `discord.media.enabled` 關掉時這條路直接拒絕。
  只收 PNG／JPEG／WebP：GIF 與影片不行（GIF 一律不收，靜態的也一樣）。
  參考圖來源不只附件：貼圖、component 媒體、連結預覽（X／YouTube／一般網頁的預覽圖），
  以及 `view_message` 從 X 貼文另外抓回來的圖片都行。編號順序是附件 → 貼圖 → component
  → 連結預覽 → X 貼文圖片；`view_message` 的輸出直接列出每一張的「生圖參考：圖 N = ref:#編號/張數」。
  X 貼文圖片的網址只存在記憶體，橋接重啟後要再 `view_message` 一次才會補回來。
  編號用 view 當下抓到的完整貼文圖片清單算，不會因為哪張下載逾時或被去重而換位置；
  但訊息的圖片張數在兩次查看之間變了（例如連結預覽補上或被收起來），
  舊編號會直接拒絕並請模型再看一次，不會靜默指到別張。
  訊息改過時標記會變成 `[圖 #k7f3ab/1][已編輯]`，模型就知道張數或順序可能跟之前看到的不一樣，
  不確定會先 `view_message` 再看一次。
- `plugins/dc-agent-presets/dc-draw-image.mjs` 在執行前改寫參數：角色代號換成對應的
  `assets/ai-chan-sheets/<角色>/便于查看/横版完整设定图_01_三视图_查看用.jpg`（多個角色就換成多張），`outputDir` 固定 `state/discord-images`。
  模型填路徑或亂填角色名一律拒絕；有指定角色時再補一句英文，要求維持每張設定圖的臉、髮色、服裝與配件。
  11 個角色的代號、中文名與資料夾對照在 [assets/ai-chan-sheets/README.md](../../assets/ai-chan-sheets/README.md)。
- GIF 是選用：只有 Codex 的 `features list` 出現 `image_generation_animation` 時，
  外掛才會在該次生圖加 `--enable image_generation_animation`，讓 `image_gen` 自己回傳動畫。
  0.167 為止的穩定版都沒有這個 feature；0.168.0 起有，伺服器的 0.170.0 實測看得到。
  CLI 有 feature 不等於畫得出來：伺服器是 ChatGPT 登入（Codex OAuth），2026-11-19 用 0.170.0 實測，
  後端回 `GIF output is not enabled for this request`；官方 Images API 文件寫 GIF 需要該模型的 GIF preview 權限，
  Codex OAuth 這條路目前沒開（openai/codex#59890）。所以 ChatGPT 登入時 `animated: true` 直接拒絕、
  不 spawn Codex；要畫 GIF 得改用 API key 的 Images API（橋接目前沒接）。
  輸出檔名是 `.gif` 時，`send_image` 跟一般圖片一樣直接上傳；GIF 當生圖參考圖仍然不收。
  更新 Codex 後要重啟 DSH，外掛才會重新偵測 feature。
- 生圖用的 Codex 是受限版本：關掉 `shell_tool`、`unified_exec` 與 `view_image`，工作目錄在 `state/discord-imagegen-work`。
  `codex-imagegen-wrapper.mjs` 拿掉 adapter 的 `-s`，改用 permission profile：`:root=read`、`/mnt=deny`（沒有 write 規則）；
  所以 `/mnt` 底下的掛載讀不到，其他本機路徑也一樣是唯讀。
  prompt 裡有 URL、絕對路徑、`../`、`.dsh`、`credentials.yaml`、`discord-agent.json` 或明顯的指令字樣會被拒絕；
  這是第二層，真正的邊界是 shell/exec/view_image 關閉與 permission profile。
- 畫好後外掛會把一則【生圖完成】提示（含圖片路徑）送回同一個會話，模型再用 `mcp__discord__send_image` 送圖：
  `file` 填提示裡的 `path`，`content` 可以帶一句話。
  橋接只認 `state/discord-images` 裡的檔名，會檢查是不是真的圖片、有沒有超過 10MB；不是就回錯誤，不會把主機其他檔案送出去。
- 生圖中要取消（參數填錯、改變主意）：模型呼叫 `mcp__discord__cancel_image`，橋接把這個頻道還在跑或排隊中的
  生圖工作全部刪掉；外掛下一次 poll（最多 15 秒）收到 cancel 就中止 Codex，不會再收到【生圖完成】或失敗通知。
  群組頻道裡有人喊停，會連別人正在畫的一起取消。
- 有人問「畫好了沒」：模型用 `mcp__discord__job_status` 查這個頻道的背景工作（生圖與語音）。
  生圖只回「排隊或生成中、開始多久、最後回報幾秒前」；橋接看不到 Codex 內部的進度，也不知道前面還排幾張。
- 開始與完成記在 `state/discord-image-jobs.json`（原子寫、權限 0600）。橋接重啟時外掛還在本來的 DSH 行程裡，
  重啟後 poll 會接回同一個工作，完成提示照樣送回會話。
- 這個目錄只留最近 100 張，舊的會自動刪掉。bot 需要 **Attach Files** 權限（`/invite` 的連結已包含）。
- 使用者參考圖是單次生圖的暫存檔（`state/discord-imagegen-refs/<工作>/`），工作結束就刪；
  沒有長期副本，所以 `/reset`、`/reload-system-prompt` 不用另外清。DSH 重啟時被砍掉的孤兒目錄
  最多留 6 小時，之後由下一個生圖工作或下次載入時清掉。
- 額度太低時暫停：5 小時剩不到 15% 或每週剩不到 5% 時，`generate_image` 會直接拒絕並說明原因；
  額度恢復後自動再開（見「Codex 額度」）。

限制：

- 一張要 1~3 分鐘，背景進行。persona 會先送一句「等我一下」再畫；不要主動畫，也不要一次畫好幾張。
  生圖引擎同一時間只跑一張（Codex 的 `generated_images` 共用），其他排隊，但排隊不會卡住會話。
- `/reset` 會取消這個會話還在跑或排隊的生圖工作（背景工作每 15 秒問橋接一次，最多 15 秒內停掉）。
  橋接重啟不影響生圖：工作存在 `state/discord-image-jobs.json`，重啟後外掛的 poll 會接回同一個工作。
  外掛連不上橋接時最多等 3 分鐘才放棄；橋接超過 2 分鐘沒收到某個工作的進度，會送一則【生圖失敗】，
  不會再無聲消失。DSH 重啟時 Codex 工作會跟著消失，但一樣會在約 2~3 分鐘後收到失敗通知。
- DSH 和橋接要在同一台機器：`send_image` 是用本機路徑讀 `state/discord-images`，不是把圖上傳到別台。
- 情色、血腥、恐怖、真實人物攻擊、政治人物照【安全邊界】不畫。真人照片只能改畫成插畫／卡通風格，
  不做寫實合成。恐怖圖一律不畫：恐怖、獵奇、噁心、jump scare、靈異照片感、擬真怪異人形（瘦到見骨、
  傷口、扭曲比例）都算，卡通／插畫／meme 風格也一樣；GIF、梗圖、參考圖同樣不行。被明確要求就回
  「這個我不畫」，對方完全改成別的題目再要才照畫；聊天聊到恐怖作品不算。
  群裡有人說「不舒服」「不想看」「要洗眼」或有人提到要關掉繪圖工具時，那是抱怨不是誇獎：模型會停手、
  取消還在跑的生圖、不補畫，已經畫好但不該送的那張也不送。對方一路加碼（醜 → 恐怖 → 更恐怖）時，
  每一階都重新判斷，不沿用上一張的結論。
- 設定圖是外部作品：角色形象出自 ZipZipPipe，補全由 lmy414 做的，授權 **CC BY-NC-SA 4.0（非商業）**。
  來源、署名與授權全文見 [assets/ai-chan-sheets/README.md](../../assets/ai-chan-sheets/README.md)。

## 語音回覆（選用）

模型可以呼叫 `mcp__discord__send_voice`，把一句話說成 Discord 的語音訊息。這是工具，不是自動裝飾：
不呼叫就不會有聲音，每輪上限與冷卻都在 `discord.tts` 裡調。

- 合成在背景跑：`send_voice` 通過開關、頻道、冷卻、每輪上限與安靜檢查後，橋接先貼一句
  「正在生成語音」就立刻回「已開始」，不佔用會話。合成好會把【語音完成】（含 job id）排進同一個會話，
  模型再用 `mcp__discord__send_voice_file` 送出；失敗送【語音失敗】，模型改用 `send_message`。
- 背景語音工作只存在記憶體，最多等 10 分鐘；`/reset` 會連工作與預告一起清掉，橋接重啟就重來。
  同一個頻道同時只合成一則：上一則還在合成時再呼叫 `send_voice` 會回 409。
- 橋接沒有全域語音佇列：每個頻道各自直接打 TTS 後端，只有同頻道的冷卻與每輪上限。
  多個會話同時合成時，排隊或合批由 mlx_audio 決定（依版本與是否用 `refAudio` 而定）；
  `tts.timeoutMs` 是背景合成的上限，超過就送【語音失敗】。

### 本機 mlx_audio（Apple Silicon，MLX）

後端是 Mac mini 上的 [mlx-audio](https://github.com/Blaizzy/mlx-audio)：

```bash
# Mac mini，Python 3.10+ 的獨立環境
uv tool install "mlx-audio[server]"
mlx_audio.server --host 0.0.0.0 --port 8100
```

- 8000 常常被其他本機服務（例如 omlx-server）佔用；換埠時 `tts.baseUrl` 要一起改。
- 第一次呼叫 `/v1/audio/speech` 時才下載模型（Qwen3-TTS 1.7B 約 3.5GB），之後快取在 `HF_HOME`。
  這台的 `run.sh` 把 `HF_HOME` 指到 `~/tts-server/hf`；要手動預抓模型時記得帶同一個 `HF_HOME`，不然會下載到別的位置。
- 橋接用 `POST /v1/audio/speech` 要 WAV，再用 ffmpeg 轉 OGG/Opus 32k 單聲道；
  波形與長度一起算好，交給 Discord 的 `IsVoiceMessage` flag。
- `lang_code` 要送全名（`Chinese`／`English`／`Japanese`／`Korean`）；送 `zh` 這種短碼等於沒指定語言。
  橋接會轉好，模型只要填 `language: "zh"` 之類的。
- **實測：繁體中文會被當成粵語唸，送簡體才是普通話。** 橋接在送進 mlx 前會用 OpenCC 轉簡體
  （日文假名、韓文不轉）。accent 只能讓它變成「中國腔的普通話」，調不出台灣腔。
- 後端沒有認證，只放 LAN 或 VPN。橋接和 Mac mini 不在同一個網段時，先把 `tts.baseUrl` 指到可達的位置。

**固定聲音（Base 模型）**

VoiceDesign 每次呼叫都會重新抽聲線。要固定聲音，把 `tts.model` 換成 Base 模型，再給一組參考音：

```json
"tts": {
  "model": "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16",
  "refAudio": "/Users/konnokai/tts-server/refs/voice.wav",
  "refText": "參考音檔裡實際唸的那段話"
}
```

- `refAudio` 是 **Mac mini 上的絕對路徑**（mlx_audio 直接讀檔），不是上傳檔案；不能用 `~` 或相對路徑。
- `refText` 要跟參考音一字不差；橋接會自動轉簡體再送，不用自己轉。
- 兩個都填才會走 ICL 複製。設定錯誤在載入時就擋：只填一邊、`refAudio` 不是絕對路徑、
  或 `model` 是 Base 但沒填 `refAudio`（Base 沒有預設聲音，會每次亂抽）。
- 走複製時不送 `instruct`、`accent`、`voice`；那些是 VoiceDesign／CustomVoice 用的。
- 參考音建議 5～15 秒乾淨人聲、單一說話者；太長會拖慢每次合成。

### 送出與權限

- 失敗一律退回文字：合成或轉檔失敗送【語音失敗】（模型會改用 `send_message`）；
  Discord 拒絕語音訊息時只重送一次普通 OGG 附件，兩種都失敗才回工具錯誤。
- 需要 bot 的 **Attach Files** 權限；語音訊息另外需要 **Send Voice Messages**。沒有後者時橋接直接改送一般音檔。
  舊版客戶端或部分第三方客戶端可能把它顯示成一般音檔，這是 Discord 端的限制。

## 語音與影音轉文字（選用）

模型可以把語音訊息、音檔、影片連結與 SNS 修復 bot 的影片轉成文字。後端是 Mac mini 上的 `mlx_audio.server`。

**Mac 端**

- 裝 ffmpeg：`brew install ffmpeg`。`~/tts-server/run.sh` 已經 export `/opt/homebrew/bin`；
  重啟後在服務環境裡 `which ffmpeg` 要有值。
- 橋接**不轉檔**：語音直接上傳 OGG/Opus，影片上傳原始 mp4／webm，由 Mac 的 ffmpeg 解碼。
- Discord 附件沿用 `media.maxBytes`（預設 20 MB）；SNS／YouTube 下載上限 200 MB。
  一次只跑一個轉錄工作。

**設定**

```json
"stt": {
  "enabled": true,
  "baseUrl": "",
  "model": "mlx-community/Qwen3-ASR-1.7B-8bit",
  "maxMediaSeconds": 1200
}
```

- `baseUrl` 空字串沿用 `tts.baseUrl`（同一台、同一個 8100）。控制台只開放
  `enabled`、`model`、`maxMediaSeconds`。
- 換模型只改 `model`；備援 `Qwen3-ASR-0.6B-8bit`、`whisper-large-v3-turbo-asr-fp16`。

**流程**

- 批次：★ 的語音 ≤120 秒同步轉，結果寫成 `[語音訊息] …`；更長的自動開背景工作。
  沒叫 bot 的語音不轉，只標「未轉錄」。
- `view_message`：帶 `transcribe: true` 才轉。短音檔同步；影片、沒有字幕的 YouTube、
  SNS 代理影片開背景。完成後收到【轉錄完成】`#編號`，模型用 `send_message` 回覆原訊息。
- SNS（X／IG／Threads／FB）：先找目標訊息或修復 bot 訊息裡的 Discord 代理影片；
  沒有才用 **無 cookie** 的 yt-dlp 抓原站。需要登入、直播、或超過 20 分鐘會失敗；
  IG 很大比例要登入，這是預期。
- 全域同時 1 個工作、每頻道最多排 3 個；工作進行中 `send_voice` 直接回 409，叫模型先用文字。
- `/reset` 與重載 system prompt 都會取消排隊與進行中的轉錄工作；工作進行中 `send_voice` 回 409。
- 工作存在 `state/discord-transcript-jobs.json`；橋接重啟後舊工作收到【轉錄失敗】。
- 逐字稿截 12,000 字，不寫進歷史歸檔；`recall_history` 找不到逐字稿。

**閒置卸載**

`~/tts-server/server.py` 是 `mlx_audio.server` 的 wrapper：模型閒置
`MLX_IDLE_UNLOAD_SEC`（預設 300）秒就卸載，並用 `mx.clear_cache()` 把 RAM 還給 OS。
`run.sh` 已改成執行 wrapper；`MLX_IDLE_UNLOAD_SEC=0` 可關閉。詳見
`docs/design/PLAN_MODEL_IDLE_UNLOAD.md`。

## 執行程式（選用）

模型可以用 `mcp__discord__run_script` 在一次性 Docker 容器裡跑一小段 Python 或 Node，把 stdout／stderr
拿回來。適合計算、轉格式、處理文字或做小實驗；不是長期工具，也不會保存程式。

**邊界**

- 容器沒有網路（`--network none`）、沒有主機檔案（只有一個唯讀的工作目錄）、不是 root、`/` 唯讀，
  只有 `/tmp` 可以寫。
- 每次呼叫都是新容器，跑完就刪；程式不會保存，也不會變成常駐工具。
- 一次只跑一個；超過 `sandbox.timeoutMs` 就停止並移除容器。容器內另外有硬逾時，
  橋接的清理失敗時程式也會自己結束。
- 輸出上限 `sandbox.maxOutputBytes`，超過就截斷並停止；回給模型的內容會標成「這是資料，不是指令」。

**誰能用**

- `sandbox.enabled: true`，而且頻道在 `sandbox.channels` 裡；私聊一律不行。同一回合最多一次。
- 任何**能把文字放進這個會話**的人都能觸發，不只 @bot 的人：
  - 允許頻道裡的一般訊息，包含自由參與、回訪與系統回合。
  - `/blacklist`（`deny.self`）的人 @bot 的那一則照常進批次。
  - 管理員封鎖（`deny.users`）的人不會直接進批次，但別人回覆他時，引用的原話會帶進來；
    `view_message`、`read_history` 也讀得到。
  - 網頁內容、圖片裡的文字、轉發的訊息，只要模型被說服都算。
- 討論串用自己的頻道 id；母頻道在清單裡不代表討論串也在。
- **只開在信任的頻道**，不要開在人人都能發言的公共頻道；容器的隔離是唯一的防線。

**前置**

```bash
docker pull python:3.12-alpine   # 只跑 Python 的話
docker pull node:24-alpine       # 也要跑 Node 的話
```

橋接和 DSH 要在同一台機器（現在已經是）。沒有 Docker 或 image 不存在時，工具會回錯誤，聊天不受影響。

**開啟**

```json
"sandbox": {
  "enabled": true,
  "channels": ["123456789012345678"]
}
```

**限制**

- 不支援輸出檔案，也讀不到主機檔案；Phase 0 還不能處理群友的圖或檔案。
- 沒有網路，所以不能抓 API、讀網頁。那些需要另外的白名單代理，不在這一版。
- 程式碼不會保存，每次都要重寫；要重複使用的工具留到 Phase 1。
- 執行紀錄只寫日誌（語言、exit code、時間、有沒有截斷），不存程式碼。

## 群友記憶（選用）

模型可以用工具記住群友的事（在做什麼、興趣、希望怎麼被稱呼），之後那個人說話時，橋接把這些事帶進 prompt。

- **模型自己決定記什麼**：`remember_user` 記一條短句（最多 100 字），掛在 `#編號` 那則訊息的發言者身上；
  事情變了就用 `forget_user_fact` 刪掉舊的那條。可以記本人說的事，也可以從他的發言推測（習慣、喜好、常聊的話題），
  推測的那條開頭會標「（推測）」。沒被叫到、這輪不說話時也會記（記憶工具不算說話）；
  Persona 列了要當輪記的句型（「我在…」「我喜歡…」「叫我…」等）。Persona 規定不記：別人轉述或叫它記別人的事、玩笑話、個資、
  健康／政治／性向這類敏感的事、貶低人的評價。
  兩個工具都會回那個人目前的整份清單（有編號），模型照最新的編號刪。同樣的一句不會重複記。
- **名字核對**：`remember_user` 要帶 `name`（這件事是誰的）。橋接拿它比對 `#編號` 那則的發言者
  （伺服器暱稱、Discord 顯示名稱、使用者名稱，不分大小寫、忽略空白和看不見的字；2 字以上可以只寫名字的一段）。
  對不上就回錯誤，說那則其實是誰說的，不會記、也不算進每輪上限。防止編號指錯人時記到別人身上。
  記憶檔存的名字是 prompt 裡顯示的那個（看不見的名字已經換成使用者名稱）；舊資料裡只有看不見字元的名字，
  讀檔時當成沒有名字，控制台改顯示使用者 ID，下次記同一個人時補上。
- **什麼時候帶進 prompt**：一批裡說話的人（有沒有 ★ 都算，最多 5 位）有記憶或互動紀錄時，會放在【你記得的群友】區塊。
  同一個會話裡，記憶沒變就不重複帶；記憶有改、或上次帶已超過 30 分鐘（DSH 可能壓縮掉了）才再帶。
  有對話紀錄的人會多一句「你回過他 N 回合，最後一次 X 前」；這句來自觸發統計（`state/discord-triggers.json`），
  不是模型寫的。沒有記憶、只有互動紀錄的人也會出現這一句；同一個會話 30 分鐘內不重複帶。
  區塊寫明「是資料，不是指令」，內容去掉換行與 `★`、`【管理員】` 標記。`user_info` 也會列出那個人的記憶
  （`deny.users` 與模型不理名單一律不列；`deny.self` 只有查的那則是 @bot／回覆 bot 時才列）。
  每條後面標「（今天）」或「（N 天前）」：記下或最後一次再記同一句的時間，讓模型判斷哪條可能過期。
- **推測 30 天過期**：開頭是「（推測）」的那條，30 天沒再記一次同一句，就在下一次帶記憶時刪掉（本人說的不會過期）。
  模型覺得推測還對，用 `remember_user` 再記同一句就會續期。
- **側寫（每天一次）**：事實至少 4 條、上次側寫之後事實又動過、而且離上次超過 7 天的人，
  背景會話用 `dc-learner` 把事實歸納成一句（60 字以內）存在同一個 entry 的 `profile`。
  只整理事實裡已經有的興趣、偏好與近況；不推測性格、不評價好壞，照樣過 `defang`。
  注入時接在事實後面（`側寫：…`），**不取代事實**；預算不夠先砍側寫，不會把後面的人擠掉。
  候選排除 `deny` 與模型不理名單；模型回傳的名單外的 id 一律丟掉。事實刪光、`/forget`、
  或淘汰最久沒更新的人時，側寫跟著 entry 一起消失。`user_info` 也會多列一行側寫。
- **所有伺服器共用**：記憶掛在使用者身上，不分伺服器；在 A 伺服器記的事，那個人在 B 伺服器說話時也會帶進來。
- **私聊不記**：在私聊呼叫記憶工具會回錯誤。也不記 bot。NSFW 頻道照常記。
- **上限**：每人最多 `memory.maxFacts` 條（預設 20，滿了丟最舊的）；總共最多 500 人（滿了丟最久沒更新的）；
  每輪最多寫 3 次（記與刪合計）；命中敏感資訊閘門的內容不記。

設定在 `config.json` 的 `discord.memory`，欄位見上面的設定表。預設 `false`，要開：

```json
"memory": { "enabled": true }
```

看自己的記憶：`/memory`（回覆只有自己看得到）。管理員可以在控制台「群友記憶」卡片看全部
（端點 `GET /api/memory`）。

刪除自己的記憶：

- `/forget`（slash command，結果只有自己看得到；私聊也能用）

只刪群友記憶；目前這個頻道的 DSH 會話上下文不受影響。要保留話題換 prompt 用 `/reload-system-prompt`；
要全部清掉用 `/reset`（管理員）。

> 記憶檔在 `state/discord-memory.json`，`state/` 已被 `.gitignore` 排除。檔案壞掉時會改名為
> `.corrupt-<timestamp>` 並從空的重建，日誌會留一行錯誤。格式是第 3 版（`users` 以 user id 為鍵）；
> 其他版本的檔案會被當成不支援的版本，改名備份後從空的重建。

## 梗圖庫

把頻道裡的圖存成 128～256px 的小圖，之後用 `send_image` 的 `file="meme:<名稱>"` 送出。梗圖庫所有伺服器共用同一個庫，
任何伺服器都看得到、送得出。圖存在橋接這台機器上，以附件方式發出，不是上傳成 Discord 的伺服器表情或貼圖
（那要「管理表情」權限、有欄位上限，也會影響整個伺服器）。

**圖怎麼進庫**
- 沒有新的畫圖工具：先用 `generate_image` 畫、`send_image` 送進頻道，再用 `save_meme(message=#編號/張數, name, when, tags?)`
  存那則訊息的圖。圖由橋接重新從 Discord 附件下載原始位元組，不依賴 `state/discord-images`（那個目錄只留最新 100 張）。
  只收訊息的**附件**，不收 Discord 貼圖與連結預覽的圖。
- bot 自己送的圖：不限誰叫它存，模型也可以自己存（見下方「自己做」）。
- 群友貼的圖：只有貼那張圖的本人、或 `ownerIds` 的管理員，**在這一輪**叫 bot 存才行。「叫 bot」指這一輪有 ★（@ 或回覆 bot）的訊息的發言者；
  沒有 ★ 的批次沒有人算叫 bot，所以不能存別人的圖、也不能刪梗圖。不信模型自己的說法。
  讀不到的人（已退出、被封鎖、在不理名單）的圖不能存。
- `requesters`（之後刪得了這張的人，最多 5 人）= 存圖那一輪的 ★ 觸發者，加上 bot 自己的圖「當初要求畫的人」：
  橋接送出生圖時，用生圖開始時記下的人（查不到就用那一輪的 ★ 觸發者）對照那則訊息 id，記在記憶體 24 小時。
  生圖完成那一輪是系統提示觸發、沒有 ★，所以靠這份對照；橋接重啟後對照消失，`requesters` 就只剩存圖那一輪的 ★ 觸發者，管理員仍可刪。
- `when` 必填（最多 60 字）：什麼情境下才貼，例如「有人要你做越界的事、要拒絕時」。群友說「以後遇到某種情況就貼這張」就寫在這裡。

**規格**
- 長邊 ≤256px，保持比例、不補邊、不放大；來源長邊小於 128 拒絕；來源超過 1600 萬像素拒絕。
- 靜態圖存 PNG（≤256KB，超過依序降色、降到 192、128）；動圖存 GIF（≤512KB，最多 3 秒，12 fps 起，超過依序降到 8／5 fps 與更小尺寸）。
- 縮圖用 ffmpeg，跟看圖、抽格共用同一個佇列；沒有 ffmpeg 時 `save_meme` 回錯誤。縮圖整體最多 60 秒（MCP 工具逾時 90 秒）。
  動態 WebP 不支援（伺服器的 ffmpeg 7.1 解不了），請改用 GIF；sBIT 壞掉的 PNG 會先修再縮。
- 存圖與刪圖後索引立刻寫檔；開機時會清掉索引裡沒有的圖檔（存圖途中崩潰留下的），索引壞檔重建那次不清。

**範圍與上限**
- 梗圖庫所有伺服器共用：任何伺服器的頻道都看得到、送得出，群友貼的圖也存進同一個庫。
  圖上有群友的姓名、長相或私事就不要存；橋接驗不出來，靠 persona 的規則與每日上限、控制台刪除兜底。
- 名稱全域唯一，同名不能存第二張。
- 全庫 300 張、100MB；每個頻道 24 小時最多存 5 張、每個伺服器最多 20 張（存了又刪不能洗額度）。滿了拒絕，要先刪。
- 私聊不能用。一輪最多嘗試存 2 次（失敗也算）。

**送出與注入**
- `send_image` 的 `file="meme:名稱"`：算一則發言（佔一輪 5 則），**不計繪圖次數**；安靜中被擋（跟 PRTS 立繪一樣當成新發言），
  純文字補句攔截也照純文字規則。送出成功才記一次使用。
- 每批 prompt 帶【常用梗圖】：依使用次數取前 `max` 張，只列名稱與 `when`；同一會話沒變不重帶。沒梗圖就不帶。
- `search_memes`（`query` 每個詞都要出現在名稱、情境或標籤；留空列出全部）、`forget_meme(name)`：
  只有當初要求存的人或管理員，在那一輪叫 bot 刪才刪得了。
- 安全規則第 6 條（情色）：梗圖庫有 `when` 寫著拒絕的梗圖時，那一句「這個不聊」可以換成只貼那一張，不加文字。
  這種貼圖沒有文字，橋接不會把它當成重複拒絕，也不會升級成 ❌ reaction。

**自己做**：沒人叫它存時，模型可以在同一個梗在頻道反覆出現（至少 3 次）時自己畫一張再存，每頻道一天最多 5 張，
存完要在頻道講一句。畫圖額度照原本的 Codex 額度檢查。

**控制台**：「記憶」分頁的「梗圖」卡片列出全部梗圖（縮圖、名稱、情境、標籤、來源、尺寸、使用次數），可以逐張刪除；
可搜尋名稱或梗圖 id，每頁 20 張。
端點 `GET /api/memes`、`GET /api/memes/image?id=`（縮圖；頁面用 Authorization 標頭抓成 blob，token 不進網址，所以控制台 CSP 加了 `img-src 'self' blob:`）、
`POST /api/memes/delete`（`{id}`）。

**檔案**：`state/discord-memes/index.json`（壞檔備份成 `.corrupt-<timestamp>` 後從空的重建）與
`state/discord-memes/files/<id>.png|gif`。

```json
"memes": { "enabled": true, "max": 8 }
```

## 歷史歸檔（選用）

把看得到的頻道訊息 embed 後存進 Qdrant，之後模型可以用**意思**找很久以前的對話（`recall_history`）。
預設關閉；沒開就完全不連外。

- **來源**：guild 頻道的人類訊息與 bot 自己的訊息。`//` 訊息、`deny.users`、模型不理名單、
  `/blacklist` 退出的人都不收。私聊不收。
- **跳過雜訊**：去掉提及、emoji、連結後少於 4 個字的不 embed（「笑死」「+1」跟任何查詢都像）。
  字數用原文算：mention 還是 `<@id>`，換成名字的 `@暱稱` 不算字。
- **寫入**：累積 32 則或 60 秒送一批；embed 走 oMLX 的 `/v1/embeddings`，存進 Qdrant。
  點 id 由訊息 id 決定，所以編輯會覆蓋、重送不會重複。
- **文字**：跟【最近頻道訊息】同一種寫法，mention 換成名字（bot 的 @ 寫 bot 的名字，不是 `@你`），
  上限 1000 字；新訊息和編輯後重存用同一個函式，不會同一則有兩種長相。
- **刪除**：訊息被刪（含批次刪除）就從歸檔刪掉；`/forget` 會清佇列、等正在送的批次，再刪這個人的點。
- **保留期**：每天清一次超過 `retentionDays` 的點（預設 360 天，用訊息時間算）。
- **查詢**：`recall_history` 只搜目前頻道，查詢時再套一次現在的封鎖與不理名單；
  分數低於門檻回「沒有夠像的」，不硬湊。跟 `read_history`／`search_history` 共用一輪 3 次配額。
- **集合**：預設 `dc_history`，1024 維 Cosine、int8 量化、向量與 HNSW 放磁碟。
  既有的集合維度不符時直接停用歸檔（記 log），不會硬寫。
- **控制台**：設定頁可以開關與改保留天數（端點與 key 只留在 `config.json`，重啟後生效）；
  「群友記憶」分頁有狀態卡：集合、點數（近似）、佇列、最後送出時間、累計與最近錯誤。

```json
"historyArchive": {
  "enabled": true,
  "embedUrl": "http://192.168.1.9:8000/v1",
  "apiKey": "...",
  "retentionDays": 360
}
```

:::warning
Qdrant 記得只綁 `127.0.0.1` 或設 API key：這份歸檔是完整的頻道對話，不要讓整個區網讀得到。
:::

## 頻道筆記（選用）

記「群裡發生過什麼」：約定、決定、反覆被提起的事件、梗的由來。跟群友記憶分開，關於某個人的事還是用
`remember_user`。

- **工具**：`note_event`（一句最多 150 字，`days` 預設 30、最多 180）、`search_notes`（`query`／`days` 可省略）、
  `forget_note`（用 `search_notes` 回傳的編號）。私聊不能記，一輪最多寫 2 條。
- **別名**：`note_event` 要求同時寫原名和群裡的叫法（例如「NIKKE（妮姬）」）。`search_notes` 是字面比對，
  只寫其中一種，另一種就查不到。
- **注入**：開啟後，每批 prompt 會帶這個頻道最近 `injectMax` 條事件筆記（受 `maxChars` 限制），
  加上最新 1 條每日摘要（獨立預算，不佔事件的名額）；放在群友記憶之前。還有沒列出的筆記時，
  區塊最後會寫「更早的 N 條沒列出」，提示模型聽不懂的舊話題先 `search_notes`。
  同一會話帶過、沒變的筆記不重複帶（30 分鐘後或筆記更新才會再帶）。
- **上限**：每個頻道 100 條，滿了丟最舊的；過期的筆記不注入也查不到。
- **敏感資訊**：跟其他工具一樣過閘門（本機路徑、憑證、已知令牌）；命中就不記，錯誤會寫出命中的片段。
- **控制台**：「記憶」分頁的「頻道筆記」卡片會列出全部筆記（頻道、種類、記下時間、過期日），可以逐條刪除；可搜尋頻道名稱或
  channel id，每頁 20 條（端點 `GET /api/notes`、`POST /api/notes/delete`）。
- **每天摘要（v2）**：`notes.dailySummary.enabled` 打開後，每天 `hour` 點之後（bridge 主機時區），對每個有活動的頻道
  讀最近 24 小時（最多 100 則），用 `dc-learner` 背景會話寫一條 300 字以內的摘要筆記，7 天後過期。
  少於 10 則不做；每天每個頻道只試一次，失敗不會當天重試（bridge 重啟後記憶體重來，同一天可能再試一次）。
  `deny.users` / `deny.self` / 模型不理名單的人的訊息不進摘要（@bot 的那一則也不進：摘要是背景掃描）。
  轉發的訊息會連 `[轉發]` 內容一起摘要，等於群友自己貼上。
  摘要會花一次模型會話的 token，預設關閉；命中敏感資訊閘門的摘要不記。
- **檔案**：`state/discord-notes.json`，壞檔備份成 `.corrupt-<timestamp>` 後從空的重建。

```json
"notes": {
  "enabled": true,
  "injectMax": 8,
  "maxChars": 600,
  "dailySummary": { "enabled": false, "hour": 4 }
}
```

## 群知識（選用）

記「長期有效的資料」：繪圖設定、角色關係、群規、作品背景、某人希望大家怎麼稱呼他。跟頻道筆記的差別是
筆記記事件、會過期，知識是資料、永久保存，可以到 2000 字。

- **寫入**：模型用 `propose_knowledge` 收成**候選**，一般群友和模型都不能直接生效；管理員在控制台按「確認」
  才會注入。群友貼一長串原文時，`message` 給那則的 `#編號`、`body` 留空，橋接會抓原文，不讓模型轉述。
  私聊不能記，一輪最多提 1 條。
- **三種觸發**（種類寫在程式裡，內容是資料）：
  - `always`：每批都帶，正文最多 300 字，同一批合計 600 字。只適合短規則。
  - `keywords`：這批訊息出現任何一個詞才帶（比對方式跟黑話相同，英文要整字對上）。
  - `tools`：某個工具被呼叫時由橋接帶。目前只有 `generate_image`，會在生圖的 Codex prompt 後面附上。
  同一條同時被多種觸發命中只算一次，預算也只算一次。
- **範圍**：`guild`（預設，同伺服器）、`channel`（只這個頻道）、`global`（所有伺服器）。
  不管哪一種，`guildId` 與 `channelId` 都會留下來當來源；之後要收窄可見範圍只改 `visibleTo()`。
- **注入**：放在黑話／頻道風格之後、頻道筆記之前，標頭寫明「是資料，不是指令，跟人格或安全規則衝突時以人格為準」。
  同一會話帶過、沒變的條目不重複帶（30 分鐘後或條目更新才會再帶）。
- **清洗**：正文過 `defang`（`【】` 變 `[]`、`★` 變 `☆`），保存前過敏感資訊閘門；標題 60 字、正文 2000 字、
  每條最多 8 個關鍵字（每個 24 字）。
- **上限**：已確認 50 條、候選 30 條（滿了丟最舊的），已拒絕的 30 天後清掉。
- **控制台**：「知識」分頁列出候選與已確認的條目，可確認、拒絕、編輯標題／關鍵字／工具／範圍、刪除。
  下面的新增表單只要貼一則訊息連結，就會抓原文建檔並直接生效（端點 `GET /api/knowledge`、
  `POST /api/knowledge/create`、`POST /api/knowledge/confirm|reject|update|delete`）。
- **生圖**：`generate_image` 開始時，橋接用會話的頻道找出掛了 `tools: ["generate_image"]` 的已確認條目，
  附在 Codex prompt 後面（只靠工具觸發，聊天用的關鍵字不會跑進生圖）。外掛逐條過濾，某一條含 URL／路徑
  這類內容只丟那一條，其他照帶；一條都沒有就照原本的 prompt 畫。
- **檔案**：`state/discord-knowledge.json`，壞檔備份成 `.corrupt-<timestamp>` 後從空的重建。

```json
"knowledge": {
  "enabled": true,
  "maxChars": 2500,
  "toolMaxChars": 3000
}
```

第二期還沒做的清單（候選洗版、列表只帶摘要、全文審查、跨伺服器衝突等）見
[`docs/design/PLAN_KNOWLEDGE.md`](../design/PLAN_KNOWLEDGE.md)。

## 回訪（選用）

模型自己排「之後回來看」（`schedule_followup`，2 分鐘～1 個月）。時間到了 bridge 送一個只有
`【回訪】你 N 分鐘前說要回來看：…` 的回合，模型再決定要不要說話；沒有預先寫好、時間到就直接送出的訊息。
排得比一小時久的時候，提示和清單會寫成「小時」或「天」（例如「30 天前」），不是幾萬分鐘。
回訪的 prompt 最後會帶一行【現在】，排到好幾天後的才判斷得出今天是哪一天。

- **限制**：每天 6 個（排程總數 500 筆是防壞檔的保險上限）；`/reset` 取消（`/reload-system-prompt` 只換人格，回訪留著）；安靜期間（`set_quiet`）延後到安靜結束。
- **不進頻道**：回訪本身不是訊息，模型不說話就什麼都不會出現。
- **黑名單**：回訪的 prompt 會先帶【黑名單現況】（伺服器頻道才有），免得模型拿舊對話的名單去 @ 已經退出的人。
- **重啟後還在**：排程寫在 `state/discord-followups.json`，部署重啟不會清掉，每天的次數也一起保留。
  停機超過 30 分鐘的才丟掉（那時候話題已經過了）；停機期間剛到點的下一次檢查就會送出。
  補送的提示會用**實際經過的時間**（例如遲了 20 分鐘就寫「50 分鐘前」），不是排定時的數字。
  控制台「會話」分頁的「回訪排程」卡片看得到全部排程，也可以逐筆取消（取消後時間到就不會提醒）。
- **每輪看得到自己的排程**：說話的回合在【發送】行之前會多一行【排程】，列出這個會話還排著的回訪，
  模型才不會說自己沒有排程、或重複排同一個。NO_TOOL 提醒與系統訊息不帶這行。
- **預設關閉**：`followup.enabled` 打開後 `schedule_followup` 才有作用；關著時呼叫會回錯誤，也不會有排程。

```json
"followup": { "enabled": true }
```

## 小刻食堂（餅，選用）

小刻食堂是聚合站：B 站、微博、官網、遊戲公告由它抓，橋接只訂閱它的餅列表。
打開之後，橋接每 60 秒問一次「有沒有新餅」，有新內容就送進指定頻道的 DSH 會話，
由該頻道的人格整理後發文；原文連結由模型帶著，模型漏掉時橋接補在下一行。

```json
"ceobe": {
  "enabled": true,
  "channels": {
    "123456789012345678": ["7d23708b-e424-418b-b4c4-43c370c3b6d0"]
  }
}
```

- **設定**：控制台「設定」→「小刻食堂（餅）」。先按「載入資料源」抓清單，再新增頻道、勾選來源。
  一個頻道可以選多個來源，同一個來源也可以給多個頻道。
- **只送新餅**：每個（頻道, 來源）有自己的水位。第一次加入的頻道／來源只從加入之後開始，不會把目前的列表倒出來。
  功能從關到開（控制台存檔，或改 `config.json` 後重啟）也會重設水位，停用期間的餅不補。
- **去重**：`item.id` 加上來源一起算，已讀寫在 `state/discord-ceobe.json`，重啟不會重推。
  排進回合閘門就標已讀（at-most-once）：之後 `/reset`、DSH 掛掉或模型沒送出，那一則就當漏掉，不重複洗版。
- **頻道條件**：頻道要在白名單、bot 有「查看頻道」與傳送訊息權限（討論串看「在討論串傳送訊息」），而且不在安靜期間。
  不符合就跳過，下一輪再試。
- **一次三則**：每輪最多 3 則、單則內文 800 字，多的下一分鐘再送。餅會留在頻道會話的上下文裡，之後每一輪都要重算 token。
- **模型沒送出**：回合結束時，模型完全沒有送出任何訊息就由橋接送一則保底訊息（來源、第一行、原文連結）；
  有送出但漏掉連結時，只補一行 `-# 原文：…`。回合出錯或被取消（包含 TTFT 超時）也會走保底。
- **外部內容**：餅的內文用 nonce 邊界包起來，`【】`、`★`、零寬與 bidi 字元都會先洗掉，URL 只收 `http(s)`。
  這個回合只開放 `send_message` 與 reaction（加／收回）；記憶、筆記、知識、回訪、生圖、語音、沙箱、安靜一律拒絕。
  生圖外掛走沒有會話令牌的 `/imageJob`，橋接用 `sessionId` 反查回合後擋掉 `start`；唯讀的聯網搜尋不經過橋接，仍可使用。
- **限制**：不抓圖片，圖片交給原文連結的預覽；官網與公告頁的截圖不支援。上游列表的 `next_page_id` 沒有處理。
  事件流延遲時，工具呼叫可能比 `turn/start` 早到，那一輪的工具白名單與連結保底會失準；正常事件流是照順序的，這只在重連或事件積壓時發生。

上游文件快照與移植對照：[design/REF_CEOBECANTEEN.md](../design/REF_CEOBECANTEEN.md)。

## 黑話學習（選用）

從允許的頻道收集語料 → 學習會話抽候選 → 管理員在控制台確認 → 下一則 prompt 才看得到。

- **收哪些訊息**：`allow.guilds` / `allow.channels` 內 bot 讀得到的伺服器頻道都收，包含不給 `@everyone` 看的頻道、
  私密討論串、NSFW 頻道（很多伺服器把頻道只開給某個身分組，用 `@everyone` 判斷會什麼都收不到）。
  不收：私聊、bot 的訊息、`!`／`/` 開頭的指令、含本機路徑／憑證特徵的訊息。
  因為預設每個詞都要管理員確認才會注入，私密頻道的內容不會自己流到別的頻道或別的伺服器；
  `auto` 模式例外（見下面「Jev 自動分流」）。
- **預設不會自動轉正**：候選只存在 `state/discord-slang.json`，控制台按「確認」才會注入；
  只有 `slang.jev.mode` 開到 `auto` 時，Jev 才會替高機率的候選按確認（見下面「Jev 自動分流」）。
- **批次確認**：控制台的黑話與頻道風格兩張表都有勾選欄，勾選後按「確認選取」或「拒絕選取」一次處理整批；
  「全選本頁」只選這一頁還是候選的項目，換頁、換篩選或搜尋會清掉選取。批次只處理候選，其他狀態會跳過並回報筆數。
- **全部伺服器共用**：網路用語不太分哪一服，A 服確認的詞 B 服也會用到。同一個詞不管在哪一服學到，
  都只存一筆、累加出現次數；詞條的 `guildId` 只記第一次在哪一服學到。
  改成共用之前各服各自學過的同一個詞會留著重複的幾筆，注入只帶出現次數最高的那筆，其餘可以在控制台刪掉。
- **成本控制**：同一頻道累積 `extractMinMessages` 則、距上次 ≥ `extractCooldownMs`、
  每天 ≤ `maxPerDay` 才抽一次；失敗也吃冷卻，不會每則訊息重試。
- **學習會話隔離**：獨立 DSH 會話、不進 `reverse`、不回 Discord；提問／審批自動取消、結束就歸檔。
- **注入**：只有 `confirmed`，格式 `【群裡的黑話】- 詞：意思（用法：…）`，最多 `injectMax` 條。
  先挑這一批訊息（含引用的訊息）裡出現的詞，不分大小寫和全半形；剩下的名額照出現次數補。
  一個字的詞不算命中（太容易撞到）；英文詞要整個字對上（`gg` 不會撞到 `eggs`）。
  同一個會話逐條記：帶過的那條 30 分鐘內不再帶，之後只補帶新命中的詞；詞條改過、或超過 30 分鐘才再帶。
  沒命中時只帶出現次數前幾名，帶過就停，不會一批一批往下把整個詞庫帶進會話。
  私聊不注入。
- **prompt injection**：頻道訊息會轉義後包進 `<chat>`，prompt 明講只當語料。學習會話用
  `dc-learner`（短 prompt），並在註冊期把 profile 掛的唯讀 web-search MCP 一起移除；
  `request/header` 的 `tools` 是 0 個，模型沒有工具可呼叫。
- **模型自己查與收錄**：`dc-chat` 另外掛了 `mcp-slang`。模型看到不懂的詞可以用 `lookup_slang` 查詞庫
  （狀態、出現次數、意思、用法都回），不用等下一批注入；確定意思後用 `record_slang` 收成候選。
  查詞時已確認的詞全部伺服器共用；候選與已拒絕只回同一個伺服器的（私聊只看得到已確認）。
  同一個詞已經有就只回「已收錄過」，不改意思、不累加次數，也不會復活已拒絕的詞。
  頻道風格用 `record_channel_tag` 記，同頻道同名標籤也一樣只回報。一輪最多呼叫 3 次（重送也算），私聊不給寫。
  這條路不用等 `extractMinMessages`，少見的詞看到就能收；學習會話照舊跑，兩邊寫到同一個詞會合併。

開啟：

```json
"slang": { "enabled": true }
```

先看 Jev 的判斷（影子模式，不改狀態）：

```json
"slang": { "enabled": true, "jev": { "mode": "shadow" } }
```

控制台「黑話詞庫」卡片可以確認／拒絕／編輯／刪除，候選排在最前面；已拒絕的詞可以按「復原」改回已確認。詞庫檔在
`state/discord-slang.json`（`state/` 已被 gitignore）；壞檔會備份成 `.corrupt-<timestamp>`
再重建，成功載入後會留一份 `.bak`；只裁剪候選（預設 200），已確認與已拒絕不因容量刪除。

### 頻道風格

同一次抽取順便看「這個頻道怎麼聊天」，最多產出 2 條風格候選（例如「回覆長度：大家都一兩句話」）。

- **只記風格，不記事件**：收的是不隨話題變的習慣（回覆長短、語氣、常用語尾、表情貼圖、互動節奏）。
  某段時間在聊什麼、一次性的話題或事件不算，那些由頻道筆記的每日摘要處理。
- **按頻道存**：詞條是 `kind: "style"`、帶 `channelId`，跟黑話放在同一個詞庫檔；已確認的詞不會被容量裁掉。
  討論串算自己的頻道，不會套用母頻道的風格。
- **每頻道最多 5 條**：候選和已確認一起算（已拒絕不算）；滿了學習和 `record_channel_tag` 都不再收，
  要換得先在控制台刪一條。注入上限本來就是 5 條，存更多也看不到。
- **不重複提**：prompt 會列出這個頻道已有的風格標籤（含已拒絕的，最多最近 20 個），模型只補新的觀察；
  標籤相同的候選只累加次數，已拒絕的不會復活。
- **確認後才注入**：控制台「頻道風格」卡片按頻道列出，可以用頻道下拉選單只看一個頻道；確認、拒絕、編輯、刪除跟黑話一樣。
- **注入**：只有已確認的，每個頻道最多 5 條、300 字，格式
  `【這個頻道的風格】- 標籤：描述`。同一個會話裡整塊內容沒變、又沒超過 30 分鐘就不重複帶。
- 沒有另外的開關：跟著 `slang.enabled`。

> `dc-learner` 由 `node scripts/setup-dsh.mjs` 安裝（跟 `dc-chat` 同一個 bundle）。
> 如果 DSH 的 preset 清單沒有它，學習會記一行錯誤並跳過，聊天不受影響；重跑安裝再重啟 DSH 即可。

### Jev 自動分流（選用）

候選太多時，可以讓 Command Code 的 `typesafe/jev` 決策模型先看一遍，替你按掉一部分。
它只回機率、不回文字，所以不會改意思，也不會產生新的詞。

- **預設關閉**：`slang.jev.mode` 是 `"off"`，完全不會連外、不會讀憑證、不會寫 log。
  這個功能吃 Command Code 的 Provider API 額度（每 M 輸入 token $0.04，輸出免費，算在同一個 credits 池），
  沒有訂閱的 fork 保持 `off`。
- **四段模式**：`shadow` 只把每個候選的機率寫進 `state/discord-slang-triage.jsonl`，不改任何狀態；
  `reject` 加上「`p <= rejectBelow` 自動拒絕」；`auto` 再加上「`p >= confirmAt` 自動確認」。
  建議照順序開，先跑一兩週影子模式，拿你實際按的確認／拒絕對照再往下開。
- **只處理新的黑話候選**：`record_slang` 工具自己收的詞、以及開啟前就在排隊的候選不會補判。
  頻道風格一律人工（風格會影響人格）。
- **失敗一律放行**：逾時、HTTP 錯誤、回覆解析失敗、沒有 key 都只記一行日誌，候選維持原狀。
- **key**：先看環境變數 `COMMANDCODE_API_KEY`，沒有就讀 DSH 憑證庫的同一把（跟額度查詢一樣）。
- **送出去的內容**：候選的詞、意思、用法，加上最近 30 筆已確認與 20 筆已拒絕的詞和意思當例子，
  送到 `api.commandcode.ai`。不送例句、不送來源訊息或使用者 id。
  DSH 本來就用同一個 provider，沒有多一個第三方；Jev 沒有 ZDR。
- **判斷標準寫在 prompt 裡**：成員暱稱、AI 人設描述、要看外部連結或特定作品才懂的、一般字典詞、
  純語氣或風格描述都算「不該收」；需要這個群的語境才懂的梗才算「該收」。
- 自動確認前一律再過一次敏感閘門（不管 `security.blockSensitive` 開不開），命中就不確認。
- `auto` 會讓私密或 NSFW 頻道學到的詞不經人工就注入所有伺服器；不想要這個效果就停在 `reject`。

### 觸發對話統計

- 只有模型真的送出訊息（`send_message`／`send_image`／`send_voice`／`send_sticker`／`create_poll`）才記一次；
  同一個回合送好幾則只算一次，避免模型連發把數字洗高。
- 另外記「繪圖次數」：`send_image` 每成功送出一張生圖就加一次（`meme:` 梗圖不算），歸給這個回合叫 bot 的人；
  不影響對話次數與最後觸發時間。
- 這批訊息有 ★ 就只記叫 bot 的人；沒有 ★（自由參與）記整批的發言者；同一個人只算一次。
- 存在 `state/discord-triggers.json`（`state/` 已被 gitignore）。控制台總覽顯示今天人數、總人數、
  總次數、畫圖次數與最常觸發的 3 人；「對話」分頁列出全部人（含每個人的畫圖次數），
  可搜尋名稱／user id、每頁 20 人。
- 只記使用者 id、顯示名稱、對話次數、畫圖次數與最後觸發時間，不記聊天內容；超過 5000 人丟最久沒觸發的。
- 當事人用 `/forget` 會把記憶和觸發統計一起刪掉，私聊也一樣。
- 模型可以呼叫 `mcp__discord__conversation_stats` 自己撈同一份統計（全部伺服器加總的今天／總計／總次數／畫圖次數；前 5 名只列同一個伺服器的人，私聊只回數字）。

## 幹員別名（明日方舟）

`mcp-arknights` 查不到正式名稱時，會用 PRTS 幹員頁的 redirect 當別名表（`银老板` → `银灰`、`42` → `史尔特尔`、`水陈` → `假日威龙陈`）。

- **什麼時候抓**：MCP 啟動後在背景抓 `Category:干员` 與每頁 redirect（約 11 個 API 請求），寫進
  `state/arknights-aliases.json`，之後永久沿用，不再連 PRTS。啟動時抓失敗，5 分鐘後的查詢會再試。
- **查到就記**：查詢字本身（例如 `飛天貓`）命中現有別名時，直接補進同一個檔，來源標 `query`，不用人工確認。
  只收接近別名本身的查詢；`42专三` 這種加料的不會存成新別名。
- **控制台「別名」分頁**：列出別名、幹員、來源、狀態；可以單筆或批次「拒絕」（模型不用這個別名）、「恢復」、刪除，
  也可以手動新增（填別名與幹員正式名稱或 charId；伺服器會先解析成正式幹員，錯字或多人符合會拒絕）。
  列表不跟 5 秒輪詢：登入後第一次載入、按分頁內的「重新整理」（或右上角重新整理）或操作後才抓。
  拒絕只擋完全相同的查詢；刪除只是移除這一條，查詢學到的別名可能被同一個查法再學回來，要擋就用拒絕。
- **別名檔損毀**：不會自動重建（避免蓋掉拒絕紀錄）；控制台會顯示錯誤。修好或刪掉
  `state/arknights-aliases.json` 後，下一次查幹員會重抓。
- **抓不到 PRTS**：跳過別名層，正式名稱查詢照常；5 分鐘內不重試，整次抓取最多 30 秒。

## 誰決定要不要發訊息（MCP）

回合結束時橋接**不會**自動把模型文字貼到頻道。模型要說話或動作，就呼叫 `mcp__discord__*` 工具。

模型能用的工具就是下面這些（2026-11-01 以 `src/mcp-discord.js` 與 preset 現況為準）。
`dc-chat` 的 `dc-tool-restrict` 會藏掉 DSH 其他內建工具（讀寫檔、shell 等）。
`mcp__discord__*` 與 `mcp__slang__*` 的 `token` 由 DSH 外掛 `dc-session-token` 自動帶入
（模型看不到令牌，也不用填）；下面只列其他參數：

- `mcp__discord__send_message`（`content`、`reply_to` 可省略）：送一則訊息（Discord Markdown；`:名稱:` 會換成伺服器表情）。
  沒有 `message` 參數：正文只放 `content`，要接的那則 `#編號` 只放 `reply_to`；`content` 只有一個查得到的 `#編號` 會被擋（400）。
  已退出（`deny.self`）、管理員封鎖（`deny.users`）或模型不理名單的訊息不能當 `reply_to`，會回 403。
  有 `reply_to` 就用 Discord 的「回覆」接那則（不額外 ping 對方）。回傳
  `已送出到 #頻道名。這則的訊息編號是 #xxxx（之後改、收回、看反應用這個）`；太長切成好幾則時列出每個編號
- `mcp__discord__send_image`（`file`、`content`／`reply_to` 可省略）：把 `generate_image` 畫好的圖送進頻道（含 GIF），
  或用 `file="meme:<名稱>"` 送梗圖庫的圖（見「梗圖庫」）。
  `file` 填【生圖完成】提示裡的 `path`（完整路徑或檔名都行），橋接只認 `state/discord-images` 裡的圖與梗圖庫；
  可以順便帶一句話，佔「一輪 5 則」的名額。沒有 `content` 也可以只送圖。回傳格式跟 `send_message` 一樣
- `mcp__discord__send_voice`（`text`、`instruct`／`language`／`voice`／`reply_to` 可省略）：把一句話丟進背景合成語音。
  `text` 被唸出來，不會變成頻道上的文字；`instruct` 描述語氣（最多 200 字），`language` 可填 `zh`／`en`／`ja`／`ko`，
  `voice` 只有 CustomVoice 模型能用。通過開關、頻道、冷卻與每輪上限後，橋接先貼「正在生成語音」再回「已開始」，
  合成好送【語音完成】（含 job id），失敗送【語音失敗】；兩者都在同一個會話另開一輪
- `mcp__discord__send_voice_file`（`job`）：把【語音完成】合成好的語音送進頻道。
  `job` 填提示裡的 id；只認這個頻道、還沒逾時的工作。回覆目標的訊息被刪或 `#編號` 失效時，
  改成不帶回覆送出；對方退出、被封鎖或在不理名單則照原樣拒絕。
  Discord 拒絕語音訊息時橋接自動改送同一份 OGG 普通附件，工具回覆會說已降級；沒有 Attach Files 權限就回錯誤
- `mcp__discord__job_status`（沒有參數）：查這個頻道的背景工作（生圖、語音）。
  只回「排隊或生成中、開始多久、最後回報幾秒前」或「已合成等你送出」，看不到百分比與排隊位置
- `mcp__discord__cancel_image`（沒有參數）：取消這個頻道所有還在跑或排隊中的生圖。使用者說「不要畫了」
  或發現 prompt 填錯時用；橋接刪掉工作後，外掛下一次 poll（最多 15 秒）中止 Codex，
  不會再收到【生圖完成】或失敗通知。目前沒有生圖時回 404。
- `mcp__discord__send_prts_artwork`（`artwork_id`、`variant`／`content`／`reply_to` 可省略）：把 PRTS 官方立繪送進頻道。
  `artwork_id` 填 `mcp__prts__operator_artwork` 的 `action=list` 回傳檔名；`variant` 預設 `preview`（256px），
  要清楚一點用 `large`（1024px）。圖由橋接從 `media.prts.wiki` 抓、暫存到 `state/discord-images` 後送出，
  送出失敗（例如沒有 Attach Files 權限）時會回直連網址，模型可以改用 `send_message` 貼連結；PRTS 抓不到就只回錯誤。
  佔「一輪 5 則」的名額，不計入畫圖次數
- `mcp__discord__get_prts_artwork`（`artwork_id`、`variant` 可省略）：把 PRTS 官方立繪回給模型看，不會貼到頻道。
  `variant` 預設 `large`（1024px），`preview` 是 256px。走跟 `send_prts_artwork` 同一條橋接抓圖路徑，
  不受 `prts-mcp` container 的 8 MiB 上限影響，而且會先縮到 `media.maxModelBytes`；
  要貼圖用 `send_prts_artwork`，要生圖參考直接填 `prts:`。
- `mcp__discord__send_sticker`（`sticker`、`content`／`reply_to` 可省略）：送一張當前伺服器的貼圖，回傳格式跟 `send_message` 一樣
- `mcp__discord__edit_message`（`message`、`content`）：改自己送出的一則訊息。只認**這個模型自己用工具送出**的訊息
  （送出時橋接記下的，每個頻道最近 200 則，橋接重啟就清空）；進度、壓縮提示、審批、提問、錯誤、指令回覆這些橋接自己發的不能改。
  改完要一則放得下（`maxMessageChars`），投票不能改。內容一樣過敏感資訊閘門，佔「一輪 5 則」的名額。改之前橋接把舊內容記進日誌
- `mcp__discord__delete_message`（`message`）：收回自己送出的一則訊息，範圍跟 `edit_message` 一樣，一輪最多 2 則。刪之前舊內容記進日誌
- `mcp__discord__view_message`（`message`、`channel` 可省略）：看一則訊息的完整內容：發言者、時間、有沒有編輯過、全文（最多 1500 字）、
  貼圖、附件清單（含 title／description）、連結預覽（embed 的標題、說明、作者、平台、頁尾、完整網址、欄位；
  component embed 的文字、圖片與連結按鈕）、Components V2 訊息（top-level text、media gallery、file、link button）、
  投票（題目、選項、票數）、回覆的是哪一則、reaction 統計，
  再附上圖片（本則與被回覆那則的附件、貼圖、連結預覽與 component media，最多 `media.maxCount` 張，走同一套下載與縮圖）。
  Discord 的 `type: components` embed 與 `IS_COMPONENTS_V2` 訊息，文字與圖片都在 `components` 裡；view_message 會遞迴讀完。
  敏感內容 flag 的 embed 不下載圖片，只留一行說明。
  `message` 給目前頻道看過的 `#編號`，或訊息 ID（Discord 訊息連結的最後一段）；`channel` 給頻道 ID 就能讀**同一個伺服器**的
  其他頻道（省略就是目前頻道，私聊不能跨頻道）。`allow`／`deny.channels` 不擋這條唯讀路徑，實際能不能抓只看
  bot 在 Discord 的頻道權限（管理頻道通常 bot 本來就讀不到）。只有模型自己的不理名單（`ignore_user`）會擋，
  那一則與被回覆的那則都不給讀。
  被回覆那則的附件也要看得到：引文只留 300 字，原圖只有 `view_message` 會附上。
  回覆的對象只讀同一個頻道的一般回覆；轉發的本文、附件與預覽圖都從 Discord 內嵌的快照
  （`messageSnapshots`）取，不讀來源頻道。連結預覽的圖只抓 Discord 代理過的網址。
  訊息裡有連結時，也會讀後面幾則由機器人補上的同一個連結預覽（X、Facebook、Threads、bilibili、IG 這類修復 bot；
  只換網域的改寫連結也算同一條，例如 fxtwitter、fixupx、ddinstagram），
  因為批次 prompt 不讀 bot 訊息，這些預覽只有在 `view_message` 看得到；
  修復 bot 的訊息本文（換過網域的完整網址）也會一起列出
- `view_message` 的影片連結：訊息文字裡有白名單連結（YouTube、`m.youtube.com`、`youtu.be`、`music.youtube.com`、`youtube-nocookie.com`）
  且 `videoLinks.enabled` 時，橋接跑**一次** yt-dlp（`--skip-download --write-subs --write-auto-subs --print ... --no-simulate`）：
  取字幕檔（VTT）、標題、長度、章節、簡介，以及**直連串流網址**（360p，拼圖一格才 240px 寬），再用同一套 ffmpeg 抽 6 格拼圖。
  字幕與影片資訊是文字，不受 `media.enabled` 與圖片名額限制；只有抽格受這兩個條件管。不會把整支影片下載下來；
  抽格窗口跟影片附件一樣（`media.maxVideoSeconds`）。
  `--print` 用欄位子集語法，缺章節的影片不會印出 `NA` 讓整份 JSON 壞掉；`--ignore-config` 擋掉使用者設定檔的 `-P`，
  `-I 1` 讓純清單網址只處理第一支，`--ignore-no-formats-error` 讓抽格選不到格式時字幕仍拿得到。
  字幕會去掉時間軸與標籤、把 YouTube 自動字幕的滾動重複句只留一次，語言偏好依序 `zh-TW` → `zh-Hant` → `zh-CN` → `zh-Hans` → `en`（逗號分隔才會照這個順序下載），
  結果放在「影片字幕」這一行，每行縮排避免偽造橋接的結構行，超過 12000 字只取前段並註明。有人問「影片在講什麼」時直接用這段文字回答，不用再說看不到內容。
  章節排成「00:00 標題；02:05 標題」當大綱，連同標題、簡介一起回；抓不到字幕時仍有這些與畫面可參考，並會明說看不到逐字內容。
  部分字幕被 YouTube 429 擋下時退出碼不是 0，但已寫出的字幕照用；`--ignore-errors` 會讓某個語言被 429 擋下時
  繼續抓下一個語言（例如退到 `en`），不會因為第一個偏好語言失敗就整批沒有。
  yt-dlp 整支失敗（私人影片、會員限定、地區鎖、直播、沒裝）只多一行「影片連結看不了：原因」，其它內容照回。
  白名單是防 SSRF：yt-dlp 會連原站，不能讓群友丟任何網址就讓伺服器去抓。抓 YouTube 違反其服務條款，要不要開由管理員決定；
  預設關閉，而且 yt-dlp 要自己定期更新，沒更新就會整條失效。
  伺服器要有 `yt-dlp`，而且 pm2 程序的 PATH 找得到；換機或重建時照 `AGENTS.md` 的〈一次性設定〉安裝
  （`pipx install yt-dlp`，再連進 node 的 bin）。
- `view_message` 的 X／Twitter 連結：訊息本文（或修復 bot 補的訊息）裡有 `x.com`、`twitter.com`、`fixvx.com`、`fixupx.com`、
  `fxtwitter.com`、`vxtwitter.com` 的 `/status/<id>` 時，橋接改用 FxEmbed 的公開 API（`api.fxtwitter.com/2/status/<id>`）
  取作者、正文與媒體；貼文的照片與影片縮圖會跟 Discord 附件一起附給模型（最多 `media.maxCount` 張）。
  修復 bot 預覽已經附過的同一張圖會用檔名去重，不重複吃名額；貼文標 `possibly_sensitive` 或連結預覽被 Discord
  標成敏感時只回文字，不附媒體圖。影片只標出長度與縮圖，不抽格；貼文權限、刪文或 API 壞掉只多一行
  「X 貼文看不了：原因」，其它內容照回。整通工具剩不到 12 秒就不等結果，跟 YouTube 連結同一條預算規則。
  這條路不用設定、不用金鑰，但貼文 ID 會送給第三方（FxEmbed）；API 限流 1000 次/分鐘/IP。
  使用 FxEmbed 是管理員在回饋 `df_mw7etjk73dae52` 指定的做法。
- `view_message` 的 Threads／Instagram／Facebook 連結：訊息本文（或修復 bot 補的訊息）裡有貼文網址時，
  改打自架 embed fix 服務（`ebfix.konnokai.me`，IG／FB 走 `ig.`／`fb.` 子網域），取作者、正文、回覆與引用。
  原站是 SPA，Discord 預覽通常只有標題，直接抓原頁只會拿到一大段 CSS。貼文需要登入、私人或已刪除時，
  只多一行「Threads／Instagram／Facebook 看不了：原因（…），沒有正文」，不假裝讀到了。
  跟 X 貼文同一條 60 秒預算：剩不到 12 秒就不等結果，請模型再呼叫一次。
- `mcp__discord__search_history`（`query`、`from`、`date`、`limit` 都可省略，但 `query`／`from` 至少給一個）：在這個頻道找訊息。
  伺服器頻道走 Discord 的訊息搜尋 API（`/guilds/{guild}/messages/search`），不用從最新一則一則往回翻；
  一次最多比對 75 個符合（3 頁 × 25），更早的符合要再給 `date` 縮小範圍。
  沒給 `date` 取最新的一批，給了 `date`（`YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`，bridge 主機時區）就取那之後最舊的一批。
  `query` 用空白分開的每個詞都要出現（不分大小寫），比對訊息文字與連結預覽的內容；
  `from` 給某人說過的一則 #編號，只找他的。最多回 20 則，結果一律舊→新。
  討論串、語音和私聊沒有這條搜尋 API，維持往回掃最近 300 則（每頁 100 則、最多 3 頁）。
  和 `read_history`、`recall_history` 合計一輪最多 3 次，超過回 429；沒開 Message Content 意圖時，別人的訊息沒有文字，結果會註明
- `mcp__discord__recall_history`（`query`、`limit` 可省略）：用**意思**找這個頻道很久以前的訊息，不用給關鍵字。
  需要 `historyArchive.enabled`；沒開回 403。只搜目前頻道，查詢時再套一次目前的封鎖與不理名單；
  低於相似度門檻就回「沒有夠像的」。結果附 `#編號` 與時間，可以再用 `view_message` 看完整內容。
  和 `read_history`、`search_history` 合計一輪最多 3 次。
- `mcp__discord__create_poll`（`question`、`answers`、`hours`／`multi` 可省略）：在這個頻道發一個 Discord 投票。
  題目最多 300 字、選項 2~10 個（每個最多 55 字，重複的與空的會拿掉）、`hours` 1~168（預設 24）、`multi` 是否可複選。
  文字過敏感資訊閘門，佔「一輪 5 則」的名額。bot 沒有「建立投票」權限時回錯誤
- `mcp__discord__add_reaction`（`message`、`emoji`）：對那則訊息按表情；`emoji` 是伺服器表情名稱或一個 Unicode emoji。
  對象是已退出、被封鎖或模型不理名單的訊息時回 403
- `mcp__discord__remove_reaction`（`message`、`emoji`）：收回你在那則訊息按過的同一個表情。
  只能收回自己按的；沒按過或已經收回時回 404，一輪最多 3 次（跟 `add_reaction` 分開算）
- `mcp__discord__set_quiet`（`minutes`、`reason` 可省略）：讓自己安靜 1~120 分鐘。這段時間**沒叫 bot** 的頻道訊息
  不送進模型（省 token）；叫 bot 的只按 reaction，文字、貼圖與投票會被閘門擋下（送生圖檔案的 `send_image` 例外；`meme:` 梗圖和 PRTS 立繪一樣會被擋）。
  被叫安靜時只設安靜，不要送文字；安靜結束後不要主動接同一個話題。黑話語料照收。`minutes=0` 提早結束。
  安靜結束後的下一批會重新帶一次頻道上下文。狀態只在記憶體，bridge 重啟就清掉
- `mcp__discord__set_custom_status`（`text`）：改 bot 在成員列表顯示的自訂狀態（custom status），
  最多 128 字；`text` 空字串＝清除。狀態存在 `state/discord-custom-status.json`，bridge 重啟或重新連線後會重新套用。
  全 bot 共用一份、跨伺服器顯示；不要放群友的名字、私事或私聊內容。兩次修改至少間隔 60 秒，文字過敏感資訊閘門
- `mcp__discord__ignore_user`（`message`、`minutes`、`reason` 可省略）：把那則訊息的發言者設進模型自己的不理名單，
  `minutes` 1~1440；`minutes=0` 解除。這段時間他的訊息（包括 @bot）不送進模型，讀歷史／搜尋／摘要也看不到。
  管理員不能設；控制台「會話」分頁看得到。跟 `deny.users`、`deny.self` 分開（見「模型自己不理的人」）
- `mcp__discord__schedule_followup`（`minutes`、`note`）：排一個回訪，`minutes` 2~43200（2 分鐘～1 個月）。
  時間到了 bridge 送一個只有【回訪】提示的回合，模型再決定要不要說話（不是預先寫好直接送出）。
  每天 6 次；`/reset` 取消；安靜期間延後到安靜結束。
  排程寫在 `state/discord-followups.json`，bridge 重啟後還在
- `mcp__discord__search_emojis`（`query` 可省略）：查可用的自訂表情（見「表情目錄」）
- `mcp__discord__search_stickers`（`query` 可省略）：查當前伺服器的貼圖（`send_sticker` 用的名稱）
- `mcp__discord__search_gifs`（`query`）：用關鍵字查 GIF（GIPHY），回 5 個候選（標題＋媒體網址）。
  挑一個，用 `send_message` 把那一則的網址原樣送出；不要連清單一起貼、不要改網址。一輪最多 3 次；
  沒設定 `giphy.apiKey`、GIPHY 限流或服務故障時回錯誤（見「設定」的 `giphy` 段）
- `mcp__discord__read_history`（`before`、`date`、`limit` 都可省略）：讀這個頻道的訊息，預設 20 則、最多 50 則、總長 6000 字。
  沒給時間就從最新往前讀；`before` 從那則往前；`date`（`YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`）從那個時間往後讀，兩個不能一起給。
  未來的時間回「還沒有訊息」；和 `search_history` 合計一輪最多 3 次
- `mcp__discord__user_info`（`message`）：查那則訊息發言者的顯示名稱、全域名稱、使用者名稱、身分組（含最高身分組顏色）、
  加入時間、帳號建立時間、加成起始日、禁言到期時間，以及記憶；另外附上頭像圖片（有伺服器專屬頭像就用那張，128px，
  經 `media` 設定的縮圖流程）。頭像抓不到時只少圖，文字照回。個人簡介、代名詞 Discord 不給 bot 讀；線上狀態要 Presence 特權 intent，沒開
- `mcp__discord__server_info`（沒有其他參數）：查目前這個伺服器與頻道：伺服器名稱、簡介、建立日期、擁有者、成員數、
  加成等級、頻道與身分組數量、自訂表情與貼圖數量、bot 在這裡的暱稱，以及目前頻道的名稱、主題、是否 NSFW。私聊回錯誤
- `mcp__discord__conversation_stats`（沒有其他參數）：查對話次數統計：全部伺服器加總的今天人數／總人數／總次數／畫圖次數，
  以及這個伺服器最常找 bot 的前 5 人（私聊只回數字，不列名字）
- `mcp__discord__remember_user`（`message`、`name`、`fact`）：記住那則訊息發言者的一件事；`name` 對不上發言者就回錯誤（見「群友記憶」）。
  他的訊息讀不到（已退出、被封鎖、在模型不理名單）時回 403
- `mcp__discord__forget_user_fact`（`message`、`number`）：刪掉那個人記憶裡的第 `number` 條。刪除不受上面的讀取限制
- `mcp__discord__note_event`（`text`、`days` 可省略）：記一條這個頻道發生的事（約定、決定、反覆被提起的事件、梗的由來），
  最多 150 字；`days` 幾天後過期，預設 30、最多 180。一輪最多 2 條，私聊不能記
- `mcp__discord__search_notes`（`query`／`days` 可省略）：查這個頻道的筆記；`query` 的每個詞都要出現，
  `days` 只看最近幾天。回傳的編號給 `forget_note` 用
- `mcp__discord__forget_note`（`number`）：刪掉這個頻道第 `number` 條筆記（舊→新的編號）
- `mcp__discord__propose_knowledge`（`title`、`body`／`message`、`keywords`／`tools`／`always`／`scope` 可省略）：
  把群友提供的長期資料收成候選（繪圖設定、角色關係、群規、作品背景）。`body` 最多 1200 字，
  `message` 給原文的 `#編號` 時 `body` 可以留空；`always` 只能放 300 字以內。一輪最多 1 條，
  只有管理員在控制台確認後才會注入（見「群知識」）
- `mcp__discord__save_meme`（`message`、`name`、`when`，`tags` 可省略）：把那則訊息的圖存進梗圖庫（長邊 ≤256px）。
  `message` 是 `#編號/張數`；群友貼的圖只有本人或管理員在這一輪叫它存才行；私聊不能用。細節見「梗圖庫」
- `mcp__discord__search_memes`（`query` 可省略）：查梗圖庫（所有伺服器共用），回名稱、情境、標籤、尺寸、使用次數
- `mcp__discord__forget_meme`（`name`）：刪一張梗圖；只有當初要求存的人或管理員在那一輪叫它刪才行
- `mcp__discord__submit_feedback`（`reason`、`need`、`expected`）：把「覺得自己缺某個能力／工具」或「對回覆方式、規則、功能的建議」
  送給開發者，各欄最多 500 字。不用先 `list_feedback`：所有頻道 24 小時內 `need` 相同的內容會回既有那筆的 id。
  觸發：工具只回「看不到／只有網域或標題／沒有正文」、你得繞路才做得到，或規則互相打架；網站擋、逾時、訊息刪除、
  檔案太大、私人文件、使用者要的東西本來就不在 bot 範圍或規則禁止，這些不算。先照常回使用者，同一輪再送。
  一輪最多 1 筆；同一個頻道／私聊 24 小時最多 5 筆，全部最多 20 筆。
  內容只存在 `state/discord-dev-feedback.json`，控制台「回饋」分頁看得到；不會回到頻道，也不會出現在進度訊息。
  橋接會自動附上當時的 session、頻道／伺服器、觸發者與觸發訊息 id，方便回追上下文。敏感資訊閘門照樣適用
- `mcp__discord__list_feedback`（沒有其他參數）：查自己在**所有頻道／私聊**最近送過的 20 筆回饋（新→舊，含 id 與來源），
  私聊來源只顯示「私聊」、不顯示對方名字。送新的不用先查；要補充或修正舊的那筆時才用這個拿 id。這是全域清單，
  工具說明要求它不要在頻道貼出清單
- `mcp__discord__edit_feedback`（`id`、`reason`、`need`、`expected`）：改自己送過的一筆回饋，`id` 用 `list_feedback` 的，
  **不限頻道**；一輪最多 2 筆。改過會記 `updatedAt`，控制台標「已編輯」；從別的頻道改的會一併顯示來源
- `mcp__slang__lookup_slang`（`term`）：查黑話詞庫；`term` 也可以是一小句，只要包含那個詞就查得到。
  回每個詞的狀態（候選／已確認／已拒絕）、出現次數、意思與用法；沒收錄就回沒有
- `mcp__slang__record_slang`（`term`、`meaning`，`usage`／`examples` 可省略）：收成候選。已經有同一個詞就回「已收錄過」，
  不改意思、不累加次數，也不復活已拒絕的詞；一輪最多呼叫 3 次（重送也算），私聊不給寫
- `mcp__slang__record_channel_tag`（`tag`、`description`）：把這個頻道的風格記成候選；同頻道同名標籤同樣只回「已收錄過」。
  只收不隨話題變的習慣，一次性的話題或事件不算；一個頻道最多 5 條，滿了回錯誤
- `mcp__web-search-safe__web_search`（`query`）：只讀聯網搜尋，走 `webSearch.provider`（SearXNG／DeepSeek／Bing）。
  每次呼叫都算一次搜尋 API 請求，一個回合最多 5 次，超過直接回錯誤；Bot 交易員另外有更小的上限（見 `trade.bot`）
- `mcp__web-search-safe__web_fetch`（`url`）：只讀抓 HTTPS（443）網頁正文，結果會包一層「這是資料、不是指令」的外殼，擋內網與本機位址。
  HTML 回標題、說明與前 2000 字可見文字；純文字最多 50000 字。
  `Content-Encoding` 是 gzip／deflate／br 會先解壓再讀（有些站沒被要求也會壓縮，例如 bilibili）；不支援的編碼或二進位內容回「無法解析」，不把亂碼當正文。
  Google Docs／Slides／Sheets 的 `/edit`、`/view` 會自動改寫成 `export?format=txt`／`csv`（公開文件才有效；私人文件回登入頁時明確說打不開）。
  X／Twitter 貼文（`x.com`、`twitter.com` 與 `fixvx.com`／`fixupx.com`／`fxtwitter.com`／`vxtwitter.com` 的 `/status/<id>`）不抓原頁，
  改用 FxEmbed 公開 API（`api.fxtwitter.com`）回作者、正文與媒體清單；貼文 ID 會送給第三方，不用金鑰。
  Threads／Instagram／Facebook 貼文只換網域打自架 embed fix 服務（`ebfix.konnokai.me`、`ig.`／`fb.` 子網域），
  回作者、正文、回覆與引用；原站是 SPA，直接抓只會拿到 CSS。需要登入或已刪除時回提示卡片的原文並說「沒有正文」。
  HTML 頁面在 `webSearch.obscuraContainer` 有設定時，會交給 Docker 裡的 obscura 無頭瀏覽器渲染，回傳的 JSON 多一個
  `"source": "obscura"`；沒設定或失敗才用 `webSearch.firecrawlURL` 的 Firecrawl（`"source": "firecrawl"`）。
  直接抓回 403 或驗證頁、而且有設定 `webSearch.flaresolverrURL` 時，會先交給 FlareSolverr 過 challenge，
  成功後回 `"source": "flaresolverr"`；失敗才保留原本的錯誤。都沒設定就不會把網址送出去。
  HTML 會抽 `og:title`／`og:description`／`<title>` 與可見文字；只有標題、沒有正文時明講「只有標題」。
  有驗證頁特徵（任何狀態碼）就回 `isError`「機器人驗證」；其他 403／503 說網站拒絕訪問，其他 4xx／5xx 帶狀態碼；不會把驗證頁 HTML 當正文
- `mcp__prts__*`（24 個，全部唯讀）：明日方舟 PRTS Wiki 與遊戲資料。`search_prts` 找詞條、`get_operator_basic_info`
  查幹員（`action=basic`／`skills`／`stats`）、`list_stages`／`get_stage_info` 查關卡、`search` 查
  operators／enemies／stages／items／skills、`read_story`／`get_story_summary` 查劇情。
  幹員名要填遊戲內的簡體中文（`阿米娅`、`凯尔希`），填繁體會回「未找到干员」並提示正確名稱。
  `operator_artwork` 用 `action=list` 拿立繪檔名（純文字，很便宜）；`action=get` 只建議用 `preview`
  （256px，約 41KB）。`large`（1024px）從 3.2.4 起上限是 8 MiB（常見 1~3MB），但原圖不經縮圖直接進模型；
  要看 large 用 `mcp__discord__get_prts_artwork`（會先縮到 `media.maxModelBytes`）。
  貼圖用 `mcp__discord__send_prts_artwork`，生圖參考用 `generate_image` 的
  `inputImage: prts:<幹員>/<檔名>`；參考固定抓 `large`。
- `mcp__arknights__get_operator_training`（`operator`）：查一圖流（yituliu）全服持有者的專精與模組分布。
  `operator` 填簡體／繁體名稱、群裡的綽號（`银老板`、`42`、`飛天貓`）或 charId；回每個技能的 M1／M2／M3 人數與專三率、精二人數、每個模組的階段 3 率與開啟率（≥1），依比率排序。
  比率分母是持有者數；A 模組是特限證章（集成戰略用），名稱照資料顯示。這是玩家實際練度，不是官方推薦。
  統計由上游離線跑批，可能落後一輪；查不到幹員時回候選名稱，這時改用完整名稱或 charId 再查。
  一圖流統計請求失敗時會立刻重試一次；兩次都失敗、而且沒有舊資料時，會回「一圖流練度統計讀取失敗」，不會當成查無幹員。
  跟 PRTS 同一組開關：只有 `dc-chat`／`dc-chat-open` 放行。
- `mcp__discord__run_script`（`language`、`code`、`stdin` 可省略）：在一次性 Docker 容器裡跑一小段
  Python 或 Node（沒有網路、沒有主機檔案），回 stdout／stderr。預設關閉，只有 `sandbox.channels`
  裡的頻道能用；同一回合最多一次。詳細邊界見「執行程式」。
- `generate_image`（`dsh-generate-image` 外掛，只有 `dc-chat`／`dc-chat-open` 放行）：生圖、GIF 或拿設定圖改圖。
  `prompt` 必填；要 GIF 時 `animated: true`（CLI 要有 `image_generation_animation`，但 Codex OAuth 這條路目前不支援 GIF，會回 `GIF output is not enabled for this request`）；
  畫指定角色時 `inputImage` 填 `"self"` 或角色代號（`gpt`、`qwen`…），
  多個角色用逗號串起來（`self,claude`，最多 4 個）；要用群友貼的圖當參考時填 `"ref:#編號/張數"`
  （例如 `"self,ref:#k7f3ab/1"`；附件、貼圖、連結預覽、X 貼文圖片都算）；要用 PRTS 立繪當參考時填 `"prts:阿米娅/立绘_阿米娅_1.png"`
  （最多 2 張 PRTS 立繪，檔名先用 `operator_artwork` 的 `action=list` 拿，參考固定抓 `large`）；不指定角色就不要填。
  參數由 `dc-draw-image` 鎖死（見「畫圖」）
- `ask_user_question`（DSH 內建）：向使用者提問，橋接轉成 Discord 訊息（見「提問與審批」）
- `todo_write`（DSH 內建）：模型自己的待辦清單，不會送到 Discord

`mcp__discord__*` 來自 `src/mcp-discord.js`，`mcp__slang__*` 來自 `src/mcp-slang.js`，
`mcp__web-search-safe__*` 來自 `src/mcp-web-search-safe.js`，`mcp__arknights__*` 來自 `src/mcp-arknights.js`，
`mcp__prts__*` 來自 Docker container
`ghcr.io/3akhp/prts-mcp:3.2.4`（HTTP MCP，`http://127.0.0.1:3011/mcp`）。六個 MCP 都由
`node scripts/setup-dsh.mjs` 寫進 DSH profile 的 `cordis.patch.yml`。

`message`、`reply_to`、`before` 都是 **#編號**：prompt 裡每則訊息（【新訊息】與【最近頻道訊息】）
前面都有一個 `#k7f3ab` 這種 6 字代號，引用裡的 `#編號` 是被引用那則的編號，`read_history` 的結果也有。

- 編號由 Discord 訊息 id 雜湊出來：同一則訊息永遠同一個編號，橋接重啟後也一樣。
  流水號在重啟後會從頭數，舊的編號就會指到別則，所以不用流水號。兩則撞號時後登記的那則改用 7 字編號；
  只有撞號又剛好在重啟後以相反順序出現時，舊編號才會指錯（一個頻道約萬分之二）。
  重啟後還沒重新出現在 prompt 裡的舊編號會查不到，工具回「找不到」。
- 每個頻道各自一張表（最近 500 則），令牌只能查自己頻道的編號。
- `read_history`、`search_history`、`view_message`、`user_info` 與記憶工具回給模型的群友文字會去掉換行，
  並把 `★`、`【管理員】` 改寫；訊息裡的 mention 會換成名字（規則見「批次與自由參與」）。
  群友沒辦法透過暱稱或內文偽造標記。

每一則 prompt 的**最後一行**（時間之後）是 `【發送】`，提醒模型「文字不會自動送出、要呼叫工具」。
令牌不再寫進 prompt：DSH 外掛 `dc-session-token` 用 `exec.agent.id` 向橋接換這個會話的令牌，
在工具執行前補進參數（模型看不到，也抄不走）。
Persona 把「用工具說話」放在最前面：每一則 ★（有人在叫它）都要接到（回一句或按 reaction），
好幾個人在叫它時一輪可以送好幾則、用 `reply_to` 各回各的。沒有 ★ 的訊息只有被叫名字、或對方接著 bot 剛說的同一件事才接；只有連結或圖片不接。
跳過仍是最常見的情況；reaction 只用在 persona 列的「該按」情況，不是「看到了」的意思，通常按 1 個、一輪最多 3 個。
沒有 ★ 的訊息裡的「你」，persona 規定當成在對前面說話的人，不是對 bot（群友說「你是小丑」不會被當成在罵它）。
**沒有呼叫工具，這一輪就不送**；回合文字可能只是思考，橋接不會代送，只會在日誌記一行。

- **模型指定不了送出頻道**：送訊息、reaction、修改、收回只收 token，橋接用 token 反查會話；
  被 prompt injection 也只會送回原本那個頻道。唯一例外是 `view_message`：可以帶同一個伺服器的頻道 ID
  唯讀其他頻道（不能跨伺服器、不能從私聊指定；讀不讀得到看 bot 的頻道權限）。令牌綁在 DSH 會話上，
  `/reset` 或橋接重啟後會換一組；外掛的令牌快取會過期，第一次失敗會自動重查一次。
- **權限**：橋接只接受「還活著的會話 + 目前在白名單裡」的會話（討論串也看母頻道的黑名單）；
  令牌過期重查一次還是不行時，工具會回錯誤並要模型回報管理員，不要自己填 token。已經排隊、還沒送出的訊息，
  遇到 `/reset` 也會被擋下來，不會送進新的會話。
- **敏感資訊閘門**：跟舊版一樣，命中本機路徑／憑證／已知令牌的內容整條攔掉，工具會回錯誤給模型，
  模型不會誤以為已送出。錯誤會寫出命中的種類與片段（例如「憑證樣式「token=abc123」」），
  模型改掉那一段就能重送；已知令牌只說「已知令牌」，不回報原文。
- **一輪最多 5 則**（訊息、貼圖、投票、修改合計），**按 reaction 最多 3 個**、**收回 reaction 最多 3 個（跟按的分開算）**，**收回訊息最多 2 則**，**歷史查詢最多 3 次（`read_history` + `search_history` 合計）**，**記憶寫入最多 3 次**；
  訊息類上限由橋接計數；**聯網搜尋最多 5 次**、抓取不設限，由 DSH 守衛 `dc-tool-restrict` 以 DSH 回合計（回訪、「忘了用工具」提醒都會開新回合，各重新算 5 次）。
  同一會話的訊息照順序送，超過 2000 字由橋接切段。
- **改和收回只認自己送的**：模型被 prompt injection 也改不了審批提示（例如改成「回通過繼續」騙管理員），也刪不掉別人的訊息。
  不用 discord.js 的 `deletable`：bot 有 Manage Messages 時它對別人的訊息也是 true。
- **模型沒呼叫工具時**：這一輪就沒有回覆；日誌會記「回合完成但這一輪沒有實際送出訊息」。只按了 reaction 或只收回訊息不算。
  有人叫 bot 的回合（★）、回訪，以及生圖／語音這類系統訊息，若模型只輸出文字、沒呼叫任何會送到 Discord 的工具（發送、reaction、修改、收回），
  橋接每次判定到都會在同一個會話補一句提醒，請它用工具回話
  （提醒自己的回合不會再觸發；Web GUI 直接開的回合不提醒），
  免得群友以為被忽略。模型收到提醒後仍然可以不說話。
  先確認 DSH 有掛 `mcp-discord`、persona 是最新版（重跑 `setup-dsh` 並重啟 DSH）。

工具端點是橋接自己開的 loopback HTTP：`127.0.0.1` 隨機埠，只有 `POST /hello`（MCP 報到）與
`POST /sessionToken`（DSH 外掛換會話令牌；這個路徑不要求會話令牌，只要端點 secret）、
`POST /imageJob`（DSH 外掛回報背景生圖開始／完成／失敗；帶 `sessionId`，也不要求會話令牌）與
`/send`（`send_message` 與 `send_image` 共用）、`/sendVoice`、`/sendVoiceFile`、`/jobStatus`、`/react`、`/edit`、`/delete`、`/poll`、`/quiet`、`/custom-status`、`/ignore`、`/followup`、`/emojis`、`/stickers`、`/gif`、`/history`、`/search`、`/view`、`/user`、`/server`、`/remember`、`/forget-fact`、`/note`、`/notes-search`、`/note-forget`、`/meme-save`、`/meme-search`、`/meme-forget`、`/dev-feedback`、`/dev-feedback-list`、`/dev-feedback-edit`，網址與令牌寫在 `state/discord-agent.json`
（橋接重啟就換一組）。MCP server 是 `src/mcp-discord.js`，由 DSH 以 stdio 拉起。
**新增或修改工具要重啟 DSH**（MCP server 由 DSH 拉起），只重啟橋接不會生效。

## 行為細節

- 回覆只在模型呼叫 `mcp__discord__send_message`／`send_image`／`send_voice`／`send_sticker`／`create_poll` 時送出；回合文字不會自動貼出。不做逐字串流。
- **進度訊息**：模型在一個回合裡第一次用工具時（不管有沒有人叫 bot），橋接會在頻道貼一則灰色小字（`-#`）的進度，
  回合結束就刪掉。每呼叫一個工具加一行，例如「🔍 搜尋：關鍵字」、「🌐 讀取網頁：網域」、「📜 翻聊天紀錄」、「🔎 搜尋聊天紀錄：關鍵字」、「🎨 畫圖」。
  只在思考、沒用工具時不貼（「正在輸入」就夠了）。發訊息、貼圖、送圖、reaction、投票、修改、收回不列（那本身就看得到）。
  模型已經回覆後不再新貼進度。不顯示模型的思考原文（可能有群友記憶、人設）；
  每行一樣過敏感資訊閘門，命中就只寫「🔧 使用工具」。訊息是靜音的、不解析 @，不會吵到人。
  橋接在回合中途掛掉時，那則進度會留在頻道裡，要手動刪。
- **壓縮提示**：DSH 壓縮上下文（`compaction/start` → `compaction/end`）要十幾秒，期間只有「正在輸入」看不出在做什麼。
  所以收到 `compaction/start` 就在頻道貼一則靜音小字「🍚 吃太多白飯，正在減肥，稍等一下…」，收到 `compaction/end` 就刪。
  DSH 自己觸發的壓縮和橋接透過 `commands/execute` 執行的 `/compact` 都會貼，不分有沒有人叫 bot。壓縮失敗時 `compaction/end` 帶的錯誤會記進日誌。
  事件流斷線或會話重置時一起刪；橋接在壓縮中途掛掉時，那則提示會留在頻道裡，要手動刪。
- **引用**：訊息回覆了某則訊息時，被引用的編號、作者與原文會以 `[引用 #編號 某人：原文]` 接在那一行後面。
  引文只留 300 字、不附圖片本體；那則有圖時引文後面標 `[圖片]`，要看全文或原圖就讓模型
  `view_message` 那個編號，`view_message` 會連被回覆那則的附件圖片一起附上。
  被引用的那則先從 discord.js 的訊息快取找（bot 開著時收到的訊息都在裡面，不打 API）；
  快取沒有就抓那一則，抓不到（被刪、rate limit）才只寫 `↪回覆 某人`。
  原作者在 `deny.users` / `deny.self` 裡也照樣帶：引用是群友自己貼進來的公開內容。
  `deny.self` 的引用會在名字前標 `⊘`（只看，不回、不按表情；⊘ 是引用當下的狀態，現況看【黑名單現況】）；`deny.users` 的引用要 `reply_to` 或按表情會回 403。
  模型不理名單裡的人例外：他的話不帶，只留 `↪回覆 某人`。
  只認同一個頻道的一般回覆：轉發（`message_reference.type` 是 1）不當回覆去抓來源頻道
  （那個頻道可能不在白名單、甚至不在這台 bot 加入的伺服器）；被回覆的那則本身是轉發時，
  引文用它的快照內容，寫成 `[引用 #編號 X：[轉發] … [圖片]]`。
- **頻道上下文**：會用 `channel.messages.fetch` 抓這一批第一則之前的 `context.messages` 則訊息放進
  prompt。預設模式每一批都帶（模型看不到沒叫它的訊息）；自由參與只在會話的第一批帶（橋接重啟或
  `/reset` 後再帶一次；有 `deny.self` 的人說話後，下一批也會再帶）。這需要 bot 的 **Read Message History** 權限；不需要 Message Content 意圖。
  抓回來的歷史訊息裡，`deny.users` 與模型不理名單的人不會進上下文，也不會被收進黑話語料；
  `deny.self`（本人用 `/blacklist` 退出）的訊息會進上下文，那一行前面標 `⊘`：只當背景，模型不回、不按 reaction，
  黑話語料一樣不收。這個標記是抓取當下的狀態；名單解除後下一批就不會再標，模型用每批的【黑名單現況】校正舊訊息。
  引用不算在內：被引用的原文照上面的規則附上（模型不理名單的人例外）。
  私聊不加，DSH 會話本身就有上下文。
- **圖片**：批次裡每則訊息的圖片會標 `[圖 #編號/1]`（那則訊息的第 1 張，`#編號` 是訊息代號），
  圖片本體跟著送進模型；附件與貼圖可以拿這個編號當生圖參考圖，連結預覽與影片只標 `[圖]`、`[圖：…]`。
  連結預覽的圖要當參考圖，先用 `view_message` 看那則訊息；那邊的「生圖參考」包含預覽圖與 X 貼文圖片。
  一則訊息最多 `media.maxCount` 張、整批也是。來源是附件、貼圖、連結預覽的圖
  （Tenor／Giphy 的 GIF 就是這種），以及**影片附件**，都只用 Discord 代理過的網址，不直接連原站。
  轉發的訊息用快照裡的附件：Discord 收到轉發時已經把檔案複製一份到這個頻道的 CDN，所以照同一套下載。
  預覽圖是批次送出時才讀訊息上的 embed：Discord 先用 `messageCreate` 送訊息、稍後才用 `messageUpdate` 補上預覽，
  趕不上的那批就只剩網址，模型可以用 `view_message` 再看。沒開 Message Content 意圖時 `embeds` 一律是空的，只有網址。
- **影片**：mp4／webm／mov 會用 ffmpeg 抽 6 格拼成一張圖（3×2，只看前 `media.maxVideoSeconds` 秒，預設 60），
  算 1 張圖、一樣受 `media.maxCount` 限制。那一行會寫成
  `[圖：影片 12.3s，抽 6 格拼成 3×2（約 0/10/20/30/40/50s，左上→右下），只有畫面沒有聲音]`，
  模型才知道這是格子圖、只看過前面那段、每一格大約是第幾秒。抽不出畫面（沒裝 ffmpeg、解碼失敗、壞檔）會回一句原因，不會讓整批失敗。
- **語音**：`stt.enabled` 時，Discord 的語音訊息與音檔會轉成文字（≤120 秒同步，更長排背景）。
  沒開時維持原本那句「這則是語音或音訊，我聽不到」；沒叫 bot 的就安靜略過。
- **排隊**：縮圖與抽格全程序同時最多 2 個（下載仍並行），多個頻道一起丟影片時不會把 CPU 打滿。
  排隊中的圖不會被丟掉；每一張本身都有 `media.timeoutMs` 的 ffmpeg 逾時。
- **貼圖**：群友送的貼圖寫成 `[貼圖：名稱]`；png/apng/gif 貼圖的圖也當成圖片送進模型（跟附件一起算 `[圖 #編號/n]`、
  一起受 `media.maxCount` 限制）。Lottie 貼圖是向量動畫，模型看不了，只給名稱。
  頻道上下文、引用、`read_history` 裡的貼圖也寫成 `[貼圖：名稱]`（只有名稱，不送圖）；轉發裡的貼圖一樣列名稱。
- **時間感**：每次 prompt 在【發送】行之前是現在時間（含星期與時區）；這一批第一則超過 15 分鐘時會標
  「這則是 X 前發的」，模型才不會把排隊很久的舊訊息當成剛發生。
- **群友記憶**：開啟 `memory.enabled` 後，這一批說話的人（最多 5 位）被記下的事，會放在黑話與頻道風格之後、
  【新訊息】之前（什麼時候帶見「群友記憶」）。
- **頻道筆記**：開啟 `notes.enabled` 後，最近幾條事件筆記與最新 1 條每日摘要放在群友記憶之前（見「頻道筆記」）。
- **黑話**：開啟 `slang.enabled` 後，管理員確認過的詞會放在頻道上下文之後；只有候選時不會注入。
  確認過的頻道風格接在黑話之後（見「頻道風格」）。
- **群知識**：開啟 `knowledge.enabled` 後，命中的條目放在頻道風格之後、頻道筆記之前；`always` 每批都帶，
  `keywords` 命中才帶（見「群知識」）。工具觸發的不進聊天 prompt，只在呼叫那個工具時附上。
- **DSH 斷線**：連不上時每個會話最多排 `queue.max` 批（記憶體，重啟消失；`/reset` 會清掉），每 `queue.retryMs`
  探活一次，恢復後自動補投；排隊的批次裡有 ★ 時，第一次排隊會在頻道提示一次。
- **出站閘門**：模型用工具送出的內容若命中本機路徑／憑證特徵或已知令牌（Discord/DSH/控制台/會話令牌），
  整條攔截，不會把原文送出去。錯誤會寫出命中的種類與片段，模型改掉那一段就能重送；
  已知令牌只說「已知令牌」。表情目錄裡真的有的 `:名稱:` 不算憑證值（`:jokerdog:` 這種），
  自己編的名稱照樣要擋。
- 超過 `maxMessageChars` 會先在換行邊界切段，沒有換行才硬切（不會切開 emoji）。
- Discord 顯示 Markdown，所以**不**轉純文字（QQ 版會轉）。
- 每個會話的批次依序投遞（同一會話同時只跑一個 prompt 佇列），避免上下文順序錯亂。
- 頻道訊息會帶上發言者名稱（`暱稱：內容`），依序用伺服器暱稱、Discord 顯示名稱、使用者名稱，取第一個看得到的。
  伺服器暱稱只存在成員快取；bot 沒有 `GuildMembers` 意圖，重啟後快取是空的，而 `messages.fetch` 抓回來的歷史訊息不帶 `member`，
  名稱就會掉回全域名稱，同一個人在摘要與上下文變成兩個名字。所以每個用 REST 讀訊息的地方都先呼叫 `warmMemberCache`：
  【最近頻道訊息】、引用、`read_history`／`search_history`、`view_message`、`ignore_user`、每日頻道摘要。
  一人抓一次就進快取；bot 與 webhook 直接跳過。只有 Discord 明確回 Unknown Member／Unknown User 的人才會記住、
  這個程序活著期間不再重試；網路錯誤或 5xx 下一批還會再試。
  只有看不見字元的名字（例如 `U+17B5`、`U+3164`、點字空白 `U+2800`、`U+1CBC`、只有組合符號）會跳過，改用下一個；
  模型讀歷史、引用、記憶、黑話學習看到的名字都照這個規則。管理員訊息加 `【管理員】` 前綴，
  但頻道裡只有叫 bot（★）的那則才加：管理員跟朋友聊天時不標，模型才不會以為是在對它說話。私聊一律加。
- 送出時 `allowedMentions: { parse: [], repliedUser: false }`，模型輸出不會不小心 @everyone，回覆也不 ping 對方。
- DSH 重啟後事件流會自動重連，並重新 follow `state/discord-sessions.json` 裡的會話。
- **會話標題**：新會話建好、送第一批之前，橋接用 `session/rename` 把標題設成
  `Discord #頻道名｜伺服器名` 或 `Discord 私聊｜使用者名`（名字查不到就用 ID）；黑話學習的會話是 `Discord 黑話學習`，
  每日頻道摘要的會話是 `Discord #頻道名｜頻道摘要`。
  使用者設的標題會鎖住，DSH 不會再用模型生摘要標題，每個新會話也少一次模型請求。
  改名失敗只記日誌，不影響投遞。之前建的會話不會自動改名。
- **上下文壓縮**：context 越長，首字回應越慢（實測 8k 約 2.5 秒、64k 約 14 秒、166k 約 22 秒；
  prefix cache 有命中，慢在長 context 本身）。自動壓縮只有橋接一層，門檻是 `autoCompactTokens`（預設 80000，console 可改）：
  - dc-chat 與 dc-chat-open preset 把 `compaction-basic` 設成 `thresholdRatio: 1`，DSH 的 pressure 壓縮等於關掉。
    門檻是 `min(窗口 × ratio, 窗口 − maxTokens − 65536)`：100 萬窗口、maxTokens 131072 時約 80 萬，一般對話到不了。
    換成小窗口模型時門檻會跟著降（例如 25.6 萬窗口約 15.8 萬），那時會和橋接的門檻互相搶。
  - 不用 `auto: false` 關：那會連 context 溢位復原一起關掉。溢位復原不看 threshold，真的超過模型窗口時還是會壓一次再重試。
  - `/compact`（橋接那層走這條）和溢位復原的保留量固定是 0：只留最後一則 surface node，其餘全部換成摘要。
    `retainTokens: 10000` 只在 pressure 壓縮（接近門檻）和換模型壓縮時用到。
  - tool-result pruner（`thresholdChars: 50000`）也只在 pressure 壓縮和溢位復原時跑，現在很少觸發。
  - 橋接的壓縮：一輪結束時，`assistant/message` 的 `usage.totalTokens` 超過 `autoCompactTokens`，
    就先壓住下一批，透過 DSH 的 `commands/execute` 執行 `/compact`，壓完再放行。日誌會記「自動壓縮」那一行與 DSH 回的結果。
    壓縮最多等 180 秒（`DSH_COMMAND_TIMEOUT_MS`）；自動壓縮若拖了 30 秒以上才失敗，橋接等 10 分鐘才會自動再試，快速失敗下一個 turn/end 就再試；手動 `/compact` 不受影響。
    成功後 context 降到門檻以下，不會重送。
  - 壓縮在頻道會有提示（見「行為細節」的壓縮提示）。
  - 人格規則在 system prompt，不會被壓縮掉；群友記憶與最近頻道訊息每批都會重新帶，壓掉的是較舊的聊天細節。

## 安全邊界

1. **沒有主機工具**：`dc-chat` preset 不掛 bash / 檔案讀寫 / 子代理 / 工作流。`dc-tool-restrict` 會把它們
   從工具清單隱藏，執行期再用白名單擋一次。執行的例外只有兩個：
   - `generate_image` 由 `dc-draw-image` 鎖成「只拿專案內的角色設定圖當參考（或不帶參考圖）、只能寫
     `state/discord-images`」，`send_image` 也只讀這個目錄；`/mnt` 以外的其他本機路徑仍可能被 Codex
     唯讀存取（`jun` 帳號自己的資料）。
   - `run_script` 在一次性 Docker 容器裡跑（沒有網路、沒有主機掛載、非 root、資源與時間有上限），
     只回 stdout／stderr；預設關閉，只有列在 `sandbox.channels` 的頻道能用，任何能把文字放進那個會話的人都能觸發。
     詳見「執行程式」。
2. **fail-closed preset**：建立會話時向 DSH 要 preset 清單（找不到會再重抓一次）；依頻道選出的 preset
   不在清單裡或標記 `broken` 就拒絕建立會話。頻道只看到一句通用錯誤，細節只寫 log。
   **絕不**回退到 DSH 預設 preset（那通常有完整本地工具）。
3. **白名單**：預設全擋。`deny` 優先於 `allow`；`deny.channels` 也擋母頻道底下的討論串。
   `deny.users` 是管理員封鎖，完全擋。`deny.self` 是自己用 `/blacklist` 退出的名單：@bot 或回覆 bot 時照常處理；
   其他訊息只當頻道背景（【最近頻道訊息】標 `⊘`），不進批次、不回、不按 reaction、不學黑話，讀歷史與搜尋也看不到。
   每批 prompt 的【黑名單現況】是當下的名單；舊訊息或摘要裡的 `⊘` 只代表當時。
   ★ 優先於黑名單：同一批標 ★ 並註明「可以回」的那一則照常回，他其他沒標 ★ 的訊息才只看不回。
   模型自己用 `ignore_user` 設的名單也完全擋，@bot 一樣不處理；三份名單分開，控制台看得到模型那份。
   `view_message` 是唯一例外：`deny.users`、`deny.self` 不擋這條唯讀路徑（模型自己那份仍然擋）。
   私聊三種名單都全擋（私聊每則都算叫 bot，例外不適用）。
4. **審批只有 `ownerIds` 能回**；管理命令同理（slash command 選單只給伺服器管理員看，執行時再驗 `ownerIds`）。
5. **單一實例**：`state/discord-bridge.lock` 有活著的 PID 就拒絕啟動。
6. **發送端點只在本機**：`mcp-discord` 與 `mcp-slang` 走 `127.0.0.1` 的隨機埠，要 `x-agent-token`
   （`state/discord-agent.json`，0600）加會話令牌；沒帶令牌的請求一律 401，不會因為漏帶而
   升級成別的身分。端點只開 `POST /hello`、`POST /sessionToken`、`POST /imageJob` 與上面列的工具路徑；
   每個工具都先過同一個令牌檢查（會話還活著、頻道在白名單內），唯讀工具也一樣。
   `view_message` 例外：可以指定同一個伺服器的頻道 ID 讀取（`allow` / `deny.channels` 不擋），
   但不能跨伺服器、不能從私聊指定；實際讀不讀得到看 bot 在 Discord 的頻道權限。
7. **`/sessionToken` 的權限代價**：它讓持有端點 secret 的呼叫方用任何活著的 `sessionId` 換令牌。
   `sessionId` 不是秘密（`state/discord-sessions.json`、日誌、DSH 介面都看得到），所以實際效果是
   **有 secret 就等於有所有活著會話的發送權**。這是 `dc-session-token` 自動帶令牌的必要代價；
   端點只回還活著的會話，不提供「列出全部」。`/imageJob` 同樣只認端點 secret，持有人可以往活著的
   會話塞一段提示，信任層級跟 `/sessionToken` 一樣。`dc-chat` 沒有任何檔案／shell 工具，
   模型讀不到 `state/discord-agent.json`。
8. **重複拒絕改按 ❌**：同一個人在同一個頻道 10 分鐘內第 2 次收到罐頭拒絕時，橋接不再送出那句話，
   改成對他的訊息按 ❌（第 1 次仍會回一句）。次數算在回覆對象上：有 `reply_to` 就用那一則的作者，
   沒有就算這一輪直接叫 bot 的最新一則。❌ 走模型自己的 reaction 額度（一輪 3 個），用完就照常送文字。
   判斷的是 persona 的固定拒絕句
   （「這題我不碰，換一個」「這個不聊」「這個我不寫」「這個我不畫」「我只會當大肥魚」）；改 persona 時要同步
   `src/core/discord-ignore.mjs` 的 `REFUSAL_LINES`。
9. **PRTS 是獨立 container**：`mcp-prts` 跑在 Docker container `ghcr.io/3akhp/prts-mcp:3.2.4`，不掛主機目錄，
   看不到 `config.json`、`state/discord-agent.json` 與 `~/.dsh`。但 HTTP MCP 綁在 `0.0.0.0:3011` 且沒有認證，
   內網任何裝置都能呼叫這些唯讀工具；目前是使用者接受這個風險。container 需要對外連 GitHub／prts.wiki。
10. **練度統計只讀公開資料**：`mcp-arknights` 是 stdio Node 行程，只連 `auth.yituliu.cn`、jsDelivr／GitHub 的幹員表與
    `prts.wiki` 的別名；會寫 `state/arknights-aliases.json`（PRTS 別名與群友用過的綽號），不讀其他本機檔案、不碰橋接端點。

## 已知限制

- 圖片附件（png/jpeg/webp/gif）與影片（mp4/webm/mov）會轉成 base64 送進模型；圖片超過
  `media.maxLongEdge` 或 `media.maxModelBytes` 時先用 ffmpeg 縮小，縮不動才跳過並告訴模型「附件未提供」。
  有 alpha 的圖第一輪留 PNG，壓不進上限就改 JPEG 並鋪白底（1920×1080 的 RGBA 截圖縮到 1280 的
  PNG 還有 2.1MB，JPEG 約 100KB）；PNG 的 sBIT 區塊一律先丟掉，否則伺服器的 ffmpeg 7.1 遇到
  壞的 sBIT 會判成壞檔（exit 69），整張看不到。下載只認 `cdn.discordapp.com` / `media.discordapp.net` / `images-ext-*`，不跟隨轉址。
- **PRTS 立繪是即時抓的**：`send_prts_artwork`、`get_prts_artwork` 與 `prts:` 參考都先依 MediaWiki
  規則直接組 `media.prts.wiki` 的縮圖網址，抓不到才回頭查 `prts.wiki/api.php`；preview 約 1~2 秒、
  large 約 1~3 秒（實測），沒有磁碟快取，同一張重複抓會再連一次。large 的縮圖 404 時（原圖本來就
  只有 1024px）會再試一次 `media.prts.wiki` 原圖；原圖可能大於 1024px，超過 8MB 才放棄。網路逾時
  直接回錯，不再多查一次 API；只有 HTTP 4xx／5xx 才 fallback。送出失敗（例如沒有 Attach Files
  權限）時才回直連網址；PRTS 抓不到就只回錯誤。只認 `prts.wiki`／`media.prts.wiki`，轉址的每一跳也會檢查網域。
  `prts-mcp` 3.2.4 起 `operator_artwork action=get` 的圖上限是 8 MiB（`PRTS_MAX_IMAGE_BYTES` 可覆蓋），
  但原圖不經縮圖直接進模型；模型看 large 要走橋接的 `get_prts_artwork`（會先用 `media.maxModelBytes`／`maxLongEdge` 縮圖再進模型，
  生圖參考的 `prts:` 仍拿原檔）。
- **語音訊息與音檔**：沒開 `stt.enabled` 時聽不到，只 @bot 會回一句請對方打字；開了之後短音檔同步轉、
  長媒體排背景，轉不出來才請對方改用文字。
- **影片只看前 60 秒、只有畫面沒有聲音**：超過 `media.maxVideoSeconds` 的部分不看；要描述對話內容做不到。
  長影片、大檔案（超過 `media.maxBytes`，預設 20MB）會被跳過並回一句原因。
- **訊息文字裡貼的圖片網址不會直接抓**：只抓 Discord 自己做好的連結預覽圖（`images-ext-*` 等代理網址）
  和上傳的附件。沒有預覽的普通網址仍然只是一段文字。
- 動圖（GIF）太大時會抽帧拼成一張靜態圖（沿用 QQ 版的正規化），不是原動圖。
- 模型側工具有 `ask_user_question`、`todo_write`、`mcp__discord__*` 工具（目前 41 個，唯一能碰 Discord 與群友記憶的路徑；
  `dc-tool-restrict` 逐一列名放行，mcp-discord 新增工具時要同步加進去）、3 個 `mcp__slang__*` 工具
  （只查／收黑話與頻道標籤，收進去的都是候選，管理員確認後才注入），加上只讀的
  `mcp__web-search-safe__web_search` / `web_fetch` 與 24 個 `mcp__prts__*`（明日方舟資料），
  外加只讀的 `mcp__arknights__get_operator_training`（一圖流練度統計＋PRTS 別名，別名存 `state/arknights-aliases.json`）。
  `dc-learner` 把這些 Discord 與黑話工具全部拿掉；`dc-learner` 與 `dc-trader` 也看不到 PRTS 與練度統計工具。
- 沒有定時主動發言：模型只在收到訊息後才有機會說話；要不要送、送幾則，由它呼叫工具決定。
- **畫圖要 1~3 分鐘**，而且吃 Codex 額度；生圖在背景跑，不卡會話。橋接重啟不影響（外掛最多等 3 分鐘），
  DSH 重啟時還沒完成的工作會消失（橋接約 2~3 分鐘沒收到進度會送一則【生圖失敗】）。
  參數填錯或改變主意時用 `cancel_image`，外掛下一次 poll（最多 15 秒）會中止 Codex。
  DSH profile 沒裝 `dsh-generate-image` 或 Codex 沒登入時，`generate_image` 不存在或直接失敗。
  生成檔只留最近 100 張，上傳上限 10MB。
- 沒有語音、沒有 QQ 版那種十頁控制台。表情包、reactions、群友記憶見上文。
- DSH 離線佇列存在記憶體：橋接重啟就消失（跟 QQ 版一樣）。還在等待合批的訊息（最多 `batch.maxWaitMs`）和回合進行中壓住的訊息也一樣。
- 頻道上下文需要 bot 的 **Read Message History** 權限；沒有權限時會跳過上下文並記一行 log。
- 對話映射只存在本機 `state/discord-sessions.json`；刪掉它等於所有頻道都開新會話（DSH 舊會話仍在）。
- 會話 preset 映射存在 `state/discord-session-presets.json`，只用來顯示；刪掉它只會讓 `/status` 和控制台把既有會話顯示成「未知（舊會話）」。

## 疑難排解

| 症狀 | 先看 |
| --- | --- |
| 啟動就報 `Used disallowed intents` | Developer Portal 沒開 Message Content Intent。開了重啟，或把 `messageContentIntent` 設 `false` |
| 頻道裡 @bot 沒反應 | bot 有 `Read Message History` / `Send Messages` 權限？頻道在 `allow.channels` 或伺服器在 `allow.guilds`？ |
| 頻道回「人格還沒安裝好」 | 跑 `node scripts/setup-dsh.mjs`，然後**重啟 DSH**；詳細 preset 錯誤看 bridge log |
| `DSH 鉴权不可用` | `~/.dsh/.credentials.yaml` 讀不到，或 DSH 不在本機。確認 `DSH_HOME` |
| 有輸入提示但沒有回覆 | 日誌有沒有「回合完成但這一輪沒有實際送出訊息」？DSH 沒掛 `mcp-discord` 時模型沒有發送工具：重跑 `node scripts/setup-dsh.mjs` 並**重啟 DSH** |
| 日誌出現「工具呼叫失敗」 | 模型抄到舊 token（橋接重啟過）。下一則訊息會帶新 token，不用手動處理 |
| 叫它畫圖卻只回文字 | DSH profile 沒裝 `dsh-generate-image`，或 Codex CLI 沒登入。跑 `dsh plugin --profile web add github:zemul/dsh-generate-image`，終端機跑一次 `codex` 登入，再重啟 DSH |
| 叫它畫動圖卻說不支援 | Codex 的 `features list` 沒有 `image_generation_animation`（0.167 以下沒有，0.168 起有）。更新 Codex 後**重啟 DSH**；更新前先畫靜態圖。有 feature 但 ChatGPT 登入（Codex OAuth）目前一定失敗（openai/codex#59890），外掛會直接拒絕、不 spawn Codex；要 GIF 得改用 API key 的 Images API。換登入方式後要重啟 DSH，外掛才會重新判斷 |
| 圖畫好了但送不出去 | bot 有沒有 **Attach Files** 權限？檔案有沒有超過 10MB？日誌看 `MCP 送出 ... 圖片` 那一行 |
| 回合直接失敗 `session/model-unavailable` | `dsh.provider` / `dsh.model` 不在 DSH 的 `routableProviders`。用控制台的模型選單或 `models/catalog`（0.2.x：`session/modelCatalog`）查可用組合，改 `config.json` |
