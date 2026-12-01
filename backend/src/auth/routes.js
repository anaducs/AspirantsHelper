import { z } from 'zod';
import { API_PREFIX } from '../../../shared/constants/platform.js';
import {
  COOKIE_NAMES,
  clearAuthCookies,
  clearGuestCookie,
  csrfCookieOptions,
  refreshCookieOptions,
  sessionCookieOptions
} from './cookies.js';
import {
  createCsrfToken,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword
} from './crypto.js';
import { buildCsrfGuard, requireUser } from './middleware.js';

const emailSchema = z.string().trim().toLowerCase().email().max(254);
const passwordSchema = z.string().min(10).max(128);

export const profileFieldsSchema = z.object({
  fullName: z.string().trim().min(1).max(120).nullable().optional(),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD')
    .refine((val) => {
      const d = new Date(`${val}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && val >= '1920-01-01' && d <= new Date();
    }, 'Invalid date of birth')
    .nullable()
    .optional(),
  preferredLanguage: z.enum(['en', 'hi', 'ta', 'te', 'kn', 'ml', 'bn', 'mr', 'gu', 'pa', 'or', 'as']).optional(),
  examPreferences: z.array(z.string().trim().min(1).max(64)).max(20).optional()
});

const registerSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema
  })
  .merge(profileFieldsSchema);

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128)
});

function parseOrThrow(schema, payload) {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const err = new Error(result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    err.statusCode = 400;
    throw err;
  }
  return result.data;
}

function issueUserCookies(request, reply, config, { sessionId, rawSessionToken, rawRefreshToken }) {
  const sessionMaxAge = config.sessions.userTtlHours * 3600;
  const refreshMaxAge = config.sessions.refreshTtlDays * 86400;
  const csrfToken = createCsrfToken(sessionId, config.secrets.csrfSecret);

  reply.setCookie(COOKIE_NAMES.userSession, rawSessionToken, sessionCookieOptions(request, config, sessionMaxAge));
  reply.setCookie(COOKIE_NAMES.refreshToken, rawRefreshToken, refreshCookieOptions(request, config, refreshMaxAge));
  reply.setCookie(COOKIE_NAMES.csrfToken, csrfToken, csrfCookieOptions(request, config, sessionMaxAge));

  return csrfToken;
}

export async function registerAuthRoutes(app, { config, identityRepo }) {
  const csrfGuard = buildCsrfGuard(config);
  const authRateLimit = {
    config: {
      rateLimit: {
        max: config.rateLimit.authMax,
        timeWindow: '1 minute'
      }
    }
  };

  app.post(`${API_PREFIX}/auth/guest-session`, authRateLimit, async (request, reply) => {
    if (request.actor?.type === 'user') {
      const profile = await identityRepo.findUserWithProfileById(request.actor.userId);
      const csrfToken = createCsrfToken(request.actor.sessionId, config.secrets.csrfSecret);
      reply.setCookie(
        COOKIE_NAMES.csrfToken,
        csrfToken,
        csrfCookieOptions(request, config, config.sessions.userTtlHours * 3600)
      );
      return {
        actorType: 'user',
        sessionId: request.actor.sessionId,
        expiresAt: request.actor.expiresAt,
        csrfToken,
        user: profile
      };
    }

    if (request.actor?.type === 'guest') {
      const csrfToken = createCsrfToken(request.actor.sessionId, config.secrets.csrfSecret);
      const maxAge = config.sessions.guestTtlHours * 3600;
      reply.setCookie(COOKIE_NAMES.csrfToken, csrfToken, csrfCookieOptions(request, config, maxAge));
      return {
        actorType: 'guest',
        sessionId: request.actor.sessionId,
        expiresAt: request.actor.expiresAt,
        csrfToken
      };
    }

    const rawToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + config.sessions.guestTtlHours * 3600 * 1000);
    const guest = await identityRepo.createGuestSession({
      tokenHash: sha256Hex(rawToken),
      expiresAt
    });

    const maxAge = config.sessions.guestTtlHours * 3600;
    const csrfToken = createCsrfToken(guest.id, config.secrets.csrfSecret);

    reply.setCookie(COOKIE_NAMES.guestSession, rawToken, sessionCookieOptions(request, config, maxAge));
    reply.setCookie(COOKIE_NAMES.csrfToken, csrfToken, csrfCookieOptions(request, config, maxAge));
    reply.code(201);

    return {
      actorType: 'guest',
      sessionId: guest.id,
      expiresAt: guest.expiresAt,
      csrfToken
    };
  });

  app.get(`${API_PREFIX}/auth/session`, async (request, reply) => {
    if (!request.actor) {
      return {
        authenticated: false,
        actorType: 'anonymous'
      };
    }

    const csrfToken = createCsrfToken(request.actor.sessionId, config.secrets.csrfSecret);
    const ttlSeconds =
      request.actor.type === 'user'
        ? config.sessions.userTtlHours * 3600
        : config.sessions.guestTtlHours * 3600;
    reply.setCookie(COOKIE_NAMES.csrfToken, csrfToken, csrfCookieOptions(request, config, ttlSeconds));

    if (request.actor.type === 'guest') {
      return {
        authenticated: false,
        actorType: 'guest',
        sessionId: request.actor.sessionId,
        expiresAt: request.actor.expiresAt,
        csrfToken
      };
    }

    const user = await identityRepo.findUserWithProfileById(request.actor.userId);
    return {
      authenticated: true,
      actorType: 'user',
      sessionId: request.actor.sessionId,
      expiresAt: request.actor.expiresAt,
      csrfToken,
      user
    };
  });

  app.post(`${API_PREFIX}/auth/register`, authRateLimit, async (request, reply) => {
    const input = parseOrThrow(registerSchema, request.body ?? {});
    const passwordHash = await hashPassword(input.password);
    const guestSessionId = request.actor?.type === 'guest' ? request.actor.sessionId : null;

    let registration;
    try {
      registration = await identityRepo.registerUser({
        email: input.email,
        passwordHash,
        profile: {
          fullName: input.fullName,
          dateOfBirth: input.dateOfBirth,
          preferredLanguage: input.preferredLanguage,
          examPreferences: input.examPreferences
        },
        guestSessionId
      });
    } catch (err) {
      if (err.code === 'EMAIL_EXISTS') {
        reply.code(409);
        return { error: 'EMAIL_EXISTS', message: 'An account with this email already exists.' };
      }
      throw err;
    }

    const rawSessionToken = generateOpaqueToken();
    const rawRefreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + config.sessions.userTtlHours * 3600 * 1000);

    const session = await identityRepo.createUserSession({
      userId: registration.userId,
      tokenHash: sha256Hex(rawSessionToken),
      refreshTokenHash: sha256Hex(rawRefreshToken),
      userAgent: String(request.headers['user-agent'] || '').slice(0, 200) || null,
      expiresAt
    });

    clearGuestCookie(request, reply, config);
    const csrfToken = issueUserCookies(request, reply, config, {
      sessionId: session.id,
      rawSessionToken,
      rawRefreshToken
    });

    const user = await identityRepo.findUserWithProfileById(registration.userId);
    reply.code(201);
    return {
      authenticated: true,
      actorType: 'user',
      user,
      transferredJobsCount: registration.transferredJobs,
      csrfToken
    };
  });

  app.post(`${API_PREFIX}/auth/login`, authRateLimit, async (request, reply) => {
    const input = parseOrThrow(loginSchema, request.body ?? {});
    const userRecord = await identityRepo.findUserByEmail(input.email);
    const passwordValid = await verifyPassword(userRecord?.passwordHash, input.password);

    if (!userRecord || !passwordValid || userRecord.status !== 'active') {
      reply.code(401);
      return { error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' };
    }

    const guestSessionId = request.actor?.type === 'guest' ? request.actor.sessionId : null;
    const transferredJobs = await identityRepo.transitionGuestToUser({
      guestSessionId,
      userId: userRecord.id
    });

    const rawSessionToken = generateOpaqueToken();
    const rawRefreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + config.sessions.userTtlHours * 3600 * 1000);

    const session = await identityRepo.createUserSession({
      userId: userRecord.id,
      tokenHash: sha256Hex(rawSessionToken),
      refreshTokenHash: sha256Hex(rawRefreshToken),
      userAgent: String(request.headers['user-agent'] || '').slice(0, 200) || null,
      expiresAt
    });

    clearGuestCookie(request, reply, config);
    const csrfToken = issueUserCookies(request, reply, config, {
      sessionId: session.id,
      rawSessionToken,
      rawRefreshToken
    });

    const user = await identityRepo.findUserWithProfileById(userRecord.id);
    return {
      authenticated: true,
      actorType: 'user',
      user,
      transferredJobsCount: transferredJobs,
      csrfToken
    };
  });

  app.post(`${API_PREFIX}/auth/refresh`, authRateLimit, async (request, reply) => {
    // If an active session cookie is also present, enforce CSRF token verification.
    if (request.actor) {
      await csrfGuard(request, reply);
      if (reply.sent) {
        return;
      }
    }

    const rawRefresh = request.cookies?.[COOKIE_NAMES.refreshToken];
    if (!rawRefresh) {
      clearAuthCookies(request, reply, config);
      reply.code(401);
      return { error: 'REFRESH_REQUIRED', message: 'Refresh token is missing.' };
    }

    const newSessionToken = generateOpaqueToken();
    const newRefreshToken = generateOpaqueToken();
    const newExpiresAt = new Date(Date.now() + config.sessions.userTtlHours * 3600 * 1000);

    const rotated = await identityRepo.rotateUserSession({
      refreshTokenHash: sha256Hex(rawRefresh),
      newTokenHash: sha256Hex(newSessionToken),
      newRefreshTokenHash: sha256Hex(newRefreshToken),
      newExpiresAt,
      userAgent: String(request.headers['user-agent'] || '').slice(0, 200) || null
    });

    if (rotated.status !== 'ok') {
      clearAuthCookies(request, reply, config);
      reply.code(401);
      return {
        error: rotated.status === 'reused' ? 'REFRESH_REUSED' : 'SESSION_EXPIRED',
        message: 'Session could not be refreshed. Please sign in again.'
      };
    }

    const csrfToken = issueUserCookies(request, reply, config, {
      sessionId: rotated.session.id,
      rawSessionToken: newSessionToken,
      rawRefreshToken: newRefreshToken
    });

    return {
      authenticated: true,
      actorType: 'user',
      sessionId: rotated.session.id,
      expiresAt: rotated.session.expiresAt,
      csrfToken
    };
  });

  app.post(
    `${API_PREFIX}/auth/logout`,
    { preHandler: [requireUser, csrfGuard] },
    async (request, reply) => {
      await identityRepo.revokeUserSession(request.actor.sessionId);
      clearAuthCookies(request, reply, config);
      return { loggedOut: true };
    }
  );

  app.delete(
    `${API_PREFIX}/auth/account`,
    { preHandler: [requireUser, csrfGuard] },
    async (request, reply) => {
      await identityRepo.deleteUserAccount(request.actor.userId);
      clearAuthCookies(request, reply, config);
      clearGuestCookie(request, reply, config);
      return { deleted: true };
    }
  );
}
