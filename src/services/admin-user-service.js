const { assertOtherUser } = require('./moderation-policy');
const prisma = require('../api/models');
const settings = require('../config/settings');
const { normalizeEmail } = require('../utils/security');
const { errors } = require('../errors/app-error');
const { recordAuthEvent } = require('./audit-service');
const { enqueue, enqueueIdentityEvent, enqueueRabbitEvent } = require('./outbox-service');
const { replaceActionToken } = require('./auth-service');
const { assertAdminWillRemain } = require('./rbac-service');
const { validateProfile } = require('./profile-policy');

const userInclude = {
  profile: { include: { diocese: true } },
  preferences: true,
  accountReview: true,
  oauthAccounts: { select: { id: true, provider: true, providerEmail: true, linkedAt: true, lastLoginAt: true } },
  roleAssignments: { include: { role: true }, orderBy: { grantedAt: 'desc' } },
};

function userWhere(filters) {
  const where = {};
  if (filters.status) where.status = filters.status;
  if (filters.accountKind) where.accountKind = filters.accountKind;
  if (filters.email) where.email = { contains: filters.email, mode: 'insensitive' };
  if (filters.displayName)
    where.profile = { is: { displayName: { contains: filters.displayName, mode: 'insensitive' } } };
  if (filters.reviewStatus) where.accountReview = { is: { status: filters.reviewStatus } };
  if (filters.role)
    where.roleAssignments = {
      some: {
        revokedAt: null,
        role: { code: filters.role },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    };
  if (filters.createdFrom || filters.createdTo)
    where.createdAt = {
      ...(filters.createdFrom ? { gte: filters.createdFrom } : {}),
      ...(filters.createdTo ? { lte: filters.createdTo } : {}),
    };
  return where;
}
async function listUsers(filters) {
  const { page, limit, sort, order } = filters;
  const where = userWhere(filters);
  const orderBy = sort === 'displayName' ? { profile: { displayName: order } } : { [sort]: order };
  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      include: { profile: true, accountReview: true },
      skip: (page - 1) * limit,
      take: limit,
      orderBy,
    }),
    prisma.user.count({ where }),
  ]);
  return { items, total };
}
async function getUserDetails(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: userInclude });
  if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
  return user;
}

async function createUserByAdmin(actorId, input, context) {
  const email = normalizeEmail(input.email);
  return prisma.$transaction(async (db) => {
    const baseRole = await db.role.findUnique({ where: { code: 'user' } });
    const profile = await validateProfile(db, input.accountKind, input.profile);
    const user = await db.user.create({
      data: {
        email,
        accountKind: input.accountKind,
        status: 'PENDING',
        profile: { create: profile },
        preferences: { create: input.preferences ?? {} },
        accountReview: { create: { status: input.accountKind === 'LAYPERSON' ? 'NOT_REQUIRED' : 'PENDING' } },
        ...(baseRole ? { roleAssignments: { create: { roleId: baseRole.id, grantedByUserId: actorId } } } : {}),
      },
    });
    const { rawToken } = await replaceActionToken(
      db,
      user.id,
      'ACCOUNT_INVITATION',
      settings.auth.invitationTtlSeconds,
      context,
    );
    await recordAuthEvent(
      {
        userId: user.id,
        actorUserId: actorId,
        eventType: 'USER_CREATED_BY_ADMIN',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      },
      db,
    );
    await enqueue(db, 'mail.account-invitation', {
      userId: user.id.toString(),
      email,
      token: rawToken,
      correlationId: context.requestId,
    });
    await enqueueRabbitEvent(
      db,
      'identity.account.created',
      { userId: user.id.toString(), status: user.status, accountKind: user.accountKind },
      { userId: user.id, correlationId: context.requestId },
    );
    return user;
  });
}
async function updateUserByAdmin(actorId, userId, input) {
  assertOtherUser(actorId, userId);
  return prisma.$transaction(async (db) => {
    const user = await db.user.findUnique({
      where: { id: userId },
      include: { accountReview: true, profile: true },
    });
    if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    const nextAccountKind = input.accountKind ?? user.accountKind;
    const profile =
      input.profile || input.accountKind
        ? await validateProfile(db, nextAccountKind, { ...user.profile, ...(input.profile ?? {}) })
        : null;
    if (input.accountKind && input.accountKind !== user.accountKind) {
      if (user.accountReview?.status === 'APPROVED')
        throw errors.unprocessable('ACCOUNT_KIND_LOCKED', 'Тип проверенного аккаунта нельзя изменить');
      const requiresReview = input.accountKind !== 'LAYPERSON';
      const now = new Date();
      await db.user.update({
        where: { id: userId },
        data: {
          accountKind: input.accountKind,
          ...(requiresReview ? { status: 'PENDING', statusChangedAt: now, sessionVersion: { increment: 1 } } : {}),
        },
      });
      await db.accountReview.upsert({
        where: { userId },
        create: { userId, status: requiresReview ? 'PENDING' : 'NOT_REQUIRED' },
        update: {
          status: requiresReview ? 'PENDING' : 'NOT_REQUIRED',
          submittedAt: now,
          reviewedAt: null,
          reviewedByUserId: null,
          reason: null,
        },
      });
      if (requiresReview) {
        await db.authSession.updateMany({
          where: { userId, status: 'ACTIVE' },
          data: { status: 'REVOKED', revokedAt: now, revokedByUserId: actorId, revokedReason: 'account_kind_changed' },
        });
        await db.authSessionToken.updateMany({
          where: { session: { userId }, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      await enqueueIdentityEvent(db, userId, 'account.state_changed', {
        previousStatus: user.status,
        status: requiresReview ? 'PENDING' : user.status,
        accountKind: input.accountKind,
        reviewStatus: requiresReview ? 'PENDING' : 'NOT_REQUIRED',
      });
    }
    if (profile) await db.userProfile.update({ where: { userId }, data: profile });
    await recordAuthEvent(
      { userId, actorUserId: actorId, eventType: 'USER_UPDATED_BY_ADMIN', metadata: { fields: Object.keys(input) } },
      db,
    );
    return db.user.findUnique({ where: { id: userId }, include: userInclude });
  });
}

async function changeUserStatus(actorId, userId, status, reason, allowRestore = false) {
  assertOtherUser(actorId, userId);
  return prisma.$transaction(async (db) => {
    const user = await db.user.findUnique({
      where: { id: userId },
      include: {
        accountReview: true,
        profile: { select: { avatarStorageKey: true } },
        roleAssignments: {
          where: {
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            role: { code: 'admin', isActive: true },
          },
        },
      },
    });
    if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    if (!allowRestore && user.status === 'DELETED' && status !== 'DELETED')
      throw errors.unprocessable(
        'USER_RESTORE_REQUIRED',
        'Для удалённого пользователя используйте операцию восстановления',
      );
    if (
      status === 'ACTIVE' &&
      (!user.emailVerifiedAt || (user.accountKind !== 'LAYPERSON' && user.accountReview?.status !== 'APPROVED'))
    )
      throw errors.unprocessable('USER_ACTIVATION_INVALID', 'Email или проверка аккаунта не подтверждены');
    if (user.roleAssignments.length && ['BLOCKED', 'DELETED'].includes(status)) await assertAdminWillRemain(db, userId);
    const now = new Date();
    const revoke = ['BLOCKED', 'DELETED'].includes(status);
    const data = {
      status,
      statusChangedAt: now,
      ...(status === 'BLOCKED' ? { blockedAt: now, blockedReason: reason } : { blockedAt: null, blockedReason: null }),
      ...(status === 'DELETED' ? { deletedAt: now, deletedReason: reason } : { deletedAt: null, deletedReason: null }),
      ...(revoke ? { sessionVersion: { increment: 1 } } : {}),
    };
    const updated = await db.user.update({ where: { id: userId }, data });
    if (revoke) {
      await db.authSession.updateMany({
        where: { userId, status: 'ACTIVE' },
        data: {
          status: 'REVOKED',
          revokedAt: now,
          revokedByUserId: actorId,
          revokedReason: `status:${status.toLowerCase()}`,
        },
      });
      await db.authSessionToken.updateMany({
        where: { session: { userId }, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    await recordAuthEvent(
      {
        userId,
        actorUserId: actorId,
        eventType: 'USER_STATUS_CHANGED',
        metadata: { from: user.status, to: status, reason },
      },
      db,
    );
    if (user.status !== status)
      await enqueueIdentityEvent(db, userId, 'account.state_changed', {
        previousStatus: user.status,
        status,
        accountKind: user.accountKind,
        reviewStatus: user.accountReview?.status,
      });
    if (user.status !== 'DELETED' && status === 'DELETED') {
      if (user.profile?.avatarStorageKey) {
        await db.userProfile.update({ where: { userId }, data: { avatarStorageKey: null } });
        await enqueue(db, 'avatar.object-delete', {
          storageKey: user.profile.avatarStorageKey,
          reason: 'account_deleted',
        });
        await enqueueRabbitEvent(db, 'identity.profile.avatar-changed', {
          userId: userId.toString(),
          hasAvatar: false,
        });
      }
      const pendingUploads = await db.avatarUpload.findMany({
        where: { userId, status: 'PENDING' },
        select: { id: true, stagingStorageKey: true },
      });
      if (pendingUploads.length) {
        await db.avatarUpload.updateMany({
          where: { id: { in: pendingUploads.map((upload) => upload.id) }, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        for (const upload of pendingUploads) {
          await enqueue(db, 'avatar.object-delete', {
            storageKey: upload.stagingStorageKey,
            reason: 'account_deleted',
          });
        }
      }
    }
    if (revoke)
      await enqueue(db, 'mail.security-status-changed', {
        userId: userId.toString(),
        email: user.email,
        status,
        reason,
      });
    return updated;
  });
}
const softDeleteUser = (actorId, userId, reason) => changeUserStatus(actorId, userId, 'DELETED', reason);
async function restoreUser(actorId, userId, reason) {
  assertOtherUser(actorId, userId);
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { accountReview: true } });
  if (!user || user.status !== 'DELETED')
    throw errors.unprocessable('USER_RESTORE_INVALID', 'Восстановить можно только удалённого пользователя');
  const status =
    user.emailVerifiedAt && (user.accountKind === 'LAYPERSON' || user.accountReview?.status === 'APPROVED')
      ? 'ACTIVE'
      : 'PENDING';
  return changeUserStatus(actorId, userId, status, reason, true);
}
async function requestUserPasswordReset(actorId, userId, context) {
  assertOtherUser(actorId, userId);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.email) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
  await prisma.$transaction(async (db) => {
    const { rawToken } = await replaceActionToken(
      db,
      userId,
      'PASSWORD_RESET',
      settings.auth.passwordResetTtlSeconds,
      context,
    );
    await recordAuthEvent({ userId, actorUserId: actorId, eventType: 'PASSWORD_RESET_REQUESTED' }, db);
    await enqueue(db, 'mail.password-reset', {
      userId: userId.toString(),
      email: user.email,
      token: rawToken,
      correlationId: context.requestId,
    });
  });
  return { accepted: true };
}

module.exports = {
  listUsers,
  getUserDetails,
  createUserByAdmin,
  updateUserByAdmin,
  changeUserStatus,
  softDeleteUser,
  restoreUser,
  requestUserPasswordReset,
};
