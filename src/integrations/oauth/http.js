const { errors } = require('../../errors/app-error');
async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error)
    throw errors.unavailable('OAUTH_PROVIDER_ERROR', 'Провайдер авторизации временно недоступен');
  return body;
}
module.exports = { fetchJson };
