import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';

function stubDatastore(ok, status = ok ? 'up' : 'down') {
  return {
    configured: true,
    async healthCheck() {
      return { ok, status };
    },
    async close() {}
  };
}

describe('M1 Health, Readiness & Metadata API', () => {
  let app;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('returns 200 ok for /health and /api/v1/health', async () => {
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({
      config,
      db: stubDatastore(true),
      redis: stubDatastore(true)
    });

    for (const url of ['/health', '/api/v1/health']) {
      const res = await app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.status, 'ok');
      assert.equal(body.environment, 'testing');
      assert.ok(body.timestamp);
    }
  });

  it('returns 200 ready when postgres and redis are healthy', async () => {
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({
      config,
      db: stubDatastore(true),
      redis: stubDatastore(true)
    });

    const res = await app.inject({ method: 'GET', url: '/api/v1/ready' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().checks, { postgres: 'up', redis: 'up' });
  });

  it('returns 503 degraded gracefully when redis or postgres is down', async () => {
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({
      config,
      db: stubDatastore(true),
      redis: stubDatastore(false, 'down')
    });

    const res = await app.inject({ method: 'GET', url: '/ready' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().status, 'degraded');
    assert.deepEqual(res.json().checks, { postgres: 'up', redis: 'down' });
  });

  it('exposes non-sensitive storage policy and upload caps at /api/v1/meta', async () => {
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({
      config,
      db: stubDatastore(true),
      redis: stubDatastore(true)
    });

    const res = await app.inject({ method: 'GET', url: '/api/v1/meta' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.storagePolicy.permanentServerVault, false);
    assert.equal(body.uploadLimitsMb.platformMax, 100);
    assert.equal(body.uploadLimitsMb.image, 20);
    assert.equal(body.uploadLimitsMb.pdf, 50);
  });

  it('returns structured 501 responses for upcoming milestone modules', async () => {
    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({
      config,
      db: stubDatastore(true),
      redis: stubDatastore(true)
    });

    const res = await app.inject({ method: 'GET', url: '/api/v1/examinations/states' });
    assert.equal(res.statusCode, 501);
    assert.equal(res.json().error, 'NOT_IMPLEMENTED');
    assert.equal(res.json().milestone, 'M5');
  });
});
