const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHmac, generateKeyPairSync } = require('node:crypto');
const jwt = require('jsonwebtoken');

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  throw new Error('TEST_DATABASE_URL is required for integration v2 contracts');
}
let app;
let prisma;
let admin;
let processOutbox;
let server;
let prayerServer;
let communityServer;
let base;
let serviceToken;
let reviewer;
let reviewerName;
let target;
let communityCalls = 0;
const communityRequests = [];
const prayerRequests = [];
const prayerSecret = 'prayer-integration-secret-32-bytes-minimum';
const { cleanupTestData } = require('./test-data');
const keyPair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const listen = (handler) =>
  new Promise((resolve) => {
    const instance = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(instance));
  });
const close = (instance) => (instance ? new Promise((resolve) => instance.close(resolve)) : Promise.resolve());

test.before(async () => {
  prayerServer = await listen(async (req, res) => {
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    const timestamp = req.headers['x-callback-timestamp'];
    const expected = `sha256=${createHmac('sha256', prayerSecret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
    try {
      const body = JSON.parse(rawBody);
      assert.equal(req.headers['x-callback-signature'], expected);
      assert.ok(
        [
          'account.blocked',
          'account.unblocked',
          'account.restored',
          'account.deleted',
          'account.permissions_changed',
        ].includes(body.type),
      );
      assert.equal(body.data, undefined);
      prayerRequests.push(body);
    } catch {
      res.statusCode = 401;
      res.end();
      return;
    }
    res.statusCode = 204;
    res.end();
  });
  communityServer = await listen(async (req, res) => {
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    try {
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      const claims = jwt.verify(token, keyPair.publicKey, {
        algorithms: ['RS256'],
        issuer: 'molitva-services',
        audience: 'community-internal',
      });
      assert.equal(claims.sub, 'identity');
      assert.ok(claims.jti);
      assert.equal(claims.scope, 'community.identity.events.write');
      const body = JSON.parse(rawBody);
      assert.ok(['user.blocked', 'user.deleted', 'user.restored'].includes(body.type));
      communityRequests.push({ headers: req.headers, body, claims });
    } catch {
      res.statusCode = 401;
      res.end();
      return;
    }
    communityCalls += 1;
    res.statusCode = communityCalls === 1 ? 503 : 204;
    res.end();
  });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = dbUrl;
  process.env.COOKIE_SECURE = 'false';
  process.env.SERVICE_JWT_PUBLIC_KEY = keyPair.publicKey;
  process.env.SERVICE_JWT_KEY_ID = 'v2-integration-key';
  process.env.IDENTITY_SERVICE_PRIVATE_KEY = keyPair.privateKey;
  process.env.IDENTITY_SERVICE_PUBLIC_KEY = keyPair.publicKey;
  process.env.IDENTITY_SERVICE_KEY_ID = 'identity-integration-key';
  process.env.COMMUNITY_SERVICE_AUDIENCE = 'community-internal';
  process.env.IDENTITY_EVENT_PRAYER_ENABLED = 'true';
  process.env.PRAYER_BASE_URL = `http://127.0.0.1:${prayerServer.address().port}`;
  process.env.PRAYER_IDENTITY_EVENTS_HMAC_SECRET = prayerSecret;
  process.env.IDENTITY_EVENT_COMMUNITY_ENABLED = 'true';
  process.env.COMMUNITY_BASE_URL = `http://127.0.0.1:${communityServer.address().port}`;
  app = require('../../src/app');
  prisma = require('../../src/api/models');
  admin = require('../../src/services/admin-user-service');
  ({ processOutbox } = require('../../src/jobs/outbox'));
  await prisma.$connect();
  await cleanupTestData(prisma);
  const suffix = Date.now();
  reviewerName = `V2 Reviewer ${suffix}`;
  const blesser = await prisma.role.findUnique({ where: { code: 'blesser' } });
  reviewer = await prisma.user.create({
    data: {
      email: `reviewer-v2-${suffix}@example.org`,
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: reviewerName } },
      preferences: { create: {} },
      accountReview: { create: { status: 'NOT_REQUIRED' } },
      roleAssignments: { create: { roleId: blesser.id } },
    },
  });
  target = await prisma.user.create({
    data: {
      email: `target-v2-${suffix}@example.org`,
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: 'V2 Target' } },
      preferences: { create: { notificationsEnabled: true, locale: 'ru', timezone: 'Europe/Moscow' } },
      accountReview: { create: { status: 'NOT_REQUIRED' } },
    },
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  serviceToken = jwt.sign(
    {
      sub: 'integration-suite',
      scope:
        'identity.auth.introspect identity.users.context.read identity.prayer.reviewers.read identity.notifications.target.read identity.metrics.read',
    },
    keyPair.privateKey,
    {
      algorithm: 'RS256',
      keyid: 'v2-integration-key',
      issuer: 'molitva-services',
      audience: 'identity-internal',
      expiresIn: 300,
    },
  );
});
test.after(async () => {
  await close(server);
  await close(prayerServer);
  await close(communityServer);
  await prisma.$disconnect();
});
const get = (path) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${serviceToken}` } });

test('all v2 permissions and system-role backfills exist', async () => {
  const newCodes = await prisma.permission.count({
    where: {
      code: {
        in: [
          'prayer.requests.manage',
          'prayer.approvals.revoke',
          'prayer.moderation.manage',
          'prayer.sessions.manage',
          'prayer.audit.read',
          'prayer.operations.manage',
          'content.cms.manage',
          'content.legal.manage',
          'content.contacts.manage',
          'content.requests.manage',
          'content.templates.manage',
          'content.review',
          'content.publish',
          'content.audit.read',
          'community.groups.read',
          'community.groups.moderate',
          'community.groups.delete',
          'community.members.moderate',
          'community.messages.moderate',
          'community.reports.read',
          'community.reports.review',
          'community.audit.read',
          'support.read',
          'support.assign',
          'support.reply',
          'support.manage',
        ],
      },
    },
  });
  assert.equal(newCodes, 26);
  const permissionsOf = async (code) => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code },
      include: { permissions: { include: { permission: true } } },
    });
    return role.permissions.map((link) => link.permission.code).sort();
  };
  const landing = 'content.landing.manage';
  const adminCodes = await permissionsOf('admin');
  const expected = await prisma.permission.findMany({ where: { code: { not: landing } }, select: { code: true } });
  assert.deepEqual(adminCodes, expected.map((p) => p.code).sort());
  assert.ok(adminCodes.includes('identity.roles.manage'));
  assert.ok(!adminCodes.includes(landing));
  assert.deepEqual(await permissionsOf('landing_editor'), [landing]);
  const contentModeratorRole = await prisma.role.findUnique({
    where: { code: 'content_moderator' },
    include: { permissions: { include: { permission: true } } },
  });
  assert.ok(contentModeratorRole);
  assert.ok(contentModeratorRole.permissions.some((link) => link.permission.code === 'community.content.delete_any'));
  assert.ok(await prisma.role.findUnique({ where: { code: 'support_agent' } }));
});

test('reviewers, notification target and metrics enforce their v2 DTO/auth contracts', async () => {
  const reviewers = await get(`/internal/v1/prayer/reviewers?q=${encodeURIComponent(reviewerName)}`);
  assert.equal(reviewers.status, 200);
  const reviewerBody = await reviewers.json();
  assert.equal(reviewerBody.data[0].id, reviewer.id.toString());
  assert.equal(reviewerBody.data[0].email, undefined);
  assert.equal(reviewerBody.data[0].roles, undefined);
  const notification = await get(`/internal/v1/users/${target.id}/notification-target`);
  assert.equal(notification.status, 200);
  assert.equal(notification.headers.get('cache-control'), 'no-store');
  const targetBody = await notification.json();
  assert.equal(targetBody.data.enabled, true);
  assert.equal(targetBody.data.channels[0].address, target.email);
  const invalidIntrospection = await fetch(`${base}/internal/v1/auth/introspect`, {
    method: 'POST',
    headers: { authorization: `Bearer ${serviceToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'invalid-token' }),
  });
  assert.equal(invalidIntrospection.status, 200);
  assert.equal((await invalidIntrospection.json()).data.active, false);
  const metricsResponse = await get('/metrics');
  assert.equal(metricsResponse.status, 200);
  const text = await metricsResponse.text();
  assert.match(text, /identity_accounts\{status="active"\}/);
  assert.match(text, /identity_introspection_failures_total 1/);
  assert.match(text, /identity_service_auth_failures_total 0/);
  assert.match(text, /identity_http_request_duration_seconds_bucket\{/);
  assert.doesNotMatch(text, new RegExp(target.email));
});

test('state versions increase and Prayer/Community delivery retry independently', async () => {
  const blocked = await admin.changeUserStatus(reviewer.id, target.id, 'BLOCKED', 'v2 integration block');
  const afterBlock = await prisma.user.findUnique({ where: { id: target.id } });
  assert.ok(afterBlock.authorizationVersion > blocked.authorizationVersion);
  await admin.changeUserStatus(reviewer.id, target.id, 'ACTIVE', 'v2 integration unblock');
  const afterUnblock = await prisma.user.findUnique({ where: { id: target.id } });
  assert.ok(afterUnblock.authorizationVersion > afterBlock.authorizationVersion);
  await admin.softDeleteUser(reviewer.id, target.id, 'v2 integration delete');
  const afterDelete = await prisma.user.findUnique({ where: { id: target.id } });
  assert.ok(afterDelete.authorizationVersion > afterUnblock.authorizationVersion);
  await admin.restoreUser(reviewer.id, target.id, 'v2 integration restore');
  const afterRestore = await prisma.user.findUnique({ where: { id: target.id } });
  assert.ok(afterRestore.authorizationVersion > afterDelete.authorizationVersion);
  const event = await prisma.outboxEvent.findFirst({
    where: { userId: target.id, topic: 'identity.integration-event' },
    orderBy: { createdAt: 'asc' },
  });
  await processOutbox();
  let deliveries = await prisma.outboxDelivery.findMany({ where: { eventId: event.id }, orderBy: { sink: 'asc' } });
  assert.deepEqual(deliveries.map((item) => item.status).sort(), ['FAILED', 'SENT']);
  await prisma.outboxDelivery.updateMany({
    where: { eventId: event.id, status: 'FAILED' },
    data: { availableAt: new Date(0) },
  });
  await processOutbox();
  deliveries = await prisma.outboxDelivery.findMany({ where: { eventId: event.id } });
  assert.ok(deliveries.every((item) => item.status === 'SENT'));
  assert.ok(communityRequests.length >= 4);
  assert.equal(communityRequests[0].body.type, 'user.blocked');
  assert.match(communityRequests[0].headers.authorization, /^Bearer ey/);
  assert.deepEqual(
    prayerRequests.slice(-4).map((item) => item.type),
    ['account.blocked', 'account.unblocked', 'account.deleted', 'account.restored'],
  );
});

test('community founder lookup restricts matches to public names of active clergy and churches', async (t) => {
  const marker = 'Покров_' + Date.now();
  const path = '/internal/v1/users/community-founders?q=' + encodeURIComponent(marker.toLowerCase());
  assert.equal((await fetch(base + path)).status, 401);
  const created = [];
  t.after(() => prisma.user.deleteMany({ where: { id: { in: created } } }));
  for (const [accountKind, status, displayName] of [
    ['CLERGY', 'ACTIVE', marker],
    ['CHURCH', 'ACTIVE', 'Приход'],
    ['LAYPERSON', 'ACTIVE', marker],
    ['CLERGY', 'BLOCKED', marker],
    ['CLERGY', 'ACTIVE', marker.replace('_', 'а')],
  ]) {
    const user = await prisma.user.create({
      data: {
        accountKind,
        status,
        blockedAt: status === 'BLOCKED' ? new Date() : null,
        profile: { create: { displayName, churchName: accountKind === 'CHURCH' ? 'Храм ' + marker : null } },
      },
    });
    created.push(user.id);
  }
  const response = await get(path);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, {
    items: [
      { id: String(created[0]), name: marker },
      { id: String(created[1]), name: 'Храм ' + marker },
    ],
    nextCursor: null,
  });
});
