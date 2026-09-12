const settings = require('../config/settings');
const { errors } = require('../errors/app-error');
module.exports = (req, _res, next) => {
  const origin = req.get('origin');
  const referer = req.get('referer');
  if (!origin && !referer && settings.api.nodeEnv !== 'production') return next();
  let candidate = origin;
  try {
    if (!candidate && referer) candidate = new URL(referer).origin;
  } catch {
    return next(errors.forbidden('ORIGIN_INVALID', 'Недопустимый источник запроса'));
  }
  if (!settings.api.frontendOrigins.includes(candidate))
    return next(errors.forbidden('ORIGIN_NOT_ALLOWED', 'Недопустимый источник запроса'));
  next();
};
