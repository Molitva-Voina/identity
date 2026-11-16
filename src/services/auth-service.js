const bcrypt = require('bcrypt');
const prisma = require('../api/models');
const settings = require('../config/settings');
const { normalizeEmail, randomToken, hashToken, addSeconds } = require('../utils/security');
const { errors } = require('../errors/app-error');
const { recordAuthEvent } = require('./audit-service');
const { enqueue, enqueueIdentityEvent, enqueueRabbitEvent } = require('./outbox-service');
const sessions = require('./session-service');
const metrics = require('./metrics-service');
const { validateProfile } = require('./profile-policy');

const dummyPasswordHash = bcrypt.hashSync('identity-dummy-password', settings.auth.bcryptCost);
const neutralAccepted = { accepted: true };

async function replaceActionToken(db, userId, tokenType, ttl, context, payload = {}) {
  const now = new Date();
  const rawToken = randomToken(32);
  await db.actionToken.updateMany({
    where: { userId, tokenType, usedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  const token = await db.actionToken.create({
    data: {
      userId,
      tokenType,
      tokenHash: hashToken(rawToken),
      payload,
      requestedIp: context.ipAddress,
      expiresAt: addSeconds(now, ttl),
    },
  });
  return { rawToken, token };
}

async function registerWithPassword(input, context) {
  const email = normalizeEmail(input.email);
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw errors.emailAlreadyRegistered();
  }
  const passwordHash = await bcrypt.hash(input.password, settings.auth.bcryptCost);
  try {
    await prisma.$transaction(async (db) => {
      const userRole = await db.role.findUnique({ where: { code: 'user' } });
      const profile = await validateProfile(db, input.accountKind, input.profile);
      const user = await db.user.create({
        data: {
          email,
          passwordHash,
          accountKind: input.accountKind,
          status: 'PENDING',
          profile: { create: profile },
          preferences: { create: {} },
          consents: {
            create: input.consents.map((consent) => ({
              ...consent,
              acceptedIp: context.ipAddress,
              userAgent: context.userAgent,
            })),
          },
          accountReview: { create: { status: input.accountKind === 'LAYPERSON' ? 'NOT_REQUIRED' : 'PENDING' } },
          ...(userRole ? { roleAssignments: { create: { roleId: userRole.id } } } : {}),
        },
      });
      const { rawToken } = await replaceActionToken(
        db,
        user.id,
        'EMAIL_VERIFICATION',
        settings.auth.emailVerificationTtlSeconds,
        context,
      );
      await recordAuthEvent(
        {
          userId: user.id,
          eventType: 'REGISTRATION',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { accountKind: input.accountKind },
        },
        db,
      );
      await recordAuthEvent(
        {
          userId: user.id,
          eventType: 'EMAIL_VERIFICATION_REQUESTED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        db,
      );
      await enqueue(db, 'mail.email-verification', {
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
    });
  } catch (err) {
    const target = Array.isArray(err.meta?.target) ? err.meta.target : [err.meta?.target];
    const emailConflict = err.code === 'P2002' && target.some((item) => String(item).includes('email'));
    if (!emailConflict) throw err;
    throw errors.emailAlreadyRegistered();
  }
  return neutralAccepted;
}

async function resendEmailVerification(emailInput, context) {
  const email = normalizeEmail(emailInput);
  const user = await prisma.user.findUnique({ where: { email } });
  if (user && !user.emailVerifiedAt && user.status !== 'DELETED')
    await prisma.$transaction(async (db) => {
      const { rawToken } = await replaceActionToken(
        db,
        user.id,
        'EMAIL_VERIFICATION',
        settings.auth.emailVerificationTtlSeconds,
        context,
      );
      await recordAuthEvent(
        {
          userId: user.id,
          eventType: 'EMAIL_VERIFICATION_REQUESTED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        db,
      );
      await enqueue(db, 'mail.email-verification', {
        userId: user.id.toString(),
        email,
        token: rawToken,
        correlationId: context.requestId,
      });
    });
  return neutralAccepted;
}

async function verifyEmail(rawToken, context) {
  const now = new Date();
  const found = await prisma.actionToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { user: { include: { accountReview: true } } },
  });
  if (!found || found.tokenType !== 'EMAIL_VERIFICATION' || found.usedAt || found.revokedAt || found.expiresAt <= now)
    throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен недействителен или истёк');
  return prisma.$transaction(async (db) => {
    const claimed = await db.actionToken.updateMany({
      where: { id: found.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен уже использован');
    const becomesActive = found.user.accountKind === 'LAYPERSON' || found.user.accountReview?.status === 'APPROVED';
    const user = await db.user.update({
      where: { id: found.userId },
      data: { emailVerifiedAt: now, ...(becomesActive ? { status: 'ACTIVE', statusChangedAt: now } : {}) },
    });
    await recordAuthEvent(
      { userId: user.id, eventType: 'EMAIL_VERIFIED', ipAddress: context.ipAddress, userAgent: context.userAgent },
      db,
    );
    if (user.status !== found.user.status)
      await enqueueIdentityEvent(db, user.id, 'account.state_changed', {
        previousStatus: found.user.status,
        status: user.status,
        accountKind: user.accountKind,
        reviewStatus: found.user.accountReview?.status,
      });
    await enqueueRabbitEvent(
      db,
      'identity.account.email-verified',
      { userId: user.id.toString(), status: user.status },
      { userId: user.id, correlationId: context.requestId },
    );
    return { status: user.status, emailVerifiedAt: user.emailVerifiedAt };
  });
}

async function loginWithPassword(input, context) {
  const email = normalizeEmail(input.email);
  const user = await prisma.user.findUnique({ where: { email } });
  const passwordOk = await bcrypt.compare(input.password, user?.passwordHash ?? dummyPasswordHash);
  // The PHP login query admitted only the active account status. Unverified
  // users and clergy/church accounts awaiting review must not receive a
  // session which is rejected only later by protected endpoints.
  if (!user || !user.passwordHash || !passwordOk || user.status !== 'ACTIVE') {
    metrics.increment('identity_login_total', { result: 'failure' });
    await recordAuthEvent({
      userId: user?.id,
      eventType: 'LOGIN_FAILED',
      success: false,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { emailHash: hashToken(email) },
    });
    throw errors.unauthorized('AUTH_INVALID_CREDENTIALS', 'Неверный email или пароль');
  }
  const result = await prisma.$transaction(async (db) => {
    const current = await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const created = await sessions.createSession(db, current, 'PASSWORD', {
      ...context,
      deviceName: input.deviceName,
      clientType: input.clientType,
    });
    await recordAuthEvent(
      {
        userId: current.id,
        sessionId: created.session.id,
        eventType: 'LOGIN_SUCCESS',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      },
      db,
    );
    return { user: current, ...created };
  });
  metrics.increment('identity_login_total', { result: 'success' });
  return {
    ...(await sessions.issueAccess(result.user, result.session)),
    refreshToken: result.rawRefreshToken,
    user: { id: result.user.id, status: result.user.status, accountKind: result.user.accountKind },
  };
}

async function requestPasswordReset(emailInput, context) {
  const email = normalizeEmail(emailInput);
  const user = await prisma.user.findUnique({ where: { email } });
  if (user && user.status !== 'DELETED')
    await prisma.$transaction(async (db) => {
      const { rawToken } = await replaceActionToken(
        db,
        user.id,
        'PASSWORD_RESET',
        settings.auth.passwordResetTtlSeconds,
        context,
      );
      await recordAuthEvent(
        {
          userId: user.id,
          eventType: 'PASSWORD_RESET_REQUESTED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        db,
      );
      await enqueue(db, 'mail.password-reset', {
        userId: user.id.toString(),
        email,
        token: rawToken,
        correlationId: context.requestId,
      });
    });
  return neutralAccepted;
}

async function resetPassword(rawToken, newPassword, context) {
  const now = new Date();
  const found = await prisma.actionToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { user: true },
  });
  if (
    !found ||
    !['PASSWORD_RESET', 'ACCOUNT_INVITATION'].includes(found.tokenType) ||
    found.usedAt ||
    found.revokedAt ||
    found.expiresAt <= now ||
    found.user.status === 'DELETED'
  )
    throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен недействителен или истёк');
  const passwordHash = await bcrypt.hash(newPassword, settings.auth.bcryptCost);
  return prisma.$transaction(async (db) => {
    const claimed = await db.actionToken.updateMany({
      where: { id: found.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) throw errors.unprocessable('ACTION_TOKEN_INVALID', 'Токен уже использован');
    const invitation = found.tokenType === 'ACCOUNT_INVITATION';
    const review = invitation ? await db.accountReview.findUnique({ where: { userId: found.userId } }) : null;
    const activateInvitation = invitation && (found.user.accountKind === 'LAYPERSON' || review?.status === 'APPROVED');
    const user = await db.user.update({
      where: { id: found.userId },
      data: {
        passwordHash,
        sessionVersion: { increment: 1 },
        ...(invitation
          ? { emailVerifiedAt: now, status: activateInvitation ? 'ACTIVE' : 'PENDING', statusChangedAt: now }
          : {}),
      },
    });
    await db.authSession.updateMany({
      where: { userId: user.id, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: now, revokedReason: 'password_reset' },
    });
    await db.authSessionToken.updateMany({
      where: { session: { userId: user.id }, revokedAt: null },
      data: { revokedAt: now },
    });
    await recordAuthEvent(
      {
        userId: user.id,
        eventType: 'PASSWORD_RESET_COMPLETED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      },
      db,
    );
    if (invitation && user.status !== found.user.status)
      await enqueueIdentityEvent(db, user.id, 'account.state_changed', {
        previousStatus: found.user.status,
        status: user.status,
        accountKind: user.accountKind,
        reviewStatus: review?.status,
      });
    if (invitation)
      await enqueueRabbitEvent(
        db,
        'identity.account.email-verified',
        { userId: user.id.toString(), status: user.status },
        { userId: user.id, correlationId: context.requestId },
      );
    return { changed: true };
  });
}

async function changePassword(userId, currentPassword, newPassword, context) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.passwordHash || !(await bcrypt.compare(currentPassword, user.passwordHash)))
    throw errors.unauthorized('AUTH_INVALID_CREDENTIALS', 'Неверный текущий пароль');
  const passwordHash = await bcrypt.hash(newPassword, settings.auth.bcryptCost);
  const now = new Date();
  await prisma.$transaction(async (db) => {
    await db.user.update({ where: { id: userId }, data: { passwordHash, sessionVersion: { increment: 1 } } });
    await db.authSession.updateMany({
      where: { userId, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: now, revokedReason: 'password_change' },
    });
    await db.authSessionToken.updateMany({ where: { session: { userId }, revokedAt: null }, data: { revokedAt: now } });
    await recordAuthEvent(
      { userId, eventType: 'PASSWORD_CHANGED', ipAddress: context.ipAddress, userAgent: context.userAgent },
      db,
    );
  });
  return { changed: true };
}

async function registrationStatus(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { accountReview: true } });
  if (!user) throw errors.notFound();
  return {
    status: user.status,
    emailVerified: Boolean(user.emailVerifiedAt),
    accountKind: user.accountKind,
    review: user.accountReview,
  };
}

module.exports = {
  registerWithPassword,
  resendEmailVerification,
  verifyEmail,
  loginWithPassword,
  requestPasswordReset,
  resetPassword,
  changePassword,
  registrationStatus,
  replaceActionToken,
};
