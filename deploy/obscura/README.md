# obscura：需要 JavaScript 才長出內容的頁面

`web_fetch` 抓到 HTML 時，若 `config.json` 的 `webSearch.obscuraContainer` 有設定，會用
`docker exec` 呼叫 [obscura](https://github.com/h4ckf0r0day/obscura) 的無頭瀏覽器，取 markdown 正文。
容器不開對外埠，也不掛任何主機目錄。

## 跑

```bash
cd /home/jun/dc-bridge/deploy/obscura
docker compose up -d
docker compose ps
```

`ps` 要看到 `Up`。映像已固定 digest（2026-11-30 的 latest），升級時換 digest 再跑一次驗證。
`serve` 只讓容器保持執行，`--max-connections 0` 不開放 CDP 連線；實際抓取是 `docker exec` 另起程序。

## 驗證

```bash
docker exec dc-bridge-obscura /obscura fetch https://example.com \
  --dump markdown --wait-until networkidle0 --quiet
```

要回一段 markdown 正文。只有 `exit 0` 不算通過。

再用一個靠 JavaScript 長內容的頁面確認（2026-11-30 實測）：

```bash
docker exec dc-bridge-obscura /obscura fetch https://arknights-skill-atlas.patty95451.chatgpt.site/ \
  --dump text --wait-until networkidle0 --quiet | grep 桃金娘
```

看得到幹員名稱才算真的渲染到畫面內容。

SSRF 反向驗證（兩個都要被擋，不能有正文）：

```bash
docker exec dc-bridge-obscura /obscura fetch http://192.168.98.21:3110 --dump text --timeout 10 --quiet
docker exec dc-bridge-obscura /obscura fetch http://169.254.169.254/ --dump text --timeout 10 --quiet
```

2026-11-30 實測兩者都回 `Access to private/internal IP address ... is not allowed`。

## 設定

```json
"webSearch": {
  "obscuraContainer": "dc-bridge-obscura"
}
```

`web_fetch` 每次呼叫都會重讀 `config.json`，改完不用重啟。程式碼更新仍照
[部署流程](../../AGENTS.md#部署到-discord-測試伺服器) 重啟 DSH。

## 注意

- 容器以 image 內建的 uid 65532 執行，`read_only`、`cap_drop: ALL`、`no-new-privileges`，
  記憶體 512 MB、pids 256。不要加 `ports:`，也不要掛 `docker.sock`。
- obscura 預設擋內網、環回、CGNAT、link-local 位址，並在 DNS 解析時再檢查一次。
  **不要**設定 `OBSCURA_ALLOW_PRIVATE_NETWORK=1`。
- 只把 `https:443` 的網址交給它；obscura 自己也擋內網位址。一般網頁會先過 `safeFetch`，
  社群貼文那條路只送貼文網址，SSRF 邊界由 obscura 負責。
- 這是 `web_fetch` 的渲染器，不開放給模型直接操作瀏覽器。
- AppleInsider 這類 Cloudflare challenge 頁，obscura（含 `--stealth`）目前過不了；
  `web_fetch` 會走 403 後備或回原本的 HTTP 403 錯誤。9to5Mac 的長文已實測可讀到正文。
- MCP server 由 DSH 啟動：`docker` 必須在 DSH 程序的 PATH 裡（目前是 `/usr/bin/docker`），
  而且 DSH 的使用者 `jun` 要能執行 `docker`（已在 docker 群組，`run_script` 本來就用到）。

## 停掉

```bash
docker compose down
```
