const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../../src/integrations/redis/store');
const oauth = require('../../src/services/oauth-service');

test('OAuth registration context exposes only missing-field flags and does not consume the flow', async () => {
  const flowToken = `context-${Date.now()}`;
  await store.set(
    `oauth:flow:${flowToken}`,
    {
      type: 'onboarding',
      provider: 'yandex',
      profile: {
        subject: '123',
        email: 'user@example.org',
        emailVerified: false,
        displayName: 'Иван Иванов',
        raw: {},
      },
    },
    60,
  );

  const first = await oauth.getOAuthRegistrationContext(flowToken);
  const second = await oauth.getOAuthRegistrationContext(flowToken);

  assert.deepEqual(first, {
    provider: 'yandex',
    requiredFields: { displayName: false, email: false },
  });
  assert.deepEqual(second, first);
  assert.equal('email' in first, false);
  assert.equal('displayName' in first, false);
});

test('OAuth registration context requests fields missing from the provider profile', async () => {
  const flowToken = `context-missing-${Date.now()}`;
  await store.set(
    `oauth:flow:${flowToken}`,
    {
      type: 'onboarding',
      provider: 'vk',
      profile: { subject: '123', email: null, emailVerified: false, displayName: null, raw: {} },
    },
    60,
  );

  const context = await oauth.getOAuthRegistrationContext(flowToken);

  assert.deepEqual(context.requiredFields, { displayName: true, email: true });
});

test('OAuth login offers registration without consuming an onboarding flow', async () => {
  const flowToken = `login-onboarding-${Date.now()}`;
  await store.set(
    `oauth:flow:${flowToken}`,
    {
      type: 'onboarding',
      provider: 'vk',
      profile: {
        subject: '456',
        email: 'new-user@example.org',
        emailVerified: true,
        displayName: 'Новый пользователь',
        raw: {},
      },
    },
    60,
  );

  await assert.rejects(
    oauth.exchangeOAuthFlow(flowToken, { clientType: 'web' }, {}),
    (error) => error.statusCode === 409 && error.code === 'OAUTH_REGISTRATION_REQUIRED',
  );

  assert.deepEqual(await oauth.getOAuthRegistrationContext(flowToken), {
    provider: 'vk',
    requiredFields: { displayName: false, email: false },
  });
});
