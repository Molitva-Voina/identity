const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';
const {
  normalizeEmail,
  hashToken,
  randomToken,
  safeEqual,
  normalizeProfileInput,
} = require('../../src/utils/security');
const { toJsonSafe } = require('../../src/utils/json');
const { sanitizeAuditMetadata } = require('../../src/services/audit-service');
test('normalizes email, serializes IDs and hides stored hashes', () => {
  assert.equal(normalizeEmail(' User@Example.ORG '), 'user@example.org');
  assert.deepEqual(toJsonSafe({ id: 42n, passwordHash: 'secret', tokenHash: 'secret' }), { id: '42' });
  assert.equal(normalizeProfileInput({ dioceseId: '12' }).dioceseId, 12n);
});
test('token helpers produce stable hashes and safe comparisons', () => {
  const token = randomToken();
  assert.notEqual(token, randomToken());
  assert.equal(hashToken(token), hashToken(token));
  assert.equal(safeEqual(hashToken(token), hashToken(token)), true);
  assert.equal(safeEqual('a', 'bb'), false);
});
test('audit metadata recursively removes secrets', () => {
  assert.deepEqual(
    sanitizeAuditMetadata({
      reason: 'ok',
      password: 'x',
      nested: { refreshToken: 'x', value: 1 },
      list: [{ cookie: 'x', id: 2 }],
    }),
    { reason: 'ok', nested: { value: 1 }, list: [{ id: 2 }] },
  );
});
