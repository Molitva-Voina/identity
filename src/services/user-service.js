const prisma = require('../api/models');
const settings = require('../config/settings');
const { normalizeEmail, hashToken } = require('../utils/security');
const { errors } = require('../errors/app-error');
const { recordAuthEvent } = require('./audit-service');
const { enqueue, enqueueIdentityEvent } = require('./outbox-service');
const { replaceActionToken } = require('./auth-service');
const { getAuthorizationContext } = require('./rbac-service');
const { withAvatarUrl } = require('./avatar-service');
const { validateProfile } = require('./profile-policy');

async function getCurrentUser(userId, restricted = false) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { profile: { include: { diocese: true } }, preferences: true, accountReview: true },
  });
  if (!user) throw errors.notFound();
  const [authorization, profile] = await Promise.all([getAuthorizationContext(userId), withAvatarUrl(user.profile)]);
  if (restricted)
    return {
      id: user.id,
      status: user.status,
      accountKind: user.accountKind,
      profile,
      accountReview: user.accountReview,
      authorizationVersion: user.authorizationVersion,
      roles: authorization.roles,
      permissions: authorization.permissions,
    };
  return { ...user, profile, ...authorization };
}
async function searchCommunityFounders({ q, after }) {
  const limit = 200;
  const contains = { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' };
  const rows = await prisma.user.findMany({
    where: {
      ...(after ? { id: { gt: BigInt(after) } } : {}),
      status: 'ACTIVE',
      accountKind: { in: ['CLERGY', 'CHURCH'] },
      profile: { is: { OR: [{ displayName: contains }, { churchName: contains }] } },
    },
    select: { id: true, accountKind: true, profile: { select: { displayName: true, churchName: true } } },
    orderBy: { id: 'asc' },
    take: limit + 1,
  });
  const term = q.toLocaleLowerCase('ru');
  const items = rows.slice(0, limit).map(({ id, accountKind, profile }) => {
    const { displayName, churchName } = profile;
    let name = displayName;
    if (churchName && !displayName.toLocaleLowerCase('ru').includes(term)) {
      name = accountKind === 'CHURCH' ? churchName : `${displayName} (${churchName})`;
    }
    return { id: String(id), name };
  });
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

async function getPublicProfile(userId) {
  const user = await prisma.user.findFirst({
    where: { id: userId, status: 'ACTIVE' },
    select: {
      id: true,
      accountKind: true,
      profile: { include: { diocese: true } },
      accountReview: { select: { status: true } },
    },
  });
  if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
  const profile = await withAvatarUrl(user.profile);
  return {
    id: String(user.id),
    accountKind: user.accountKind,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl,
    churchName: profile.churchName || null,
    churchAddress: profile.churchAddress || null,
    diocese: profile.diocese ? { id: String(profile.diocese.id), name: profile.diocese.name } : null,
    verified: user.accountReview?.status === 'APPROVED',
  };
}
const updateProfile = (userId, input) =>
  prisma.$transaction(async (db) => {
    const user = await db.user.findUnique({ where: { id: userId }, include: { profile: true } });
    if (!user) throw errors.notFound('USER_NOT_FOUND', 'Пользователь не найден');
    const profile = await validateProfile(db, user.accountKind, { ...user.profile, ...input });
    return withAvatarUrl(await db.userProfile.update({ where: { userId }, data: profile, include: { diocese: true } }));
  });
const updatePreferences = (userId, input) => prisma.userPreference.update({ where: { userId }, data: input });

async function requestEmailChange(userId, newEmailInput, context) {
  const newEmail = normalizeEmail(newEmailInput);
  const existing = await prisma.user.findUnique({ where: { email: newEmail } });
  if (existing && existing.id !== userId) throw errors.conflict('EMAIL_ALREADY_USED', 'Email уже используется');
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw errors.notFound();
  await prisma.$transaction(async (db) => {
    const { rawToken } = await replaceActionToken(
      db,
      userId,
      'EMAIL_CHANGE',
      settings.auth.emailChangeTtlSeconds,
      context,
      { newEmail },
    );
    await recordAuthEvent(
      {
        userId,
        eventType: 'EMAIL_CHANGE_REQUESTED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { newEmailHash: hashToken(newEmail) },
      },
      db,
    );
    await enqueue(db, 'mail.email-change', {
      userId: userId.toString(),
      email: newEmail,
      token: rawToken,
      correlationId: context.requestId,
    });
  });
  return { accepted: true };
}
async function confirmEmailChange(rawToken, context) {
  const now = new Date();
  const found = await prisma.actionToken.findUnique({ where: { tokenHash: hashToken(rawToken) } });
  if (
    !found ||
    found.tokenType !== 'EMAIL_CHANGE' ||
    found.usedAt ||
    found.revokedAt ||
    found.expiresAt <= now ||
    !found.payload?.newEmail
  )
    throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен недействителен или истёк');
  return prisma.$transaction(async (db) => {
    const claimed = await db.actionToken.updateMany({
      where: { id: found.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен уже использован');
    const user = await db.user.update({
      where: { id: found.userId },
      data: { email: normalizeEmail(found.payload.newEmail), emailVerifiedAt: now, sessionVersion: { increment: 1 } },
    });
    await db.authSession.updateMany({
      where: { userId: user.id, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: now, revokedReason: 'email_change' },
    });
    await db.authSessionToken.updateMany({
      where: { session: { userId: user.id }, revokedAt: null },
      data: { revokedAt: now },
    });
    await recordAuthEvent(
      { userId: user.id, eventType: 'EMAIL_CHANGED', ipAddress: context.ipAddress, userAgent: context.userAgent },
      db,
    );
    return { changed: true };
  });
}
const listConsents = (userId) => prisma.userConsent.findMany({ where: { userId }, orderBy: { acceptedAt: 'desc' } });
async function recordConsent(userId, input, context) {
  return prisma.$transaction(async (db) => {
    const consent = await db.userConsent.create({
      data: { userId, ...input, acceptedIp: context.ipAddress, userAgent: context.userAgent },
    });
    await recordAuthEvent(
      {
        userId,
        eventType: 'CONSENT_ACCEPTED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { documentCode: input.documentCode, documentVersion: input.documentVersion },
      },
      db,
    );
    return consent;
  });
}
async function revokeConsent(userId, consentId, context) {
  return prisma.$transaction(async (db) => {
    const consent = await db.userConsent.findFirst({ where: { id: consentId, userId } });
    if (!consent) throw errors.notFound('CONSENT_NOT_FOUND', 'Согласие не найдено');
    if (consent.revokedAt) return consent;
    const updated = await db.userConsent.update({ where: { id: consentId }, data: { revokedAt: new Date() } });
    await recordAuthEvent(
      {
        userId,
        eventType: 'CONSENT_REVOKED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { consentId: consentId.toString() },
      },
      db,
    );
    return updated;
  });
}
async function getAccountReview(userId) {
  const review = await prisma.accountReview.findUnique({
    where: { userId },
    include: { user: { select: { status: true, emailVerifiedAt: true, accountKind: true } } },
  });
  if (!review) throw errors.notFound('ACCOUNT_REVIEW_NOT_FOUND', 'Проверка не требуется');
  return review;
}
async function resubmitAccountReview(userId, profileChanges) {
  return prisma.$transaction(async (db) => {
    const review = await db.accountReview.findUnique({
      where: { userId },
      include: { user: { include: { profile: true } } },
    });
    if (!review || review.status !== 'REJECTED')
      throw errors.unprocessable('REVIEW_RESUBMIT_INVALID', 'Повторная отправка доступна только после отклонения');
    const profile = await validateProfile(db, review.user.accountKind, {
      ...review.user.profile,
      ...(profileChanges ?? {}),
    });
    if (profileChanges && Object.keys(profileChanges).length)
      await db.userProfile.update({ where: { userId }, data: profile });
    const updated = await db.accountReview.update({
      where: { userId },
      data: { status: 'PENDING', submittedAt: new Date(), reviewedAt: null, reviewedByUserId: null, reason: null },
    });
    await recordAuthEvent({ userId, eventType: 'ACCOUNT_REVIEW_SUBMITTED' }, db);
    await enqueueIdentityEvent(db, userId, 'account.state_changed', {
      previousStatus: review.user.status,
      status: review.user.status,
      accountKind: review.user.accountKind,
      reviewStatus: 'PENDING',
    });
    return updated;
  });
}

module.exports = {
  getCurrentUser,
  searchCommunityFounders,
  getPublicProfile,
  updateProfile,
  updatePreferences,
  requestEmailChange,
  confirmEmailChange,
  listConsents,
  recordConsent,
  revokeConsent,
  getAccountReview,
  resubmitAccountReview,
};
