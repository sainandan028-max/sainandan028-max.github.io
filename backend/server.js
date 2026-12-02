require('dotenv').config();

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');

const { AdminAuthManager, extractBearerToken } = require('./authentication');
const { SessionManager } = require('./sessionManager');
const { RecordingManager } = require('./recording');
const { getBackendDiagnostics } = require('./diagnostics');
const { setupWebSocketServer } = require('./websocket');

function createAppServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 8787);
  const bindHost = options.bindHost ?? process.env.BIND_HOST ?? '0.0.0.0';

  const authManager = new AdminAuthManager(options.authOptions);
  const sessionManager = new SessionManager();
  const recordingManager = new RecordingManager(options.recordingsDir);

  const app = express();
  app.use(express.json({ limit: '16kb' }));

  const allowedOriginsEnv = (process.env.ALLOWED_ORIGINS || '').trim();
  const allowedOrigins = allowedOriginsEnv
    ? allowedOriginsEnv.split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || !allowedOrigins) {
          return callback(null, true);
        }
        if (allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS'));
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'ngrok-skip-browser-warning',
        'X-Recording-Peer-Id',
      ],
    })
  );

  // Local Network Access / Private Network Access preflight support
  app.use((req, res, next) => {
    if (req.headers['access-control-request-private-network']) {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    next();
  });

  function requireAdmin(req, res, next) {
    const token = extractBearerToken(req);
    const check = authManager.verifyToken(token);
    if (!check.valid) {
      return res.status(401).json({
        ok: false,
        error: `Unauthorized: ${check.reason}`,
      });
    }
    req.admin = check.payload;
    req.adminToken = token;
    next();
  }

  app.get('/api/health', (req, res) => {
    const passwordRequired = authManager.isPasswordConfigured();
    res.json({
      ok: true,
      service: 'live-screen-share-backend',
      port,
      passwordConfigured: passwordRequired,
      requirePassword: passwordRequired,
      session: sessionManager.getStatusSnapshot(),
      timestamp: Date.now(),
    });
  });

  app.get('/api/ice-servers', (req, res) => {
    const iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    const configuredUrls = (process.env.TURN_URLS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const stunOnlyUrls = configuredUrls.filter((u) => u.startsWith('stun:'));
    const turnOnlyUrls = configuredUrls.filter((u) => !u.startsWith('stun:'));

    for (const stunUrl of stunOnlyUrls) {
      iceServers.push({ urls: stunUrl });
    }
    if (turnOnlyUrls.length > 0) {
      const turnEntry = { urls: turnOnlyUrls };
      if (process.env.TURN_USERNAME) turnEntry.username = process.env.TURN_USERNAME;
      if (process.env.TURN_CREDENTIAL) turnEntry.credential = process.env.TURN_CREDENTIAL;
      iceServers.push(turnEntry);
    }
    res.json({ iceServers });
  });

  app.post('/api/recordings/start', (req, res) => {
    const { peerId, consent, mimeType } = req.body || {};
    if (consent !== true) {
      return res.status(400).json({
        ok: false,
        error: 'Explicit sender recording consent is required.',
      });
    }
    const sender = sessionManager.getSender();
    if (!sender || sender.id !== peerId) {
      return res.status(403).json({
        ok: false,
        error: 'Only the active connected sender can start a consented recording.',
      });
    }
    const record = recordingManager.startRecording(sender.id, mimeType);
    return res.json({
      ok: true,
      recordingId: record.id,
      fileName: record.fileName,
    });
  });

  app.post(
    '/api/recordings/:id/chunk',
    express.raw({ type: 'application/octet-stream', limit: '25mb' }),
    (req, res) => {
      const peerId = String(req.headers['x-recording-peer-id'] || '');
      const result = recordingManager.appendChunk(req.params.id, peerId, req.body);
      if (!result.ok) {
        return res.status(result.status || 400).json(result);
      }
      return res.json(result);
    }
  );

  app.post('/api/recordings/:id/finish', async (req, res) => {
    const peerId = String(req.body?.peerId || '');
    const result = await recordingManager.finishRecording(req.params.id, peerId, true);
    if (!result.ok) {
      return res.status(result.status || 400).json(result);
    }
    return res.json(result);
  });

  const server = http.createServer(app);
  const wss = setupWebSocketServer(server, sessionManager, authManager, recordingManager);

  app.get('/api/diagnostics', (req, res) => {
    const actualPort = server.address()?.port || port;
    res.json(getBackendDiagnostics(sessionManager, { bindHost, port: actualPort }));
  });

  app.post('/api/admin/login', (req, res) => {
    const clientIp = (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    const rateCheck = authManager.checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Too many failed login attempts. Try again in ${rateCheck.retryAfterSeconds} seconds.`,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      });
    }

    if (!authManager.getConfiguredPassword()) {
      return res.status(503).json({
        ok: false,
        error: 'ADMIN_PASSWORD is not configured on the laptop backend (.env).',
      });
    }

    const password = req.body?.password;
    if (!authManager.verifyPassword(password)) {
      authManager.recordFailedAttempt(clientIp);
      return res.status(401).json({
        ok: false,
        error: 'Invalid administrator password.',
      });
    }

    authManager.clearAttempts(clientIp);
    const issued = authManager.issueToken();
    return res.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
    });
  });

  app.get('/api/admin/verify', requireAdmin, (req, res) => {
    res.json({
      ok: true,
      role: req.admin.role,
      expiresAt: req.admin.exp * 1000,
    });
  });

  app.post('/api/admin/logout', requireAdmin, (req, res) => {
    authManager.revokeToken(req.adminToken);
    const receiver = sessionManager.getReceiver();
    if (receiver && receiver.ws) {
      receiver.ws.close(1000, 'Admin logged out');
    }
    res.json({ ok: true });
  });

  return {
    app,
    server,
    wss,
    authManager,
    sessionManager,
    recordingManager,
    port,
    bindHost,
  };
}

if (require.main === module) {
  const instance = createAppServer();
  const pidPath = path.resolve(__dirname, '..', '.server.pid');

  instance.server.listen(instance.port, instance.bindHost, () => {
    try {
      fs.writeFileSync(pidPath, String(process.pid), 'utf8');
    } catch {
      // Non-fatal
    }

    const diag = getBackendDiagnostics(instance.sessionManager, {
      bindHost: instance.bindHost,
      port: instance.port,
    });

    console.log('');
    console.log('==========================================================');
    console.log('  LIVE FULL-SCREEN SHARE BACKEND RUNNING');
    console.log('==========================================================');
    console.log(`  Bind Address : ${instance.bindHost}:${instance.port}`);
    console.log(`  Receiver WS  : ${diag.receiverEndpoint}`);
    if (diag.senderEndpoints.length > 0) {
      diag.senderEndpoints.forEach((ep, i) => {
        console.log(`  Sender WS #${i + 1} : ${ep}`);
      });
    } else {
      console.log('  Sender WS    : No active non-internal IPv4 LAN interface detected');
    }
    if (!instance.authManager.isPasswordConfigured()) {
      console.log('  Receiver Auth: Local laptop loopback (127.0.0.1) — ready for /admin');
    } else {
      console.log('  Receiver Auth: ADMIN_PASSWORD enabled');
    }
    console.log('==========================================================');
    console.log('  Keep this laptop awake and connected to your network.');
    console.log('  Press Ctrl+C or run stop-server.bat to stop.');
    console.log('');
  });

  function shutdown() {
    try {
      if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    } catch {
      // Ignore
    }
    instance.sessionManager.resetSession();
    instance.wss.close();
    instance.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer,
};
