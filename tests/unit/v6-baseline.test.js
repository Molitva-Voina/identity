const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('package and container baseline matches v6', () => {
  const packageJson = JSON.parse(read('package.json'));
  assert.equal(packageJson.version, '2.0.0');
  assert.equal(packageJson.packageManager, 'pnpm@10.15.1');
  assert.equal(packageJson.engines.node, '22.14.0');
  assert.equal(packageJson.dependencies['@prisma/client'], '6.19.3');
  assert.equal(packageJson.dependencies.express, '5.2.1');
  assert.equal(packageJson.dependencies.pino, '10.3.1');
  assert.equal(packageJson.dependencies['pino-http'], '11.0.0');
  assert.equal(packageJson.devDependencies.prisma, '6.19.3');
  assert.equal(packageJson.devDependencies.eslint, '9.35.0');
  assert.equal(packageJson.devDependencies.prettier, '3.6.2');
  assert.match(read('Dockerfile'), /node:22\.14\.0-bookworm-slim/);
  assert.match(read('Dockerfile'), /pnpm install --frozen-lockfile/);
  assert.match(read('docker-compose.yml'), /postgres:17\.5-alpine/);
});

test('canonical configuration names and hyphenated source names are enforced', () => {
  const inspected = [
    '.env.example',
    'docker-compose.yml',
    'src/config/settings.js',
    'src/config/validate.js',
    'src/api/models/schema.prisma',
  ];
  const contents = inspected.map(read).join('\n');
  assert.doesNotMatch(contents, /\bDB_URL\b/);
  assert.doesNotMatch(contents, /MAIL_SERVICE_(?:BASE_)?URL|MAIL_SERVICE_TOKEN|MEDIA_SERVICE_(?:BASE_)?URL/);
  assert.doesNotMatch(contents, /PRAYER_IDENTITY_EVENTS_URL|COMMUNITY_IDENTITY_EVENTS_URL/);
  assert.match(contents, /DATABASE_URL/);
  assert.match(contents, /NOTIFICATIONS_BASE_URL/);
  assert.match(contents, /IDENTITY_S3_INTERNAL_ENDPOINT/);
  assert.match(contents, /IDENTITY_S3_PUBLIC_ENDPOINT/);

  for (const directory of ['src/services', 'src/api/routes']) {
    for (const file of fs.readdirSync(path.join(root, directory))) {
      assert.doesNotMatch(file, /\.(service|routes)\.js$/);
      assert.match(file, /^[a-z0-9]+(?:-[a-z0-9]+)*\.js$/);
    }
  }
});

test('service connection defaults use the actual container and host ports', () => {
  const compose = read('docker-compose.yml');
  const example = read('.env.example');

  assert.match(compose, /CONTENT_BASE_URL: \$\{CONTENT_BASE_URL:-http:\/\/content:3002\}/);
  assert.match(compose, /COMMUNITY_BASE_URL: \$\{COMMUNITY_BASE_URL:-http:\/\/community:3001\}/);
  assert.match(compose, /PRAYER_BASE_URL: \$\{PRAYER_BASE_URL:-http:\/\/prayer:3003\}/);
  assert.match(compose, /NOTIFICATIONS_BASE_URL: \$\{NOTIFICATIONS_BASE_URL:-http:\/\/notifications:3005\}/);
  assert.match(compose, /RABBITMQ_URL: \$\{RABBITMQ_URL:-amqp:\/\/identity:change-me@rabbitmq:5672\/%2Fmolitva\}/);
  assert.doesNotMatch(compose, /@event-bus:5672/);
  assert.match(example, /^CONTENT_BASE_URL=http:\/\/localhost:3002$/m);
  assert.match(example, /^COMMUNITY_BASE_URL=http:\/\/localhost:3001$/m);
  assert.match(example, /^PRAYER_BASE_URL=http:\/\/localhost:3003$/m);
  assert.match(example, /^NOTIFICATIONS_BASE_URL=http:\/\/localhost:3005$/m);
  assert.match(example, /^RABBITMQ_URL=amqp:\/\/identity:change-me@localhost:5672\/%2Fmolitva$/m);
});

test('source files have no lines longer than 120 characters', () => {
  const pending = ['src'];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(path.join(root, current), { withFileTypes: true })) {
      const relativePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'migrations') pending.push(relativePath);
      } else if (entry.name.endsWith('.js')) {
        read(relativePath)
          .split(/\r?\n/)
          .forEach((line, index) => {
            assert.ok(line.length <= 120, `${relativePath}:${index + 1} has ${line.length} characters`);
          });
      }
    }
  }
});
