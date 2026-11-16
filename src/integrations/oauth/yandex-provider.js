const settings = require('../../config/settings');
const { fetchJson } = require('./http');
const config = settings.oauth.yandex;
function buildAuthorizationUrl(context) {
  const url = new URL('https://oauth.yandex.ru/authorize');
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state: context.state,
    code_challenge: context.challenge,
    code_challenge_method: 'S256',
    scope: 'login:info login:email',
    force_confirm: 'yes',
  });
  return url.toString();
}
async function exchangeCode(code, verifier) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
  });
  return fetchJson('https://oauth.yandex.ru/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}
const loadProfile = (token) =>
  fetchJson('https://login.yandex.ru/info?format=json', { headers: { authorization: `OAuth ${token.access_token}` } });
const cleanName = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 192) : null);
const normalizeProfile = (profile) => {
  const email = profile.default_email ?? profile.emails?.[0] ?? null;
  return {
    subject: String(profile.id),
    email,
    emailVerified: Boolean(email),
    displayName:
      cleanName(profile.real_name) ??
      cleanName(profile.display_name) ??
      cleanName([profile.first_name, profile.last_name].filter(Boolean).join(' ')),
    raw: profile,
  };
};
module.exports = {
  buildAuthorizationUrl,
  exchangeCode,
  loadProfile,
  normalizeProfile,
  enabled: () => Boolean(config.clientId && config.clientSecret && config.redirectUri),
};
