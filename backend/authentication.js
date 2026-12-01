const crypto = require('crypto');

const DEFAULT_TOKEN_TTL_SECONDS = 4 * 60 * 60; // 4 hours
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS = 5;

class AdminAuthManager {
  constructor(options = {}) {
    this.tokenSecret =
      options.tokenSecret ||
      process.env.TOKEN_SECRET ||
      crypto.randomBytes(32).toString('hex');
    this.tokenTtlSeconds =
      Number(options.tokenTtlSeconds || process.env.TOKEN_TTL_SECONDS) ||
      DEFAULT_TOKEN_TTL_SECONDS;
    this.revokedTokens = new Map(); // jti -> expMs
    this.loginAttempts = new Map(); // ip -> { count, windowStart }
  }

  getConfiguredPassword() {
    return (process.env.ADMIN_PASSWORD || '').trim();
  }

  isPasswordConfigured() {
    const pw = this.getConfiguredPassword();
    return pw.length > 0 && pw !== 'change-this-strong-password';
  }

  checkRateLimit(ip) {
    const key = ip || 'unknown';
    const now = Date.now();
    const record = this.loginAttempts.get(key);
    if (!record) {
      return { allowed: true, remaining: MAX_FAILED_ATTEMPTS };
    }
    if (now - record.windowStart > LOGIN_WINDOW_MS) {
      this.loginAttempts.delete(key);
      return { allowed: true, remaining: MAX_FAILED_ATTEMPTS };
    }
    if (record.count >= MAX_FAILED_ATTEMPTS) {
      const retryAfterSeconds = Math.ceil(
        (LOGIN_WINDOW_MS - (now - record.windowStart)) / 1000
      );
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    return { allowed: true, remaining: MAX_FAILED_ATTEMPTS - record.count };
  }

  recordFailedAttempt(ip) {
    const key = ip || 'unknown';
    const now = Date.now();
    const record = this.loginAttempts.get(key);
    if (!record || now - record.windowStart > LOGIN_WINDOW_MS) {
      this.loginAttempts.set(key, { count: 1, windowStart: now });
      return;
    }
    record.count += 1;
  }

  clearAttempts(ip) {
    this.loginAttempts.delete(ip || 'unknown');
  }

  verifyPassword(candidatePassword) {
    const configured = this.getConfiguredPassword();
    if (!configured || typeof candidatePassword !== 'string') {
      return false;
    }
    const expectedHash = crypto.createHash('sha256').update(configured).digest();
    const actualHash = crypto.createHash('sha256').update(candidatePassword).digest();
    return crypto.timingSafeEqual(expectedHash, actualHash);
  }

  issueToken() {
    this.pruneRevoked();
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = {
      role: 'admin',
      jti: crypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + this.tokenTtlSeconds,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.sign(payloadB64);
    return {
      token: `${payloadB64}.${signature}`,
      expiresAt: payload.exp * 1000,
      ttlSeconds: this.tokenTtlSeconds,
    };
  }

  sign(payloadB64) {
    return crypto
      .createHmac('sha256', this.tokenSecret)
      .update(payloadB64)
      .digest('base64url');
  }

  verifyToken(token) {
    if (!token || typeof token !== 'string') {
      return { valid: false, reason: 'Missing token' };
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
      return { valid: false, reason: 'Malformed token' };
    }
    const [payloadB64, providedSig] = parts;
    const expectedSig = this.sign(payloadB64);
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'Invalid token signature' };
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return { valid: false, reason: 'Invalid token payload' };
    }

    if (payload.role !== 'admin' || !payload.jti || !payload.exp) {
      return { valid: false, reason: 'Invalid token claims' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec >= payload.exp) {
      return { valid: false, reason: 'Token expired' };
    }

    if (this.revokedTokens.has(payload.jti)) {
      return { valid: false, reason: 'Token revoked' };
    }

    return { valid: true, payload };
  }

  revokeToken(token) {
    const result = this.verifyToken(token);
    if (result.valid && result.payload) {
      this.revokedTokens.set(result.payload.jti, result.payload.exp * 1000);
      return true;
    }
    return false;
  }

  pruneRevoked() {
    const now = Date.now();
    for (const [jti, expMs] of this.revokedTokens.entries()) {
      if (now >= expMs) {
        this.revokedTokens.delete(jti);
      }
    }
  }
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

module.exports = {
  AdminAuthManager,
  extractBearerToken,
  MAX_FAILED_ATTEMPTS,
  LOGIN_WINDOW_MS,
};
