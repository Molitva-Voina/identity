const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(
  path.join(__dirname, '../../src/api/models/migrations/20260915000000_phase_one_community_permissions/migration.sql'),
  'utf8',
);
const moderatorMigration = fs.readFileSync(
  path.join(
    __dirname,
    '../../src/api/models/migrations/20260921121000_community_moderator_delete_permission/migration.sql',
  ),
  'utf8',
);

test('phase-one provisioning and destructive moderation permissions are created for admin', () => {
  assert.match(migration, /community\.groups\.create/);
  assert.match(migration, /community\.content\.delete_any/);
  assert.match(migration, /r\."code" = 'admin'/);
  assert.doesNotMatch(migration, /content_moderator/);
});

test('content moderators receive destructive content moderation without group deletion', () => {
  assert.match(moderatorMigration, /r\."code" = 'content_moderator'/);
  assert.match(moderatorMigration, /p\."code" = 'community\.content\.delete_any'/);
  assert.doesNotMatch(moderatorMigration, /community\.groups\.delete/);
});
