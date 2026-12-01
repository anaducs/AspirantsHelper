import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';
import { createMemoryIdentityRepo } from '../../backend/src/storage/repositories/memory-identity-repo.js';

function stubDatastore() {
  return {
    configured: true,
    async healthCheck() {
      return { ok: true, status: 'up' };
    },
    async close() {}
  };
}

function extractCookies(res) {
  const jar = {};
  for (const c of res.cookies || []) {
    jar[c.name] = c;
  }
  return jar;
}

describe('M2 Security: CSRF, Cookie Flags, Validation & Rate Limiting', () => {
  let app;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('sets HttpOnly, SameSite=Lax, and Secure cookies under production/HTTPS', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({
      NODE_ENV: 'production',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://u:p@postgres:5432/db',
      REDIS_URL: 'redis://:p@redis:6379',
      SESSION_SECRET: 's'.repeat(32),
      TOKEN_ENCRYPTION_KEY: 't'.repeat(32),
      CSRF_SECRET: 'c'.repeat(32)
    });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const guestRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/guest-session',
      headers: { 'x-forwarded-proto': 'https' }
    });
    assert.equal(guestRes.statusCode, 201);
    const cookies = extractCookies(guestRes);

    assert.equal(cookies.ah_guest_sid.httpOnly, true);
    assert.equal(cookies.ah_guest_sid.sameSite, 'Lax');
    assert.equal(cookies.ah_guest_sid.secure, true);
    assert.equal(Boolean(cookies.ah_csrf.httpOnly), false);
    assert.equal(cookies.ah_csrf.secure, true);
  });

  it('blocks state-changing authenticated requests with missing or invalid CSRF token', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'csrf@example.in', password: 'ValidPassword#123' }
    });
    const sid = extractCookies(regRes).ah_sid.value;

    const missingCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      cookies: { ah_sid: sid },
      payload: { fullName: 'Blocked' }
    });
    assert.equal(missingCsrf.statusCode, 403);
    assert.equal(missingCsrf.json().error, 'CSRF_INVALID');

    const forgedCsrf = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/account',
      cookies: { ah_sid: sid },
      headers: { 'x-csrf-token': 'forged.token' }
    });
    assert.equal(forgedCsrf.statusCode, 403);
    assert.equal(forgedCsrf.json().error, 'CSRF_INVALID');
  });

  it('denies guest access to registered-user profile routes', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const guestRes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
    const guestCookie = extractCookies(guestRes).ah_guest_sid.value;

    const profileRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      cookies: { ah_guest_sid: guestCookie }
    });
    assert.equal(profileRes.statusCode, 401);
    assert.equal(profileRes.json().error, 'AUTH_REQUIRED');
  });

  it('enforces per-route rate limiting on login attempts', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing', AUTH_RATE_LIMIT_MAX: '3' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'nobody@example.in', password: 'wrong-password' }
      });
      assert.equal(res.statusCode, 401);
      assert.equal(res.json().error, 'INVALID_CREDENTIALS');
    }

    const limited = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@example.in', password: 'wrong-password' }
    });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error, 'RATE_LIMITED');
  });
});
