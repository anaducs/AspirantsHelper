import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCsrfToken,
  hashPassword,
  verifyCsrfToken,
  verifyPassword
} from '../../backend/src/auth/crypto.js';
import { loadMigrationPairs } from '../../backend/src/storage/migrator.js';

describe('M2 Crypto & Migration Discovery', () => {
  it('hashes passwords with Argon2id and verifies accurately', async () => {
    const hash = await hashPassword('StrongExamPass#2026');
    assert.ok(hash.startsWith('$argon2id$'));
    assert.equal(await verifyPassword(hash, 'StrongExamPass#2026'), true);
    assert.equal(await verifyPassword(hash, 'wrong-password'), false);
    assert.equal(await verifyPassword(null, 'anything'), false);
  });

  it('creates and verifies session-bound CSRF tokens', () => {
    const secret = 'test-csrf-secret-value-at-least-32-chars';
    const token = createCsrfToken('session-123', secret);

    assert.equal(verifyCsrfToken(token, 'session-123', secret), true);
    assert.equal(verifyCsrfToken(token, 'session-999', secret), false);
    assert.equal(verifyCsrfToken(`${token}x`, 'session-123', secret), false);
    assert.equal(verifyCsrfToken('malformed', 'session-123', secret), false);
  });

  it('discovers matching up and down SQL migrations', () => {
    const pairs = loadMigrationPairs();
    assert.ok(pairs.length >= 1);
    const m2 = pairs.find((p) => p.version === '001_m2_identity_and_profiles');
    assert.ok(m2);
    assert.ok(m2.upFile.endsWith('001_m2_identity_and_profiles.up.sql'));
    assert.ok(m2.downFile.endsWith('001_m2_identity_and_profiles.down.sql'));
  });
});
