// Real-time channel (WebSocket at /ws) for live notifications.
//
//   Resident app:  wss://<api>/ws?token=<resident JWT>   → its own notifications
//   Admin portal:  wss://<api>/ws?admin=<admin JWT>      → the activity feed
//
// Messages are JSON: { type: 'notification' | 'activity' | 'unread', data }.
// A plain WebSocket (no socket.io) so the React Native app can use its
// built-in WebSocket with no extra library.
const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const config = require('../config/env');

const users = new Map(); // userId -> Set<ws>
const admins = new Set();
let wss = null;

function attach(server) {
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (_) { ws.close(1008, 'bad url'); return; }
    const userToken = url.searchParams.get('token');
    const adminToken = url.searchParams.get('admin');
    try {
      if (adminToken) {
        const p = jwt.verify(adminToken, config.adminJwt.secret);
        if (p.type !== 'admin') throw new Error('not admin');
        admins.add(ws);
        ws.on('close', () => admins.delete(ws));
      } else if (userToken) {
        const p = jwt.verify(userToken, config.jwt.secret);
        const uid = String(p.sub);
        if (!users.has(uid)) users.set(uid, new Set());
        users.get(uid).add(ws);
        ws.on('close', () => {
          const set = users.get(uid);
          if (set) { set.delete(ws); if (!set.size) users.delete(uid); }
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
