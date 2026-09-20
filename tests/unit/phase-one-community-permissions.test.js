const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(
  path.join(__dirname, '../../src/api/models/migrations/20260915000000_phase_one_community_permissions/migration.sql'),
  'utf8',
);

test('phase-one provisioning and destructive moderation permissions belong only to admin', () => {
  assert.match(migration, /community\.groups\.create/);
  assert.match(migration, /community\.content\.delete_any/);
  assert.match(migration, /r\."code" = 'admin'/);
  assert.doesNotMatch(migration, /content_moderator/);
});
