const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  throw new Error('TEST_DATABASE_URL is required for integration admin flow');
}
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = dbUrl;
process.env.COOKIE_SECURE = 'false';
process.env.FRONTEND_ORIGINS = 'http://localhost:3000';
const app = require('../../src/app');
const prisma = require('../../src/api/models');
const { decrypt } = require('../../src/services/outbox-service');
const { getAuthorizationContext } = require('../../src/services/rbac-service');
const oauth = require('../../src/services/oauth-service');
const { cleanupTestData } = require('./test-data');
let server;
let base;
let token;
let adminUser;
const json = async (path, method = 'GET', body, auth = token) =>
  fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
test.before(async () => {
  await prisma.$connect();
  await cleanupTestData(prisma);
  const suffix = Date.now();
  const adminRole = await prisma.role.findUnique({ where: { code: 'admin' } });
  adminUser = await prisma.user.create({
    data: {
      email: `admin-${suffix}@example.org`,
      passwordHash: await bcrypt.hash('admin-password-123', 12),
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: 'Integration Admin' } },
      preferences: { create: {} },
      accountReview: { create: { status: 'NOT_REQUIRED' } },
      roleAssignments: { create: { roleId: adminRole.id } },
    },
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await json(
    '/api/v1/auth/login',
    'POST',
    { email: adminUser.email, password: 'admin-password-123' },
    null,
  );
  token = (await login.json()).data.accessToken;
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});
test('admin list, RBAC CRUD and effective role expiry', async () => {
  const list = await json('/api/v1/admin/users?limit=10&sort=createdAt&order=desc');
  assert.equal(list.status, 200);
  assert.ok((await list.json()).meta.total >= 1);
  const permissionCode = `test.permission.${Date.now()}`;
  const permissionResponse = await json('/api/v1/admin/permissions', 'POST', {
    code: permissionCode,
    name: 'Test permission',
  });
  assert.equal(permissionResponse.status, 201);
  const permission = (await permissionResponse.json()).data;
  const roleResponse = await json('/api/v1/admin/roles', 'POST', {
    code: `test-role-${Date.now()}`,
    name: 'Test role',
  });
  assert.equal(roleResponse.status, 201);
  const role = (await roleResponse.json()).data;
  const replace = await json(`/api/v1/admin/roles/${role.id}/permissions`, 'PUT', { permissionIds: [permission.id] });
  assert.equal(replace.status, 200);
  const target = await prisma.user.create({ data: { email: `target-v2-${Date.now()}@example.org` } });
  const grant = await json(`/api/v1/admin/users/${target.id}/roles`, 'POST', {
    roleId: role.id,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  assert.equal(grant.status, 201);
  assert.ok((await getAuthorizationContext(target.id)).permissions.includes(permissionCode));
  const revoke = await json(`/api/v1/admin/users/${target.id}/roles/${role.id}`, 'DELETE', {
    reason: 'integration test complete',
  });
  assert.equal(revoke.status, 200);
  await prisma.userRole.create({
    data: { userId: target.id, roleId: BigInt(role.id), expiresAt: new Date(Date.now() + 100) },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(!(await getAuthorizationContext(target.id)).permissions.includes(permissionCode));
});
test('administrator can view their account and cannot moderate it', async () => {
  const self = `/api/v1/admin/users/${adminUser.id}`;
  assert.equal((await json(self)).status, 200);
  const editor = await prisma.role.findUnique({ where: { code: 'landing_editor' } });
  assert.equal((await getAuthorizationContext(adminUser.id)).permissions.includes('content.landing.manage'), false);
  assert.equal((await json(`${self}/roles`, 'POST', { roleId: String(editor.id) })).status, 403);
  const target = await prisma.user.create({ data: { email: `target-v2-editor-${Date.now()}@example.org` } });
  assert.equal(
    (await json(`/api/v1/admin/users/${target.id}/roles`, 'POST', { roleId: String(editor.id) })).status,
    201,
  );
  assert.deepEqual((await getAuthorizationContext(target.id)).permissions, ['content.landing.manage']);
  const revoked = await json(`/api/v1/admin/users/${target.id}/roles/${editor.id}`, 'DELETE', {
    reason: 'Finish landing permission check',
  });
  assert.equal(revoked.status, 200);
  assert.ok(!(await getAuthorizationContext(target.id)).permissions.includes('content.landing.manage'));
  const review = await prisma.accountReview.findUnique({ where: { userId: adminUser.id } });
  const ownDecision = await json(`/api/v1/admin/account-reviews/${review.id}/decision`, 'POST', {
    decision: 'APPROVE',
    reason: 'integration check',
  });
  assert.equal(ownDecision.status, 403);
  const assigned = await prisma.userRole.findFirst({ where: { userId: adminUser.id } });
  assert.equal((await json(`${self}/roles/${assigned.roleId}`, 'DELETE', { reason: 'integration check' })).status, 403);
  assert.equal((await json(`${self}/sessions`, 'DELETE')).status, 403);
  const response = await json(`${self}/status`, 'PATCH', {
    status: 'BLOCKED',
    reason: 'must be rejected',
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'SELF_MODERATION_FORBIDDEN');
});
test('two administrators cannot decide the same review', async () => {
  const email = `clergy-${Date.now()}@example.org`;
  const registration = await json(
    '/api/v1/auth/register',
    'POST',
    {
      email,
      password: 'clergy-password-123',
      passwordConfirmation: 'clergy-password-123',
      accountKind: 'CLERGY',
      profile: {
        displayName: 'Clergy Test',
        dioceseId: '13',
        churchName: 'Тестовый храм',
        churchAddress: 'Тестовый адрес',
        supervisorName: 'Тестовый настоятель',
        supervisorPhone: '79991112233',
      },
      consents: [{ documentCode: 'terms', documentVersion: 'test' }],
    },
    null,
  );
  assert.equal(registration.status, 202);
  const user = await prisma.user.findUnique({ where: { email }, include: { accountReview: true } });
  const outbox = await prisma.outboxEvent.findFirst({
    where: { topic: 'mail.email-verification' },
    orderBy: { id: 'desc' },
  });
  const verify = await json(
    '/api/v1/auth/email-verification/confirm',
    'POST',
    { token: decrypt(outbox.payload).token },
    null,
  );
  assert.equal(verify.status, 200);
  const path = `/api/v1/admin/account-reviews/${user.accountReview.id}/decision`;
  const decisions = await Promise.all([
    json(path, 'POST', { decision: 'APPROVE', reason: 'checked by test' }),
    json(path, 'POST', { decision: 'REJECT', reason: 'competing test' }),
  ]);
  assert.deepEqual(decisions.map((item) => item.status).sort(), [200, 409]);
});
test('OAuth rejects state mismatch and unlinking the last login method', async () => {
  const mismatch = await json(
    '/api/v1/auth/oauth/vk/callback?code=must-not-be-logged&state=invalid',
    'GET',
    undefined,
    null,
  );
  assert.equal(mismatch.status, 401);
  assert.equal((await mismatch.json()).error.code, 'OAUTH_STATE_INVALID');
  const suffix = Date.now();
  const oauthOnly = await prisma.user.create({
    data: {
      email: `oauth-only-${suffix}@example.org`,
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: 'OAuth only' } },
      preferences: { create: {} },
      accountReview: { create: { status: 'NOT_REQUIRED' } },
      oauthAccounts: { create: { provider: 'VK', providerSubject: `subject-${suffix}` } },
    },
  });
  await assert.rejects(
    () => oauth.unlinkOAuthAccount(oauthOnly.id, 'vk', {}),
    (err) => err.code === 'LAST_LOGIN_METHOD',
  );
});
