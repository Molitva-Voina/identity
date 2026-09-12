const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { requestContext } = require('../../utils/security');
const { errors } = require('../../errors/app-error');
const users = require('../../services/user-service');
const avatars = require('../../services/avatar-service');
const auth = require('../../services/auth-service');
const sessions = require('../../services/session-service');
const rateLimit = require('../../middleware/rate-limit');
const originCheck = require('../../middleware/origin-check');

const router = express.Router();
router.post('/email/change-confirm', validate(validators.token), async (req, res) =>
  res.json(success(req, await users.confirmEmailChange(req.body.token, requestContext(req)))),
);
router.use(authenticateAccessToken);
router.get('/', requirePermission('identity.profile.read_self'), async (req, res) =>
  res.json(success(req, await users.getCurrentUser(req.auth.user.id, req.auth.user.status !== 'ACTIVE'))),
);
router.patch(
  '/profile',
  requirePermission('identity.profile.update_self'),
  validate(validators.profilePatch),
  async (req, res) => res.json(success(req, await users.updateProfile(req.auth.user.id, req.body))),
);
router.patch(
  '/preferences',
  requireActiveUser,
  requirePermission('identity.profile.update_self'),
  validate(validators.preferencesPatch),
  async (req, res) => res.json(success(req, await users.updatePreferences(req.auth.user.id, req.body))),
);
router.post('/password/change', requireActiveUser, validate(validators.changePassword), async (req, res) =>
  res.json(
    success(
      req,
      await auth.changePassword(req.auth.user.id, req.body.currentPassword, req.body.newPassword, requestContext(req)),
    ),
  ),
);
router.post('/email/change-request', requireActiveUser, validate(validators.emailChange), async (req, res) => {
  await users.requestEmailChange(req.auth.user.id, req.body.email, requestContext(req));
  res.status(202).json(success(req, { accepted: true }));
});
router.get('/sessions', requireActiveUser, requirePermission('identity.sessions.manage_self'), async (req, res) =>
  res.json(success(req, await sessions.listUserSessions(req.auth.user.id))),
);
router.delete(
  '/sessions/:sessionId',
  requireActiveUser,
  requirePermission('identity.sessions.manage_self'),
  validate(validators.sessionId),
  async (req, res) => {
    const session = await prisma.authSession.findFirst({
      where: { id: req.validatedParams.sessionId, userId: req.auth.user.id },
    });
    if (!session) throw errors.notFound('SESSION_NOT_FOUND', 'Сессия не найдена');
    await sessions.revokeSession(session.id, req.auth.user, 'user_revoked');
    res.status(204).end();
  },
);
router.delete('/sessions', requireActiveUser, requirePermission('identity.sessions.manage_self'), async (req, res) => {
  await sessions.revokeAllUserSessions(
    req.auth.user.id,
    req.auth.user,
    'user_revoked_others',
    req.auth.session.id,
    false,
  );
  res.status(204).end();
});
router.get('/consents', requireActiveUser, async (req, res) =>
  res.json(success(req, await users.listConsents(req.auth.user.id))),
);
router.post('/consents', requireActiveUser, validate(validators.consentCreate), async (req, res) =>
  res.status(201).json(success(req, await users.recordConsent(req.auth.user.id, req.body, requestContext(req)))),
);
router.delete('/consents/:consentId', requireActiveUser, validate(validators.consentId), async (req, res) =>
  res.json(
    success(
      req,
      await users.revokeConsent(req.auth.user.id, BigInt(req.validatedParams.consentId), requestContext(req)),
    ),
  ),
);
router.get('/account-review', async (req, res) =>
  res.json(success(req, await users.getAccountReview(req.auth.user.id))),
);
router.post('/account-review/resubmit', validate(validators.reviewResubmit), async (req, res) =>
  res.json(success(req, await users.resubmitAccountReview(req.auth.user.id, req.body.profile))),
);
router.post(
  '/avatar/upload-url',
  requireActiveUser,
  requirePermission('identity.profile.update_self'),
  originCheck,
  rateLimit('avatar'),
  validate(validators.avatarUpload, {
    code: 'AVATAR_UPLOAD_INVALID',
    message: 'Некорректные параметры загрузки аватара',
  }),
  async (req, res) =>
    res.json(success(req, await avatars.createAvatarUpload(req.auth.user.id, req.body, { requestId: req.id }))),
);
router.put(
  '/avatar',
  requireActiveUser,
  requirePermission('identity.profile.update_self'),
  originCheck,
  rateLimit('avatar'),
  validate(validators.avatarSet, {
    code: 'AVATAR_UPLOAD_INVALID',
    message: 'Некорректный идентификатор загрузки аватара',
  }),
  async (req, res) =>
    res.json(success(req, await avatars.commitAvatar(req.auth.user.id, req.body.uploadId, { requestId: req.id }))),
);
router.delete(
  '/avatar',
  requireActiveUser,
  requirePermission('identity.profile.update_self'),
  originCheck,
  rateLimit('avatar'),
  async (req, res) => {
    await avatars.deleteAvatar(req.auth.user.id, { requestId: req.id });
    res.status(204).end();
  },
);

module.exports = router;
