// obscura 接入：設定判斷、docker exec 形狀、輸出整理。全部離線，執行器由測試注入。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { obscuraContainer, obscuraRender } from '../src/core/obscura.mjs';

const config = (overrides = {}) => ({ obscuraContainer: 'dc-bridge-obscura', ...overrides });

test('obscuraContainer：沒設定就停用，名稱去空白', () => {
  assert.equal(obscuraContainer({}), '');
  assert.equal(obscuraContainer({ obscuraContainer: '   ' }), '');
  assert.equal(obscuraContainer({ obscuraContainer: '  dc-bridge-obscura  ' }), 'dc-bridge-obscura');
});

test('obscuraRender：沒設定就不執行', async () => {
  let calls = 0;
  const result = await obscuraRender('https://example.com/', {}, { run: async () => { calls += 1; } });
  assert.equal(calls, 0);
  assert.equal(result.ok, false);
  assert.match(result.reason, /沒有設定 obscura/);
});

test('obscuraRender：容器名稱不合法就不執行', async () => {
  let calls = 0;
  const result = await obscuraRender('https://example.com/', config({ obscuraContainer: '--privileged' }), {
    run: async () => { calls += 1; return { stdout: 'x' }; },
  });
  assert.equal(calls, 0);
  assert.equal(result.ok, false);
  assert.match(result.reason, /容器名稱不合法/);
});

test('obscuraRender：只接受 https:443，不把其他網址交給瀏覽器', async () => {
  let calls = 0;
  const run = async () => { calls += 1; return { stdout: 'x' }; };
  for (const url of ['http://example.com/', 'https://example.com:8443/', 'not a url']) {
    const result = await obscuraRender(url, config(), { run });
    assert.equal(result.ok, false);
  }
  assert.equal(calls, 0);
});

test('obscuraRender：docker exec 跑 fetch --dump markdown，回正文與截斷標記', async () => {
  const seen = [];
  const run = async (command, args, options) => {
    seen.push({ command, args, options });
    return { stdout: '# 標題\n\n正文' };
  };
  const result = await obscuraRender('https://example.com/a', config(), { run });
  assert.equal(result.ok, true);
  assert.equal(result.text, '# 標題\n\n正文');
  assert.equal(result.truncated, false);
  assert.equal(seen[0].command, 'docker');
  assert.deepEqual(seen[0].args, [
    'exec', 'dc-bridge-obscura', '/obscura',
    '--v8-flags', '--max-old-space-size=192',
    'fetch', 'https://example.com/a',
    '--dump', 'markdown',
    '--wait-until', 'load',
    '--timeout', '15',
    '--quiet',
  ]);
  assert.equal(seen[0].options.timeout, 20_000);

  const long = await obscuraRender('https://example.com/a', config(), {
    run: async () => ({ stdout: 'x'.repeat(25_000) }),
  });
  assert.equal(long.text.length, 20_000);
  assert.equal(long.truncated, true);
});

test('obscuraRender：執行失敗或空輸出都回原因，不當成正文', async () => {
  const failed = await obscuraRender('https://example.com/a', config(), {
    run: async () => { throw Object.assign(new Error('exit 1'), { stderr: 'navigation timeout' }); },
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /obscura 渲染失敗：navigation timeout/);

  const empty = await obscuraRender('https://example.com/a', config(), { run: async () => ({ stdout: '  ' }) });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /沒有回傳正文/);
});

test('obscuraRender：驗證頁文字不算正文', async () => {
  const result = await obscuraRender('https://example.com/a', config(), {
    run: async () => ({ stdout: 'Just a moment...\n\nVerifying you are human. This may take a few seconds.' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /機器人驗證/);

  const cloudflare = await obscuraRender('https://example.com/a', config(), {
    run: async () => ({
      stdout: 'appleinsider.com\n\n## Performing security verification\n\n'
        + 'This website uses a security service to protect against malicious bots.\n\n'
        + '## Verification successful. Waiting for appleinsider.com to respond',
    }),
  });
  assert.equal(cloudflare.ok, false);
  assert.match(cloudflare.reason, /機器人驗證/);
});
