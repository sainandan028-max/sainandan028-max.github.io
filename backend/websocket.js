const { WebSocketServer, WebSocket } = require('ws');

const HEARTBEAT_INTERVAL_MS = 15000;
const HEARTBEAT_TIMEOUT_MS = 45000;
const MAX_PAYLOAD_BYTES = 128 * 1024; // 128 KB max per signalling message

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload));
  return true;
}

function getClientIp(req) {
  const raw = req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/, '');
}

function setupWebSocketServer(server, sessionManager, authManager, recordingManager = null) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  function broadcastStatus() {
    const snapshot = sessionManager.getStatusSnapshot();
    const msg = { type: 'status', ...snapshot };
    const sender = sessionManager.getSender();
    const receiver = sessionManager.getReceiver();
    if (sender) sendJson(sender.ws, msg);
    if (receiver) sendJson(receiver.ws, msg);
  }

  function notifyPeerReadyIfBothConnected() {
    const sender = sessionManager.getSender();
    const receiver = sessionManager.getReceiver();
    if (sender && receiver) {
      const payload = {
        type: 'peer-ready',
        senderOnline: true,
        receiverOnline: true,
        timestamp: Date.now(),
      };
      sendJson(sender.ws, payload);
      sendJson(receiver.ws, payload);
    }
  }

  wss.on('connection', (ws, req) => {
    const clientIp = getClientIp(req);
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
      sessionManager.touchHeartbeat(ws);
    });

    ws.on('message', (rawData) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString('utf8'));
      } catch {
        sendJson(ws, { type: 'error', code: 'INVALID_JSON', error: 'Invalid JSON payload.' });
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        sendJson(ws, { type: 'error', code: 'INVALID_MESSAGE', error: 'Missing message type.' });
        return;
      }

      const peer = sessionManager.getPeerByWs(ws);

      switch (msg.type) {
        case 'sender-join': {
          if (peer) {
            sendJson(ws, { type: 'error', code: 'ALREADY_REGISTERED', error: 'Already registered.' });
            return;
          }
          const result = sessionManager.registerSender(ws, clientIp);
          if (!result.ok) {
            sendJson(ws, { type: 'error', code: result.code, error: result.error });
            ws.close(4001, result.error);
            return;
          }
          sendJson(ws, {
            type: 'joined',
            role: 'sender',
            peerId: result.peer.id,
            ...sessionManager.getStatusSnapshot(),
          });
          broadcastStatus();
          notifyPeerReadyIfBothConnected();
          break;
        }

        case 'receiver-join': {
          if (peer) {
            sendJson(ws, { type: 'error', code: 'ALREADY_REGISTERED', error: 'Already registered.' });
            return;
          }
          const passwordRequired = authManager.isPasswordConfigured();
          if (passwordRequired) {
            const tokenCheck = authManager.verifyToken(msg.token);
            if (!tokenCheck.valid) {
              sendJson(ws, {
                type: 'error',
                code: 'UNAUTHORIZED',
                error: `Administrator authentication required: ${tokenCheck.reason}`,
              });
              ws.close(4003, 'Unauthorized');
              return;
            }
          } else {
            const isLoopback = clientIp === '127.0.0.1' || clientIp === '::1';
            if (!isLoopback) {
              sendJson(ws, {
                type: 'error',
                code: 'UNAUTHORIZED',
                error: 'Local receiver access is restricted to this laptop (127.0.0.1).',
              });
              ws.close(4003, 'Unauthorized');
              return;
            }
          }
          const result = sessionManager.registerReceiver(ws, clientIp);
          if (!result.ok) {
            sendJson(ws, { type: 'error', code: result.code, error: result.error });
            ws.close(4002, result.error);
            return;
          }
          sendJson(ws, {
            type: 'joined',
            role: 'receiver',
            peerId: result.peer.id,
            ...sessionManager.getStatusSnapshot(),
          });
          broadcastStatus();
          notifyPeerReadyIfBothConnected();
          break;
        }

        case 'heartbeat': {
          ws.isAlive = true;
          sessionManager.touchHeartbeat(ws);
          sendJson(ws, { type: 'heartbeat-ack', timestamp: Date.now() });
          break;
        }

        case 'status': {
          if (!peer || peer.role !== 'sender') {
            sendJson(ws, { type: 'error', code: 'FORBIDDEN', error: 'Only the sender can update sharing status.' });
            return;
          }
          sessionManager.updateSenderStatus(Boolean(msg.sharing), msg.displaySurface || null);
          broadcastStatus();
          break;
        }

        case 'offer': {
          if (!peer || peer.role !== 'sender') {
            sendJson(ws, { type: 'error', code: 'FORBIDDEN', error: 'Only the sender can send an offer.' });
            return;
          }
          if (!msg.sdp || typeof msg.sdp !== 'object' || typeof msg.sdp.sdp !== 'string') {
            sendJson(ws, { type: 'error', code: 'INVALID_SDP', error: 'Invalid SDP offer.' });
            return;
          }
          const receiver = sessionManager.getReceiver();
          if (!receiver) {
            sendJson(ws, { type: 'error', code: 'NO_RECEIVER', error: 'Receiver is offline.' });
            return;
          }
          sessionManager.recordOffer();
          sendJson(receiver.ws, { type: 'offer', sdp: msg.sdp });
          broadcastStatus();
          break;
        }

        case 'answer': {
          if (!peer || peer.role !== 'receiver') {
            sendJson(ws, { type: 'error', code: 'FORBIDDEN', error: 'Only the authenticated receiver can send an answer.' });
            return;
          }
          if (!msg.sdp || typeof msg.sdp !== 'object' || typeof msg.sdp.sdp !== 'string') {
            sendJson(ws, { type: 'error', code: 'INVALID_SDP', error: 'Invalid SDP answer.' });
            return;
          }
          const sender = sessionManager.getSender();
          if (!sender) {
            sendJson(ws, { type: 'error', code: 'NO_SENDER', error: 'Sender is offline.' });
            return;
          }
          sessionManager.recordAnswer();
          sendJson(sender.ws, { type: 'answer', sdp: msg.sdp });
          broadcastStatus();
          break;
        }

        case 'ice-candidate': {
          if (!peer) {
            sendJson(ws, { type: 'error', code: 'UNREGISTERED', error: 'Register before sending ICE candidates.' });
            return;
          }
          if (!msg.candidate || typeof msg.candidate !== 'object') {
            sendJson(ws, { type: 'error', code: 'INVALID_ICE', error: 'Invalid ICE candidate.' });
            return;
          }
          const target =
            peer.role === 'sender'
              ? sessionManager.getReceiver()
              : sessionManager.getSender();
          if (!target) {
            return;
          }
          sessionManager.recordIceCandidate();
          sendJson(target.ws, { type: 'ice-candidate', candidate: msg.candidate });
          break;
        }

        case 'admin-message': {
          if (!peer || peer.role !== 'receiver') {
            sendJson(ws, {
              type: 'error',
              code: 'UNAUTHORIZED',
              error: 'Only the authenticated administrator can send messages.',
            });
            return;
          }
          const enqueued = sessionManager.enqueueAdminMessage(msg.text);
          if (!enqueued.ok) {
            sendJson(ws, {
              type: 'message-status',
              id: msg.clientTempId || null,
              status: 'failed',
              code: enqueued.code,
              error: enqueued.error,
            });
            return;
          }

          const record = enqueued.message;
          const sender = sessionManager.getSender();
          const sentToSender = sender
            ? sendJson(sender.ws, {
                type: 'sender-message',
                id: record.id,
                text: record.text,
                createdAt: record.createdAt,
              })
            : false;

          if (!sentToSender) {
            sessionManager.markMessageFailed(record.id);
            sendJson(ws, {
              type: 'message-status',
              id: record.id,
              clientTempId: msg.clientTempId || null,
              status: 'failed',
              text: record.text,
              createdAt: record.createdAt,
              error: 'Failed to transmit message to sender.',
            });
            return;
          }

          sendJson(ws, {
            type: 'message-status',
            id: record.id,
            clientTempId: msg.clientTempId || null,
            status: 'sending',
            text: record.text,
            createdAt: record.createdAt,
          });
          break;
        }

        case 'message-delivered': {
          if (!peer || peer.role !== 'sender') {
            sendJson(ws, {
              type: 'error',
              code: 'FORBIDDEN',
              error: 'Only the active sender can confirm message delivery.',
            });
            return;
          }
          const updated = sessionManager.markMessageDelivered(msg.id);
          if (!updated) return;
          const receiver = sessionManager.getReceiver();
          if (receiver) {
            sendJson(receiver.ws, {
              type: 'message-status',
              id: updated.id,
              status: updated.status,
              text: updated.text,
              createdAt: updated.createdAt,
              deliveredAt: updated.deliveredAt,
            });
          }
          break;
        }

        case 'message-acknowledge': {
          if (!peer || peer.role !== 'sender') {
            sendJson(ws, {
              type: 'error',
              code: 'FORBIDDEN',
              error: 'Only the active sender can acknowledge messages.',
            });
            return;
          }
          const ack = sessionManager.acknowledgeMessage(msg.id);
          if (!ack.ok) {
            sendJson(ws, {
              type: 'error',
              code: ack.code,
              error: ack.error,
            });
            return;
          }
          const receiver = sessionManager.getReceiver();
          if (receiver) {
            sendJson(receiver.ws, {
              type: 'message-status',
              id: ack.message.id,
              status: 'acknowledged',
              text: ack.message.text,
              createdAt: ack.message.createdAt,
              deliveredAt: ack.message.deliveredAt,
              acknowledgedAt: ack.message.acknowledgedAt,
            });
          }
          broadcastStatus();
          break;
        }

        case 'disconnect': {
          const removed = sessionManager.removeByWs(ws);
          if (removed) {
            if (removed.role === 'sender' && recordingManager) {
              void recordingManager.finishAllForPeer(removed.id);
            }
            const other =
              removed.role === 'sender'
                ? sessionManager.getReceiver()
                : sessionManager.getSender();
            if (other) {
              sendJson(other.ws, {
                type: 'peer-disconnected',
                role: removed.role,
                reason: msg.reason || 'Peer disconnected',
              });
            }
            broadcastStatus();
          }
          ws.close(1000, 'Disconnected');
          break;
        }

        default: {
          sendJson(ws, {
            type: 'error',
            code: 'UNKNOWN_TYPE',
            error: `Unsupported message type: ${msg.type}`,
          });
        }
      }
    });

    ws.on('close', () => {
      const removed = sessionManager.removeByWs(ws);
      if (removed) {
        if (removed.role === 'sender' && recordingManager) {
          void recordingManager.finishAllForPeer(removed.id);
        }
        const other =
          removed.role === 'sender'
            ? sessionManager.getReceiver()
            : sessionManager.getSender();
        if (other) {
          sendJson(other.ws, {
            type: 'peer-disconnected',
            role: removed.role,
            reason: 'Connection closed',
          });
        }
        broadcastStatus();
      }
    });

    ws.on('error', () => {
      // Handled by close event
    });
  });

  const interval = setInterval(() => {
    const now = Date.now();
    for (const ws of wss.clients) {
      const peer = sessionManager.getPeerByWs(ws);
      if (peer && now - peer.lastHeartbeat > HEARTBEAT_TIMEOUT_MS) {
        ws.terminate();
        continue;
      }
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(interval);
  });

  return wss;
}

module.exports = {
  setupWebSocketServer,
};
