const test = require('node:test');
const assert = require('node:assert/strict');
const yandex = require('../../src/integrations/oauth/yandex-provider');
const vk = require('../../src/integrations/oauth/vk-provider');

test('Yandex profile keeps provider name and email', () => {
  const profile = yandex.normalizeProfile({
    id: '123',
    default_email: 'user@example.org',
    real_name: ' Иван Иванов ',
  });

  assert.equal(profile.email, 'user@example.org');
  assert.equal(profile.emailVerified, true);
  assert.equal(profile.displayName, 'Иван Иванов');
});

test('Yandex profile reports a missing name instead of substituting a login', () => {
  const profile = yandex.normalizeProfile({ id: '123', login: 'nickname' });

  assert.equal(profile.displayName, null);
  assert.equal(profile.emailVerified, false);
});

test('VK profile reads email returned next to the user object', () => {
  const profile = vk.normalizeProfile({
    email: 'user@example.org',
    user: { user_id: '123', first_name: 'Иван', last_name: 'Иванов' },
  });

  assert.equal(profile.email, 'user@example.org');
  assert.equal(profile.emailVerified, true);
  assert.equal(profile.displayName, 'Иван Иванов');
});

test('VK profile reports a missing name', () => {
  const profile = vk.normalizeProfile({ user: { user_id: '123' } });

  assert.equal(profile.displayName, null);
  assert.equal(profile.emailVerified, false);
});
