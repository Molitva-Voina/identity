const amqp = require('amqplib');
const settings = require('../config/settings');
const { logger } = require('../config/logger');
const metrics = require('../services/metrics-service');
const { rabbitMqConnection } = require('./rabbitmq-connection');

const ALLOWED_EVENT_TYPES = new Set([
  'identity.account.blocked',
  'identity.account.created',
  'identity.account.deleted',
  'identity.account.email-verified',
  'identity.account.unblocked',
  'identity.profile.avatar-changed',
]);

let connection;
let channel;
let connecting;
let reconnectTimer;
let reconnectDelay = settings.rabbitmq.reconnectMinMs;
let closing = false;

function forgetConnection(error) {
  const previousChannel = channel;
  const previousConnection = connection;
  channel = undefined;
  connection = undefined;
  connecting = undefined;
  if (error) {
    metrics.increment('identity_rabbitmq_connection_failures_total');
    previousChannel?.close().catch(() => undefined);
    previousConnection?.close().catch(() => undefined);
  }
  scheduleReconnect();
}

function scheduleReconnect() {
  if (closing || reconnectTimer || !settings.rabbitmq.url) return;
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(reconnectDelay / 4)));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connect().catch((error) => {
      logger.warn({ errorCode: error.code ?? 'RABBITMQ_CONNECT_FAILED' }, 'RabbitMQ reconnect failed');
      forgetConnection(error);
    });
  }, reconnectDelay + jitter);
  reconnectTimer.unref();
  reconnectDelay = Math.min(settings.rabbitmq.reconnectMaxMs, reconnectDelay * 2);
}

async function connect() {
  if (closing) throw new Error('RabbitMQ publisher is shutting down');
  if (!settings.rabbitmq.url) throw new Error('RabbitMQ is not configured');
  if (channel) return channel;
  if (connecting) return connecting;
  connecting = (async () => {
    const target = rabbitMqConnection(settings.rabbitmq, 'identity-publisher');
    const nextConnection = await amqp.connect(target.url, target.options);
    const nextChannel = await nextConnection.createConfirmChannel();
    // Event-bus owns topology. Identity has write-only exchange permissions,
    // so it verifies the existing exchange passively instead of redeclaring it.
    await nextChannel.checkExchange(settings.rabbitmq.exchange);
    nextConnection.on('error', (error) => {
      logger.warn({ errorCode: error.code ?? 'RABBITMQ_CONNECTION_ERROR' }, 'RabbitMQ connection error');
    });
    nextConnection.on('close', () => forgetConnection());
    nextChannel.on('error', (error) => {
      logger.warn({ errorCode: error.code ?? 'RABBITMQ_CHANNEL_ERROR' }, 'RabbitMQ channel error');
    });
    channel = nextChannel;
    connection = nextConnection;
    reconnectDelay = settings.rabbitmq.reconnectMinMs;
    metrics.increment('identity_rabbitmq_connections_total', { result: 'success' });
    return channel;
  })();
  try {
    return await connecting;
  } catch (error) {
    forgetConnection(error);
    throw error;
  } finally {
    connecting = undefined;
  }
}

function validateEnvelope(envelope) {
  if (!ALLOWED_EVENT_TYPES.has(envelope?.eventType)) throw new Error('RabbitMQ event type is not allowed');
  if (envelope.eventVersion !== 1) throw new Error('RabbitMQ event version is not supported');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.eventId)) {
    throw new Error('RabbitMQ eventId must be a UUID');
  }
  if (envelope.producer !== 'identity') throw new Error('RabbitMQ event producer must be identity');
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(envelope.occurredAt) || !Number.isFinite(Date.parse(envelope.occurredAt))) {
    throw new Error('RabbitMQ occurredAt must be UTC ISO 8601');
  }
  if (!envelope.correlationId || typeof envelope.correlationId !== 'string') {
    throw new Error('RabbitMQ correlationId is required');
  }
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
    throw new Error('RabbitMQ payload must be an object');
  }
  const pending = [envelope.payload];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [name, value] of Object.entries(current)) {
      if (/(address|email|password|phone|presigned|private|secret|token|url)/i.test(name)) {
        throw new Error(`Unsafe RabbitMQ event field: ${name}`);
      }
      if (value && typeof value === 'object') pending.push(value);
    }
  }
  const body = Buffer.from(JSON.stringify(envelope));
  if (body.length > settings.rabbitmq.maxMessageBytes) throw new Error('RabbitMQ event exceeds size limit');
  return body;
}

async function publish(envelope) {
  const body = validateEnvelope(envelope);
  const confirmChannel = await connect();
  const routingKey = `${envelope.eventType}.v${envelope.eventVersion}`;
  try {
    await new Promise((resolve, reject) => {
      confirmChannel.publish(
        settings.rabbitmq.exchange,
        routingKey,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          contentEncoding: 'utf-8',
          messageId: envelope.eventId,
          correlationId: envelope.correlationId,
          timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
          type: routingKey,
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
    metrics.increment('identity_rabbitmq_publish_total', { event_type: routingKey, result: 'confirmed' });
  } catch (error) {
    metrics.increment('identity_rabbitmq_publish_total', { event_type: routingKey, result: 'confirm_failed' });
    forgetConnection(error);
    throw error;
  }
}

async function probe() {
  await connect();
  return true;
}

async function close() {
  closing = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  await channel?.waitForConfirms().catch(() => undefined);
  await channel?.close().catch(() => undefined);
  await connection?.close().catch(() => undefined);
  channel = undefined;
  connection = undefined;
}

module.exports = { ALLOWED_EVENT_TYPES, close, probe, publish, validateEnvelope };
