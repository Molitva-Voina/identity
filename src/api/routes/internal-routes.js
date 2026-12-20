const express = require('express');
const prisma = require('../models');
const { searchCommunityFounders } = require('../../services/user-service');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { requireServiceAuth, requireServiceScope } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { verifyAccessToken } = require('../../services/jwt-service');
const { getAuthorizationContext } = require('../../services/rbac-service');
const metrics = require('../../services/metrics-service');
const { errors } = require('../../errors/app-error');

const router = express.Router();
router.use(requireServiceAuth);

async function contextFor(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: {
        select: {
          displayName: true,
          avatarStorageKey: true,
          churchName: true,
          churchAddress: true,
        },
      },
      preferences: { select: { timezone: true } },
      accountReview: { select: { status: true } },
    },
  });
  if (!user) return null;
  const authorization = await getAuthorizationContext(userId);
  return {
    id: user.id,
    status: user.status,
    accountKind: user.accountKind,
    reviewStatus: user.accountReview?.status,
    profile: user.profile,
    roles: authorization.roles,
    permissions: authorization.permissions,
    authorizationVersion: user.authorizationVersion.toString(),
  };
}

router.post(
  '/auth/introspect',
  requireServiceScope('identity.auth.introspect'),
  validate(validators.introspect),
  async (req, res) => {
    try {
      const claims = verifyAccessToken(req.body.token);
      const userId = BigInt(claims.sub);
      const [user, session] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId } }),
        prisma.authSession.findUnique({ where: { id: claims.sid } }),
      ]);
      const now = new Date();
      const active = Boolean(
        user &&
          session &&
          user.status === 'ACTIVE' &&
          session.userId === userId &&
          session.status === 'ACTIVE' &&
          session.idleExpiresAt > now &&
          session.absoluteExpiresAt > now &&
          claims.sv === user.sessionVersion &&
          session.userSessionVersion === user.sessionVersion,
      );
      if (!active) {
        metrics.increment('identity_introspection_failures_total');
        return res.json(success(req, { active: false }));
      }
      const authorization = await getAuthorizationContext(userId);
      return res.json(
        success(req, {
          active: true,
          claims,
          user: { id: user.id, status: user.status, accountKind: user.accountKind },
          roles: authorization.roles,
          permissions: authorization.permissions,
          authorizationVersion: user.authorizationVersion.toString(),
        }),
      );
    } catch {
      metrics.increment('identity_introspection_failures_total');
      return res.json(success(req, { active: false }));
    }
  },
);

router.get(
  '/users/:userId/context',
  requireServiceScope('identity.users.context.read'),
  validate(validators.userId),
  async (req, res) => {
    const context = await contextFor(BigInt(req.validatedParams.userId));
    if (!context) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    res.json(success(req, context));
  },
);
router.post(
  '/users/context/batch',
  requireServiceScope('identity.users.context.read'),
  validate(validators.batchContext),
  async (req, res) => {
    const data = await Promise.all(req.body.userIds.map((id) => contextFor(BigInt(id))));
    res.json(success(req, data.filter(Boolean)));
  },
);

router.get(
  '/users/community-founders',
  requireServiceScope('identity.users.context.read'),
  validate(validators.communityFounders),
  async (req, res) => res.json(success(req, await searchCommunityFounders(req.validatedQuery))),
);

router.get(
  '/prayer/reviewers',
  requireServiceScope('identity.prayer.reviewers.read'),
  validate(validators.prayerReviewers),
  async (req, res) => {
    const { q, dioceseId, accountKind, page, limit } = req.validatedQuery;
    const now = new Date();
    const where = {
      status: 'ACTIVE',
      ...(accountKind ? { accountKind } : {}),
      OR: [
        { accountKind: 'LAYPERSON', accountReview: { is: { status: 'NOT_REQUIRED' } } },
        { accountKind: { in: ['CLERGY', 'CHURCH'] }, accountReview: { is: { status: 'APPROVED' } } },
      ],
      profile: {
        is: {
          ...(q ? { displayName: { contains: q, mode: 'insensitive' } } : {}),
          ...(dioceseId ? { dioceseId: BigInt(dioceseId) } : {}),
        },
      },
      roleAssignments: {
        some: {
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          role: { isActive: true, permissions: { some: { permission: { code: 'prayer.requests.review' } } } },
        },
      },
    };
    const [users, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          accountKind: true,
          accountReview: { select: { status: true } },
          profile: { select: { displayName: true, avatarStorageKey: true, dioceseId: true } },
        },
        orderBy: { id: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);
    res.json(
      success(
        req,
        users.map((user) => ({
          id: user.id,
          accountKind: user.accountKind,
          reviewStatus: user.accountReview?.status,
          profile: user.profile,
        })),
        { page, limit, total, totalPages: Math.ceil(total / limit) },
      ),
    );
  },
);

router.get(
  '/users/:userId/notification-target',
  requireServiceScope('identity.notifications.target.read'),
  validate(validators.userId),
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await prisma.user.findUnique({
      where: { id: BigInt(req.validatedParams.userId) },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        status: true,
        authorizationVersion: true,
        preferences: { select: { notificationsEnabled: true, locale: true, timezone: true } },
      },
    });
    if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    const enabled = Boolean(
      user.status === 'ACTIVE' && user.email && user.emailVerifiedAt && user.preferences?.notificationsEnabled,
    );
    res.json(
      success(req, {
        userId: user.id,
        enabled,
        channels: enabled ? [{ type: 'email', address: user.email }] : [],
        locale: user.preferences?.locale ?? 'ru',
        timezone: user.preferences?.timezone ?? 'Europe/Moscow',
        authorizationVersion: user.authorizationVersion.toString(),
      }),
    );
  },
);

module.exports = router;
