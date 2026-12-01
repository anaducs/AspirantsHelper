import crypto from 'node:crypto';
import argon2 from 'argon2';

const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP baseline, safe on small VMs)
  timeCost: 2,
  parallelism: 1
});

// Precomputed dummy hash used when login email does not exist so timing matches real lookups.
const DUMMY_PASSWORD_HASH_PROMISE = argon2.hash('dummy-timing-constant-password', ARGON2_OPTIONS);

export async function hashPassword(password) {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(storedHash, candidatePassword) {
  if (!storedHash) {
    const dummy = await DUMMY_PASSWORD_HASH_PROMISE;
    await argon2.verify(dummy, candidatePassword).catch(() => false);
    return false;
  }
  try {
    return await argon2.verify(storedHash, candidatePassword);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function signCsrfPayload(sessionId, nonce, csrfSecret) {
  return crypto.createHmac('sha256', csrfSecret).update(`${sessionId}:${nonce}`).digest('base64url');
}

/**
 * Create a session-bound HMAC CSRF token (<nonce>.<signature>).
 */
export function createCsrfToken(sessionId, csrfSecret) {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const sig = signCsrfPayload(sessionId, nonce, csrfSecret);
  return `${nonce}.${sig}`;
}

/**
 * Verify a session-bound CSRF token in constant time.
 */
export function verifyCsrfToken(token, sessionId, csrfSecret) {
  if (typeof token !== 'string' || !sessionId) {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return false;
  }
  const [nonce, providedSig] = parts;
  if (!nonce || !providedSig) {
    return false;
  }
  const expectedSig = signCsrfPayload(sessionId, nonce, csrfSecret);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
