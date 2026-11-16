const test = require('node:test');
const assert = require('node:assert/strict');

process.env.VK_CLIENT_ID = 'vk-test-client';
process.env.VK_CLIENT_SECRET = 'vk-test-secret';
process.env.VK_REDIRECT_URI = 'https://identity.example.org/api/v1/auth/oauth/vk/callback';
process.env.YANDEX_CLIENT_ID = 'yandex-test-client';
process.env.YANDEX_CLIENT_SECRET = 'yandex-test-secret';
process.env.YANDEX_REDIRECT_URI = 'https://identity.example.org/api/v1/auth/oauth/yandex/callback';

const vk = require('../../src/integrations/oauth/vk-provider');
const yandex = require('../../src/integrations/oauth/yandex-provider');

test('VK ID uses OAuth 2.1 PKCE request shapes from the official web SDK', async (t) => {
  const calls = [];
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  global.fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return new globalThis.Response(
      JSON.stringify(calls.length === 1 ? { access_token: 'vk-access', state: 'state-1' } : { user: { user_id: 42 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const authorizationUrl = new URL(vk.buildAuthorizationUrl({ state: 'state-1', challenge: 'challenge-1' }));
  assert.equal(authorizationUrl.origin, 'https://id.vk.com');
  assert.equal(authorizationUrl.searchParams.get('code_challenge_method'), 's256');
  assert.equal(authorizationUrl.searchParams.get('scope'), 'email');

  const token = await vk.exchangeCode('code-1', 'verifier-1', { state: 'state-1', device_id: 'device-1' });
  assert.equal(calls[0].url.pathname, '/oauth2/auth');
  assert.equal(calls[0].url.searchParams.get('grant_type'), 'authorization_code');
  assert.equal(calls[0].url.searchParams.get('code_verifier'), 'verifier-1');
  assert.equal(calls[0].url.searchParams.get('device_id'), 'device-1');
  assert.equal(new URLSearchParams(calls[0].options.body).get('code'), 'code-1');
  assert.equal(new URLSearchParams(calls[0].options.body).has('client_secret'), false);

  await vk.loadProfile(token);
  assert.equal(calls[1].url.pathname, '/oauth2/user_info');
  assert.equal(calls[1].url.searchParams.get('client_id'), 'vk-test-client');
  assert.equal(new URLSearchParams(calls[1].options.body).get('access_token'), 'vk-access');
});

test('Yandex requests profile and email scopes and exchanges a PKCE code server-side', async (t) => {
  const calls = [];
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  global.fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return new globalThis.Response(JSON.stringify({ access_token: 'yandex-access' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const authorizationUrl = new URL(yandex.buildAuthorizationUrl({ state: 'state-2', challenge: 'challenge-2' }));
  assert.equal(authorizationUrl.origin, 'https://oauth.yandex.ru');
  assert.equal(authorizationUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorizationUrl.searchParams.get('scope'), 'login:info login:email');

  await yandex.exchangeCode('code-2', 'verifier-2');
  assert.equal(calls[0].url.toString(), 'https://oauth.yandex.ru/token');
  const body = new URLSearchParams(calls[0].options.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code_verifier'), 'verifier-2');
  assert.equal(body.get('client_id'), 'yandex-test-client');
  assert.equal(body.get('client_secret'), 'yandex-test-secret');
});
