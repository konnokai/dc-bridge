// FlareSolverr 接入：設定判斷、請求形狀、回應整理。全部離線，fetch 由測試注入。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flaresolverrEndpoint, flaresolverrFetch } from '../src/core/flaresolverr.mjs';

const config = (overrides = {}) => ({ flaresolverrURL: 'http://127.0.0.1:8191', ...overrides });
const solved = (response, message = 'Challenge not detected!') => async () => ({
  ok: true,
  status: 200,
  json: async () => ({
    status: 'ok',
    message,
    solution: { url: 'https://example.com/final', status: 200, response },
  }),
});

test('flaresolverrEndpoint：沒設定或格式不對就停用，尾端斜線收掉', () => {
  assert.equal(flaresolverrEndpoint({}), '');
  assert.equal(flaresolverrEndpoint({ flaresolverrURL: '   ' }), '');
  assert.equal(flaresolverrEndpoint({ flaresolverrURL: 'not a url' }), '');
  assert.equal(flaresolverrEndpoint({ flaresolverrURL: 'http://127.0.0.1:8191/' }), 'http://127.0.0.1:8191/v1');
});

test('flaresolverrFetch：POST /v1，帶 request.get 與 40 秒 timeout', async () => {
  const calls = [];
  const fakeFetch = async (endpoint, options) => {
    calls.push({ endpoint, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ok',
        message: 'Challenge not detected!',
        solution: {
          url: 'https://example.com/final',
          status: 200,
          response: '<html><head><title>文章</title></head><body>正文</body></html>',
        },
      }),
    };
  };
  const result = await flaresolverrFetch('https://example.com/a', config(), { fetch: fakeFetch });
  assert.equal(result.ok, true);
  assert.equal(result.url, 'https://example.com/final');
  assert.match(result.body, /正文/);
  assert.equal(calls[0].endpoint, 'http://127.0.0.1:8191/v1');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    cmd: 'request.get',
    url: 'https://example.com/a',
    maxTimeout: 40_000,
  });
});

test('flaresolverrFetch：Challenge not detected 但回錯誤頁時不當正文', async () => {
  const forbidden = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('<html><head><title>403 Forbidden</title></head><body>nginx</body></html>'),
  });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.reason, /只拿到錯誤頁/);

  const denied = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('<html><head><title>Access Denied</title></head><body>Akamai</body></html>'),
  });
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /只拿到錯誤頁/);

  const solvedChallenge = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('<html><head><title>文章</title></head><body>正文</body></html>', 'Challenge solved!'),
  });
  assert.equal(solvedChallenge.ok, true);

  const articleAboutErrors = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('<html><head><title>Error Handling in JavaScript</title></head><body>正文</body></html>'),
  });
  assert.equal(articleAboutErrors.ok, true, '標題只是提到 Error 的文章不能誤擋');
});

test('flaresolverrFetch：HTTP 錯誤、沒有過驗證、空正文都回原因', async () => {
  const denied = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: async () => ({ ok: false, status: 500, json: async () => ({ message: 'boom' }) }),
  });
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /HTTP 500：boom/);

  const failed = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ status: 'error', message: 'timeout' }) }),
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /沒有過驗證：timeout/);

  const empty = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('  '),
  });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /沒有回傳正文/);

  const down = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(down.ok, false);
  assert.match(down.reason, /連不上 FlareSolverr/);
});

test('flaresolverrFetch：沒有設定、非 https、回應過大都不行動', async () => {
  let calls = 0;
  const unset = await flaresolverrFetch('https://example.com/a', {}, {
    fetch: async () => { calls += 1; },
  });
  assert.equal(calls, 0);
  assert.equal(unset.ok, false);
  assert.match(unset.reason, /沒有設定 FlareSolverr/);

  const insecure = await flaresolverrFetch('http://example.com/a', config(), {
    fetch: async () => { calls += 1; },
  });
  assert.equal(calls, 0);
  assert.equal(insecure.ok, false);
  assert.match(insecure.reason, /https:443/);

  const huge = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => String(4 * 1024 * 1024) },
      json: async () => { calls += 1; },
    }),
  });
  assert.equal(huge.ok, false);
  assert.match(huge.reason, /回應過大/);
  assert.equal(calls, 0, 'Content-Length 過大就不讀 JSON');
});

test('flaresolverrFetch：HTML 超過 200000 字截斷並標記', async () => {
  const result = await flaresolverrFetch('https://example.com/a', config(), {
    fetch: solved('x'.repeat(250_000)),
  });
  assert.equal(result.ok, true);
  assert.equal(result.body.length, 200_000);
  assert.equal(result.truncated, true);
});
