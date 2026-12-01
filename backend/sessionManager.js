const crypto = require('crypto');

const MAX_PENDING_MESSAGES = 10;
const MAX_MESSAGE_LENGTH = 500;
const MESSAGE_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MESSAGE_RATE_LIMIT_MAX = 20;

/**
 * Pure in-memory session manager. No database is used.
 * Enforces at most ONE sender and ONE authenticated receiver at a time,
 * plus an in-memory queue of admin-to-sender messages.
 */
class SessionManager {
  constructor() {
    this.peers = new Map(); // 'sender' | 'receiver' -> peer record
    this.pendingMessages = new Map(); // messageId -> message record
    this.messageHistory = new Map(); // messageId -> status record (current session only)
    this.adminMessageTimestamps = [];
    this.webrtcState = {
      offerSent: false,
      answerSent: false,
      iceCandidatesExchanged: 0,
      lastNegotiatedAt: null,
    };
  }

  registerSender(ws, ip) {
    if (this.peers.has('sender')) {
      return {
        ok: false,
        code: 'SESSION_FULL_SENDER',
        error: 'A sender is already connected. Only one sender is allowed per session.',
      };
    }
    const id = crypto.randomUUID();
    const record = {
      id,
      role: 'sender',
      ws,
      ip,
      connectedAt: Date.now(),
      lastHeartbeat: Date.now(),
      sharing: false,
      displaySurface: null,
    };
    this.peers.set('sender', record);
    return { ok: true, peer: record };
  }

  registerReceiver(ws, ip) {
    if (this.peers.has('receiver')) {
      return {
        ok: false,
        code: 'SESSION_FULL_RECEIVER',
        error: 'An authenticated receiver is already connected. Only one receiver is allowed.',
      };
    }
    const id = crypto.randomUUID();
    const record = {
      id,
      role: 'receiver',
      ws,
      ip,
      connectedAt: Date.now(),
      lastHeartbeat: Date.now(),
    };
    this.peers.set('receiver', record);
    return { ok: true, peer: record };
  }

  getSender() {
    return this.peers.get('sender') || null;
  }

  getReceiver() {
    return this.peers.get('receiver') || null;
  }

  getPeerByWs(ws) {
    for (const peer of this.peers.values()) {
      if (peer.ws === ws) {
        return peer;
      }
    }
    return null;
  }

  touchHeartbeat(ws) {
    const peer = this.getPeerByWs(ws);
    if (peer) {
      peer.lastHeartbeat = Date.now();
      return true;
    }
    return false;
  }

  updateSenderStatus(sharing, displaySurface = null) {
    const sender = this.getSender();
    if (sender) {
      sender.sharing = Boolean(sharing);
      sender.displaySurface = displaySurface || null;
      if (!sender.sharing) {
        this.resetWebRTCState();
      }
    }
  }

  recordOffer() {
    this.webrtcState.offerSent = true;
    this.webrtcState.lastNegotiatedAt = Date.now();
  }

  recordAnswer() {
    this.webrtcState.answerSent = true;
    this.webrtcState.lastNegotiatedAt = Date.now();
  }

  recordIceCandidate() {
    this.webrtcState.iceCandidatesExchanged += 1;
  }

  resetWebRTCState() {
    this.webrtcState = {
      offerSent: false,
      answerSent: false,
      iceCandidatesExchanged: 0,
      lastNegotiatedAt: null,
    };
  }

  removeByWs(ws) {
    const peer = this.getPeerByWs(ws);
    if (!peer) return null;

    this.peers.delete(peer.role);
    this.resetWebRTCState();

    // Clear pending messages when session ends or sender/receiver disconnects
    if (peer.role === 'sender' || this.peers.size === 0) {
      this.clearMessages();
    }

    return peer;
  }

  resetSession() {
    this.peers.clear();
    this.resetWebRTCState();
    this.clearMessages();
  }

  clearMessages() {
    this.pendingMessages.clear();
    this.messageHistory.clear();
    this.adminMessageTimestamps = [];
  }

  canSendAdminMessage() {
    const now = Date.now();
    this.adminMessageTimestamps = this.adminMessageTimestamps.filter(
      (ts) => now - ts < MESSAGE_RATE_LIMIT_WINDOW_MS
    );
    if (this.adminMessageTimestamps.length >= MESSAGE_RATE_LIMIT_MAX) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Message rate limit exceeded. Please wait a few seconds before sending more messages.',
      };
    }
    if (this.pendingMessages.size >= MAX_PENDING_MESSAGES) {
      return {
        ok: false,
        code: 'QUEUE_FULL',
        error: `Maximum of ${MAX_PENDING_MESSAGES} unacknowledged messages reached. Wait for sender acknowledgement.`,
      };
    }
    return { ok: true };
  }

  enqueueAdminMessage(rawText) {
    if (typeof rawText !== 'string') {
      return { ok: false, code: 'INVALID_MESSAGE', error: 'Message must be text.' };
    }
    const text = rawText.trim();
    if (!text) {
      return { ok: false, code: 'EMPTY_MESSAGE', error: 'Message cannot be empty.' };
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      return {
        ok: false,
        code: 'MESSAGE_TOO_LONG',
        error: `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`,
      };
    }

    const sender = this.getSender();
    if (!sender) {
      return {
        ok: false,
        code: 'NO_SENDER',
        error: 'No sender is currently connected.',
      };
    }

    const limitCheck = this.canSendAdminMessage();
    if (!limitCheck.ok) {
      return limitCheck;
    }

    this.adminMessageTimestamps.push(Date.now());
    const id = crypto.randomUUID();
    const record = {
      id,
      text,
      createdAt: Date.now(),
      status: 'sending',
      deliveredAt: null,
      acknowledgedAt: null,
    };
    this.pendingMessages.set(id, record);
    this.messageHistory.set(id, record);
    return { ok: true, message: record };
  }

  markMessageDelivered(messageId) {
    if (typeof messageId !== 'string' || !messageId) return null;
    const record = this.pendingMessages.get(messageId) || this.messageHistory.get(messageId);
    if (!record) return null;
    if (record.status === 'acknowledged') {
      return record;
    }
    record.status = 'delivered';
    record.deliveredAt = Date.now();
    return record;
  }

  acknowledgeMessage(messageId) {
    if (typeof messageId !== 'string' || !messageId) {
      return { ok: false, code: 'INVALID_MESSAGE_ID', error: 'Invalid message ID.' };
    }
    const record = this.pendingMessages.get(messageId);
    if (!record) {
      const historical = this.messageHistory.get(messageId);
      if (historical && historical.status === 'acknowledged') {
        return {
          ok: false,
          code: 'ALREADY_ACKNOWLEDGED',
          error: 'Message was already acknowledged.',
        };
      }
      return {
        ok: false,
        code: 'MESSAGE_NOT_FOUND',
        error: 'Message not found in active queue.',
      };
    }

    record.status = 'acknowledged';
    record.acknowledgedAt = Date.now();
    this.pendingMessages.delete(messageId);

    return {
      ok: true,
      message: record,
      remainingPending: this.pendingMessages.size,
    };
  }

  markMessageFailed(messageId) {
    const record = this.pendingMessages.get(messageId) || this.messageHistory.get(messageId);
    if (record) {
      record.status = 'failed';
      this.pendingMessages.delete(messageId);
    }
    return record;
  }

  getStatusSnapshot() {
    const sender = this.getSender();
    const receiver = this.getReceiver();
    return {
      senderOnline: Boolean(sender),
      receiverOnline: Boolean(receiver),
      senderSharing: Boolean(sender && sender.sharing),
      displaySurface: sender ? sender.displaySurface : null,
      bothReady: Boolean(sender && receiver),
      pendingMessagesCount: this.pendingMessages.size,
      webrtc: { ...this.webrtcState },
      timestamp: Date.now(),
    };
  }
}

module.exports = {
  SessionManager,
  MAX_PENDING_MESSAGES,
  MAX_MESSAGE_LENGTH,
};
