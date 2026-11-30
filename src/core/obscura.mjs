// 需要 JavaScript 才長出內容的頁面：交給 obscura 的 headless 瀏覽器渲染。
//
// obscura 跑在 Docker 容器裡（deploy/obscura/），這裡用 docker exec 呼叫它的 fetch；
// 不經 shell，容器不開對外埠。網址會再限 https:443；obscura 自己也擋內網位址。
// 沒有設定容器名稱就停用，呼叫端照原本的抓取結果走。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_MARKDOWN_CHARS = 20_000;
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
// 官方映像沒有 stealth；被 Cloudflare 之類的驗證頁擋住時，obscura 仍會 exit 0 並回驗證頁文字。
const CHALLENGE = /just a moment|attention required|checking your browser|verif(?:y|ying) you are human|access denied|performing security verification|verification successful|protect against malicious bots/i;

// 每次 fetch 都是一個新的 V8 程序；同時太多個會撞到容器的 512 MB 上限。
const MAX_CONCURRENT = 2;
const MAX_QUEUE_WAIT_MS = 5_000;
let active = 0;
const queue = [];

async function withSlot(task) {
  if (active >= MAX_CONCURRENT) {
    let timer;
    const gotSlot = await new Promise((resolve) => {
      const entry = () => {
        clearTimeout(timer);
        resolve(true);
      };
      queue.push(entry);
      timer = setTimeout(() => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        resolve(false);
      }, MAX_QUEUE_WAIT_MS);
    });
    if (!gotSlot) return { queuedTimeout: true };
  }
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    queue.shift()?.();
  }
}

/** 設定完整時回容器名稱；沒設定就回空字串。 */
export function obscuraContainer(config) {
  return String(config?.obscuraContainer ?? '').trim();
}

/**
 * @param url 要渲染的網址（只接受 https:443）
 * @param config webSearch 段（obscuraContainer）
 * @returns { ok, reason?, url?, text?, truncated? }
 */
export async function obscuraRender(url, config, { run = execFileAsync } = {}) {
  const container = obscuraContainer(config);
  if (!container) return { ok: false, reason: '沒有設定 obscura（config.json 的 webSearch.obscuraContainer）' };
  if (!CONTAINER_NAME.test(container)) return { ok: false, reason: 'obscura 容器名稱不合法' };

  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return { ok: false, reason: '網址無效' };
  }
  if (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443')) {
    return { ok: false, reason: 'obscura 只渲染 https:443' };
  }

  let stdout;
  try {
    const result = await withSlot(() => run('docker', [
      'exec', container, '/obscura',
      '--v8-flags', '--max-old-space-size=192',
      'fetch', parsed.toString(),
      '--dump', 'markdown',
      // networkidle0 遇到長輪詢或 analytics beacon 會卡滿 timeout；load 後 obscura 自己會再等最多 5 秒。
      '--wait-until', 'load',
      '--timeout', '15',
      '--quiet',
    ], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }));
    if (result?.queuedTimeout) return { ok: false, reason: 'obscura 同時執行的工作太多，排隊逾時' };
    stdout = result.stdout;
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 300);
    return { ok: false, reason: `obscura 渲染失敗：${detail}` };
  }

  const markdown = String(stdout ?? '').trim();
  if (!markdown) return { ok: false, reason: 'obscura 沒有回傳正文' };
  if (CHALLENGE.test(markdown.slice(0, 600))) {
    return { ok: false, reason: 'obscura 被網站的機器人驗證擋住' };
  }
  return {
    ok: true,
    url: parsed.toString(),
    text: markdown.slice(0, MAX_MARKDOWN_CHARS),
    truncated: markdown.length > MAX_MARKDOWN_CHARS,
  };
}
