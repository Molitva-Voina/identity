const test = require('node:test');
const assert = require('node:assert/strict');
const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  throw new Error('TEST_DATABASE_URL is required for integration auth flow');
}
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = dbUrl;
process.env.COOKIE_SECURE = 'false';
process.env.FRONTEND_ORIGINS = 'http://localhost:3000';
const app = require('../../src/app');
const prisma = require('../../src/api/models');
const store = require('../../src/integrations/redis/store');
const { decrypt } = require('../../src/services/outbox-service');
const { cleanupTestData } = require('./test-data');
let server;
let base;
const request = async (path, options = {}) =>
  fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
  });
test.before(async () => {
  await prisma.$connect();
  await cleanupTestData(prisma);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});
test('registration, one-time verification, login, rotation and reuse detection', async () => {
  const email = `identity-test-${Date.now()}@example.org`;
  const registration = {
    email,
    password: 'correct horse battery staple',
    passwordConfirmation: 'correct horse battery staple',
    accountKind: 'LAYPERSON',
    profile: { displayName: 'Test User' },
    consents: [
      { documentCode: 'terms', documentVersion: 'test' },
      { documentCode: 'privacy', documentVersion: 'test' },
    ],
  };
  const created = await request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(registration) });
  assert.equal(created.status, 202);
  const duplicate = await request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(registration) });
  assert.equal(duplicate.status, 409);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.error.code, 'EMAIL_ALREADY_REGISTERED');
  assert.match(duplicateBody.error.message, /уже зарегистрирован аккаунт/);

  const concurrentRegistration = { ...registration, email: `identity-test-race-${Date.now()}@example.org` };
  const concurrent = await Promise.all([
    request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(concurrentRegistration) }),
    request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(concurrentRegistration) }),
  ]);
  assert.deepEqual(concurrent.map((item) => item.status).sort(), [202, 409]);
  const concurrentConflict = concurrent.find((item) => item.status === 409);
  assert.equal((await concurrentConflict.json()).error.code, 'EMAIL_ALREADY_REGISTERED');

  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user);
  const pendingUser = await prisma.user.findUnique({ where: { email: concurrentRegistration.email } });
  const pendingOAuth = await prisma.oAuthAccount.create({
    data: {
      userId: pendingUser.id,
      provider: 'YANDEX',
      providerSubject: `pending-yandex-${Date.now()}`,
      profile: {},
    },
  });
  const pendingFlowCode = `oauth-pending-${Date.now()}`;
  await store.set(
    `oauth:flow:${pendingFlowCode}`,
    {
      type: 'login',
      userId: pendingUser.id.toString(),
      oauthAccountId: pendingOAuth.id.toString(),
      provider: 'yandex',
    },
    60,
  );
  const pendingOAuthLogin = await request('/api/v1/auth/oauth/exchange', {
    method: 'POST',
    headers: { origin: 'http://localhost:3000' },
    body: JSON.stringify({ flowCode: pendingFlowCode, clientType: 'web' }),
  });
  assert.equal(pendingOAuthLogin.status, 403);
  assert.equal((await pendingOAuthLogin.json()).error.code, 'USER_NOT_ALLOWED');
  const outbox = await prisma.outboxEvent.findFirst({
    where: {
      topic: 'mail.email-verification',
      userId: user.id,
      payload: { path: ['data'], not: '' },
    },
    orderBy: { id: 'desc' },
  });
  const token = decrypt(outbox.payload).token;
  const verified = await request('/api/v1/auth/email-verification/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).data.status, 'ACTIVE');
  const replay = await request('/api/v1/auth/email-verification/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  assert.equal(replay.status, 422);
  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: registration.password, clientType: 'web' }),
  });
  assert.equal(login.status, 200);
  const oldCookie = login.headers.get('set-cookie').split(';')[0];
  assert.ok((await login.json()).data.accessToken);
  const refresh = await request('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { cookie: oldCookie, origin: 'http://localhost:3000' },
  });
  assert.equal(refresh.status, 200);
  assert.notEqual(refresh.headers.get('set-cookie').split(';')[0], oldCookie);
  const reuse = await request('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { cookie: oldCookie, origin: 'http://localhost:3000' },
  });
  assert.equal(reuse.status, 401);
  assert.equal((await reuse.json()).error.code, 'REFRESH_TOKEN_REUSED');
  const compromised = await prisma.authSession.count({ where: { userId: user.id, status: 'COMPROMISED' } });
  assert.equal(compromised, 1);

  const forgot = await request('/api/v1/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
  assert.equal(forgot.status, 202);
  const resetOutbox = await prisma.outboxEvent.findFirst({
    where: { topic: 'mail.password-reset', userId: user.id },
    orderBy: { id: 'desc' },
  });
  assert.ok(resetOutbox);
  const resetToken = decrypt(resetOutbox.payload).token;
  const newPassword = 'new correct horse battery staple';
  const reset = await request('/api/v1/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ token: resetToken, password: newPassword }),
  });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).data.changed, true);

  const oldPasswordLogin = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: registration.password, clientType: 'web' }),
  });
  assert.equal(oldPasswordLogin.status, 401);
  const newPasswordLogin = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: newPassword, clientType: 'web' }),
  });
  assert.equal(newPasswordLogin.status, 200);

  const flowCode = `oauth-existing-email-${Date.now()}`;
  await store.set(
    `oauth:flow:${flowCode}`,
    {
      type: 'onboarding',
      provider: 'vk',
      profile: {
        subject: `vk-${Date.now()}`,
        email,
        emailVerified: true,
        displayName: 'VK Test User',
        raw: {},
      },
    },
    60,
  );
  const oauthDuplicate = await request('/api/v1/auth/oauth/complete-registration', {
    method: 'POST',
    body: JSON.stringify({
      flowToken: flowCode,
      accountKind: 'LAYPERSON',
      consents: registration.consents,
      clientType: 'web',
    }),
  });
  assert.equal(oauthDuplicate.status, 409);
  const oauthDuplicateBody = await oauthDuplicate.json();
  assert.equal(oauthDuplicateBody.error.code, 'EMAIL_ALREADY_REGISTERED');
  assert.match(oauthDuplicateBody.error.message, /с аккаунтом ВКонтакте/);

  const diocese = await prisma.diocese.findFirst({ where: { isActive: true } });
  const clergyFlowCode = `oauth-clergy-${Date.now()}`;
  await store.set(
    `oauth:flow:${clergyFlowCode}`,
    {
      type: 'onboarding',
      provider: 'yandex',
      profile: {
        subject: `yandex-clergy-${Date.now()}`,
        email: `identity-test-oauth-clergy-${Date.now()}@example.org`,
        emailVerified: true,
        displayName: 'OAuth Clergy',
        raw: {},
      },
    },
    60,
  );
  const pendingClergy = await request('/api/v1/auth/oauth/complete-registration', {
    method: 'POST',
    headers: { origin: 'http://localhost:3000' },
    body: JSON.stringify({
      flowToken: clergyFlowCode,
      accountKind: 'CLERGY',
      profile: {
        dioceseId: diocese.id.toString(),
        churchName: 'Тестовый храм',
        churchAddress: 'Москва, тестовая улица, 1',
        supervisorName: 'Тестовый настоятель',
        supervisorPhone: '+79990000000',
      },
      consents: registration.consents,
      clientType: 'web',
    }),
  });
  assert.equal(pendingClergy.status, 201);
  assert.equal((await pendingClergy.json()).data.user.status, 'PENDING');
  assert.equal(pendingClergy.headers.get('set-cookie'), null);
});
test('forgot password response does not reveal whether email exists', async () => {
  const known = await request('/api/v1/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify({ email: `unknown-${Date.now()}@example.org` }),
  });
  const unknown = await request('/api/v1/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify({ email: `other-${Date.now()}@example.org` }),
  });
  assert.equal(known.status, 202);
  assert.deepEqual((await known.json()).data, (await unknown.json()).data);
});
