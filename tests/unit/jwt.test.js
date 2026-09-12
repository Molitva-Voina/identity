const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';
const { signAccessToken, verifyAccessToken, jwks } = require('../../src/services/jwt-service');
test('access JWT has required claims and matching JWKS key', () => {
  const token = signAccessToken({
    user: { id: 7n, status: 'ACTIVE', sessionVersion: 3, authorizationVersion: 9n },
    session: { id: '1d582e5a-0cb8-46b8-925f-bc809dea409b' },
    roles: ['user'],
    permissions: ['identity.profile.read_self'],
  });
  const claims = verifyAccessToken(token);
  assert.equal(claims.sub, '7');
  assert.equal(claims.sid, '1d582e5a-0cb8-46b8-925f-bc809dea409b');
  assert.equal(claims.sv, 3);
  assert.equal(claims.av, '9');
  assert.equal(jwks().keys[0].kty, 'RSA');
});
