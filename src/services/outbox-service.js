const { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, createHmac } = require('node:crypto');
const prisma = require('../api/models');
const settings = require('../config/settings');

const key = createHash('sha256')
  .update(settings.outbox.encryptionKey ?? 'identity-development-outbox-key')
  .digest();
function encrypt(payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return {
    encrypted: true,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}
function decrypt(envelope) {
  if (!envelope?.encrypted) return envelope;
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString(),
  );
}
const enqueue = (db, topic, payload) =>
  db.outboxEvent.create({
    data: {
      topic,
      payload: encrypt(payload),
      ...(payload?.userId != null ? { userId: BigInt(payload.userId) } : {}),
    },
  });
function enabledSinks() {
  return Object.entries(settings.identityEvents.sinks)
    .filter(([, sink]) => sink.enabled)
    .map(([name]) => name);
}
function assertSafeEventPayload(payload) {
  const forbidden = /(address|email|password|phone|presigned|private|secret|token|url)/i;
  const pending = [payload];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [name, value] of Object.entries(current)) {
      if (forbidden.test(name)) throw new Error(`Unsafe RabbitMQ event field: ${name}`);
      if (value && typeof value === 'object') pending.push(value);
    }
  }
}
async function enqueueRabbitEvent(db, eventType, payload, options = {}) {
  assertSafeEventPayload(payload);
  const eventId = randomUUID();
  const envelope = {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'identity',
    correlationId: options.correlationId ?? eventId,
    causationId: options.causationId ?? null,
    payload,
  };
  const enabled = Boolean(settings.rabbitmq.url);
  const event = await db.outboxEvent.create({
    data: {
      eventId,
      userId: options.userId,
      topic: 'identity.rabbit-event',
      payload: encrypt(envelope),
      ...(!enabled ? { status: 'SENT', sentAt: new Date() } : {}),
      ...(enabled ? { deliveries: { create: [{ sink: 'rabbitmq' }] } } : {}),
    },
  });
  return { event, envelope };
}
function rabbitEventForState(userId, version, data) {
  const base = { userId: userId.toString(), authorizationVersion: version.toString() };
  if (data.status === 'BLOCKED') return ['identity.account.blocked', { ...base, status: 'BLOCKED' }];
  if (data.status === 'DELETED') return ['identity.account.deleted', { ...base, status: 'DELETED' }];
  if (data.status === 'ACTIVE' && data.previousStatus === 'BLOCKED') {
    return ['identity.account.unblocked', { ...base, status: 'ACTIVE' }];
  }
  return null;
}
async function enqueueIdentityEvent(db, userId, type, data) {
  const user = await db.user.update({
    where: { id: userId },
    data: { authorizationVersion: { increment: 1 } },
    select: { authorizationVersion: true },
  });
  const eventId = randomUUID();
  const envelope = {
    eventId,
    type,
    userId: userId.toString(),
    version: user.authorizationVersion.toString(),
    occurredAt: new Date().toISOString(),
    data,
  };
  const sinks = enabledSinks();
  const event = await db.outboxEvent.create({
    data: {
      eventId,
      userId,
      topic: 'identity.integration-event',
      payload: encrypt(envelope),
      ...(!sinks.length ? { status: 'SENT', sentAt: new Date() } : {}),
      ...(sinks.length ? { deliveries: { create: sinks.map((sink) => ({ sink })) } } : {}),
    },
  });
  const rabbitEvent =
    type === 'account.state_changed' ? rabbitEventForState(userId, user.authorizationVersion, data) : null;
  if (rabbitEvent) {
    await enqueueRabbitEvent(db, rabbitEvent[0], rabbitEvent[1], { userId, correlationId: eventId });
  }
  return { event, envelope };
}
function callbackSignature(secret, timestamp, rawBody) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}
module.exports = { callbackSignature, decrypt, enqueue, enqueueIdentityEvent, enqueueRabbitEvent, prisma };
