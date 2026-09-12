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
    accountKind: 'LAYPERSON',
    profile: { displayName: 'Test User' },
    consents: [
      { documentCode: 'terms', documentVersion: 'test' },
      { documentCode: 'privacy', documentVersion: 'test' },
    ],
  };
  const concurrent = await Promise.all([
    request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(registration) }),
    request('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(registration) }),
  ]);
  assert.deepEqual(
    concurrent.map((item) => item.status),
    [202, 202],
  );
  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user);
  const outbox = await prisma.outboxEvent.findFirst({
    where: { topic: 'mail.email-verification', payload: { path: ['data'], not: '' } },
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
