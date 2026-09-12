const jwt = require('jsonwebtoken');
const prisma = require('../api/models');
const settings = require('../config/settings');
const { verifyAccessToken } = require('../services/jwt-service');
const { getAuthorizationContext } = require('../services/rbac-service');
const metrics = require('../services/metrics-service');
const { safeEqual } = require('../utils/security');
const { errors } = require('../errors/app-error');

async function authenticateAccessToken(req, _res, next) {
  try {
    const header = req.get('authorization');
    if (!header?.startsWith('Bearer ')) throw errors.unauthorized();
    const claims = verifyAccessToken(header.slice(7));
    if (!claims.sid || !claims.sv || !claims.av || !claims.sub)
      throw errors.unauthorized('AUTH_INVALID', 'Недействительный access token');
    const userId = BigInt(claims.sub);
    const [user, session] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId } }),
      prisma.authSession.findUnique({ where: { id: claims.sid } }),
    ]);
    const now = new Date();
    if (
      !user ||
      !session ||
      session.userId !== userId ||
      session.status !== 'ACTIVE' ||
      session.idleExpiresAt <= now ||
      session.absoluteExpiresAt <= now ||
      user.status === 'BLOCKED' ||
      user.status === 'DELETED' ||
      claims.sv !== user.sessionVersion ||
      session.userSessionVersion !== user.sessionVersion
    )
      throw errors.unauthorized('AUTH_INVALID', 'Сессия недействительна');
    const authorization = await getAuthorizationContext(userId);
    req.auth = { user, session, ...authorization, claims };
    next();
  } catch (err) {
    if (err.statusCode) return next(err);
    if (err instanceof jwt.JsonWebTokenError || err instanceof jwt.TokenExpiredError || err instanceof SyntaxError)
      return next(errors.unauthorized('AUTH_INVALID', 'Недействительный access token'));
    next(err);
  }
}
const optionalAccessToken = async (req, res, next) => {
  req.auth = null;
  return req.get('authorization') ? authenticateAccessToken(req, res, next) : next();
};
const requireActiveUser = (req, _res, next) =>
  req.auth?.user.status === 'ACTIVE' ? next() : next(errors.forbidden('USER_NOT_ACTIVE', 'Аккаунт не активирован'));
const requirePermission = (code) => (req, _res, next) =>
  req.auth?.permissions.includes(code) ? next() : next(errors.forbidden('PERMISSION_REQUIRED', 'Недостаточно прав'));
function serviceScopes(claims) {
  if (Array.isArray(claims.scopes)) return claims.scopes;
  if (typeof claims.scope === 'string') return claims.scope.split(/\s+/).filter(Boolean);
  return [];
}
function verifyServiceToken(token) {
  const decoded = jwt.decode(token, { complete: true });
  const configured = {
    ...Object.fromEntries(
      Object.entries(settings.serviceAuth.publicKeys).map(([kid, key]) => [kid, key.replace(/\\n/g, '\n')]),
    ),
  };
  if (settings.serviceAuth.publicKey) configured[settings.serviceAuth.keyId] = settings.serviceAuth.publicKey;
  if (!decoded?.header?.kid || !configured[decoded.header.kid])
    throw new jwt.JsonWebTokenError('Unknown service signing key');
  const claims = jwt.verify(token, configured[decoded.header.kid], {
    algorithms: ['RS256'],
    issuer: settings.serviceAuth.issuer,
    audience: settings.serviceAuth.audience,
  });
  if (!claims.sub || !claims.iat || !claims.exp || claims.exp - claims.iat > settings.serviceAuth.maxTtlSeconds)
    throw new jwt.JsonWebTokenError('Invalid service token lifetime');
  return { ...claims, scopes: serviceScopes(claims) };
}
function requireServiceAuth(req, _res, next) {
  try {
    const header = req.get('authorization');
    if (!header?.startsWith('Bearer '))
      throw errors.unauthorized('SERVICE_AUTH_REQUIRED', 'Требуется служебная авторизация');
    const token = header.slice(7);
    if (settings.serviceAuth.publicKey || Object.keys(settings.serviceAuth.publicKeys).length)
      req.service = verifyServiceToken(token);
    else if (
      settings.api.nodeEnv !== 'production' &&
      settings.serviceAuth.sharedSecret &&
      safeEqual(token, settings.serviceAuth.sharedSecret)
    )
      req.service = { sub: 'shared-secret-service', scopes: ['*'] };
    else throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Недействительная служебная авторизация');
    next();
  } catch (err) {
    metrics.increment('identity_service_auth_failures_total');
    if (err.statusCode) return next(err);
    next(errors.unauthorized('SERVICE_AUTH_INVALID', 'Недействительная служебная авторизация'));
  }
}
const requireServiceScope = (scope) => (req, _res, next) => {
  if (req.service?.scopes?.includes('*') || req.service?.scopes?.includes(scope)) return next();
  metrics.increment('identity_service_auth_failures_total');
  return next(errors.forbidden('SERVICE_PERMISSION_REQUIRED', 'Недостаточно служебных прав'));
};
module.exports = {
  authenticateAccessToken,
  optionalAccessToken,
  requireActiveUser,
  requirePermission,
  requireServiceAuth,
  requireServiceScope,
  verifyServiceToken,
  serviceScopes,
};
