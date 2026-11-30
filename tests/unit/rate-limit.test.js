const test = require('node:test');
const assert = require('node:assert/strict');

const storePath = require.resolve('../../src/integrations/redis/store');
const errorsPath = require.resolve('../../src/errors/app-error');
const metricsPath = require.resolve('../../src/services/metrics-service');
const cookiesPath = require.resolve('../../src/utils/cookies');
const securityPath = require.resolve('../../src/utils/security');
const limiterPath = require.resolve('../../src/middleware/rate-limit');

const calls = [];
let tokenCount = 1;
let ipCount = 1;

require.cache[storePath] = {
  exports: {
    increment: async (key, ttl) => {
      calls.push({ key, ttl });
      return key.includes(':ip:') ? ipCount : tokenCount;
    },
  },
};
require.cache[errorsPath] = {
  exports: {
    errors: {
      tooMany: () => Object.assign(new Error('too many'), { statusCode: 429 }),
    },
  },
};
require.cache[metricsPath] = { exports: { increment: () => {} } };
require.cache[cookiesPath] = { exports: { getRefreshCookie: (req) => req.refreshToken } };
require.cache[securityPath] = { exports: { hashToken: (token) => `hash-${token}-0123456789abcdef0123456789abcdef` } };

delete require.cache[limiterPath];
const rateLimit = require(limiterPath);

const run = async (request) => {
  let received = null;
  await rateLimit('refresh')(request, {}, (error) => {
    received = error ?? 'next';
  });
  return received;
};

test.beforeEach(() => {
  calls.length = 0;
  tokenCount = 1;
  ipCount = 1;
});

test('refresh limits use a token discriminator plus a broader IP budget', async () => {
  const result = await run({ ip: '127.0.0.1', refreshToken: 'token-a', body: {} });
  assert.equal(result, 'next');
  assert.deepEqual(calls, [
    { key: 'rl:refresh:127.0.0.1:hash-token-a-0123456789abcdef012', ttl: 900 },
    { key: 'rl:refresh:ip:127.0.0.1', ttl: 900 },
  ]);
});

test('refresh limits reject repeated use of one token before exhausting the IP budget', async () => {
  tokenCount = 6;
  ipCount = 10;
  const result = await run({ ip: '127.0.0.1', refreshToken: 'token-a', body: {} });
  assert.equal(result.statusCode, 429);
});

test('refresh limits allow many independently rotated tokens from one IP', async () => {
  tokenCount = 1;
  ipCount = 250;
  const result = await run({ ip: '127.0.0.1', refreshToken: 'token-b', body: {} });
  assert.equal(result, 'next');
});

test('refresh without a cookie uses only the broad IP budget', async () => {
  tokenCount = 999;
  ipCount = 50;
  const result = await run({ ip: '127.0.0.1', body: {} });
  assert.equal(result, 'next');
  assert.deepEqual(calls, [{ key: 'rl:refresh:ip:127.0.0.1', ttl: 900 }]);
});

test('refresh without a cookie is still protected by the broad IP budget', async () => {
  ipCount = 301;
  const result = await run({ ip: '127.0.0.1', body: {} });
  assert.equal(result.statusCode, 429);
});
