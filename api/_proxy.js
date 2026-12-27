// CORS relay for yt-dlp-wasm, implementing the protocol of
// Project516/yt-dlp-wasm packages/cors-proxy/worker.js:
//   Request:  /api/proxy?url=<target>, target request headers as JSON in
//             X-Ytdlp-Headers, optional X-Ytdlp-Key.
//   Response: target body, real status in X-Ytdlp-Status, reason in
//             X-Ytdlp-Reason, all target headers as JSON [name, value]
//             pairs in X-Ytdlp-Response-Headers. Redirects not followed.
//
// Public-site hardening (no PIN): same-origin check, http/https only,
// private/loopback/link-local targets refused (hostname + resolved IPs),
// request body cap, hop-by-hop header stripping, best-effort per-IP rate
// limit, no caching. Set SHADOWDL_PROXY_KEY in Vercel env to require an
// X-Ytdlp-Key header later (the frontend must then send it).
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const EXPOSED_HEADERS = 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers';
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const RATE_LIMIT = 1200; // requests per IP per minute (fragment downloads are chatty)
const rateBuckets = new Map();

const HOP_BY_HOP = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length',
  'accept-encoding', // runtime negotiates and decodes itself
]);

function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function isPrivateIp(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 169 && b === 254) // link-local / cloud metadata
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 224; // multicast / reserved
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
    const first = parseInt(lower.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 // fc00::/7 unique-local
      || (first & 0xffc0) === 0xfe80; // fe80::/10 link-local
  }
  return true; // unparseable: refuse
}

export function blockedHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  if (!host.includes('.') && !isIP(host)) return true; // bare intranet names
  return false;
}

async function checkTarget(target, resolveHost) {
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (blockedHostname(host)) return 'Target host is not allowed';
  if (isIP(host)) return isPrivateIp(host) ? 'Target IP is not allowed' : null;
  let addresses;
  try {
    addresses = await resolveHost(host);
  } catch {
    return 'Target host could not be resolved';
  }
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address ?? a))) {
    return 'Target resolves to a non-public address';
  }
  return null;
}

function sameOrigin(request) {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!host) return false;
  const origin = request.headers.get('origin');
  if (origin) {
    try { return new URL(origin).host === host; } catch { return false; }
  }
  const referer = request.headers.get('referer');
  if (referer) {
    try { return new URL(referer).host === host; } catch { return false; }
  }
  return request.headers.get('sec-fetch-site') === 'same-origin';
}

function rateLimited(request) {
  const ip = (request.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim();
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > 60_000) {
    rateBuckets.set(ip, { start: now, count: 1 });
    if (rateBuckets.size > 5000) rateBuckets.clear();
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

function refuse(status, message, cors) {
  return new Response(message, {
    status,
    headers: { ...cors, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
  });
}

export async function handleProxy(request, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const resolveHost = deps.resolveHost
    ?? ((host) => lookup(host, { all: true, verbatim: true }));
  const accessKey = deps.accessKey ?? process.env.SHADOWDL_PROXY_KEY;

  if (!sameOrigin(request)) return refuse(403, 'Origin not allowed', {});
  const origin = request.headers.get('origin');
  const cors = {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    Vary: 'Origin',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': request.headers.get('Access-Control-Request-Method') ?? '*',
        'Access-Control-Allow-Headers': 'X-Ytdlp-Headers, X-Ytdlp-Key',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (accessKey && request.headers.get('X-Ytdlp-Key') !== accessKey) {
    return refuse(403, 'Invalid access key', cors);
  }
  if (rateLimited(request)) return refuse(429, 'Rate limit exceeded, try again in a minute', cors);

  let target;
  let rawHeaders;
  try {
    target = new URL(new URL(request.url).searchParams.get('url'));
    rawHeaders = JSON.parse(request.headers.get('X-Ytdlp-Headers') ?? '{}');
    if (typeof rawHeaders !== 'object' || rawHeaders === null || Array.isArray(rawHeaders)) throw new Error('bad headers');
  } catch {
    return refuse(400, 'Invalid url or X-Ytdlp-Headers', cors);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return refuse(400, 'Only http and https targets are allowed', cors);
  }
  if (target.username || target.password) {
    return refuse(400, 'URLs with embedded credentials are not allowed', cors);
  }
  const refusal = await checkTarget(target, resolveHost);
  if (refusal) return refuse(403, refusal, cors);

  const headers = new Headers();
  for (const [name, value] of Object.entries(rawHeaders)) {
    if (!HOP_BY_HOP.has(name.toLowerCase()) && typeof value === 'string') {
      try { headers.set(name, value); } catch { /* skip invalid header */ }
    }
  }
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) return refuse(413, 'Request body too large', cors);
  if (length) headers.set('Content-Length', String(length));

  let upstream;
  try {
    upstream = await fetchImpl(target, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual',
      duplex: 'half',
    });
  } catch (error) {
    return refuse(502, `Fetching the target failed: ${error.message}`, cors);
  }

  return new Response(upstream.body, {
    headers: {
      ...cors,
      'Cache-Control': 'no-store',
      'X-Ytdlp-Status': String(upstream.status),
      'X-Ytdlp-Reason': upstream.statusText ?? '',
      'X-Ytdlp-Response-Headers': asciiJson([...upstream.headers]),
    },
  });
}
