// web_fetch 什麼時候交給 obscura／Firecrawl 渲染，以及渲染結果太短或被擋時怎麼退回。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWebTools, parseEnvelope } from './web-tools-harness.mjs';

test('web_fetch lets obscura render an HTML page that already has shell text', async () => {
  let obscuraSeen = null;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/atlas',
      statusCode: 200,
      truncated: false,
      body: '<!doctype html><html><head><title>方舟技能檔案</title>'
        + '<script type="module" src="assets/app.js"></script></head>'
        + '<body><nav>所有職業 所有星級</nav><p>找不到符合條件的幹員。</p></body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async (url, config) => {
      obscuraSeen = { url, config };
      return { ok: true, url, text: '幹員圖鑑\n\n桃金娘 4★ · 先鋒\n艾雅法拉 6★ · 術師', truncated: false };
    },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/atlas' });
  assert.equal(result.isError, false);
  const parsed = parseEnvelope(result.content[0].text);
  assert.equal(parsed.source, 'obscura');
  assert.match(parsed.text, /桃金娘/);
  assert.equal(parsed.title, '方舟技能檔案', '標題沿用直接抓到的 metadata');
  assert.equal(obscuraSeen.url, 'https://example.com/atlas');
  assert.equal(obscuraSeen.config.obscuraContainer, 'dc-bridge-obscura');
});

test('web_fetch replaces a truncated nav-only page with the rendered article', async () => {
  const nav = 'Skip to main content Toggle main menu '.repeat(20);
  const article = 'iOS 27.3 beta 2 is here. Siri AI can now use an entire webpage in Safari for context.';
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/9to5mac',
      statusCode: 200,
      truncated: true,
      body: `<html><head><title>Everything new in iOS 27.3 beta 2 - 9to5Mac</title></head><body>${nav}</body></html>`,
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async (url) => ({ ok: true, url, text: `${nav}\n\n${article}`, truncated: false }),
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/9to5mac' });
  const parsed = parseEnvelope(result.content[0].text);
  assert.equal(parsed.source, 'obscura');
  assert.match(parsed.text, /Siri AI can now use an entire webpage/);
});

test('web_fetch does not hand a bot challenge to obscura', async () => {
  let obscuraCalls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/blocked',
      statusCode: 403,
      truncated: false,
      body: '<html><head><title>Just a moment...</title></head><body>challenge</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async (url) => {
      obscuraCalls += 1;
      return { ok: true, url, text: 'Just a moment...', truncated: false };
    },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/blocked' });
  assert.equal(result.isError, true, '驗證頁維持原本的錯誤，不能變成 source: obscura');
  assert.match(result.content[0].text, /機器人驗證/);
  assert.equal(obscuraCalls, 0, '官方映像沒有 stealth，驗證頁不用再送一次');
});

test('web_fetch does not send a 200 challenge page to obscura', async () => {
  let obscuraCalls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/challenge',
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>Attention Required! | Cloudflare</title></head><body>challenge</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async () => { obscuraCalls += 1; return { ok: true, text: '不該用到' }; },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/challenge' });
  assert.equal(result.isError, true);
  assert.equal(obscuraCalls, 0, '200 狀態的驗證頁不交給 obscura');
});

test('web_fetch uses FlareSolverr for a 403 page and returns the article', async () => {
  let flaresolverrCalls = 0;
  let obscuraCalls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/appleinsider',
      statusCode: 403,
      truncated: false,
      body: '<html><head><title>Forbidden</title></head><body>blocked</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura', flaresolverrURL: 'http://127.0.0.1:8191' },
    flaresolverrFetch: async (url, config) => {
      flaresolverrCalls += 1;
      assert.equal(config.flaresolverrURL, 'http://127.0.0.1:8191');
      return {
        ok: true,
        url,
        statusCode: 200,
        truncated: false,
        body: '<html><head><title>New in iOS 27.3 beta 2</title></head>'
          + '<body><article>Siri AI in Safari 與 front camera unlock</article></body></html>',
      };
    },
    obscuraFetch: async () => { obscuraCalls += 1; return { ok: true, text: '不該用到' }; },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/appleinsider' });
  assert.equal(result.isError, false);
  const parsed = parseEnvelope(result.content[0].text);
  assert.equal(parsed.source, 'flaresolverr');
  assert.match(parsed.text, /Siri AI in Safari/);
  assert.equal(flaresolverrCalls, 1);
  assert.equal(obscuraCalls, 0, '403 不交給 obscura，先交給 FlareSolverr');
});

test('web_fetch keeps the 403 error when FlareSolverr fails or returns a challenge', async () => {
  const failed = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/appleinsider',
      statusCode: 403,
      truncated: false,
      body: '<html><head><title>Forbidden</title></head><body>blocked</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { flaresolverrURL: 'http://127.0.0.1:8191' },
    flaresolverrFetch: async () => ({ ok: false, reason: 'fixture: timeout' }),
  });
  const down = await failed('web_fetch', { url: 'https://example.com/appleinsider' });
  assert.equal(down.isError, true);
  assert.match(down.content[0].text, /403|機器人驗證/);

  const challenge = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/appleinsider',
      statusCode: 403,
      truncated: false,
      body: '<html><head><title>Forbidden</title></head><body>blocked</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { flaresolverrURL: 'http://127.0.0.1:8191' },
    flaresolverrFetch: async (url) => ({
      ok: true,
      url,
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>Just a moment...</title></head><body>challenge</body></html>',
    }),
  });
  const stillBlocked = await challenge('web_fetch', { url: 'https://example.com/appleinsider' });
  assert.equal(stillBlocked.isError, true, 'FlareSolverr 回驗證頁時不能當成成功');
  assert.match(stillBlocked.content[0].text, /HTTP 403|機器人驗證/);

  const privateUrl = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/appleinsider',
      statusCode: 403,
      truncated: false,
      body: '<html><head><title>Forbidden</title></head><body>blocked</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { flaresolverrURL: 'http://127.0.0.1:8191' },
    flaresolverrFetch: async (url) => ({ ok: true, url: 'http://192.168.1.1/', statusCode: 200, truncated: false, body: '<html><body>內網</body></html>' }),
    validateUrl: async () => { throw new Error('禁止訪問內網'); },
  });
  const redirected = await privateUrl('web_fetch', { url: 'https://example.com/appleinsider' });
  assert.equal(redirected.isError, true, 'FlareSolverr 轉到內網時不能回正文');
  assert.match(redirected.content[0].text, /HTTP 403/);
});

test('web_fetch keeps the direct text when obscura fails or is not configured', async () => {
  let calls = 0;
  let firecrawlCalls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/article',
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>正常文章</title></head><body><article>直接抓到的正文</article></body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura', firecrawlURL: 'http://127.0.0.1:3002' },
    obscuraFetch: async () => { calls += 1; return { ok: false, reason: 'fixture: render failed' }; },
    firecrawlFetch: async () => { firecrawlCalls += 1; return { ok: true, text: 'Firecrawl 不該補' }; },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/article' });
  assert.equal(calls, 1);
  assert.equal(firecrawlCalls, 0, '一般 HTML 已有正文時，失敗也不要再開 Chromium');
  assert.equal(result.isError, false);
  const parsed = parseEnvelope(result.content[0].text);
  assert.equal(parsed.source, undefined);
  assert.match(parsed.text, /直接抓到的正文/);

  let unsetCalls = 0;
  const unset = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/article',
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>正常文章</title></head><body><article>直接抓到的正文</article></body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    obscuraFetch: async () => { unsetCalls += 1; return { ok: true, text: '不該用到' }; },
  });
  await unset('web_fetch', { url: 'https://example.com/article' });
  assert.equal(unsetCalls, 0, '沒設定 obscuraContainer 就不要呼叫');
});

test('web_fetch does not render plain text pages', async () => {
  let calls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({ url: 'https://example.com/plain', statusCode: 200, truncated: false, body: '純文字正文' }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async () => { calls += 1; return { ok: true, text: '不該用到' }; },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/plain' });
  assert.equal(calls, 0);
  assert.equal(parseEnvelope(result.content[0].text).text, '純文字正文');
});

test('web_fetch keeps the longer direct text when obscura renders a shorter page', async () => {
  const direct = '直接抓到的正文'.repeat(40);
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/article',
      statusCode: 200,
      truncated: false,
      body: `<html><head><title>正常文章</title></head><body><article>${direct}</article></body></html>`,
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura', firecrawlURL: 'http://127.0.0.1:3002' },
    obscuraFetch: async () => ({ ok: true, text: '只剩導覽列', truncated: false }),
    firecrawlFetch: async () => { assert.fail('一般 HTML 不該改用 Firecrawl'); },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/article' });
  const parsed = parseEnvelope(result.content[0].text);
  assert.equal(parsed.source, undefined);
  assert.equal(parsed.text, direct);
});

test('web_fetch does not render 4xx HTML or Google export login pages', async () => {
  let calls = 0;
  const notFound = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/missing',
      statusCode: 404,
      truncated: false,
      body: '<html><head><title>找不到頁面</title></head><body>404</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async () => { calls += 1; return { ok: true, text: '不該用到' }; },
  });
  const missing = await notFound('web_fetch', { url: 'https://example.com/missing' });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /HTTP 404/);

  const login = loadWebTools({
    safeFetch: async () => ({
      url: 'https://docs.google.com/document/d/abc/export?format=txt',
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>Sign in</title></head><body>請先登入</body></html>',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura' },
    obscuraFetch: async () => { calls += 1; return { ok: true, text: '不該用到' }; },
  });
  const signedOut = await login('web_fetch', { url: 'https://docs.google.com/document/d/abc/edit' });
  assert.equal(signedOut.isError, true);
  assert.match(signedOut.content[0].text, /登入頁/);
  assert.equal(calls, 0, '404 與 Google export 登入頁都不該開瀏覽器');
});

test('web_fetch falls back to Firecrawl when obscura fails on a shell page', async () => {
  let firecrawlCalls = 0;
  const callTool = loadWebTools({
    safeFetch: async () => ({
      url: 'https://example.com/shell',
      statusCode: 200,
      truncated: false,
      body: '<html><head><title>只有框架</title><style>:root{}',
    }),
    webSearch: async () => { assert.fail('web_fetch 不应走 webSearch'); },
    searchConfig: { obscuraContainer: 'dc-bridge-obscura', firecrawlURL: 'http://127.0.0.1:3002' },
    obscuraFetch: async () => ({ ok: false, reason: 'fixture: render failed' }),
    firecrawlFetch: async (url) => {
      firecrawlCalls += 1;
      return { ok: true, url, title: '只有框架', description: '', text: 'Firecrawl 補到的正文', truncated: false };
    },
  });
  const result = await callTool('web_fetch', { url: 'https://example.com/shell' });
  assert.equal(firecrawlCalls, 1);
  assert.equal(parseEnvelope(result.content[0].text).source, 'firecrawl');
});
