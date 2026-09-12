const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';
const app = require('../../src/app');
let server;
let base;
test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test('health uses the standard envelope and request id', async () => {
  const response = await fetch(`${base}/health`, { headers: { 'x-request-id': 'test-request-1' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-request-id'), 'test-request-1');
  assert.deepEqual(await response.json(), { data: { status: 'ok' }, meta: { requestId: 'test-request-1' } });
});
test('validation and not-found errors use the safe envelope', async () => {
  const invalid = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const body = await invalid.json();
  assert.equal(invalid.status, 400);
  assert.equal(body.error.code, 'VALIDATION_FAILED');
  const missing = await fetch(`${base}/does-not-exist`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'RESOURCE_NOT_FOUND');
});
test('Prometheus metrics are not public', async () => {
  const response = await fetch(`${base}/metrics`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'METRICS_AUTH_REQUIRED');
});
