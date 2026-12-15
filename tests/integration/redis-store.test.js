const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
test(
  'atomic counters repair missing TTL and preserve the original window',
  { skip: !process.env.TEST_REDIS_URL },
  async (t) => {
    const Redis = require('ioredis');
    const settings = require('../../src/config/settings');
    const store = require('../../src/integrations/redis/store');
    settings.redis.url = process.env.TEST_REDIS_URL;
    const client = new Redis(settings.redis.url);
    const key = 'test:' + randomUUID();
    t.after(async () => {
      await client.del(key);
      client.disconnect();
      await store.close();
    });
    await client.set(key, '2');
    const values = await Promise.all(Array.from({ length: 10 }, () => store.increment(key, 30)));
    assert.deepEqual(
      values.sort((a, b) => a - b),
      Array.from({ length: 10 }, (_, i) => i + 3),
    );
    assert.ok((await client.ttl(key)) > 0);
    await client.expire(key, 5);
    await store.close();
    assert.equal(await store.increment(key, 30), 13);
    assert.ok((await client.ttl(key)) <= 5);
  },
);
