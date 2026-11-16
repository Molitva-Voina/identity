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
    code_challenge_method: 's256',
    scope: 'email',
  });
  return url.toString();
}
async function exchangeCode(code, verifier, extra = {}) {
  const url = new URL('https://id.vk.com/oauth2/auth');
  url.search = new URLSearchParams({
    grant_type: 'authorization_code',
    code_verifier: verifier,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state: extra.state,
    ...(extra.device_id ? { device_id: extra.device_id } : {}),
  });
  return fetchJson(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code }),
  });
}
async function loadProfile(token) {
  const url = new URL('https://id.vk.com/oauth2/user_info');
  url.searchParams.set('client_id', config.clientId);
  const response = await fetchJson(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ access_token: token.access_token }),
  });
  return { ...response, email: response.email ?? token.email ?? null };
}
function normalizeProfile(response) {
  const profile = response.user ?? response;
  const email = profile.email ?? response.email ?? null;
  const displayName = [profile.first_name, profile.last_name]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ')
    .trim();
  return {
    subject: String(profile.user_id ?? profile.id),
    email,
    emailVerified: Boolean(email),
    displayName: displayName ? displayName.slice(0, 192) : null,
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
