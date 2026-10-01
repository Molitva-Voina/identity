const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('user email is normalized and unique in both Prisma and PostgreSQL', () => {
  const model = read('src/api/models/tables/user.prisma');
  const migration = read('src/api/models/migrations/20260901000000_init_identity/migration.sql');

  assert.match(model, /email\s+String\?\s+@unique\(map: "uq_identity_users_email"\)/);
  assert.match(migration, /CREATE UNIQUE INDEX "uq_identity_users_email"[^;]+\("email"\)/);
  assert.match(migration, /"email" = LOWER\(BTRIM\("email"\)\)/);
});

test('password and OAuth registration return the same duplicate-email error contract', () => {
  const errors = read('src/errors/app-error.js');
  const passwordRegistration = read('src/services/auth-service.js');
  const oauthRegistration = read('src/services/oauth-service.js');

  assert.match(errors, /EMAIL_ALREADY_REGISTERED/);
  assert.match(passwordRegistration, /errors\.emailAlreadyRegistered\(\)/);
  assert.match(oauthRegistration, /existingOAuthEmailError/);
  assert.match(oauthRegistration, /с аккаунтом \$\{providerLabel\[provider\]\}/);
});
