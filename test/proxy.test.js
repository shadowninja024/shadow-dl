import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleProxy, isPrivateIp, blockedHostname } from '../api/_proxy.js';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
function req(url, { origin = 'https://shadow-dl.vercel.app', headers = {}, method = 'GET', body } = {}) {
  return new Request(`https://shadow-dl.vercel.app/api/proxy?url=${encodeURIComponent(url)}`, {
    method,
    headers: { host: 'shadow-dl.vercel.app', ...(origin ? { origin } : {}), ...headers },
    body,
    duplex: body ? 'half' : undefined,
  });
}
const okFetch = async () => new Response('hello', {
  status: 206,
  statusText: 'Partial Content',
  headers: { 'content-type': 'video/mp4', 'x-custom': 'café' },
});

test('protocol: status/reason/headers in X-Ytdlp-* , body streamed', async () => {
  const res = await handleProxy(
    req('https://example.com/v.mp4', { headers: { 'x-ytdlp-headers': JSON.stringify({ Range: 'bytes=0-4', Host: 'evil', 'Accept-Encoding': 'gzip' }) } }),
    { fetch: async (target, init) => {
        assert.equal(String(target), 'https://example.com/v.mp4');
        assert.equal(init.headers.get('range'), 'bytes=0-4');
        assert.equal(init.headers.get('host'), null);
        assert.equal(init.headers.get('accept-encoding'), null);
        assert.equal(init.redirect, 'manual');
        return okFetch();
      }, resolveHost: publicDns },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-ytdlp-status'), '206');
  assert.equal(res.headers.get('x-ytdlp-reason'), 'Partial Content');
  const pairs = JSON.parse(res.headers.get('x-ytdlp-response-headers'));
  assert.ok(pairs.some(([k, v]) => k === 'x-custom' && v === 'café'));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), 'hello');
});

test('rejects cross-origin and missing origin', async () => {
  const deps = { fetch: okFetch, resolveHost: publicDns };
  assert.equal((await handleProxy(req('https://example.com/', { origin: 'https://evil.example' }), deps)).status, 403);
  assert.equal((await handleProxy(req('https://example.com/', { origin: null }), deps)).status, 403);
});

test('rejects private / loopback / metadata targets', async () => {
  const deps = { fetch: okFetch, resolveHost: publicDns };
  for (const url of [
    'http://127.0.0.1/admin', 'http://10.0.0.5/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://[::1]/',
    'http://localhost:3000/', 'http://printer.local/', 'http://intranet/',
    'ftp://example.com/file', 'https://user:pass@example.com/',
  ]) {
    const res = await handleProxy(req(url), deps);
    assert.ok([400, 403].includes(res.status), `${url} -> ${res.status}`);
  }
});

test('rejects hostnames resolving to private IPs (DNS rebinding guard)', async () => {
  const res = await handleProxy(req('https://sneaky.example.com/'), {
    fetch: okFetch,
    resolveHost: async () => [{ address: '10.1.2.3', family: 4 }],
  });
  assert.equal(res.status, 403);
});

test('OPTIONS preflight answers with CORS allow headers', async () => {
  const res = await handleProxy(
    req('https://example.com/', { method: 'OPTIONS', headers: { 'access-control-request-method': 'POST' } }),
    { fetch: okFetch, resolveHost: publicDns },
  );
  assert.equal(res.status, 204);
  assert.match(res.headers.get('access-control-allow-headers'), /X-Ytdlp-Headers/);
});

test('access key enforced when configured', async () => {
  const deps = { fetch: okFetch, resolveHost: publicDns, accessKey: 'secret' };
  assert.equal((await handleProxy(req('https://example.com/'), deps)).status, 403);
  const ok = await handleProxy(
    req('https://example.com/', { headers: { 'x-ytdlp-key': 'secret' } }), deps);
  assert.equal(ok.status, 200);
});

test('isPrivateIp / blockedHostname units', () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '172.16.0.1', '172.31.255.1', '192.168.0.1',
    '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'not-an-ip']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
  assert.equal(blockedHostname('localhost'), true);
  assert.equal(blockedHostname('example.com'), false);
});
