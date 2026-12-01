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
    jar[c.name] = c.value;
  }
  return jar;
}

describe('M2 Guest Sessions, Accounts, Profiles & Transitions', () => {
  let app;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('supports guest sessions and isolates guest work across separate guests', async () => {
    let clock = new Date();
    const repo = createMemoryIdentityRepo({ nowFn: () => clock });
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const guestARes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
    assert.equal(guestARes.statusCode, 201);
    const guestACookies = extractCookies(guestARes);
    const guestAId = guestARes.json().sessionId;
    assert.ok(guestACookies.ah_guest_sid);

    const guestBRes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
    assert.equal(guestBRes.statusCode, 201);
    const guestBId = guestBRes.json().sessionId;
    assert.notEqual(guestAId, guestBId);

    await repo.createTemporaryJob({
      actor: { type: 'guest', sessionId: guestAId },
      operation: 'image-resize',
      expiresAt: new Date(clock.getTime() + 90 * 60 * 1000)
    });

    const jobsA = await repo.listActiveJobsForActor({ type: 'guest', sessionId: guestAId });
    const jobsB = await repo.listActiveJobsForActor({ type: 'guest', sessionId: guestBId });
    assert.equal(jobsA.length, 1);
    assert.equal(jobsB.length, 0);

    // Advance time past 24h TTL -> guest session expires cleanly
    clock = new Date(clock.getTime() + 25 * 3600 * 1000);
    const expiredSessionRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { ah_guest_sid: guestACookies.ah_guest_sid }
    });
    assert.equal(expiredSessionRes.statusCode, 200);
    assert.equal(expiredSessionRes.json().actorType, 'anonymous');
  });

  it('transitions valid guest work to registered account on sign-up without losing work', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const guestRes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
    const guestCookie = extractCookies(guestRes).ah_guest_sid;
    const guestSessionId = guestRes.json().sessionId;

    await repo.createTemporaryJob({
      actor: { type: 'guest', sessionId: guestSessionId },
      operation: 'pdf-merge',
      metadata: { pageCount: 4 },
      expiresAt: new Date(Date.now() + 3600_000)
    });

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      cookies: { ah_guest_sid: guestCookie },
      payload: {
        email: 'Candidate@Example.COM',
        password: 'ValidPassword#123'
      }
    });

    assert.equal(regRes.statusCode, 201);
    const body = regRes.json();
    assert.equal(body.authenticated, true);
    assert.equal(body.user.email, 'candidate@example.com');
    assert.equal(body.transferredJobsCount, 1);

    const userJobs = await repo.listActiveJobsForActor({ type: 'user', userId: body.user.userId });
    assert.equal(userJobs.length, 1);
    assert.equal(userJobs[0].operation, 'pdf-merge');

    // Converted guest token cannot be reused as an unauthenticated guest session
    const oldGuestCheck = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { ah_guest_sid: guestCookie }
    });
    assert.equal(oldGuestCheck.json().actorType, 'anonymous');
  });

  it('supports optional profile CRUD, session refresh rotation, logout, and account deletion', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'aspirant@example.in',
        password: 'StrongPassword!99'
      }
    });
    assert.equal(regRes.statusCode, 201);
    const cookies = extractCookies(regRes);
    let csrf = regRes.json().csrfToken;

    // Duplicate registration rejected
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'aspirant@example.in',
        password: 'StrongPassword!99'
      }
    });
    assert.equal(dupRes.statusCode, 409);

    // Update optional profile
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      cookies: { ah_sid: cookies.ah_sid },
      headers: { 'x-csrf-token': csrf },
      payload: {
        fullName: 'Aarav Kumar',
        dateOfBirth: '1999-05-14',
        preferredLanguage: 'hi',
        examPreferences: ['UPSC CSE', 'SSC CGL']
      }
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().profile.fullName, 'Aarav Kumar');
    assert.equal(patchRes.json().profile.dateOfBirth, '1999-05-14');
    assert.deepEqual(patchRes.json().profile.examPreferences, ['UPSC CSE', 'SSC CGL']);

    // Clear optional profile fields
    const clearProfRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/profile',
      cookies: { ah_sid: cookies.ah_sid },
      headers: { 'x-csrf-token': csrf }
    });
    assert.equal(clearProfRes.statusCode, 200);
    assert.equal(clearProfRes.json().profile.fullName, null);

    // Refresh token rotation
    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { ah_sid: cookies.ah_sid, ah_refresh: cookies.ah_refresh },
      headers: { 'x-csrf-token': csrf }
    });
    assert.equal(refreshRes.statusCode, 200);
    const rotatedCookies = extractCookies(refreshRes);
    csrf = refreshRes.json().csrfToken;
    assert.notEqual(rotatedCookies.ah_sid, cookies.ah_sid);
    assert.notEqual(rotatedCookies.ah_refresh, cookies.ah_refresh);

    // Reusing old refresh token triggers revocation
    const reuseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { ah_refresh: cookies.ah_refresh }
    });
    assert.equal(reuseRes.statusCode, 401);
    assert.equal(reuseRes.json().error, 'REFRESH_REUSED');

    // Rotated session was also revoked by reuse protection
    const revokedProfileRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      cookies: { ah_sid: rotatedCookies.ah_sid }
    });
    assert.equal(revokedProfileRes.statusCode, 401);

    // Sign back in and delete account permanently
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'aspirant@example.in',
        password: 'StrongPassword!99'
      }
    });
    assert.equal(loginRes.statusCode, 200);
    const loginCookies = extractCookies(loginRes);
    const loginCsrf = loginRes.json().csrfToken;

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/account',
      cookies: { ah_sid: loginCookies.ah_sid },
      headers: { 'x-csrf-token': loginCsrf }
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(delRes.json().deleted, true);

    const postDeleteLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'aspirant@example.in',
        password: 'StrongPassword!99'
      }
    });
    assert.equal(postDeleteLogin.statusCode, 401);
  });

  it('revokes session on logout', async () => {
    const repo = createMemoryIdentityRepo();
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'logout@example.in', password: 'ValidPassword#123' }
    });
    const cookies = extractCookies(regRes);
    const csrf = regRes.json().csrfToken;

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: { ah_sid: cookies.ah_sid },
      headers: { 'x-csrf-token': csrf }
    });
    assert.equal(logoutRes.statusCode, 200);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      cookies: { ah_sid: cookies.ah_sid }
    });
    assert.equal(afterLogout.statusCode, 401);
  });

  it('transitions valid guest work on login to an existing account and rejects expired user sessions', async () => {
    let clock = new Date();
    const repo = createMemoryIdentityRepo({ nowFn: () => clock });
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo: repo });

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'existing@example.in', password: 'ExistingPassword#1' }
    });

    const guestRes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
    const guestCookie = extractCookies(guestRes).ah_guest_sid;
    const guestId = guestRes.json().sessionId;

    await repo.createTemporaryJob({
      actor: { type: 'guest', sessionId: guestId },
      operation: 'image-crop',
      expiresAt: new Date(clock.getTime() + 90 * 60 * 1000)
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      cookies: { ah_guest_sid: guestCookie },
      payload: { email: 'existing@example.in', password: 'ExistingPassword#1' }
    });
    assert.equal(loginRes.statusCode, 200);
    assert.equal(loginRes.json().transferredJobsCount, 1);

    const userSid = extractCookies(loginRes).ah_sid;
    clock = new Date(clock.getTime() + 25 * 3600 * 1000);
    const expiredProfile = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      cookies: { ah_sid: userSid }
    });
    assert.equal(expiredProfile.statusCode, 401);
  });
});
