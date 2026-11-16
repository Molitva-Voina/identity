const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const migration = fs.readFileSync(
  'src/api/models/migrations/20261114010000_php_identity_profile_parity/migration.sql',
  'utf8',
);
const openapi = fs.readFileSync('openapi.yaml', 'utf8');

test('the deploy migration contains every PHP diocese and is repeatable by name', () => {
  assert.equal([...migration.matchAll(/\('[^']+', TRUE\)/g)].length, 192);
  assert.match(migration, /ON CONFLICT \("name"\) DO UPDATE SET "is_active" = TRUE/);
  assert.match(migration, /uq_identity_dioceses_name_ci/);
});

test('OpenAPI documents the account-kind registration matrix instead of a generic object', () => {
  assert.match(
    openapi,
    /\/api\/v1\/auth\/register:[\s\S]*?schema: \{ \$ref: '#\/components\/schemas\/RegistrationRequest' \}/,
  );
  assert.match(openapi, /ClergyRegistrationRequest:[\s\S]*?supervisorPhone/);
  assert.match(
    openapi,
    /ChurchRegistrationRequest:[\s\S]*?required: \[dioceseId, churchName, churchAddress, supervisorName\]/,
  );
  assert.match(openapi, /passwordConfirmation/);
});

test('password login is restricted to the PHP active account state', () => {
  const source = fs.readFileSync('src/services/auth-service.js', 'utf8');
  assert.match(source, /user\.status !== 'ACTIVE'/);
});
