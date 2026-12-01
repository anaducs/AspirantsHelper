import crypto from 'node:crypto';

function mapProfileRow(row) {
  if (!row) {
    return null;
  }
  return {
    userId: row.id,
    email: row.email,
    status: row.status,
    fullName: row.full_name ?? null,
    dateOfBirth: row.date_of_birth ? new Date(row.date_of_birth).toISOString().slice(0, 10) : null,
    preferredLanguage: row.preferred_language ?? 'en',
    examPreferences: Array.isArray(row.exam_preferences) ? row.exam_preferences : [],
    createdAt: row.created_at,
    updatedAt: row.profile_updated_at ?? row.updated_at
  };
}

export function createPostgresIdentityRepo(pool) {
  async function claimGuestWorkInTx(client, guestSessionId, userId) {
    if (!guestSessionId) {
      return 0;
    }
    const { rowCount: claimedSession } = await client.query(
      `UPDATE guest_sessions
       SET converted_user_id = $1, last_seen_at = NOW()
       WHERE id = $2 AND converted_user_id IS NULL AND expires_at > NOW()`,
      [userId, guestSessionId]
    );
    if (claimedSession === 0) {
      return 0;
    }
    const { rowCount: transferredJobs } = await client.query(
      `UPDATE temporary_jobs
       SET owner_type = 'user', user_id = $1, guest_session_id = NULL
       WHERE guest_session_id = $2 AND owner_type = 'guest' AND expires_at > NOW()`,
      [userId, guestSessionId]
    );
    return transferredJobs;
  }

  return {
    async createGuestSession({ id = crypto.randomUUID(), tokenHash, expiresAt }) {
      const { rows } = await pool.query(
        `INSERT INTO guest_sessions (id, token_hash, expires_at)
         VALUES ($1, $2, $3)
         RETURNING id, created_at AS "createdAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt"`,
        [id, tokenHash, expiresAt]
      );
      return rows[0];
    },

    async findActiveGuestSessionByTokenHash(tokenHash) {
      const { rows } = await pool.query(
        `SELECT id, created_at AS "createdAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt"
         FROM guest_sessions
         WHERE token_hash = $1 AND converted_user_id IS NULL AND expires_at > NOW()`,
        [tokenHash]
      );
      return rows[0] ?? null;
    },

    async touchGuestSession(id) {
      await pool.query('UPDATE guest_sessions SET last_seen_at = NOW() WHERE id = $1', [id]);
    },

    async registerUser({ userId = crypto.randomUUID(), email, passwordHash, profile = {}, guestSessionId = null }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO users (id, email, password_hash)
           VALUES ($1, $2, $3)`,
          [userId, email, passwordHash]
        );
        await client.query(
          `INSERT INTO user_profiles (user_id, full_name, date_of_birth, preferred_language, exam_preferences)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [
            userId,
            profile.fullName ?? null,
            profile.dateOfBirth ?? null,
            profile.preferredLanguage ?? 'en',
            JSON.stringify(profile.examPreferences ?? [])
          ]
        );
        const transferredJobs = await claimGuestWorkInTx(client, guestSessionId, userId);
        await client.query('COMMIT');
        return { userId, transferredJobs };
      } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505') {
          const conflict = new Error('An account with this email already exists.');
          conflict.code = 'EMAIL_EXISTS';
          throw conflict;
        }
        throw err;
      } finally {
        client.release();
      }
    },

    async transitionGuestToUser({ guestSessionId, userId }) {
      if (!guestSessionId) {
        return 0;
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const transferred = await claimGuestWorkInTx(client, guestSessionId, userId);
        await client.query('COMMIT');
        return transferred;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async findUserByEmail(email) {
      const { rows } = await pool.query(
        `SELECT id, email, password_hash AS "passwordHash", status, created_at AS "createdAt"
         FROM users
         WHERE email = $1`,
        [email]
      );
      return rows[0] ?? null;
    },

    async findUserWithProfileById(userId) {
      const { rows } = await pool.query(
        `SELECT u.id, u.email, u.status, u.created_at, u.updated_at,
                p.full_name, p.date_of_birth, p.preferred_language, p.exam_preferences,
                p.updated_at AS profile_updated_at
         FROM users u
         LEFT JOIN user_profiles p ON p.user_id = u.id
         WHERE u.id = $1`,
        [userId]
      );
      return mapProfileRow(rows[0]);
    },

    async upsertProfile(userId, profile) {
      const { rows } = await pool.query(
        `INSERT INTO user_profiles (user_id, full_name, date_of_birth, preferred_language, exam_preferences, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           full_name = COALESCE($6, user_profiles.full_name),
           date_of_birth = CASE WHEN $7::boolean THEN $3 ELSE user_profiles.date_of_birth END,
           preferred_language = COALESCE($8, user_profiles.preferred_language),
           exam_preferences = CASE WHEN $9::boolean THEN $5::jsonb ELSE user_profiles.exam_preferences END,
           updated_at = NOW()
         RETURNING user_id`,
        [
          userId,
          profile.fullName ?? null,
          profile.dateOfBirth ?? null,
          profile.preferredLanguage ?? 'en',
          JSON.stringify(profile.examPreferences ?? []),
          profile.fullName === undefined ? null : profile.fullName,
          profile.dateOfBirth !== undefined,
          profile.preferredLanguage ?? null,
          profile.examPreferences !== undefined
        ]
      );
      if (rows.length === 0) {
        return null;
      }
      return this.findUserWithProfileById(userId);
    },

    async clearProfile(userId) {
      await pool.query(
        `UPDATE user_profiles
         SET full_name = NULL, date_of_birth = NULL, preferred_language = 'en', exam_preferences = '[]'::jsonb, updated_at = NOW()
         WHERE user_id = $1`,
        [userId]
      );
      return this.findUserWithProfileById(userId);
    },

    async deleteUserAccount(userId) {
      const { rowCount } = await pool.query('DELETE FROM users WHERE id = $1', [userId]);
      return rowCount > 0;
    },

    async createUserSession({ id = crypto.randomUUID(), userId, tokenHash, refreshTokenHash, userAgent, expiresAt }) {
      const { rows } = await pool.query(
        `INSERT INTO user_sessions (id, user_id, token_hash, refresh_token_hash, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id AS "userId", created_at AS "createdAt", expires_at AS "expiresAt"`,
        [id, userId, tokenHash, refreshTokenHash, userAgent ?? null, expiresAt]
      );
      return rows[0];
    },

    async findActiveUserSessionByTokenHash(tokenHash) {
      const { rows } = await pool.query(
        `SELECT s.id, s.user_id AS "userId", s.expires_at AS "expiresAt"
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND u.status = 'active'`,
        [tokenHash]
      );
      return rows[0] ?? null;
    },

    async touchUserSession(id) {
      await pool.query('UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1', [id]);
    },

    async rotateUserSession({ refreshTokenHash, newSessionId = crypto.randomUUID(), newTokenHash, newRefreshTokenHash, newExpiresAt, userAgent }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `SELECT id, user_id AS "userId", expires_at AS "expiresAt", revoked_at AS "revokedAt"
           FROM user_sessions
           WHERE refresh_token_hash = $1
           FOR UPDATE`,
          [refreshTokenHash]
        );
        const existing = rows[0];
        if (!existing) {
          await client.query('ROLLBACK');
          return { status: 'not_found' };
        }
        if (existing.revokedAt) {
          await client.query('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [existing.userId]);
          await client.query('COMMIT');
          return { status: 'reused' };
        }
        if (new Date(existing.expiresAt) <= new Date()) {
          await client.query('COMMIT');
          return { status: 'expired' };
        }

        await client.query('UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1', [existing.id]);
        const inserted = await client.query(
          `INSERT INTO user_sessions (id, user_id, token_hash, refresh_token_hash, user_agent, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, user_id AS "userId", expires_at AS "expiresAt"`,
          [newSessionId, existing.userId, newTokenHash, newRefreshTokenHash, userAgent ?? null, newExpiresAt]
        );
        await client.query('COMMIT');
        return { status: 'ok', session: inserted.rows[0] };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async revokeUserSession(sessionId) {
      await pool.query('UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
    },

    async createTemporaryJob({ id = crypto.randomUUID(), actor, operation, metadata = {}, expiresAt }) {
      const isGuest = actor.type === 'guest';
      const { rows } = await pool.query(
        `INSERT INTO temporary_jobs (id, owner_type, guest_session_id, user_id, operation, metadata, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING id, owner_type AS "ownerType", operation, status, metadata, created_at AS "createdAt", expires_at AS "expiresAt"`,
        [
          id,
          actor.type,
          isGuest ? actor.sessionId : null,
          isGuest ? null : actor.userId,
          operation,
          JSON.stringify(metadata),
          expiresAt
        ]
      );
      return rows[0];
    },

    async listActiveJobsForActor(actor) {
      if (actor.type === 'guest') {
        const { rows } = await pool.query(
          `SELECT id, owner_type AS "ownerType", operation, status, metadata, created_at AS "createdAt", expires_at AS "expiresAt"
           FROM temporary_jobs
           WHERE owner_type = 'guest' AND guest_session_id = $1 AND expires_at > NOW()
           ORDER BY created_at DESC`,
          [actor.sessionId]
        );
        return rows;
      }
      const { rows } = await pool.query(
        `SELECT id, owner_type AS "ownerType", operation, status, metadata, created_at AS "createdAt", expires_at AS "expiresAt"
         FROM temporary_jobs
         WHERE owner_type = 'user' AND user_id = $1 AND expires_at > NOW()
         ORDER BY created_at DESC`,
        [actor.userId]
      );
      return rows;
    }
  };
}
