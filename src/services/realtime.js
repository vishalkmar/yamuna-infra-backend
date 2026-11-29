// Real-time channel (WebSocket at /ws) for live notifications.
//
//   Resident app:  wss://<api>/ws?token=<resident JWT>   → its own notifications
//   Admin portal:  wss://<api>/ws?admin=<ws ticket>      → the activity feed
//                  (a 60-second, single-purpose ticket from GET /admin/auth/ws-ticket,
//                   so the real session token never appears in a URL or log)
//
// Messages are JSON: { type: 'notification' | 'activity' | 'unread', data }.
// A plain WebSocket (no socket.io) so the React Native app can use its
// built-in WebSocket with no extra library.
const { WebSocketServer } = require('ws');
const sessions = require('./authSessions');

const users = new Map(); // userId -> Set<ws>
const admins = new Set();
let wss = null;

function attach(server) {
  wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 });
  wss.on('connection', async (ws, req) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (_) { ws.close(1008, 'bad url'); return; }
    // Resident app: session in the Authorization header (old builds: ?token=).
    const h = req.headers.authorization || '';
    const userToken = (h.startsWith('Bearer ') ? h.slice(7).trim() : '') || url.searchParams.get('token');
    const adminToken = url.searchParams.get('admin');
    try {
      if (adminToken) {
        // Browsers always send Origin on a WebSocket: only our own portal may connect.
        const { allowList } = require('../middleware/security');
        const origin = req.headers.origin;
        if (origin && allowList.size && !allowList.has(origin)) throw new Error('bad origin');
        const p = await sessions.verify('admin', adminToken);
        if (p.type !== 'admin' || p.purpose !== 'ws') throw new Error('not a ws ticket');
        if (admins.size > 200) throw new Error('too many');
        admins.add(ws);
        ws.on('close', () => admins.delete(ws));
      } else if (userToken) {
        const p = await sessions.verify('user', userToken);
        if (p.type === 'admin' || p.type === 'agent') throw new Error('wrong domain');
        if (p.purpose || p.mfa) throw new Error('ticket is not a session');
        const uid = String(p.sub);
        if (!users.has(uid)) users.set(uid, new Set());
        const set = users.get(uid);
        if (set.size >= 10) throw new Error('too many sockets');
        set.add(ws);
        ws.on('close', () => {
          const cur = users.get(uid);
          if (cur) { cur.delete(ws); if (!cur.size) users.delete(uid); }
        });
      } else {
        throw new Error('no token');
      }
    } catch (_) {
      ws.close(1008, 'unauthorized');
      return;
    }
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', m => { if (String(m) === 'ping') { try { ws.send('pong'); } catch (_) { /* gone */ } } });
    send(ws, { type: 'hello', data: { at: new Date().toISOString() } });
  });

  // Drop dead sockets (Render's proxy closes idle connections ~every 60s;
  // a 25s ping keeps live ones open).
  const timer = setInterval(() => {
    wss.clients.forEach(ws => {
      if (!ws.isAlive) { ws.terminate(); return; }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) { /* gone */ }
    });
  }, 25000);
  wss.on('close', () => clearInterval(timer));
  console.log('[realtime] WebSocket ready at /ws');
}

function send(ws, msg) {
  if (ws.readyState === 1) { try { ws.send(JSON.stringify(msg)); } catch (_) { /* gone */ } }
}

function toUser(userId, msg) {
  const set = users.get(String(userId));
  if (set) set.forEach(ws => send(ws, msg));
}

function toAdmins(msg) {
  admins.forEach(ws => send(ws, msg));
}

function stats() {
  return { users: users.size, admins: admins.size };
}

function isUserOnline(userId) {
  const set = users.get(String(userId));
  return !!(set && set.size);
}

module.exports = { attach, toUser, toAdmins, stats, isUserOnline };
