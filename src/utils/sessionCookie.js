// httpOnly session cookies for the admin / agent web portals.
//
//  • HttpOnly — page JavaScript (and so any XSS) can never read the session
//  • Secure + SameSite=None + Partitioned in production: the portal (Vercel)
//    and the API (Render) are different sites, so the cookie must be allowed
//    in that one cross-site context; "Partitioned" (CHIPS) keys it to the
//    portal's site only, so no other website can make the browser send it
//  • CSRF: every state-changing request also needs the X-CSRF-Token header,
//    and CORS only lets the allow-listed portal origin read responses
//  • Dev (Vite proxy, same origin): SameSite=Lax, not Secure
const config = require('../config/env');

const isProd = config.env === 'production';
const base = () => (isProd
  ? { httpOnly: true, secure: true, sameSite: 'none', partitioned: true, path: '/api' }
  : { httpOnly: true, secure: false, sameSite: 'lax', path: '/api' });

function set(res, name, token, maxAgeMs) {
  res.cookie(name, token, { ...base(), maxAge: maxAgeMs });
}
function clear(res, name) {
  res.clearCookie(name, base());
}

module.exports = { set, clear };
