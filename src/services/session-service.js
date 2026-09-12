const prisma = require('../api/models');
const settings = require('../config/settings');
const { randomToken, hashToken, addSeconds } = require('../utils/security');
const { getAuthorizationContext } = require('./rbac-service');
const { recordAuthEvent } = require('./audit-service');
const { signAccessToken } = require('./jwt-service');
const { errors } = require('../errors/app-error');
const metrics = require('./metrics-service');

async function createSession(db, user, authMethod, context, oauthAccountId = null) {
  const now = new Date();
  const absoluteExpiresAt = addSeconds(now, settings.auth.absoluteTtlSeconds);
  const idleExpiresAt = new Date(Math.min(addSeconds(now, settings.auth.idleTtlSeconds), absoluteExpiresAt));
  const rawRefreshToken = randomToken(48);
  const session = await db.authSession.create({
    data: {
      userId: user.id,
      oauthAccountId,
      authMethod,
      userSessionVersion: user.sessionVersion,
      clientType: context.clientType ?? 'web',
      deviceName: context.deviceName,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      idleExpiresAt,
      absoluteExpiresAt,
    },
  });
  await db.authSessionToken.create({
    data: { sessionId: session.id, tokenHash: hashToken(rawRefreshToken), expiresAt: idleExpiresAt },
  });
  await recordAuthEvent(
    {
      userId: user.id,
      sessionId: session.id,
      eventType: 'SESSION_CREATED',
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    },
    db,
  );
  return { session, rawRefreshToken };
}
async function issueAccess(user, session, db = prisma) {
  const authz = await getAuthorizationContext(user.id, db);
  return {
    accessToken: signAccessToken({ user, session, ...authz }),
    expiresIn: settings.auth.accessTtlSeconds,
    tokenType: 'Bearer',
    ...authz,
  };
}

async function compromiseToken(token, context) {
  metrics.increment('identity_refresh_reuse_total');
  return prisma.$transaction(async (db) => {
    const fresh = await db.authSessionToken.findUnique({
      where: { id: token.id },
      include: { session: { include: { user: true } } },
    });
    if (!fresh) return;
    const now = new Date();
    await db.authSessionToken.update({ where: { id: fresh.id }, data: { reuseDetectedAt: now } });
    await db.authSession.updateMany({
      where: { id: fresh.sessionId },
      data: { status: 'COMPROMISED', revokedAt: now, revokedReason: 'refresh_token_reuse' },
    });
    await db.authSessionToken.updateMany({
      where: { sessionId: fresh.sessionId, revokedAt: null },
      data: { revokedAt: now },
    });
    const user = await db.user.update({
      where: { id: fresh.session.userId },
      data: { sessionVersion: { increment: 1 } },
    });
    await db.authSession.updateMany({
      where: { userId: user.id, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedAt: now, revokedReason: 'refresh_token_reuse' },
    });
    await db.authSessionToken.updateMany({
      where: { session: { userId: user.id }, revokedAt: null },
      data: { revokedAt: now },
    });
    await recordAuthEvent(
      {
        userId: user.id,
        sessionId: fresh.sessionId,
        eventType: 'SESSION_COMPROMISED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      },
      db,
    );
  });
}

async function rotateRefreshToken(rawToken, context) {
  const token = await prisma.authSessionToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { session: { include: { user: true } } },
  });
  if (!token) throw errors.unauthorized('REFRESH_TOKEN_INVALID', 'Недействительный refresh token');
  if (token.usedAt || token.reuseDetectedAt) {
    await compromiseToken(token, context);
    throw errors.unauthorized('REFRESH_TOKEN_REUSED', 'Обнаружено повторное использование refresh token');
  }
  const now = new Date();
  const session = token.session;
  const user = session.user;
  if (
    token.revokedAt ||
    token.expiresAt <= now ||
    session.status !== 'ACTIVE' ||
    session.idleExpiresAt <= now ||
    session.absoluteExpiresAt <= now ||
    user.status === 'BLOCKED' ||
    user.status === 'DELETED' ||
    session.userSessionVersion !== user.sessionVersion
  )
    throw errors.unauthorized('REFRESH_TOKEN_INVALID', 'Недействительный refresh token');
  const nextRaw = randomToken(48);
  try {
    const result = await prisma.$transaction(async (db) => {
      const claimed = await db.authSessionToken.updateMany({
        where: { id: token.id, usedAt: null, revokedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw errors.conflict('REFRESH_TOKEN_RACE', 'Refresh token уже использован');
      const idleExpiresAt = new Date(
        Math.min(addSeconds(now, settings.auth.idleTtlSeconds), session.absoluteExpiresAt),
      );
      const updatedSession = await db.authSession.update({
        where: { id: session.id },
        data: { lastSeenAt: now, idleExpiresAt },
      });
      await db.authSessionToken.create({
        data: {
          sessionId: session.id,
          parentTokenId: token.id,
          tokenHash: hashToken(nextRaw),
          expiresAt: idleExpiresAt,
        },
      });
      await recordAuthEvent(
        {
          userId: user.id,
          sessionId: session.id,
          eventType: 'SESSION_REFRESHED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        db,
      );
      return updatedSession;
    });
    return { ...(await issueAccess(user, result)), refreshToken: nextRaw, session: result };
  } catch (err) {
    if (err.code === 'REFRESH_TOKEN_RACE' || err.code === 'P2002') {
      await compromiseToken(token, context);
      throw errors.unauthorized('REFRESH_TOKEN_REUSED', 'Обнаружено повторное использование refresh token');
    }
    throw err;
  }
}

async function revokeSession(sessionId, actor, reason = 'logout') {
  return prisma.$transaction(async (db) => {
    const session = await db.authSession.findUnique({ where: { id: sessionId } });
    if (!session) return null;
    const now = new Date();
    if (session.status === 'ACTIVE') {
      await db.authSession.update({
        where: { id: sessionId },
        data: { status: 'REVOKED', revokedAt: now, revokedByUserId: actor?.id, revokedReason: reason },
      });
      await db.authSessionToken.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: now } });
      await recordAuthEvent(
        {
          userId: session.userId,
          actorUserId: actor?.id,
          sessionId,
          eventType: 'SESSION_REVOKED',
          metadata: { reason },
        },
        db,
      );
    }
    return session;
  });
}
async function revokeAllUserSessions(
  userId,
  actor,
  reason = 'logout_all',
  exceptSessionId = null,
  incrementVersion = true,
) {
  return prisma.$transaction(async (db) => {
    const now = new Date();
    if (incrementVersion) await db.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
    const where = { userId, status: 'ACTIVE', ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) };
    const sessions = await db.authSession.findMany({ where, select: { id: true } });
    const ids = sessions.map((item) => item.id);
    if (ids.length) {
      await db.authSession.updateMany({
        where: { id: { in: ids } },
        data: { status: 'REVOKED', revokedAt: now, revokedByUserId: actor?.id, revokedReason: reason },
      });
      await db.authSessionToken.updateMany({
        where: { sessionId: { in: ids }, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    return ids.length;
  });
}
const listUserSessions = (userId) =>
  prisma.authSession.findMany({
    where: { userId },
    orderBy: { lastSeenAt: 'desc' },
    select: {
      id: true,
      authMethod: true,
      status: true,
      clientType: true,
      deviceName: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      lastSeenAt: true,
      idleExpiresAt: true,
      absoluteExpiresAt: true,
      revokedAt: true,
      revokedReason: true,
    },
  });

module.exports = {
  createSession,
  issueAccess,
  rotateRefreshToken,
  revokeSession,
  revokeAllUserSessions,
  listUserSessions,
};
