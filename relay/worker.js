// ShadowDL relay on Cloudflare Workers — same yt-dlp-wasm CORS-proxy
// protocol as api/_proxy.js, for when the Vercel relay IP is bot-checked.
// Only the ShadowDL site may use it (Origin allowlist).
const ALLOWED_ORIGINS = new Set([
  'https://shadow-dl.vercel.app',
  'http://localhost:5173',
  'http://localhost:4173',
]);
const EXPOSED = 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers';
const HOP = new Set(['host','connection','keep-alive','proxy-authenticate',
  'proxy-authorization','te','trailer','transfer-encoding','upgrade',
  'content-length','accept-encoding','cf-connecting-ip','cf-ipcountry',
  'cf-ray','cf-visitor','x-forwarded-for','x-forwarded-proto']);
const buckets = new Map();

const asciiJson = (v) => JSON.stringify(v).replace(/[\u0080-\uffff]/g,
  (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function isPrivateIp(ip) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd')
    || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea')
    || l.startsWith('feb');
}

function blockedHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return isPrivateIp(host);
  return !host.includes('.');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin') ?? '';
    const referer = request.headers.get('referer') ?? '';
    const allowed = ALLOWED_ORIGINS.has(origin)
      || [...ALLOWED_ORIGINS].some((o) => referer.startsWith(o + '/'));
    const cors = {
      'Access-Control-Allow-Origin': allowed && origin ? origin : 'https://shadow-dl.vercel.app',
      'Access-Control-Expose-Headers': EXPOSED,
      Vary: 'Origin',
    };
    const refuse = (status, msg) => new Response(msg, {
      status, headers: { ...cors, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
    });
    if (!allowed) return refuse(403, 'Origin not allowed');
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...cors,
        'Access-Control-Allow-Methods': request.headers.get('Access-Control-Request-Method') ?? '*',
        'Access-Control-Allow-Headers': 'X-Ytdlp-Headers, X-Ytdlp-Key',
        'Access-Control-Max-Age': '86400' } });
    }
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const now = Date.now();
    const bucket = buckets.get(ip);
    if (!bucket || now - bucket.start > 60_000) {
      buckets.set(ip, { start: now, count: 1 });
      if (buckets.size > 5000) buckets.clear();
    } else if (++bucket.count > 1200) {
      return refuse(429, 'Rate limit exceeded, try again in a minute');
    }
    let target, rawHeaders;
    try {
      target = new URL(new URL(request.url).searchParams.get('url'));
      rawHeaders = JSON.parse(request.headers.get('X-Ytdlp-Headers') ?? '{}');
      if (typeof rawHeaders !== 'object' || !rawHeaders || Array.isArray(rawHeaders)) throw 0;
    } catch { return refuse(400, 'Invalid url or X-Ytdlp-Headers'); }
    if (target.protocol !== 'http:' && target.protocol !== 'https:')
      return refuse(400, 'Only http and https targets are allowed');
    if (target.username || target.password)
      return refuse(400, 'URLs with embedded credentials are not allowed');
    if (blockedHost(target.hostname)) return refuse(403, 'Target host is not allowed');
    const headers = new Headers();
    for (const [name, value] of Object.entries(rawHeaders)) {
      if (!HOP.has(name.toLowerCase()) && typeof value === 'string') {
        try { headers.set(name, value); } catch { /* skip */ }
      }
    }

    // Permanent server-side YouTube cookies (optional): set the YT_COOKIES
    // secret in Cloudflare to the full Netscape cookies.txt content. It is
    // injected only for YouTube/Google hosts and only when the visitor did
    // not supply their own Cookie header. Never commit cookies to the repo.
    if (env?.YT_COOKIES
        && /(^|\.)(youtube\.com|youtube-nocookie\.com|googlevideo\.com|ytimg\.com)$/.test(target.hostname)) {
      const pairs = [];
      for (const line of String(env.YT_COOKIES).split('\n')) {
        const t = line.trim();
        if (!t || (t.startsWith('#') && !t.startsWith('#HttpOnly_'))) continue;
        const parts = t.replace(/^#HttpOnly_/, '').split('\t');
        if (parts.length >= 7) pairs.push(`${parts[5]}=${parts[6]}`);
      }
      if (pairs.length) {
        const existing = headers.get('cookie');
        headers.set('cookie', existing ? `${existing}; ${pairs.join('; ')}` : pairs.join('; '));
      }
    }
    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method, headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
        redirect: 'manual',
      });
    } catch (e) { return refuse(502, `Fetching the target failed: ${e.message}`); }
    const dl = new URL(request.url).searchParams.get('dl');
    const respHeaders = { ...cors,
      'Cache-Control': 'no-store',
      'X-Ytdlp-Status': String(upstream.status),
      'X-Ytdlp-Reason': upstream.statusText ?? '',
      'X-Ytdlp-Response-Headers': asciiJson([...upstream.headers]) };
    if (dl) { // instant browser download that starts immediately
      respHeaders['Content-Disposition'] = `attachment; filename="${dl.replace(/["\\\r\n]/g, '_').slice(0, 150)}"`;
      const ct = upstream.headers.get('content-type'); if (ct) respHeaders['Content-Type'] = ct;
      const cl = upstream.headers.get('content-length'); if (cl) respHeaders['Content-Length'] = cl;
    }
    return new Response(upstream.body, { headers: respHeaders });
  },
};
