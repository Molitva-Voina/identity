const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const audit = require('../../services/audit-service');
const { errors } = require('../../errors/app-error');
const router = express.Router();
router.use(authenticateAccessToken, requireActiveUser, requirePermission('identity.audit.read'));
router.get('/', validate(validators.authEvents), async (req, res) => {
  const q = req.validatedQuery;
  const where = {
    ...(q.userId ? { userId: BigInt(q.userId) } : {}),
    ...(q.actorUserId ? { actorUserId: BigInt(q.actorUserId) } : {}),
    ...(q.sessionId ? { sessionId: q.sessionId } : {}),
    ...(q.eventType ? { eventType: q.eventType } : {}),
    ...(q.success !== undefined ? { success: q.success } : {}),
    ...(q.ipAddress ? { ipAddress: q.ipAddress } : {}),
    ...(q.createdFrom || q.createdTo
      ? {
          createdAt: { ...(q.createdFrom ? { gte: q.createdFrom } : {}), ...(q.createdTo ? { lte: q.createdTo } : {}) },
        }
      : {}),
  };
  const result = await audit.listAuthEvents({ where, page: q.page, limit: q.limit });
  res.json(
    success(req, result.items, {
      page: q.page,
      limit: q.limit,
      total: result.total,
      totalPages: Math.ceil(result.total / q.limit),
    }),
  );
});
router.get('/:eventId', validate(validators.eventId), async (req, res) => {
  const event = await prisma.authEvent.findUnique({ where: { id: BigInt(req.validatedParams.eventId) } });
  if (!event) throw errors.notFound('AUTH_EVENT_NOT_FOUND', 'Событие не найдено');
  res.json(success(req, event));
});
module.exports = router;
