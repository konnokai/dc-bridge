// web_fetch 的結果判斷：什麼時候把 body 交給模型、什麼時候只回一句「打不開」。
//
// safeFetch 對 4xx／5xx 不會丟錯，而是回 { url, statusCode, truncated, body }。
// 直接把 Cloudflare 驗證頁的 HTML 當正文交出去，模型就會拿驗證頁的文字拼答案；
// 這裡把「被擋住」「其他錯誤」和「正常內容」分開，讓工具回 isError 而不是一大段 HTML。
// 只做純判斷，測試用假回應，不打真網站。
// 訊息用繁體中文，跟 Discord 回覆一致。
import { extractHtmlPreview, isHtml } from './web-content.mjs';

// Cloudflare 的 JavaScript Detections 會把 challenge-platform 的 script 塞進**正常頁面**，
// 所以不能只憑這個字樣判定；只認驗證頁獨有的標記與標題。
const TITLE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const CHALLENGE_TITLES = [/just a moment/i, /attention required/i, /checking your browser/i];

/** 看起來像 Cloudflare 之類的機器人驗證頁。只看前 6000 字，不整份掃大頁面。 */
export function isChallengePage(body) {
  const head = String(body ?? '').slice(0, 6000);
  if (!head) return false;
  if (head.includes('_cf_chl_opt') || /\bcf-chl\b/i.test(head)) return true;
  const title = TITLE.exec(head)?.[1] ?? '';
  return CHALLENGE_TITLES.some((pattern) => pattern.test(title));
}

// 二進位內容（影片、PDF、沒解開的壓縮流）當文字交給模型只會是亂碼。
// 只看開頭，正常文字偶爾夾一個控制字元不算。
export function looksBinary(body) {
  const sample = String(body ?? '').slice(0, 2000);
  if (!sample) return false;
  const bad = (sample.match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g) ?? []).length;
  return bad > sample.length * 0.02;
}

/**
 * @param result safeFetch 的回傳 { url, statusCode, truncated, body }
 * @param options.expectText 這個網址原本要求純文字（例如 Google export）
 * @returns {{ isError: boolean, text: string }}
 */
export function fetchVerdict(result, { expectText = false } = {}) {
  const status = Number(result?.statusCode);
  if (isChallengePage(result?.body)) {
    return {
      isError: true,
      blocked: true,
      text: `被網站的機器人驗證擋住，沒有拿到正文（HTTP ${status || '未知'}）。不要用搜尋摘要拼出這頁的內容；需要就換來源，或直接說打不開。`,
    };
  }
  if (status === 403 || status === 503) {
    return {
      isError: true,
      blocked: true,
      text: `網站拒絕訪問（HTTP ${status}），沒有拿到正文。不要用搜尋摘要拼出這頁的內容；需要就換來源，或直接說打不開。`,
    };
  }
  if (Number.isFinite(status) && (status < 200 || status >= 300)) {
    const hint = status === 404 ? '頁面不存在或已刪除。' : '網站沒有回正常內容，直接說打不開。';
    return { isError: true, text: `抓取失敗：HTTP ${status}。${hint}` };
  }

  const body = String(result?.body ?? '');
  const base = { url: result?.url ?? '', statusCode: status, truncated: Boolean(result?.truncated) };
  if (expectText && isHtml(body)) {
    return {
      isError: true,
      text: `只拿到登入頁或 HTML，沒有正文（HTTP ${status || '未知'}）。私人文件或需要登入的連結，直接說打不開。`,
    };
  }
  if (!body.trim()) {
    return { isError: false, text: JSON.stringify({ ...base, text: '', note: '沒有正文' }, null, 2) };
  }
  if (looksBinary(body)) {
    return {
      isError: true,
      text: `抓到的不是可讀文字（編碼無法辨識或是二進位內容），無法解析正文（HTTP ${status || '未知'}）。需要就換來源，或直接說打不開。`,
    };
  }
  if (!isHtml(body)) {
    return { isError: false, text: JSON.stringify({ ...base, text: body }, null, 2) };
  }
  const preview = extractHtmlPreview(body);
  const summary = {
    ...base,
    ...preview,
    ...(preview.text ? {} : { note: '只有標題，沒有正文（頁面可能要靠 JavaScript 才長出來）' }),
  };
  return { isError: false, text: JSON.stringify(summary, null, 2) };
}
