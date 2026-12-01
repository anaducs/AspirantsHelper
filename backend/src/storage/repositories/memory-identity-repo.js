import crypto from 'node:crypto';

/**
 * In-memory behavioral mirror of PostgresIdentityRepo for unit/API/security tests
 * when PostgreSQL is not running locally.
 */
export function createMemoryIdentityRepo({ nowFn = () => new Date() } = {}) {
  const users = new Map();
  const usersByEmail = new Map();
  const profiles = new Map();
  const guestSessions = new Map();
  const guestByTokenHash = new Map();
  const userSessions = new Map();
  const sessionByTokenHash = new Map();
  const sessionByRefreshHash = new Map();
  const tempJobs = new Map();

  function claimGuestWork(guestSessionId, userId) {
    if (!guestSessionId) {
      return 0;
    }
    const now = nowFn();
    const guest = guestSessions.get(guestSessionId);
    if (!guest || guest.convertedUserId || guest.expiresAt <= now) {
      return 0;
    }
    guest.convertedUserId = userId;
    guest.lastSeenAt = now;

    let count = 0;
    for (const job of tempJobs.values()) {
      if (job.ownerType === 'guest' && job.guestSessionId === guestSessionId && job.expiresAt > now) {
        job.ownerType = 'user';
        job.userId = userId;
        job.guestSessionId = null;
        count += 1;
      }
    }
    return count;
  }

  return {
    async createGuestSession({ id = crypto.randomUUID(), tokenHash, expiresAt }) {
      const now = nowFn();
      const record = {
        id,
        tokenHash,
        convertedUserId: null,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(expiresAt)
      };
      guestSessions.set(id, record);
      guestByTokenHash.set(tokenHash, id);
      return {
        id: record.id,
        createdAt: record.createdAt,
        lastSeenAt: record.lastSeenAt,
        expiresAt: record.expiresAt
      };
    },

    async findActiveGuestSessionByTokenHash(tokenHash) {
      const id = guestByTokenHash.get(tokenHash);
      if (!id) {
        return null;
      }
      const record = guestSessions.get(id);
      if (!record || record.convertedUserId || record.expiresAt <= nowFn()) {
        return null;
      }
      return {
        id: record.id,
        createdAt: record.createdAt,
        lastSeenAt: record.lastSeenAt,
        expiresAt: record.expiresAt
      };
    },

    async touchGuestSession(id) {
      const record = guestSessions.get(id);
      if (record) {
        record.lastSeenAt = nowFn();
      }
    },

    async registerUser({ userId = crypto.randomUUID(), email, passwordHash, profile = {}, guestSessionId = null }) {
      if (usersByEmail.has(email)) {
        const conflict = new Error('An account with this email already exists.');
        conflict.code = 'EMAIL_EXISTS';
        throw conflict;
      }
      const now = nowFn();
      users.set(userId, { id: userId, email, passwordHash, status: 'active', createdAt: now, updatedAt: now });
      usersByEmail.set(email, userId);
      profiles.set(userId, {
        fullName: profile.fullName ?? null,
        dateOfBirth: profile.dateOfBirth ?? null,
        preferredLanguage: profile.preferredLanguage ?? 'en',
        examPreferences: Array.isArray(profile.examPreferences) ? [...profile.examPreferences] : [],
        updatedAt: now
      });

      const transferredJobs = claimGuestWork(guestSessionId, userId);
      return { userId, transferredJobs };
    },

    async transitionGuestToUser({ guestSessionId, userId }) {
      return claimGuestWork(guestSessionId, userId);
    },

    async findUserByEmail(email) {
      const userId = usersByEmail.get(email);
      if (!userId) {
        return null;
      }
      const u = users.get(userId);
      return u ? { id: u.id, email: u.email, passwordHash: u.passwordHash, status: u.status, createdAt: u.createdAt } : null;
    },

    async findUserWithProfileById(userId) {
      const u = users.get(userId);
      if (!u) {
        return null;
      }
      const p = profiles.get(userId);
      return {
        userId: u.id,
        email: u.email,
        status: u.status,
        fullName: p?.fullName ?? null,
        dateOfBirth: p?.dateOfBirth ?? null,
        preferredLanguage: p?.preferredLanguage ?? 'en',
        examPreferences: p?.examPreferences ? [...p.examPreferences] : [],
        createdAt: u.createdAt,
        updatedAt: p?.updatedAt ?? u.updatedAt
      };
    },

    async upsertProfile(userId, patch) {
      if (!users.has(userId)) {
        return null;
      }
      const existing = profiles.get(userId) || {
        fullName: null,
        dateOfBirth: null,
        preferredLanguage: 'en',
        examPreferences: [],
        updatedAt: nowFn()
      };
      if (patch.fullName !== undefined) {
        existing.fullName = patch.fullName;
      }
      if (patch.dateOfBirth !== undefined) {
        existing.dateOfBirth = patch.dateOfBirth;
      }
      if (patch.preferredLanguage !== undefined) {
        existing.preferredLanguage = patch.preferredLanguage;
      }
      if (patch.examPreferences !== undefined) {
        existing.examPreferences = [...patch.examPreferences];
      }
      existing.updatedAt = nowFn();
      profiles.set(userId, existing);
      return this.findUserWithProfileById(userId);
    },

    async clearProfile(userId) {
      if (!users.has(userId)) {
        return null;
      }
      profiles.set(userId, {
        fullName: null,
        dateOfBirth: null,
        preferredLanguage: 'en',
        examPreferences: [],
        updatedAt: nowFn()
      });
      return this.findUserWithProfileById(userId);
    },

    async deleteUserAccount(userId) {
      const user = users.get(userId);
      if (!user) {
        return false;
      }
      users.delete(userId);
      usersByEmail.delete(user.email);
      profiles.delete(userId);

      for (const [sid, session] of userSessions.entries()) {
        if (session.userId === userId) {
          sessionByTokenHash.delete(session.tokenHash);
          sessionByRefreshHash.delete(session.refreshTokenHash);
          userSessions.delete(sid);
        }
      }
      for (const [jid, job] of tempJobs.entries()) {
        if (job.userId === userId) {
          tempJobs.delete(jid);
        }
      }
      for (const guest of guestSessions.values()) {
        if (guest.convertedUserId === userId) {
          guest.convertedUserId = null;
        }
      }
      return true;
    },

    async createUserSession({ id = crypto.randomUUID(), userId, tokenHash, refreshTokenHash, userAgent, expiresAt }) {
      const now = nowFn();
      const record = {
        id,
        userId,
        tokenHash,
        refreshTokenHash,
        userAgent: userAgent ?? null,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(expiresAt),
        revokedAt: null
      };
      userSessions.set(id, record);
      sessionByTokenHash.set(tokenHash, id);
      sessionByRefreshHash.set(refreshTokenHash, id);
      return { id: record.id, userId: record.userId, createdAt: record.createdAt, expiresAt: record.expiresAt };
    },

    async findActiveUserSessionByTokenHash(tokenHash) {
      const sid = sessionByTokenHash.get(tokenHash);
      if (!sid) {
        return null;
      }
      const s = userSessions.get(sid);
      const u = s ? users.get(s.userId) : null;
      if (!s || !u || u.status !== 'active' || s.revokedAt || s.expiresAt <= nowFn()) {
        return null;
      }
      return { id: s.id, userId: s.userId, expiresAt: s.expiresAt };
    },

    async touchUserSession(id) {
      const s = userSessions.get(id);
      if (s) {
        s.lastSeenAt = nowFn();
      }
    },

    async rotateUserSession({ refreshTokenHash, newSessionId = crypto.randomUUID(), newTokenHash, newRefreshTokenHash, newExpiresAt, userAgent }) {
      const sid = sessionByRefreshHash.get(refreshTokenHash);
      if (!sid) {
        return { status: 'not_found' };
      }
      const existing = userSessions.get(sid);
      if (!existing) {
        return { status: 'not_found' };
      }
      const now = nowFn();
      if (existing.revokedAt) {
        for (const s of userSessions.values()) {
          if (s.userId === existing.userId && !s.revokedAt) {
            s.revokedAt = now;
          }
        }
        return { status: 'reused' };
      }
      if (existing.expiresAt <= now) {
        return { status: 'expired' };
      }
      existing.revokedAt = now;
      const session = await this.createUserSession({
        id: newSessionId,
        userId: existing.userId,
        tokenHash: newTokenHash,
        refreshTokenHash: newRefreshTokenHash,
        userAgent,
        expiresAt: newExpiresAt
      });
      return { status: 'ok', session };
    },

    async revokeUserSession(sessionId) {
      const s = userSessions.get(sessionId);
      if (s && !s.revokedAt) {
        s.revokedAt = nowFn();
      }
    },

    async createTemporaryJob({ id = crypto.randomUUID(), actor, operation, metadata = {}, expiresAt }) {
      const now = nowFn();
      const record = {
        id,
        ownerType: actor.type,
        guestSessionId: actor.type === 'guest' ? actor.sessionId : null,
        userId: actor.type === 'user' ? actor.userId : null,
        operation,
        status: 'CREATED',
        metadata: { ...metadata },
        createdAt: now,
        expiresAt: new Date(expiresAt)
      };
      tempJobs.set(id, record);
      return { ...record };
    },

    async listActiveJobsForActor(actor) {
      const now = nowFn();
      const out = [];
      for (const job of tempJobs.values()) {
        if (job.expiresAt <= now) {
          continue;
        }
        if (actor.type === 'guest' && job.ownerType === 'guest' && job.guestSessionId === actor.sessionId) {
          out.push({ ...job });
        } else if (actor.type === 'user' && job.ownerType === 'user' && job.userId === actor.userId) {
          out.push({ ...job });
        }
      }
      return out.sort((a, b) => b.createdAt - a.createdAt);
    }
  };
}
