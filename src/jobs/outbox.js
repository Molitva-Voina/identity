const prisma = require('../api/models');
const settings = require('../config/settings');
const { decrypt, callbackSignature } = require('../services/outbox-service');
const { signServiceToken } = require('../services/service-token-service');
const metrics = require('../services/metrics-service');
const { logger } = require('../config/logger');
const objectStore = require('../integrations/object-store');
const notifications = require('../integrations/notifications');
const rabbitmq = require('../integrations/rabbitmq-publisher');

const avatarTopics = ['avatar.object-delete', 'media.avatar-delete'];
const integrationTopics = ['identity.integration-event', 'identity.rabbit-event'];

async function deliverLegacy(outboxEvent, payload) {
  const { topic } = outboxEvent;
  if (topic.startsWith('mail.')) {
    await notifications.deliver(outboxEvent, payload);
    metrics.increment('identity_notification_outbox_deliveries_total', { result: 'accepted' });
    return;
  }
  if (avatarTopics.includes(topic)) {
    const referenced = await prisma.userProfile.count({ where: { avatarStorageKey: payload.storageKey } });
    if (referenced) {
      logger.warn({ topic, storageKey: payload.storageKey }, 'Avatar object deletion skipped because it is referenced');
      return;
    }
    try {
      await objectStore.deleteObject(payload.storageKey);
      metrics.increment('identity_avatar_storage_operations_total', { operation: 'delete', result: 'success' });
    } catch (error) {
      metrics.increment('identity_avatar_storage_operations_total', { operation: 'delete', result: 'failure' });
      throw error;
    }
  }
}

async function deliverIntegration(delivery) {
  if (delivery.sink === 'rabbitmq') {
    await rabbitmq.publish(decrypt(delivery.event.payload));
    return;
  }
  const sink = settings.identityEvents.sinks[delivery.sink];
  if (!sink?.enabled || !sink.baseUrl) throw new Error(`Identity event sink ${delivery.sink} is not configured`);
  const envelope = decrypt(delivery.event.payload);
  const outbound =
    delivery.sink === 'community'
      ? mapCommunityEvent(envelope)
      : delivery.sink === 'prayer'
        ? mapPrayerEvent(envelope)
        : envelope;
  if (!outbound) return;
  const rawBody = JSON.stringify(outbound);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  metrics.increment('identity_outbox_delivery_attempts_total', {
    topic: 'identity.integration-event',
    sink: delivery.sink,
  });
  const communityToken =
    delivery.sink === 'community'
      ? signServiceToken({
          audience: settings.outboundServiceAuth.audiences.community,
          scopes: ['community.identity.events.write'],
        })
      : null;
  const headers =
    delivery.sink === 'community'
      ? {
          'content-type': 'application/json',
          authorization: `Bearer ${communityToken}`,
        }
      : {
          'content-type': 'application/json',
          'x-callback-timestamp': timestamp,
          'x-callback-signature': callbackSignature(sink.secret, timestamp, rawBody),
        };
  const response = await fetch(`${sink.baseUrl.replace(/\/+$/, '')}${sink.path}`, {
    method: 'POST',
    headers,
    body: rawBody,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${delivery.sink} callback status ${response.status}`);
}

function mapCommunityEvent(envelope) {
  if (['user.blocked', 'user.deleted', 'user.restored'].includes(envelope.type)) return envelope;
  if (envelope.type !== 'account.state_changed') return null;
  const status = envelope.data?.status;
  const previousStatus = envelope.data?.previousStatus;
  let type;
  if (status === 'BLOCKED') type = 'user.blocked';
  else if (status === 'DELETED') type = 'user.deleted';
  else if (status === 'ACTIVE' && ['BLOCKED', 'DELETED'].includes(previousStatus)) type = 'user.restored';
  if (!type) return null;
  return {
    eventId: envelope.eventId,
    type,
    userId: envelope.userId,
    version: envelope.version,
    occurredAt: envelope.occurredAt,
  };
}

function mapPrayerEvent(envelope) {
  const supported = ['account.blocked', 'account.unblocked', 'account.restored', 'account.deleted'];
  if (supported.includes(envelope.type)) return envelope;
  const base = {
    eventId: envelope.eventId,
    userId: envelope.userId,
    version: envelope.version,
    occurredAt: envelope.occurredAt,
  };
  if (envelope.type === 'account.permissions_changed') return { ...base, type: envelope.type };
  if (envelope.type !== 'account.state_changed') return null;
  const status = envelope.data?.status;
  const previousStatus = envelope.data?.previousStatus;
  let type;
  if (status === 'BLOCKED') type = 'account.blocked';
  else if (status === 'DELETED') type = 'account.deleted';
  else if (status === 'ACTIVE' && previousStatus === 'BLOCKED') type = 'account.unblocked';
  else if (status === 'ACTIVE' && previousStatus === 'DELETED') type = 'account.restored';
  return type ? { ...base, type } : null;
}

async function processLegacy(topic) {
  const now = new Date();
  const stale = new Date(now.getTime() - settings.identityEvents.leaseSeconds * 1000);
  await prisma.outboxEvent.updateMany({
    where: {
      topic,
      status: 'PROCESSING',
      lockedAt: { lt: stale },
    },
    data: { status: 'FAILED', lockedAt: null, availableAt: now, lastError: 'stale_processing_lock' },
  });

  const candidates = await prisma.outboxEvent.findMany({
    where: {
      topic,
      status: { in: ['PENDING', 'FAILED'] },
      availableAt: { lte: now },
    },
    take: 20,
    orderBy: { createdAt: 'asc' },
  });
  for (const item of candidates) {
    const claimed = await prisma.outboxEvent.updateMany({
      where: { id: item.id, status: item.status, attempts: item.attempts },
      data: { status: 'PROCESSING', lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    // The attempt number is incremented atomically and never reused for this id.
    const lease = { id: item.id, status: 'PROCESSING', attempts: item.attempts + 1 };
    try {
      await deliverLegacy(item, decrypt(item.payload));
      await prisma.outboxEvent.updateMany({
        where: lease,
        data: { status: 'SENT', sentAt: new Date(), lockedAt: null, lastError: null },
      });
    } catch (err) {
      if (item.topic.startsWith('mail.')) {
        metrics.increment('identity_notification_outbox_deliveries_total', { result: 'retry' });
      }
      const delay = Math.min(3600, 2 ** Math.min(item.attempts + 1, 10));
      await prisma.outboxEvent.updateMany({
        where: lease,
        data: {
          status: 'FAILED',
          lockedAt: null,
          lastError: String(err.message).slice(0, 2000),
          availableAt: new Date(Date.now() + delay * 1000),
        },
      });
    }
  }
}

async function syncEventStatus(eventId) {
  const deliveries = await prisma.outboxDelivery.findMany({
    where: { eventId },
    select: { status: true, lastError: true },
  });
  if (deliveries.length && deliveries.every((item) => item.status === 'SENT'))
    await prisma.outboxEvent.updateMany({
      where: { id: eventId, status: { not: 'SENT' } },
      data: { status: 'SENT', sentAt: new Date(), lockedAt: null, lastError: null },
    });
  else
    await prisma.outboxEvent.updateMany({
      where: { id: eventId, status: { not: 'SENT' } },
      data: {
        status: 'FAILED',
        lockedAt: null,
        lastError: deliveries.find((item) => item.lastError)?.lastError ?? 'delivery_pending',
      },
    });
}

async function processIntegration() {
  const now = new Date();
  const stale = new Date(now.getTime() - settings.identityEvents.leaseSeconds * 1000);
  await prisma.outboxDelivery.updateMany({
    where: { status: 'PROCESSING', lockedAt: { lt: stale } },
    data: { status: 'FAILED', lockedAt: null, availableAt: now, lastError: 'stale_processing_lock' },
  });

  const candidates = await prisma.outboxDelivery.findMany({
    where: {
      status: { in: ['PENDING', 'FAILED'] },
      attempts: { lt: settings.identityEvents.maxAttempts },
      availableAt: { lte: now },
    },
    include: { event: true },
    take: 40,
    orderBy: { createdAt: 'asc' },
  });
  for (const item of candidates) {
    const claimed = await prisma.outboxDelivery.updateMany({
      where: { id: item.id, status: item.status, attempts: item.attempts },
      data: { status: 'PROCESSING', lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    // The attempt number is incremented atomically and never reused for this id.
    const lease = { id: item.id, status: 'PROCESSING', attempts: item.attempts + 1 };
    let settled;
    try {
      await deliverIntegration(item);
      settled = await prisma.outboxDelivery.updateMany({
        where: lease,
        data: { status: 'SENT', sentAt: new Date(), lockedAt: null, lastError: null },
      });
    } catch (err) {
      metrics.increment('identity_outbox_delivery_failures_total', {
        topic: 'identity.integration-event',
        sink: item.sink,
      });
      const delay = Math.min(3600, 2 ** Math.min(item.attempts + 1, 10));
      settled = await prisma.outboxDelivery.updateMany({
        where: lease,
        data: {
          status: 'FAILED',
          lockedAt: null,
          lastError: String(err.message).slice(0, 2000),
          availableAt: new Date(Date.now() + delay * 1000),
        },
      });
    }
    if (settled.count) await syncEventStatus(item.eventId);
  }
}

// Separate claim limits and leases keep object storage off the mail and event paths.
function processAvatarDeletes() {
  return processLegacy({ in: avatarTopics });
}

function processMail() {
  return processLegacy({ notIn: [...integrationTopics, ...avatarTopics] });
}

async function processOutbox() {
  await Promise.all([processMail(), processAvatarDeletes(), processIntegration()]);
}
module.exports = {
  processOutbox,
  processMail,
  processAvatarDeletes,
  processIntegration,
  deliverIntegration,
  mapCommunityEvent,
  mapPrayerEvent,
};
