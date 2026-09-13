const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';
process.env.PUBLIC_WEB_BASE_URL = 'https://molitva.example.org';

const settings = require('../../src/config/settings');
const notificationsIntegration = require('../../src/integrations/notifications');
const { validateEnvelope } = require('../../src/integrations/rabbitmq-publisher');
const { decrypt, enqueueRabbitEvent } = require('../../src/services/outbox-service');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('notification command follows the canonical delivery contract and builds the secret link locally', () => {
  const request = notificationsIntegration.createDeliveryRequest('mail.password-reset', {
    userId: '42',
    email: 'user@example.org',
    token: 'one-time-token',
    correlationId: 'request-id',
  });

  assert.deepEqual(request, {
    channel: 'email',
    recipient: { email: 'user@example.org' },
    templateCode: 'identity.password-reset',
    locale: 'ru',
    variables: { resetUrl: 'https://molitva.example.org/reset-password?token=one-time-token' },
    requestedBy: 'identity',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(request.variables, 'token'), false);
});

test('notification delivery signs RS256 JWT and uses the outbox UUID as idempotency key', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const previousFetch = global.fetch;
  const previousNotifications = { ...settings.notifications };
  const previousOutbound = {
    ...settings.outboundServiceAuth,
    audiences: { ...settings.outboundServiceAuth.audiences },
  };
  let captured;
  global.fetch = async (url, options) => {
    captured = { url, options };
    return { status: 202 };
  };
  Object.assign(settings.notifications, { baseUrl: 'https://notifications.internal', scope: 'notifications:deliver' });
  Object.assign(settings.outboundServiceAuth, {
    privateKey,
    publicKey,
    keyId: 'identity-service-key-1',
    ttlSeconds: 120,
  });
  settings.outboundServiceAuth.audiences.notifications = 'notifications-internal';

  try {
    await notificationsIntegration.deliver(
      { eventId: 'd0919bc6-307a-46c9-b689-ab795cc65d8c', topic: 'mail.password-reset' },
      { email: 'user@example.org', token: 'one-time-token', correlationId: 'request-id' },
    );
  } finally {
    global.fetch = previousFetch;
    Object.assign(settings.notifications, previousNotifications);
    Object.assign(settings.outboundServiceAuth, previousOutbound);
  }

  assert.equal(captured.url, 'https://notifications.internal/internal/v1/deliveries');
  assert.equal(captured.options.headers['idempotency-key'], 'd0919bc6-307a-46c9-b689-ab795cc65d8c');
  assert.equal(captured.options.headers['x-correlation-id'], 'request-id');
  assert.match(captured.options.headers.authorization, /^Bearer ey/);
  assert.equal(JSON.parse(captured.options.body).templateCode, 'identity.password-reset');
});

test('RabbitMQ event is recorded in outbox before a publisher can observe it', async () => {
  const previousUrl = settings.rabbitmq.url;
  settings.rabbitmq.url = 'amqp://identity:secret@rabbitmq:5672/%2Fmolitva';
  let recorded;
  const db = {
    outboxEvent: {
      create: async ({ data }) => {
        recorded = data;
        return { id: 1n, ...data };
      },
    },
  };
  try {
    await enqueueRabbitEvent(
      db,
      'identity.account.created',
      { userId: '42', status: 'PENDING', accountKind: 'LAYPERSON' },
      { userId: 42n, correlationId: 'request-id' },
    );
  } finally {
    settings.rabbitmq.url = previousUrl;
  }

  assert.equal(recorded.topic, 'identity.rabbit-event');
  assert.deepEqual(recorded.deliveries.create, [{ sink: 'rabbitmq' }]);
  assert.equal(decrypt(recorded.payload).eventType, 'identity.account.created');
  assert.equal(decrypt(recorded.payload).correlationId, 'request-id');
});

test('RabbitMQ envelope allowlist rejects secret-bearing payload fields', () => {
  const safe = {
    eventId: 'd0919bc6-307a-46c9-b689-ab795cc65d8c',
    eventType: 'identity.account.blocked',
    eventVersion: 1,
    occurredAt: '2026-09-08T00:00:00.000Z',
    producer: 'identity',
    correlationId: 'request-id',
    causationId: null,
    payload: { userId: '42', status: 'BLOCKED' },
  };
  assert.ok(Buffer.isBuffer(validateEnvelope(safe)));
  assert.throws(() => validateEnvelope({ ...safe, payload: { token: 'secret' } }), /not allowed|Unsafe/i);
});

test('v7 uses Notifications HTTP commands and confirmed persistent RabbitMQ messages', () => {
  const notifications = read('src/integrations/notifications.js');
  const rabbitmq = read('src/integrations/rabbitmq-publisher.js');
  const outbox = read('src/jobs/outbox.js');
  const inspected = [
    '.env.example',
    'docker-compose.yml',
    'README.md',
    'src/config/settings.js',
    'src/config/validate.js',
  ]
    .map(read)
    .join('\n');

  assert.match(notifications, /\/internal\/v1\/deliveries/);
  assert.match(notifications, /notifications:deliver|settings\.notifications\.scope/);
  assert.match(notifications, /idempotency-key/);
  assert.doesNotMatch(outbox, /\/internal\/v1\/jobs/);
  assert.match(rabbitmq, /createConfirmChannel/);
  assert.match(rabbitmq, /checkExchange/);
  assert.doesNotMatch(rabbitmq, /assertExchange/);
  assert.match(rabbitmq, /async function probe/);
  assert.match(read('src/server.js'), /rabbitmq\.probe\(\)/);
  assert.match(rabbitmq, /persistent: true/);
  assert.match(rabbitmq, /confirm_failed/);
  assert.match(inspected, /IDENTITY_S3_INTERNAL_ENDPOINT/);
  assert.match(inspected, /IDENTITY_S3_PUBLIC_ENDPOINT/);
  assert.match(inspected, /NOTIFICATIONS_BASE_URL/);
  assert.match(inspected, /RABBITMQ_URL/);
  assert.doesNotMatch(inspected, /\bMAIL_SERVICE_(?:BASE_)?URL\b|\bMAIL_SERVICE_TOKEN\b/);
});

test('MinIO staging lifecycle and event catalog are documented', () => {
  assert.match(read('docker-compose.yml'), /ilm rule add --prefix 'avatar-staging\/' --expire-days 2/);
  const catalog = read('docs/identity-events.md');
  for (const event of [
    'identity.account.created.v1',
    'identity.account.email-verified.v1',
    'identity.account.blocked.v1',
    'identity.account.unblocked.v1',
    'identity.account.deleted.v1',
    'identity.profile.avatar-changed.v1',
  ]) {
    assert.match(catalog, new RegExp(event.replaceAll('.', '\\.')));
  }
});
