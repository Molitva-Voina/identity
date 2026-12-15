const prisma = require('../api/models');
const { recordAuthEvent } = require('../services/audit-service');
const { enqueue, enqueueIdentityEvent } = require('../services/outbox-service');
const settings = require('../config/settings');
const objectStore = require('../integrations/object-store');
const metrics = require('../services/metrics-service');
async function expireSessions() {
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
    const retention = new Date(now.getTime() - 180 * 86400 * 1000);
    await db.authSession.deleteMany({ where: { status: { not: 'ACTIVE' }, createdAt: { lt: retention } } });
  });
}
async function expireRoles() {
  const now = new Date();
  await prisma.$transaction(async (db) => {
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
  });
}
async function expireUploads() {
  const now = new Date();
  await prisma.$transaction(async (db) => {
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
}

async function auditAvatars() {
  if (!objectStore.configured()) return;
  const cutoff = new Date(Date.now() - settings.avatar.stagingRetentionHours * 3600000);
  for (const [kind, pages, field] of [
    ['staging', objectStore.listStagingObjects(), 'stagingStorageKey'],
    ['canonical', objectStore.listCanonicalObjects(), 'finalStorageKey'],
  ]) {
    for await (const page of pages) {
      const keys = page
        .filter((item) => item.Key && item.LastModified && item.LastModified < cutoff)
        .map((item) => item.Key);
      if (!keys.length) continue;
      const [profiles, uploads] = await Promise.all([
        prisma.userProfile.findMany({ where: { avatarStorageKey: { in: keys } }, select: { avatarStorageKey: true } }),
        prisma.avatarUpload.findMany({
          where: { [field]: { in: keys }, ...(kind === 'canonical' ? { status: 'COMMITTED' } : {}) },
          select: { [field]: true },
        }),
      ]);
      const used = new Set([...profiles.map((row) => row.avatarStorageKey), ...uploads.map((row) => row[field])]);
      let count = 0;
      for (const storageKey of keys) {
        if (used.has(storageKey)) continue;
        await prisma.$transaction((db) =>
          enqueue(db, 'avatar.object-delete', { storageKey, reason: `orphaned_${kind}` }),
        );
        count += 1;
      }
      metrics.increment(`identity_avatar_orphan_${kind}_detected_total`, {}, count);
    }
  }
}

async function cleanupExpired() {
  await Promise.all([expireSessions(), expireRoles(), expireUploads()]);
  await auditAvatars();
}
module.exports = { cleanupExpired, expireSessions, expireRoles, expireUploads, auditAvatars };
