// Prefer IPv4 for all DNS lookups. Hosts like Render/Railway have no IPv6
// egress, so resolving (e.g.) smtp.gmail.com to IPv6 fails with ENETUNREACH.
try { require('dns').setDefaultResultOrder('ipv4first'); } catch (_) { /* older node */ }

const app = require('./app');
const config = require('./config/env');
const { ping } = require('./config/db');


// ==================== KEEP-ALIVE HEALTH ROUTE ADDED - START ====================

app.get('/api/health', async (req, res) => {
  try {
    await ping();

    res.status(200).json({
      success: true,
      server: 'UP',
      database: 'CONNECTED',
      message: 'Yamuna Infra API is running',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });

  } catch (err) {
    res.status(503).json({
      success: false,
      server: 'UP',
      database: 'DISCONNECTED',
      message: 'Server is running but database connection failed',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  }
});

// ==================== KEEP-ALIVE HEALTH ROUTE ADDED - END ====================


async function bootstrap() {
  try {
    await ping();
    console.log('[db] MySQL connection OK');
  } catch (err) {
    console.error('[db] MySQL connection failed:', err.message);
    console.error('     Make sure MySQL is running and .env credentials are correct.');
  }

  const server = require('http').createServer(app);
  require('./middleware/security').hardenServer(server);
  // Drop expired logout entries once a day.
  setInterval(() => require('./services/authSessions').purgeExpired(), 24 * 3600 * 1000).unref();
  require('./services/realtime').attach(server);
  require('./services/customerEvents').startScheduler();
  server.listen(config.port, () => {
    console.log(`[server] Yamuna Infra API running on http://localhost:${config.port}`);
    console.log(`[server] Health check: http://localhost:${config.port}/api/health`);
    console.log(`[server] Environment: ${config.env}`);
  });
}

bootstrap();

process.on('unhandledRejection', err => {
  console.error('[unhandledRejection]', err);
});

process.on('uncaughtException', err => {
  console.error('[uncaughtException]', err);
  process.exit(1);
});