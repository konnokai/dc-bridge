// Cloudflare 之類的驗證頁：交給自架 FlareSolverr 用真實瀏覽器過驗證。
//
// 端點只放在 config.json 的 webSearch（操作者設定，不是模型給的），所以這裡用一般 fetch。
// 要抓的網址仍由 web_fetch 先用 safeFetch 驗證過；FlareSolverr 自己的瀏覽器沒有 SSRF 防護，
// 這條路的轉址與子資源不在 safeFetch 的逐跳檢查內。
const DEFAULT_MAX_TIMEOUT_MS = 40_000;
const ABORT_TIMEOUT_MS = 50_000;
const MAX_JSON_BYTES = 3 * 1024 * 1024;
const MAX_HTML_CHARS = 200_000;
// FlareSolverr 不管真正的 HTTP 狀態碼，一律回 solution.status = 200；錯誤頁只能看標題擋。
const ERROR_TITLE = /<title[^>]*>\s*(?:403|404|forbidden|access denied|service unavailable|internal server error|not found)\b/i;

/** 設定完整時回端點；沒設定就回空字串（呼叫端不啟用）。 */
export function flaresolverrEndpoint(config) {
  const base = String(config?.flaresolverrURL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^/]+/i.test(base) ? `${base}/v1` : '';
}

/**
 * @param url 要過驗證的網址（只接受 https:443）
 * @param config webSearch 段（flaresolverrURL）
 * @returns { ok, reason?, url?, truncated?, body? }
 */
export async function flaresolverrFetch(url, config, { fetch = globalThis.fetch } = {}) {
  const endpoint = flaresolverrEndpoint(config);
  if (!endpoint) return { ok: false, reason: '沒有設定 FlareSolverr（config.json 的 webSearch.flaresolverrURL）' };

  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return { ok: false, reason: '網址無效' };
  }
  if (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443')) {
    return { ok: false, reason: 'FlareSolverr 只接受 https:443' };
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      // 端點是操作者設定的，不跟轉址；避免設定被改壞時把請求帶到別台機器。
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd: 'request.get', url: parsed.toString(), maxTimeout: DEFAULT_MAX_TIMEOUT_MS }),
      signal: AbortSignal.timeout(ABORT_TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: false, reason: `連不上 FlareSolverr：${error?.message ?? error}` };
  }

  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BYTES) {
    return { ok: false, reason: 'FlareSolverr 回應過大，已中止' };
  }

  let json = null;
  try {
    json = await response.json();
  } catch { /* 非 JSON 錯誤頁只看狀態碼 */ }
  if (!response.ok) {
    const detail = typeof json?.message === 'string' ? `：${json.message.slice(0, 200)}` : '';
    return { ok: false, reason: `FlareSolverr 回應 HTTP ${response.status}${detail}` };
  }
  const message = String(json?.message ?? '');
  if (json?.status !== 'ok' || !/challenge solved|challenge not detected/i.test(message)) {
    return { ok: false, reason: `FlareSolverr 沒有過驗證：${message.slice(0, 200) || '未知原因'}` };
  }

  const solution = json?.solution && typeof json.solution === 'object' ? json.solution : {};
  const body = typeof solution.response === 'string' ? solution.response : '';
  if (!body.trim()) return { ok: false, reason: 'FlareSolverr 沒有回傳正文' };
  if (ERROR_TITLE.test(body.slice(0, 2000))) {
    return { ok: false, reason: 'FlareSolverr 只拿到錯誤頁' };
  }
  return {
    ok: true,
    url: typeof solution.url === 'string' && solution.url ? solution.url : parsed.toString(),
    truncated: body.length > MAX_HTML_CHARS,
    body: body.slice(0, MAX_HTML_CHARS),
  };
}
