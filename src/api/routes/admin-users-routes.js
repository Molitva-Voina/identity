const { assertOtherUser } = require('../../services/moderation-policy');
const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { requestContext } = require('../../utils/security');
const admin = require('../../services/admin-user-service');
const sessions = require('../../services/session-service');
const { errors } = require('../../errors/app-error');

const router = express.Router();
router.use(authenticateAccessToken, requireActiveUser);
router.get('/', requirePermission('identity.users.read'), validate(validators.adminUsers), async (req, res) => {
  const result = await admin.listUsers(req.validatedQuery);
  const { page, limit } = req.validatedQuery;
  res.json(
    success(req, result.items, { page, limit, total: result.total, totalPages: Math.ceil(result.total / limit) }),
  );
});
router.post('/', requirePermission('identity.users.create'), validate(validators.adminCreateUser), async (req, res) =>
  res.status(201).json(success(req, await admin.createUserByAdmin(req.auth.user.id, req.body, requestContext(req)))),
);
router.get('/:userId', requirePermission('identity.users.read'), validate(validators.userId), async (req, res) =>
  res.json(success(req, await admin.getUserDetails(BigInt(req.validatedParams.userId)))),
);
router.patch(
  '/:userId',
  requirePermission('identity.users.update'),
  validate(validators.adminUpdateUser),
  async (req, res) =>
    res.json(
      success(req, await admin.updateUserByAdmin(req.auth.user.id, BigInt(req.validatedParams.userId), req.body)),
    ),
);
router.patch(
  '/:userId/status',
  requirePermission('identity.users.status_manage'),
  validate(validators.statusChange),
  async (req, res) =>
    res.json(
      success(
        req,
        await admin.changeUserStatus(
          req.auth.user.id,
          BigInt(req.validatedParams.userId),
          req.body.status,
          req.body.reason,
        ),
      ),
    ),
);
router.delete(
  '/:userId',
  requirePermission('identity.users.status_manage'),
  validate(validators.reason),
  async (req, res) => {
    await admin.softDeleteUser(req.auth.user.id, BigInt(req.validatedParams.userId), req.body.reason);
    res.status(204).end();
  },
);
router.post(
  '/:userId/restore',
  requirePermission('identity.users.status_manage'),
  validate(validators.reason),
  async (req, res) =>
    res.json(
      success(req, await admin.restoreUser(req.auth.user.id, BigInt(req.validatedParams.userId), req.body.reason)),
    ),
);
router.post(
  '/:userId/password-reset',
  requirePermission('identity.users.update'),
  validate(validators.userId),
  async (req, res) => {
    await admin.requestUserPasswordReset(req.auth.user.id, BigInt(req.validatedParams.userId), requestContext(req));
    res.status(202).json(success(req, { accepted: true }));
  },
);
router.get(
  '/:userId/sessions',
  requirePermission('identity.sessions.revoke_any'),
  validate(validators.userId),
  async (req, res) => res.json(success(req, await sessions.listUserSessions(BigInt(req.validatedParams.userId)))),
);
router.delete(
  '/:userId/sessions/:sessionId',
  requirePermission('identity.sessions.revoke_any'),
  validate(validators.userSession),
  async (req, res) => {
    assertOtherUser(req.auth.user.id, req.validatedParams.userId);
    const session = await prisma.authSession.findFirst({
      where: { id: req.validatedParams.sessionId, userId: BigInt(req.validatedParams.userId) },
    });
    if (!session) throw errors.notFound('SESSION_NOT_FOUND', 'Сессия не найдена');
    await sessions.revokeSession(session.id, req.auth.user, 'admin_revoked');
    res.status(204).end();
  },
);
router.delete(
  '/:userId/sessions',
  requirePermission('identity.sessions.revoke_any'),
  validate(validators.userId),
  async (req, res) => {
    assertOtherUser(req.auth.user.id, req.validatedParams.userId);
    await sessions.revokeAllUserSessions(BigInt(req.validatedParams.userId), req.auth.user, 'admin_revoked_all');
    res.status(204).end();
  },
);
module.exports = router;
