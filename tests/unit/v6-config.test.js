const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const validationScript = "require('./src/config/validate').validateConfiguration()";

test('refresh cookie SameSite policy is configurable for cross-site production frontends', () => {
  const result = spawnSync(
    process.execPath,
    ['-e', "console.log(require('./src/utils/cookies').refreshCookieOptions.sameSite)"],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production', COOKIE_SECURE: 'true', COOKIE_SAME_SITE: 'none' },
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'none');
});

test('invalid refresh cookie SameSite policy fails during configuration loading', () => {
  const result = spawnSync(process.execPath, ['-e', "require('./src/config/settings')"], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, COOKIE_SAME_SITE: 'unsafe-value' },
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid COOKIE_SAME_SITE/);
});

function keyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

test('production configuration accepts the canonical v6 names', () => {
  const access = keyPair();
  const service = keyPair();
  const result = spawnSync(process.execPath, ['-e', validationScript], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DOCKER: 'true',
      DATABASE_URL: 'postgresql://identity:secret@database:5432/identity?schema=identity',
      REDIS_URL: 'redis://redis:6379/0',
      JWT_PRIVATE_KEY: access.privateKey,
      JWT_PUBLIC_KEY: access.publicKey,
      SERVICE_JWT_PUBLIC_KEY: service.publicKey,
      IDENTITY_SERVICE_PRIVATE_KEY: service.privateKey,
      IDENTITY_SERVICE_PUBLIC_KEY: service.publicKey,
      IDENTITY_SERVICE_KEY_ID: 'identity-service-key-1',
      OUTBOX_ENCRYPTION_KEY: '12345678901234567890123456789012',
      NOTIFICATIONS_BASE_URL: 'http://notifications:3005',
      PUBLIC_WEB_BASE_URL: 'https://molitva.example.org',
      RABBITMQ_URL: 'amqps://identity@rabbitmq:5671/%2Fmolitva',
      RABBITMQ_PASSWORD_FILE: '/run/secrets/rabbitmq_password',
      RABBITMQ_TLS_CA_FILE: '/run/secrets/rabbitmq_tls_ca',
      RABBITMQ_TLS_CERT_FILE: '/run/secrets/rabbitmq_tls_cert',
      RABBITMQ_TLS_KEY_FILE: '/run/secrets/rabbitmq_tls_key',
      IDENTITY_S3_INTERNAL_ENDPOINT: 'http://identity-minio:9000',
      IDENTITY_S3_PUBLIC_ENDPOINT: 'https://avatars.example.org',
      IDENTITY_S3_REGION: 'us-east-1',
      IDENTITY_S3_BUCKET: 'identity',
      IDENTITY_S3_ACCESS_KEY: 'identity-production',
      IDENTITY_S3_SECRET_KEY: 'strong-avatar-secret',
      METRICS_BEARER_TOKEN: 'metrics-token',
      COOKIE_SECURE: 'true',
      COOKIE_SAME_SITE: 'none',
      CORS_ORIGINS: 'https://molitva.example.org',
      FRONTEND_ORIGINS: 'https://molitva.example.org',
      IDENTITY_EVENT_PRAYER_ENABLED: 'false',
      IDENTITY_EVENT_COMMUNITY_ENABLED: 'false',
      VK_CLIENT_ID: 'vk-id',
      VK_CLIENT_SECRET: 'vk-secret',
      VK_REDIRECT_URI: 'https://identity.example/oauth/vk',
      YANDEX_CLIENT_ID: 'yandex-id',
      YANDEX_CLIENT_SECRET: 'yandex-secret',
      YANDEX_REDIRECT_URI: 'https://identity.example/oauth/yandex',
    },
  });

  assert.equal(result.status, 0, result.stderr);
});

test('removed DB_URL alias does not satisfy canonical database configuration', () => {
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', DB_URL: 'postgresql://legacy/identity' };
  const result = spawnSync(process.execPath, ['-e', validationScript], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DATABASE_URL/);
});

test('production startup rejects incomplete S3 configuration', () => {
  const access = keyPair();
  const service = keyPair();
  const result = spawnSync(process.execPath, ['-e', validationScript], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://identity:secret@database:5432/identity?schema=identity',
      REDIS_URL: 'redis://redis:6379/0',
      JWT_PRIVATE_KEY: access.privateKey,
      JWT_PUBLIC_KEY: access.publicKey,
      SERVICE_JWT_PUBLIC_KEY: service.publicKey,
      IDENTITY_SERVICE_PRIVATE_KEY: service.privateKey,
      IDENTITY_SERVICE_PUBLIC_KEY: service.publicKey,
      IDENTITY_SERVICE_KEY_ID: 'identity-service-key-1',
      OUTBOX_ENCRYPTION_KEY: '12345678901234567890123456789012',
      NOTIFICATIONS_BASE_URL: 'http://notifications:3005',
      PUBLIC_WEB_BASE_URL: 'https://molitva.example.org',
      RABBITMQ_URL: 'amqps://identity:strong-rabbit-secret@event-bus:5671/molitva',
      METRICS_BEARER_TOKEN: 'metrics-token',
      COOKIE_SECURE: 'true',
      IDENTITY_EVENT_PRAYER_ENABLED: 'false',
      IDENTITY_EVENT_COMMUNITY_ENABLED: 'false',
      VK_CLIENT_ID: 'vk-id',
      VK_CLIENT_SECRET: 'vk-secret',
      VK_REDIRECT_URI: 'https://identity.example/oauth/vk',
      YANDEX_CLIENT_ID: 'yandex-id',
      YANDEX_CLIENT_SECRET: 'yandex-secret',
      YANDEX_REDIRECT_URI: 'https://identity.example/oauth/yandex',
      IDENTITY_S3_INTERNAL_ENDPOINT: '',
      IDENTITY_S3_PUBLIC_ENDPOINT: '',
      IDENTITY_S3_ACCESS_KEY: '',
      IDENTITY_S3_SECRET_KEY: '',
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /IDENTITY_S3_INTERNAL_ENDPOINT.*IDENTITY_S3_PUBLIC_ENDPOINT.*IDENTITY_S3_ACCESS_KEY.*IDENTITY_S3_SECRET_KEY/,
  );
});
