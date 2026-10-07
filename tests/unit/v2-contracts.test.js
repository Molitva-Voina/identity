const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';
const pair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
process.env.SERVICE_JWT_PUBLIC_KEY = pair.publicKey;
process.env.SERVICE_JWT_KEY_ID = 'test-service-key';
process.env.SERVICE_JWT_MAX_TTL_SECONDS = '300';
process.env.IDENTITY_SERVICE_PRIVATE_KEY = pair.privateKey;
process.env.IDENTITY_SERVICE_PUBLIC_KEY = pair.publicKey;
process.env.IDENTITY_SERVICE_KEY_ID = 'identity-service-test-key';
process.env.COMMUNITY_SERVICE_AUDIENCE = 'community-internal';

const {
  optionalAccessToken,
  requireActiveUser,
  requireServiceScope,
  verifyServiceToken,
} = require('../../src/middleware/auth');
const { callbackSignature } = require('../../src/services/outbox-service');
const { signServiceToken, serviceJwks } = require('../../src/services/service-token-service');
const { mapCommunityEvent, mapPrayerEvent } = require('../../src/jobs/outbox');
const metrics = require('../../src/services/metrics-service');
const { normalizeRoute } = metrics;

test('optional auth explicitly produces a null guest principal only when header is absent', async () => {
  const req = { get: () => undefined, auth: { stale: true } };
  let called = false;
  await optionalAccessToken(req, {}, () => {
    called = true;
  });
  assert.equal(called, true);
  assert.equal(req.auth, null);
});

test('PENDING is rejected by ACTIVE-only middleware', () => {
  const req = { auth: { user: { status: 'PENDING' } } };
  let received;
  requireActiveUser(req, {}, (err) => {
    received = err;
  });
  assert.equal(received.statusCode, 403);
  assert.equal(received.code, 'USER_NOT_ACTIVE');
});

test('service JWT requires known kid, correct audience and at most five minute TTL', () => {
  const base = {
    algorithm: 'RS256',
    keyid: 'test-service-key',
    issuer: 'molitva-services',
    audience: 'identity-internal',
  };
  const valid = jwt.sign(
    { sub: 'prayer', scope: 'identity.auth.introspect identity.users.context.read' },
    pair.privateKey,
    { ...base, expiresIn: 300 },
  );
  assert.deepEqual(verifyServiceToken(valid).scopes, ['identity.auth.introspect', 'identity.users.context.read']);
  const long = jwt.sign({ sub: 'prayer', scope: 'identity.auth.introspect' }, pair.privateKey, {
    ...base,
    expiresIn: 301,
  });
  assert.throws(() => verifyServiceToken(long));
  const unknownKid = jwt.sign({ sub: 'prayer' }, pair.privateKey, { ...base, keyid: 'unknown', expiresIn: 60 });
  assert.throws(() => verifyServiceToken(unknownKid));
});

test('service scope failure is a dedicated 403', () => {
  const before = metricValue('identity_service_auth_failures_total');
  let received;
  requireServiceScope('identity.metrics.read')({ service: { scopes: ['identity.users.context.read'] } }, {}, (err) => {
    received = err;
  });
  assert.equal(received.statusCode, 403);
  assert.equal(received.code, 'SERVICE_PERMISSION_REQUIRED');
  assert.equal(metricValue('identity_service_auth_failures_total'), before + 1);
});

test('callback HMAC signs timestamp dot rawBody deterministically', () => {
  assert.equal(
    callbackSignature('secret', '123', '{"eventId":"x"}'),
    'sha256=1be52b2b9ffa0d93bfd6df2a18d66087c6f81172ab8d3fd0dcac160e3fc3d821',
  );
});

test('Community callback service JWT and dedicated JWKS match the production contract', () => {
  const token = signServiceToken({ audience: 'community-internal', scopes: ['community.identity.events.write'] });
  const claims = jwt.verify(token, pair.publicKey, {
    algorithms: ['RS256'],
    issuer: 'molitva-services',
    audience: 'community-internal',
  });
  assert.equal(claims.sub, 'identity');
  assert.equal(claims.scope, 'community.identity.events.write');
  assert.ok(claims.jti);
  assert.ok(claims.exp - claims.iat <= 300);
  assert.equal(jwt.decode(token, { complete: true }).header.kid, 'identity-service-test-key');
  assert.equal(serviceJwks().keys[0].kid, 'identity-service-test-key');
});

test('Community receives only its supported state event names', () => {
  const base = {
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    userId: '42',
    version: '8',
    occurredAt: new Date().toISOString(),
  };
  assert.equal(
    mapCommunityEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'ACTIVE', status: 'BLOCKED' } })
      .type,
    'user.blocked',
  );
  assert.equal(
    mapCommunityEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'BLOCKED', status: 'ACTIVE' } })
      .type,
    'user.restored',
  );
  assert.equal(
    mapCommunityEvent({
      ...base,
      type: 'account.state_changed',
      data: { previousStatus: 'PENDING', status: 'ACTIVE' },
    }),
    null,
  );
  assert.equal(mapCommunityEvent({ ...base, type: 'account.permissions_changed', data: {} }), null);
  assert.deepEqual(
    mapCommunityEvent({
      ...base,
      type: 'account.state_changed',
      data: {
        previousStatus: 'PENDING',
        status: 'ACTIVE',
        accountKind: 'CHURCH',
        reviewStatus: 'APPROVED',
      },
    }),
    { ...base, type: 'church.ready' },
  );
  assert.equal(
    mapCommunityEvent({
      ...base,
      type: 'account.state_changed',
      data: {
        previousStatus: 'PENDING',
        status: 'ACTIVE',
        accountKind: 'CLERGY',
        reviewStatus: 'APPROVED',
      },
    }),
    null,
  );
});

test('Prayer receives its supported event names without canonical payload extras', () => {
  const base = {
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    userId: '42',
    version: '8',
    occurredAt: new Date().toISOString(),
  };
  const blocked = mapPrayerEvent({
    ...base,
    type: 'account.state_changed',
    data: { previousStatus: 'ACTIVE', status: 'BLOCKED' },
  });
  assert.deepEqual(blocked, { ...base, type: 'account.blocked' });
  assert.equal(
    mapPrayerEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'BLOCKED', status: 'ACTIVE' } })
      .type,
    'account.unblocked',
  );
  assert.equal(
    mapPrayerEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'DELETED', status: 'ACTIVE' } })
      .type,
    'account.restored',
  );
  assert.equal(
    mapPrayerEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'ACTIVE', status: 'DELETED' } })
      .type,
    'account.deleted',
  );
  assert.deepEqual(mapPrayerEvent({ ...base, type: 'account.permissions_changed', data: { reason: 'role_changed' } }), {
    ...base,
    type: 'account.permissions_changed',
  });
  assert.equal(
    mapPrayerEvent({ ...base, type: 'account.state_changed', data: { previousStatus: 'PENDING', status: 'ACTIVE' } }),
    null,
  );
});

test('metrics route normalization removes raw numeric and UUID identifiers', () => {
  assert.equal(
    normalizeRoute({ path: '/users/42/sessions/1d582e5a-0cb8-46b8-925f-bc809dea409b' }),
    '/users/:id/sessions/:uuid',
  );
});

function metricValue(name) {
  const line = metrics.renderRuntimeMetrics().find((item) => item.startsWith(`${name} `));
  return Number(line.split(' ')[1]);
}

test('monitoring contract exposes failure counters and HTTP duration buckets', () => {
  metrics.observe('identity_http_request_duration_seconds', { method: 'GET', route: '/health' }, 0.02);
  const text = metrics.renderRuntimeMetrics().join('\n');
  assert.match(text, /# TYPE identity_http_request_duration_seconds histogram/);
  assert.match(text, /identity_http_request_duration_seconds_bucket\{method="GET",route="\/health",le="0.025"\} 1/);
  assert.match(text, /identity_http_request_duration_seconds_bucket\{method="GET",route="\/health",le="\+Inf"\} 1/);
  assert.match(text, /identity_introspection_failures_total 0/);
  assert.match(text, /identity_service_auth_failures_total \d+/);
});
