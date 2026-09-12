const settings = require('../../config/settings');
const { fetchJson } = require('./http');
const config = settings.oauth.vk;
function buildAuthorizationUrl(context) {
  const url = new URL('https://id.vk.com/authorize');
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state: context.state,
    code_challenge: context.challenge,
    code_challenge_method: 'S256',
    scope: 'email',
  });
  return url.toString();
}
async function exchangeCode(code, verifier, extra = {}) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    ...(extra.device_id ? { device_id: extra.device_id } : {}),
  });
  return fetchJson('https://id.vk.com/oauth2/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}
async function loadProfile(token) {
  const body = new URLSearchParams({ access_token: token.access_token, client_id: config.clientId });
  return fetchJson('https://id.vk.com/oauth2/user_info', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}
function normalizeProfile(response) {
  const profile = response.user ?? response;
  return {
    subject: String(profile.user_id ?? profile.id),
    email: profile.email ?? null,
    emailVerified: Boolean(profile.email_verified),
    displayName: [profile.first_name, profile.last_name].filter(Boolean).join(' ') || 'Пользователь VK',
    raw: profile,
  };
}
module.exports = {
  buildAuthorizationUrl,
  exchangeCode,
  loadProfile,
  normalizeProfile,
  enabled: () => Boolean(config.clientId && config.clientSecret && config.redirectUri),
};
