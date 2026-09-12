const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';

const settings = require('../../src/config/settings');
const { validateConfiguration } = require('../../src/config/validate');

test('production startup requires the dedicated monitoring bearer', () => {
  const previousEnv = settings.api.nodeEnv;
  const previousToken = settings.metrics.monitoringToken;
  settings.api.nodeEnv = 'production';
  settings.metrics.monitoringToken = '';
  assert.throws(validateConfiguration, /METRICS_BEARER_TOKEN/);
  settings.api.nodeEnv = previousEnv;
  settings.metrics.monitoringToken = previousToken;
});

test('enabled production Community delivery requires outbound service JWT keys', () => {
  const previousEnv = settings.api.nodeEnv;
  const previousSink = { ...settings.identityEvents.sinks.community };
  const previousAuth = { ...settings.outboundServiceAuth };
  settings.api.nodeEnv = 'production';
  Object.assign(settings.identityEvents.sinks.community, {
    enabled: true,
    baseUrl: 'http://community',
  });
  Object.assign(settings.outboundServiceAuth, { privateKey: undefined, publicKey: undefined, keyId: undefined });
  assert.throws(
    validateConfiguration,
    /IDENTITY_SERVICE_PRIVATE_KEY.*IDENTITY_SERVICE_PUBLIC_KEY.*IDENTITY_SERVICE_KEY_ID/,
  );
  settings.api.nodeEnv = previousEnv;
  Object.assign(settings.identityEvents.sinks.community, previousSink);
  Object.assign(settings.outboundServiceAuth, previousAuth);
});

test('enabled production Community delivery rejects service JWT TTL above five minutes', () => {
  const previousEnv = settings.api.nodeEnv;
  const previousSink = { ...settings.identityEvents.sinks.community };
  const previousAuth = { ...settings.outboundServiceAuth };
  settings.api.nodeEnv = 'production';
  Object.assign(settings.identityEvents.sinks.community, {
    enabled: true,
    baseUrl: 'http://community',
  });
  settings.outboundServiceAuth.ttlSeconds = 301;
  assert.throws(validateConfiguration, /SERVICE_JWT_TTL_SECONDS<=300/);
  settings.api.nodeEnv = previousEnv;
  Object.assign(settings.identityEvents.sinks.community, previousSink);
  Object.assign(settings.outboundServiceAuth, previousAuth);
});

test('production rejects an insecure public avatar endpoint and RabbitMQ transport', () => {
  const previousEnv = settings.api.nodeEnv;
  const previousPublicEndpoint = settings.s3.publicEndpoint;
  const previousRabbitUrl = settings.rabbitmq.url;
  settings.api.nodeEnv = 'production';
  settings.s3.publicEndpoint = 'http://avatars.example.org';
  settings.rabbitmq.url = 'amqp://guest:guest@rabbitmq:5672/%2Fmolitva';
  assert.throws(
    validateConfiguration,
    /IDENTITY_S3_PUBLIC_ENDPOINT must use https.*RABBITMQ_URL must use amqps.*guest or default credentials/,
  );
  settings.api.nodeEnv = previousEnv;
  settings.s3.publicEndpoint = previousPublicEndpoint;
  settings.rabbitmq.url = previousRabbitUrl;
});
