const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const rateLimit = require('../../middleware/rate-limit');
const originCheck = require('../../middleware/origin-check');
const { authenticateAccessToken, optionalAccessToken, requireActiveUser } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { requestContext, hashToken } = require('../../utils/security');
const { getRefreshCookie, setRefreshCookie, clearRefreshCookie } = require('../../utils/cookies');
const { errors } = require('../../errors/app-error');
const auth = require('../../services/auth-service');
const sessions = require('../../services/session-service');
const settings = require('../../config/settings');

const router = express.Router();
router.post('/register', rateLimit('register'), validate(validators.register), async (req, res) => {
  await auth.registerWithPassword(req.body, requestContext(req));
  res.status(202).json(success(req, { accepted: true }));
});
router.post('/email-verification/request', rateLimit('mail'), validate(validators.emailOnly), async (req, res) => {
  await auth.resendEmailVerification(req.body.email, requestContext(req));
  res.status(202).json(success(req, { accepted: true }));
});
router.post('/email-verification/confirm', validate(validators.token), async (req, res) =>
  res.json(success(req, await auth.verifyEmail(req.body.token, requestContext(req)))),
);
router.post('/login', originCheck, rateLimit('login'), validate(validators.login), async (req, res) => {
  const result = await auth.loginWithPassword(req.body, requestContext(req));
  setRefreshCookie(res, result.refreshToken);
  delete result.refreshToken;
  res.json(success(req, result));
});
router.post('/refresh', originCheck, rateLimit('refresh'), async (req, res) => {
  const raw = getRefreshCookie(req);
  if (!raw) throw errors.unauthorized('REFRESH_TOKEN_REQUIRED', 'Refresh token отсутствует');
  const result = await sessions.rotateRefreshToken(raw, requestContext(req));
  setRefreshCookie(res, result.refreshToken);
  delete result.refreshToken;
  res.json(success(req, result));
});
router.post('/logout', originCheck, optionalAccessToken, async (req, res) => {
  let sessionId = req.auth?.session.id;
  if (!sessionId) {
    const raw = getRefreshCookie(req);
    if (raw)
      sessionId = (await prisma.authSessionToken.findUnique({ where: { tokenHash: hashToken(raw) } }))?.sessionId;
  }
  if (sessionId) await sessions.revokeSession(sessionId, req.auth?.user, 'logout');
  clearRefreshCookie(res);
  res.status(204).end();
});
router.post('/logout-all', authenticateAccessToken, requireActiveUser, async (req, res) => {
  await sessions.revokeAllUserSessions(req.auth.user.id, req.auth.user, 'logout_all');
  clearRefreshCookie(res);
  res.status(204).end();
});
router.get('/session', authenticateAccessToken, (req, res) =>
  res.json(
    success(req, {
      user: { id: req.auth.user.id, status: req.auth.user.status, accountKind: req.auth.user.accountKind },
      session: req.auth.session,
      roles: req.auth.roles,
      permissions: req.auth.permissions,
    }),
  ),
);
router.get('/registration-status', authenticateAccessToken, async (req, res) =>
  res.json(success(req, await auth.registrationStatus(req.auth.user.id))),
);
router.post('/password/forgot', rateLimit('mail'), validate(validators.emailOnly), async (req, res) => {
  await auth.requestPasswordReset(req.body.email, requestContext(req));
  res.status(202).json(success(req, { accepted: true }));
});
router.post('/password/reset', validate(validators.resetPassword), async (req, res) =>
  res.json(success(req, await auth.resetPassword(req.body.token, req.body.password, requestContext(req)))),
);

if (settings.features.oauth) {
  router.get('/providers', (req, res) =>
    res.json(
      success(
        req,
        ['vk', 'yandex'].map((provider) => ({
          provider,
          enabled: Boolean(settings.oauth[provider].clientId),
          startUrl: `/api/v1/auth/oauth/${provider}/start`,
        })),
      ),
    ),
  );
}
module.exports = router;
