const express = require('express');
const settings = require('../../config/settings');
const { safeEqual } = require('../../utils/security');
const { requireServiceAuth, requireServiceScope } = require('../../middleware/auth');
const metrics = require('../../services/metrics-service');
const { errors } = require('../../errors/app-error');

const router = express.Router();
function authenticateMetrics(req, res, next) {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    return next(errors.unauthorized('METRICS_AUTH_REQUIRED', 'Требуется авторизация для метрик'));
  }
  const token = header.slice(7);
  if (token && settings.metrics.monitoringToken && safeEqual(token, settings.metrics.monitoringToken)) return next();
  return requireServiceAuth(req, res, (err) =>
    err
      ? next(errors.unauthorized('METRICS_TOKEN_INVALID', 'Недействительный токен метрик'))
      : requireServiceScope('identity.metrics.read')(req, res, next),
  );
}
router.get('/', authenticateMetrics, async (req, res) => {
  try {
    res.type('text/plain; version=0.0.4; charset=utf-8').send(await metrics.render());
  } catch {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Метрики временно недоступны');
  }
});
module.exports = router;
