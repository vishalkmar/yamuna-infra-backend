// SSRF-safe fetch for URLs that come from users/admins (e.g. "import this web
// page into the AI knowledge base").
//
//  • http/https only, default ports only (80/443)
//  • the hostname is resolved first and EVERY address must be public: no
//    loopback, private (10/8, 172.16/12, 192.168/16), link-local / cloud
//    metadata (169.254.169.254), CGNAT, multicast, IPv6 ULA/link-local, or
//    IPv4-mapped forms of those
//  • the connection is pinned to the checked address (no DNS-rebinding race)
//  • redirects are followed manually (max 3) and each hop is re-checked
//  • 10 s timeout, 2 MB size cap, no credentials/cookies sent
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');

function ipv4Private(ip) {
  const p = ip.split('.').map(Number);
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && p[2] === 0)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 192 && b === 88 && p[2] === 99) // 6to4 relay anycast
    || (a === 192 && b === 0 && p[2] === 2) || (a === 198 && b === 51 && p[2] === 100) || (a === 203 && b === 0 && p[2] === 113);
}
function isPrivate(ip) {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  const x = ip.toLowerCase();
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Private(mapped[1]);
  // Allow-list: only global unicast (2000::/3) is public; inside it, refuse
  // the tunnelling / translation / documentation ranges that can embed or
  // reach internal IPv4 addresses (6to4 2002::/16, Teredo & others 2001::/23-ish,
  // 2001:db8::/32).
  const first = parseInt(x.split(':')[0] || '0', 16);
  if (!x.includes(':') || Number.isNaN(first) || first < 0x2000 || first > 0x3fff) return true;
  return x.startsWith('2002:') || /^2001:0?(0?0?[0-9a-f]{0,2}):/.test(x) && parseInt(x.split(':')[1] || '0', 16) < 0x200
    || x.startsWith('2001:db8');
}

async function check(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch (_) { throw Object.assign(new Error('Invalid URL'), { statusCode: 400 }); }
  if (!['http:', 'https:'].includes(u.protocol)) throw Object.assign(new Error('Only http(s) URLs are allowed'), { statusCode: 400 });
  if (u.username || u.password) throw Object.assign(new Error('URLs with credentials are not allowed'), { statusCode: 400 });
  if (u.port && !['80', '443'].includes(u.port)) throw Object.assign(new Error('Only standard ports are allowed'), { statusCode: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some(a => isPrivate(a.address))) {
    throw Object.assign(new Error('That address is not allowed'), { statusCode: 400 });
  }
  return { u, address: addrs[0].address, family: net.isIPv6(addrs[0].address) ? 6 : 4 };
}

function getOnce({ u, address, family }, { timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'GET',
      headers: { 'User-Agent': 'YamunaInfraBot/1.0', Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' },
      lookup: (_h, _o, cb) => cb(null, address, family), // pinned
      timeout: timeoutMs,
      servername: net.isIP(u.hostname) ? undefined : u.hostname,
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u).toString() });
      }
      let size = 0; const chunks = [];
      res.on('data', c => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(Object.assign(new Error('Page is too large'), { statusCode: 413 })); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('The site took too long to respond'), { statusCode: 504 })));
    req.on('error', reject);
    req.end();
  });
}

async function safeFetchText(url, { timeoutMs = 10000, maxBytes = 2 * 1024 * 1024, maxRedirects = 3 } = {}) {
  let next = url;
  for (let i = 0; i <= maxRedirects; i++) {
    const target = await check(next);
    const r = await getOnce(target, { timeoutMs, maxBytes });
    if (!r.redirect) return r;
    next = r.redirect;
  }
  throw Object.assign(new Error('Too many redirects'), { statusCode: 400 });
}

module.exports = { safeFetchText, isPrivate, check };
