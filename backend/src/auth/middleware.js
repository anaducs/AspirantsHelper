import { COOKIE_NAMES } from './cookies.js';
import { sha256Hex, verifyCsrfToken } from './crypto.js';

/**
 * Attach request.actor when a valid user or guest session cookie is present.
 */
export function buildSessionResolver(identityRepo) {
  return async function resolveActor(request) {
    request.actor = null;

    const userToken = request.cookies?.[COOKIE_NAMES.userSession];
    if (userToken) {
      const session = await identityRepo.findActiveUserSessionByTokenHash(sha256Hex(userToken));
      if (session) {
        await identityRepo.touchUserSession(session.id);
        request.actor = {
          type: 'user',
          sessionId: session.id,
          userId: session.userId,
          expiresAt: session.expiresAt
        };
        return;
      }
    }

    const guestToken = request.cookies?.[COOKIE_NAMES.guestSession];
    if (guestToken) {
      const guest = await identityRepo.findActiveGuestSessionByTokenHash(sha256Hex(guestToken));
      if (guest) {
        await identityRepo.touchGuestSession(guest.id);
        request.actor = {
          type: 'guest',
          sessionId: guest.id,
          expiresAt: guest.expiresAt
        };
      }
    }
  };
}

export async function requireActor(request, reply) {
  if (!request.actor) {
    reply.code(401).send({
      error: 'SESSION_REQUIRED',
      message: 'An active guest or user session is required.'
    });
    return reply;
  }
}

export async function requireUser(request, reply) {
  if (!request.actor || request.actor.type !== 'user') {
    reply.code(401).send({
      error: 'AUTH_REQUIRED',
      message: 'Authentication with a registered account is required.'
    });
    return reply;
  }
}

/**
 * Enforce session-bound CSRF token verification on authenticated state-changing requests.
 */
export function buildCsrfGuard(config) {
  return async function verifyCsrf(request, reply) {
    if (!request.actor) {
      return;
    }
    const headerToken = request.headers['x-csrf-token'];
    const valid = verifyCsrfToken(headerToken, request.actor.sessionId, config.secrets.csrfSecret);
    if (!valid) {
      reply.code(403).send({
        error: 'CSRF_INVALID',
        message: 'Invalid or missing CSRF token.'
      });
      return reply;
    }
  };
}
