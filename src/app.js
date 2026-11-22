const express = require('express');
const cors = require('cors');
const settings = require('./config/settings');
const prisma = require('./api/models');
const store = require('./integrations/redis/store');
const requestId = require('./middleware/request-id');
const { requestLogger } = require('./config/logger');
const { notFoundHandler, errorHandler } = require('./middleware/error-handler');
const { success } = require('./utils/json');
const { jwks } = require('./services/jwt-service');
const { serviceJwks } = require('./services/service-token-service');
const authRoutes = require('./api/routes/auth-routes');
const oauthRoutes = require('./api/routes/oauth-routes');
const meRoutes = require('./api/routes/me-routes');
const publicUsersRoutes = require('./api/routes/public-users-routes');
const adminUsers = require('./api/routes/admin-users-routes');
const adminReviews = require('./api/routes/admin-reviews-routes');
const adminRbac = require('./api/routes/admin-rbac-routes');
const adminAudit = require('./api/routes/admin-audit-routes');
const dioceses = require('./api/routes/dioceses-routes');
const internalRoutes = require('./api/routes/internal-routes');
const metricsRoutes = require('./api/routes/metrics-routes');
const metrics = require('./services/metrics-service');
const objectStore = require('./integrations/object-store');

const app = express();
if (settings.api.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(requestId, requestLogger, metrics.middleware);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || settings.api.corsOrigins.includes(origin)) return callback(null, true);
      const error = new Error('Origin not allowed');
      error.statusCode = 403;
      error.code = 'CORS_ORIGIN_DENIED';
      callback(error);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
    exposedHeaders: ['X-Request-ID'],
  }),
);
app.use(express.json({ limit: '1mb' }));
app.get('/health', (req, res) => res.json(success(req, { status: 'ok' })));
app.get('/ready', async (req, res) => {
  const checks = { postgres: false, oauthStore: false, objectStorage: false };
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.postgres = true;
  } catch {}
  checks.oauthStore = settings.features.oauth ? await store.ready() : true;
  checks.objectStorage = await objectStore.ready();
  metrics.setReadiness(checks);
  const ready = checks.postgres && checks.oauthStore && checks.objectStorage;
  res.status(ready ? 200 : 503).json(success(req, { status: ready ? 'ready' : 'not_ready', checks }));
});
app.get('/.well-known/jwks.json', (_req, res) => res.json(jwks()));
app.get('/.well-known/service-jwks.json', (_req, res) => res.json(serviceJwks()));
app.use('/metrics', metricsRoutes);
app.use('/api/v1/dioceses', dioceses.publicRouter);
if (!settings.features.oauth) {
  app.use((req, res, next) =>
    req.path === '/api/v1/auth/providers' ||
    /^\/api\/v1\/auth\/oauth(?:\/|$)/.test(req.path) ||
    /^\/api\/v1\/me\/oauth-accounts(?:\/|$)/.test(req.path)
      ? notFoundHandler(req, res, next)
      : next(),
  );
}
if (settings.features.oauth) app.use('/api/v1/auth/oauth', oauthRoutes.authRouter);
app.use('/api/v1/auth', authRoutes);
if (settings.features.oauth) app.use('/api/v1/me/oauth-accounts', oauthRoutes.meRouter);
app.use('/api/v1/me', meRoutes);
app.use('/api/v1/users', publicUsersRoutes);
app.use('/api/v1/admin/users', adminUsers);
app.use('/api/v1/admin/account-reviews', adminReviews);
app.use('/api/v1/admin/auth-events', adminAudit);
app.use('/api/v1/admin/dioceses', dioceses.adminRouter);
app.use('/api/v1/admin', adminRbac);
app.use('/internal/v1', internalRoutes);
app.use(notFoundHandler);
app.use(errorHandler);
module.exports = app;
