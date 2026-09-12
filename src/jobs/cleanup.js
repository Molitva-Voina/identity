const prisma = require('../api/models');
const { recordAuthEvent } = require('../services/audit-service');
const { enqueue, enqueueIdentityEvent } = require('../services/outbox-service');
const settings = require('../config/settings');
const objectStore = require('../integrations/object-store');
const metrics = require('../services/metrics-service');
async function cleanupExpired() {
  const now = new Date();
  await prisma.$transaction(async (db) => {
    await db.actionToken.updateMany({
      where: { expiresAt: { lte: now }, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const expired = await db.authSession.findMany({
      where: { status: 'ACTIVE', OR: [{ idleExpiresAt: { lte: now } }, { absoluteExpiresAt: { lte: now } }] },
      select: { id: true },
    });
    const ids = expired.map((item) => item.id);
    if (ids.length) {
      await db.authSession.updateMany({
        where: { id: { in: ids } },
        data: { status: 'REVOKED', revokedAt: now, revokedReason: 'expired' },
      });
      await db.authSessionToken.updateMany({
        where: { sessionId: { in: ids }, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    const expiredRoles = await db.userRole.findMany({
      where: { revokedAt: null, expiresAt: { lte: now } },
      select: { id: true, userId: true, roleId: true },
    });
    for (const assignment of expiredRoles) {
      const claimed = await db.userRole.updateMany({
        where: { id: assignment.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: 'expired' },
      });
      if (claimed.count) {
        await recordAuthEvent(
          {
            userId: assignment.userId,
            eventType: 'ROLE_REVOKED',
            metadata: { roleId: assignment.roleId.toString(), reason: 'expired' },
          },
          db,
        );
        await enqueueIdentityEvent(db, assignment.userId, 'account.permissions_changed', { reason: 'role_expired' });
      }
    }
    const retention = new Date(now.getTime() - 180 * 86400 * 1000);
    await db.authSession.deleteMany({ where: { status: { not: 'ACTIVE' }, createdAt: { lt: retention } } });

    const expiredUploads = await db.avatarUpload.findMany({
      where: { status: 'PENDING', expiresAt: { lte: now } },
      select: { id: true, stagingStorageKey: true },
      take: 200,
      orderBy: { expiresAt: 'asc' },
    });
    for (const upload of expiredUploads) {
      const changed = await db.avatarUpload.updateMany({
        where: { id: upload.id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      if (changed.count) {
        await enqueue(db, 'avatar.object-delete', { storageKey: upload.stagingStorageKey, reason: 'expired' });
      }
    }
    if (expiredUploads.length) {
      metrics.increment('identity_avatar_upload_sessions_total', { status: 'expired' }, expiredUploads.length);
    }
    const avatarAuditRetention = new Date(now.getTime() - settings.avatar.auditRetentionDays * 24 * 60 * 60 * 1000);
    await db.avatarUpload.deleteMany({
      where: { status: { in: ['COMMITTED', 'EXPIRED', 'REJECTED'] }, createdAt: { lt: avatarAuditRetention } },
    });
  });

  if (objectStore.configured()) {
    const stagingCutoff = new Date(now.getTime() - settings.avatar.stagingRetentionHours * 60 * 60 * 1000);
    const staleObjects = (await objectStore.listStagingObjects()).filter(
      (item) => item.Key && item.LastModified && item.LastModified < stagingCutoff,
    );
    let orphanCount = 0;
    for (const item of staleObjects) {
      const [session, referenced] = await Promise.all([
        prisma.avatarUpload.findUnique({ where: { stagingStorageKey: item.Key }, select: { id: true } }),
        prisma.userProfile.count({ where: { avatarStorageKey: item.Key } }),
      ]);
      if (session || referenced) continue;
      await prisma.$transaction((db) =>
        enqueue(db, 'avatar.object-delete', { storageKey: item.Key, reason: 'orphaned_staging' }),
      );
      orphanCount += 1;
    }
    metrics.increment('identity_avatar_orphan_staging_detected_total', {}, orphanCount);

    const canonicalCutoff = new Date(now.getTime() - settings.avatar.stagingRetentionHours * 60 * 60 * 1000);
    const staleCanonicalObjects = (await objectStore.listCanonicalObjects()).filter(
      (item) => item.Key && item.LastModified && item.LastModified < canonicalCutoff,
    );
    let canonicalOrphanCount = 0;
    for (const item of staleCanonicalObjects) {
      const [profileReference, committedSession] = await Promise.all([
        prisma.userProfile.count({ where: { avatarStorageKey: item.Key } }),
        prisma.avatarUpload.count({ where: { finalStorageKey: item.Key, status: 'COMMITTED' } }),
      ]);
      if (profileReference || committedSession) continue;
      await prisma.$transaction((db) =>
        enqueue(db, 'avatar.object-delete', { storageKey: item.Key, reason: 'orphaned_canonical' }),
      );
      canonicalOrphanCount += 1;
    }
    metrics.increment('identity_avatar_orphan_canonical_detected_total', {}, canonicalOrphanCount);
  }
}
module.exports = { cleanupExpired };
