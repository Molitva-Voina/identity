const { spawnSync } = require('node:child_process');

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const s3Endpoint =
  process.env.TEST_IDENTITY_S3_INTERNAL_ENDPOINT ??
  process.env.IDENTITY_S3_INTERNAL_ENDPOINT ??
  'http://127.0.0.1:9010';
const s3PublicEndpoint =
  process.env.TEST_IDENTITY_S3_PUBLIC_ENDPOINT ?? process.env.IDENTITY_S3_PUBLIC_ENDPOINT ?? s3Endpoint;

if (!databaseUrl) {
  console.error('Для integration suite требуется TEST_DATABASE_URL или DATABASE_URL с применёнными миграциями.');
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--test-concurrency=1',
    ...(process.env.TEST_REDIS_URL ? ['tests/integration/redis-store.test.js'] : []),
    'tests/integration/jobs.test.js',
    'tests/integration/admin-flow.test.js',
    'tests/integration/auth-flow.test.js',
    'tests/integration/avatar-flow.test.js',
    'tests/integration/v2-flow.test.js',
  ],
  {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      TEST_DATABASE_URL: databaseUrl,
      IDENTITY_S3_INTERNAL_ENDPOINT: s3Endpoint,
      IDENTITY_S3_PUBLIC_ENDPOINT: s3PublicEndpoint,
      IDENTITY_S3_REGION: process.env.TEST_IDENTITY_S3_REGION ?? process.env.IDENTITY_S3_REGION ?? 'us-east-1',
      IDENTITY_S3_BUCKET: process.env.TEST_IDENTITY_S3_BUCKET ?? process.env.IDENTITY_S3_BUCKET ?? 'identity',
      IDENTITY_S3_ACCESS_KEY:
        process.env.TEST_IDENTITY_S3_ACCESS_KEY ?? process.env.IDENTITY_S3_ACCESS_KEY ?? 'identity-service',
      IDENTITY_S3_SECRET_KEY:
        process.env.TEST_IDENTITY_S3_SECRET_KEY ?? process.env.IDENTITY_S3_SECRET_KEY ?? 'change-me-avatar-secret',
      IDENTITY_S3_FORCE_PATH_STYLE:
        process.env.TEST_IDENTITY_S3_FORCE_PATH_STYLE ?? process.env.IDENTITY_S3_FORCE_PATH_STYLE ?? 'true',
    },
    stdio: 'inherit',
  },
);

process.exit(result.status ?? 1);
