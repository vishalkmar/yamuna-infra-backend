// Hosted checkout page for the app's WebView.
//
// Cashfree PG v3 (api-version 2023-08-01) no longer returns a payment URL —
// only a payment_session_id that must be opened with Cashfree's JS SDK. The app
// shows checkouts in a WebView, so the backend serves this tiny page, which
// loads the SDK and redirects to Cashfree's checkout. When the payment ends,
// Cashfree sends the browser to our return_url (/api/payment/return…), which
// the app's WebView intercepts and then verifies the order server-side.

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Public origin of this API (Render sits behind a proxy).
function publicOrigin(req) {
  // Host as routed by Render (it only forwards requests for our own domain).
  // X-Forwarded-Host is client-controlled and deliberately ignored.
  const proto = req.protocol === 'http' && !/^(localhost|127.0.0.1)(:|$)/.test(req.get('host') || '') ? 'https' : (req.protocol || 'https');
  return `${proto}://${req.get('host') || ''}`;
}

function checkoutUrl(req, { orderId, sessionId, env }) {
  const q = new URLSearchParams({ order_id: orderId, session: sessionId, env: env === 'production' ? 'production' : 'sandbox' });
  return `${publicOrigin(req)}/api/payment/checkout?${q.toString()}`;
}

function returnUrl(req) {
  // Cashfree substitutes {order_id} itself.
  return `${publicOrigin(req)}/api/payment/return?order_id={order_id}`;
}

function notifyUrl(req) {
  return `${publicOrigin(req)}/api/payment/webhook`;
}

// GET /api/payment/checkout?order_id=&session=&env=
function render(req, res) {
  const session = String(req.query.session || '');
  const orderId = String(req.query.order_id || '');
  const mode = req.query.env === 'production' ? 'production' : 'sandbox';
  // helmet's default CSP blocks third-party scripts; this page needs Cashfree's SDK.
  res.setHeader('Content-Security-Policy',
    "default-src 'self' https://*.cashfree.com; script-src 'self' 'unsafe-inline' https://sdk.cashfree.com https://*.cashfree.com; " +
    "style-src 'self' 'unsafe-inline' https://*.cashfree.com; img-src * data:; connect-src *; frame-src *; form-action *");
  res.set('Content-Type', 'text/html; charset=utf-8');
  if (!/^session_[\w-]+$/.test(session)) {
    return res.status(400).send('<!doctype html><p style="font-family:system-ui;padding:24px">Invalid or expired payment session. Please go back and try again.</p>');
  }
  return res.send(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Secure payment</title>
<style>
  body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f7fb;color:#1f2937;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{background:#fff;border-radius:16px;padding:28px 24px;max-width:340px;width:88%;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.06)}
  .spin{width:38px;height:38px;border:4px solid #e5e7eb;border-top-color:#2E4374;border-radius:50%;animation:s 1s linear infinite;margin:0 auto 14px}
  @keyframes s{to{transform:rotate(360deg)}}
  .muted{color:#6b7280;font-size:13px}.err{color:#b91c1c;font-size:14px;display:none;margin-top:12px}
  button{margin-top:14px;background:#2E4374;color:#fff;border:0;border-radius:10px;padding:11px 18px;font-weight:600;font-size:15px}
</style></head>
<body><div class="card">
  <div class="spin"></div>
  <div style="font-weight:700">Opening secure checkout…</div>
  <div class="muted">${mode === 'sandbox' ? 'Cashfree TEST mode — no real money is charged' : 'Powered by Cashfree'}</div>
  <div class="muted" style="margin-top:6px">Order ${esc(orderId)}</div>
  <div id="err" class="err">Could not open the payment page.<br><button onclick="go()">Try again</button></div>
</div>
<script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script>
<script>
  function go(){
    try {
      var cf = Cashfree({ mode: ${JSON.stringify(mode)} });
      cf.checkout({ paymentSessionId: ${JSON.stringify(session)}, redirectTarget: "_self" });
    } catch (e) { document.getElementById('err').style.display = 'block'; }
  }
  if (window.Cashfree) go(); else window.addEventListener('load', function(){ window.Cashfree ? go() : (document.getElementById('err').style.display='block'); });
</script>
</body></html>`);
}

module.exports = { render, checkoutUrl, returnUrl, notifyUrl, publicOrigin, esc };
