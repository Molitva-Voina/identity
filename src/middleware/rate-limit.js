const store = require('../integrations/redis/store');
const { errors } = require('../errors/app-error');
const metrics = require('../services/metrics-service');
const { getRefreshCookie } = require('../utils/cookies');
const { hashToken } = require('../utils/security');
const limits = {
  register: [5, 3600],
  login: [5, 60],
  refresh: [300, 900],
  mail: [5, 3600],
  oauth: [20, 900],
  avatar: [10, 600],
};
module.exports = (scope) => async (req, _res, next) => {
  try {
    const [max, ttl] = limits[scope] ?? [100, 60];
    const refreshToken = scope === 'refresh' ? getRefreshCookie(req) : null;
    const discriminator =
      req.auth?.user?.id?.toString() ??
      (scope === 'login' ? '' : req.body?.email?.trim().toLowerCase()) ??
      (refreshToken ? hashToken(refreshToken).slice(0, 32) : '');
    const tokenCount = scope === 'refresh' && refreshToken
      ? await store.increment(`rl:${scope}:${req.ip}:${discriminator}`, ttl)
      : null;
    const count = scope === 'refresh'
      ? await store.increment(`rl:${scope}:ip:${req.ip}`, ttl)
      : await store.increment(`rl:${scope}:${req.ip}:${discriminator}`, ttl);
    const ipCount = count;
    const perTokenExceeded = tokenCount !== null && tokenCount > 5;
    if (ipCount > max || perTokenExceeded) {
      metrics.increment('identity_rate_limit_rejects_total', { scope });
      throw errors.tooMany();
    }
    next();
  } catch (err) {
    if (err.statusCode) return next(err);
    if (require('../config/settings').redis.required) {
      req.log?.error({ err, scope }, 'Rate limiter store unavailable; rejecting protected request');
      return next(errors.unavailable('RATE_LIMIT_UNAVAILABLE', 'Защита от частых запросов временно недоступна'));
    }
    req.log?.warn({ err, scope }, 'Rate limiter store unavailable; using development fail-open fallback');
    next();
  }
};
