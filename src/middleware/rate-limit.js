const store = require('../integrations/redis/store');
const { errors } = require('../errors/app-error');
const metrics = require('../services/metrics-service');
const limits = {
  register: [5, 3600],
  login: [20, 900],
  refresh: [60, 900],
  mail: [5, 3600],
  oauth: [20, 900],
  avatar: [10, 600],
};
module.exports = (scope) => async (req, _res, next) => {
  try {
    const [max, ttl] = limits[scope] ?? [100, 60];
    const discriminator = req.auth?.user?.id?.toString() ?? req.body?.email?.trim().toLowerCase() ?? '';
    const count = await store.increment(`rl:${scope}:${req.ip}:${discriminator}`, ttl);
    if (count > max) {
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
