const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const { createAppServer } = require('../server');

function startTestServer(password = 'test-secret-pass', extraOptions = {}) {
  process.env.ADMIN_PASSWORD = password;
  const instance = createAppServer({ port: 0, bindHost: '127.0.0.1', ...extraOptions });
  return new Promise((resolve) => {
    instance.server.listen(0, '127.0.0.1', () => {
      const addr = instance.server.address();
      resolve({
        ...instance,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
      });
    });
  });
}

function stopTestServer(instance) {
  return new Promise((resolve) => {
    instance.sessionManager.resetSession();
    for (const client of instance.wss.clients) {
      client.terminate();
    }
    instance.wss.close();
    instance.server.close(() => resolve());
  });
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8'));
      if (waiters.length > 0) {
        const idx = waiters.findIndex((w) => w.predicate(parsed));
        if (idx !== -1) {
          const [waiter] = waiters.splice(idx, 1);
          waiter.resolve(parsed);
          return;
        }
      }
      messages.push(parsed);
    });

    ws.nextMessage = (predicate = () => true, timeoutMs = 2000) => {
      const existingIdx = messages.findIndex(predicate);
      if (existingIdx !== -1) {
        const [found] = messages.splice(existingIdx, 1);
        return Promise.resolve(found);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        waiters.push({
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            res(msg);
          },
        });
      });
    };

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

test('health, diagnostics, and admin auth with rate limiting', async () => {
  const srv = await startTestServer('my-strong-pw');
  try {
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.passwordConfigured, true);

    const diagRes = await fetch(`${srv.baseUrl}/api/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.equal(diag.port, srv.port);

    // Wrong password 5 times -> 6th attempt rate-limited
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${srv.baseUrl}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' }),
      });
      assert.equal(bad.status, 401);
    }

    const limited = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'my-strong-pw' }),
    });
    assert.equal(limited.status, 429);

    // Clear rate limit for valid login test
    srv.authManager.clearAttempts('127.0.0.1');
    const okRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'my-strong-pw' }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.ok(okData.token);

    const verifyRes = await fetch(`${srv.baseUrl}/api/admin/verify`, {
      headers: { Authorization: `Bearer ${okData.token}` },
    });
    assert.equal(verifyRes.status, 200);
  } finally {
    await stopTestServer(srv);
  }
});

test('single sender/receiver, WebRTC signalling, and persistent admin-to-sender messaging', async () => {
  const srv = await startTestServer('session-pw');
  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'session-pw' }),
    });
    const { token } = await loginRes.json();

    // Unauthenticated receiver rejected
    const badReceiver = await connectWs(srv.wsUrl);
    badReceiver.send(JSON.stringify({ type: 'receiver-join', token: 'invalid.token' }));
    const unauthErr = await badReceiver.nextMessage((m) => m.type === 'error');
    assert.equal(unauthErr.code, 'UNAUTHORIZED');
    badReceiver.close();

    // Authenticated receiver joins
    const receiver = await connectWs(srv.wsUrl);
    receiver.send(JSON.stringify({ type: 'receiver-join', token }));
    const rxJoined = await receiver.nextMessage((m) => m.type === 'joined');
    assert.equal(rxJoined.role, 'receiver');

    // Sender joins
    const sender = await connectWs(srv.wsUrl);
    sender.send(JSON.stringify({ type: 'sender-join' }));
    const sxJoined = await sender.nextMessage((m) => m.type === 'joined');
    assert.equal(sxJoined.role, 'sender');

    // Duplicate sender rejected
    const dupSender = await connectWs(srv.wsUrl);
    dupSender.send(JSON.stringify({ type: 'sender-join' }));
    const dupErr = await dupSender.nextMessage((m) => m.type === 'error');
    assert.equal(dupErr.code, 'SESSION_FULL_SENDER');
    dupSender.close();

    // WebRTC offer / answer / ICE relay
    sender.send(
      JSON.stringify({ type: 'offer', sdp: { type: 'offer', sdp: 'v=0\r\n' } })
    );
    const offerAtRx = await receiver.nextMessage((m) => m.type === 'offer');
    assert.equal(offerAtRx.sdp.type, 'offer');

    receiver.send(
      JSON.stringify({ type: 'answer', sdp: { type: 'answer', sdp: 'v=0\r\n' } })
    );
    const answerAtSx = await sender.nextMessage((m) => m.type === 'answer');
    assert.equal(answerAtSx.sdp.type, 'answer');

    sender.send(
      JSON.stringify({
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:1 1 UDP 1 127.0.0.1 5000 typ host' },
      })
    );
    const iceAtRx = await receiver.nextMessage((m) => m.type === 'ice-candidate');
    assert.ok(iceAtRx.candidate.candidate);

    // Admin sends message -> delivered -> acknowledged
    receiver.send(
      JSON.stringify({
        type: 'admin-message',
        text: 'Please open the next tab.',
        clientTempId: 'tmp-1',
      })
    );
    const sxMsg = await sender.nextMessage((m) => m.type === 'sender-message');
    assert.equal(sxMsg.text, 'Please open the next tab.');

    sender.send(JSON.stringify({ type: 'message-delivered', id: sxMsg.id }));
    const deliveredStatus = await receiver.nextMessage(
      (m) => m.type === 'message-status' && m.status === 'delivered'
    );
    assert.equal(deliveredStatus.id, sxMsg.id);

    sender.send(JSON.stringify({ type: 'message-acknowledge', id: sxMsg.id }));
    const ackStatus = await receiver.nextMessage(
      (m) => m.type === 'message-status' && m.status === 'acknowledged'
    );
    assert.equal(ackStatus.id, sxMsg.id);

    // Duplicate acknowledgement rejected
    sender.send(JSON.stringify({ type: 'message-acknowledge', id: sxMsg.id }));
    const dupAckErr = await sender.nextMessage((m) => m.type === 'error');
    assert.equal(dupAckErr.code, 'ALREADY_ACKNOWLEDGED');

    // Queue limit of 10 pending messages
    for (let i = 1; i <= 10; i++) {
      receiver.send(
        JSON.stringify({ type: 'admin-message', text: `Queued #${i}` })
      );
      await sender.nextMessage((m) => m.type === 'sender-message' && m.text === `Queued #${i}`);
    }
    receiver.send(JSON.stringify({ type: 'admin-message', text: 'Queued #11' }));
    const queueFullStatus = await receiver.nextMessage(
      (m) => m.type === 'message-status' && m.status === 'failed'
    );
    assert.equal(queueFullStatus.code, 'QUEUE_FULL');

    // Disconnecting sender clears pending messages
    sender.close();
    await receiver.nextMessage((m) => m.type === 'peer-disconnected');
    assert.equal(srv.sessionManager.pendingMessages.size, 0);

    receiver.close();
  } finally {
    await stopTestServer(srv);
  }
});

test('passwordless loopback /admin mode when ADMIN_PASSWORD is empty', async () => {
  const srv = await startTestServer('');
  try {
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    const health = await healthRes.json();
    assert.equal(health.requirePassword, false);

    const receiver = await connectWs(srv.wsUrl);
    receiver.send(JSON.stringify({ type: 'receiver-join' }));
    const rxJoined = await receiver.nextMessage((m) => m.type === 'joined');
    assert.equal(rxJoined.role, 'receiver');
    receiver.close();
  } finally {
    await stopTestServer(srv);
  }
});

test('/api/ice-servers separates STUN and TURN entries from env', async () => {
  const prevUrls = process.env.TURN_URLS;
  const prevUser = process.env.TURN_USERNAME;
  const prevCred = process.env.TURN_CREDENTIAL;
  process.env.TURN_URLS = 'stun:stun.relay.metered.ca:80,turn:asia.relay.metered.ca:80';
  process.env.TURN_USERNAME = 'u1';
  process.env.TURN_CREDENTIAL = 'p1';

  const srv = await startTestServer('');
  try {
    const res = await fetch(`${srv.baseUrl}/api/ice-servers`);
    assert.equal(res.status, 200);
    const data = await res.json();
    const stunEntry = data.iceServers.find((s) => s.urls === 'stun:stun.relay.metered.ca:80');
    const turnEntry = data.iceServers.find((s) => Array.isArray(s.urls));
    assert.ok(stunEntry);
    assert.equal(stunEntry.username, undefined);
    assert.deepEqual(turnEntry.urls, ['turn:asia.relay.metered.ca:80']);
    assert.equal(turnEntry.username, 'u1');
    assert.equal(turnEntry.credential, 'p1');
  } finally {
    process.env.TURN_URLS = prevUrls || '';
    process.env.TURN_USERNAME = prevUser || '';
    process.env.TURN_CREDENTIAL = prevCred || '';
    await stopTestServer(srv);
  }
});

test('consented recording enforces consent & peerId and saves video chunks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lss-rec-'));
  const srv = await startTestServer('', { recordingsDir: tmpDir });
  try {
    const sender = await connectWs(srv.wsUrl);
    sender.send(JSON.stringify({ type: 'sender-join' }));
    const joined = await sender.nextMessage((m) => m.type === 'joined');
    const peerId = joined.peerId;

    // Missing consent rejected
    const noConsentRes = await fetch(`${srv.baseUrl}/api/recordings/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peerId, consent: false, mimeType: 'video/mp4' }),
    });
    assert.equal(noConsentRes.status, 400);

    // Wrong peerId rejected
    const badPeerRes = await fetch(`${srv.baseUrl}/api/recordings/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peerId: 'wrong-id', consent: true, mimeType: 'video/mp4' }),
    });
    assert.equal(badPeerRes.status, 403);

    // Valid consented start -> chunk -> finish
    const startRes = await fetch(`${srv.baseUrl}/api/recordings/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peerId, consent: true, mimeType: 'video/mp4' }),
    });
    assert.equal(startRes.status, 200);
    const startData = await startRes.json();
    assert.ok(startData.recordingId);
    assert.ok(startData.fileName.endsWith('.mp4'));

    const chunkBuf = Buffer.from('fake-mp4-bytes');
    const chunkRes = await fetch(
      `${srv.baseUrl}/api/recordings/${startData.recordingId}/chunk`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Recording-Peer-Id': peerId,
        },
        body: chunkBuf,
      }
    );
    assert.equal(chunkRes.status, 200);
    const chunkData = await chunkRes.json();
    assert.equal(chunkData.bytesWritten, chunkBuf.length);

    const finishRes = await fetch(
      `${srv.baseUrl}/api/recordings/${startData.recordingId}/finish`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ peerId }),
      }
    );
    assert.equal(finishRes.status, 200);
    const finishData = await finishRes.json();
    assert.equal(finishData.ok, true);
    assert.ok(fs.existsSync(finishData.filePath));
    assert.equal(fs.readFileSync(finishData.filePath).toString(), 'fake-mp4-bytes');

    sender.close();
  } finally {
    await stopTestServer(srv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
