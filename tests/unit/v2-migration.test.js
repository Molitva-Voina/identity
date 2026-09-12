const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(
  path.join(__dirname, '../../src/api/models/migrations/20260905000000_identity_v2/migration.sql'),
  'utf8',
);
const expected = [
  'prayer.requests.manage',
  'prayer.approvals.revoke',
  'prayer.moderation.manage',
  'prayer.sessions.manage',
  'prayer.audit.read',
  'prayer.operations.manage',
  'content.cms.manage',
  'content.legal.manage',
  'content.contacts.manage',
  'content.requests.manage',
  'content.templates.manage',
  'content.review',
  'content.publish',
  'content.audit.read',
  'community.groups.read',
  'community.groups.moderate',
  'community.groups.delete',
  'community.members.moderate',
  'community.messages.moderate',
  'community.reports.read',
  'community.reports.review',
  'community.audit.read',
  'support.read',
  'support.assign',
  'support.reply',
  'support.manage',
];
test('v2 migration contains all 26 exact new domain permission codes', () => {
  assert.equal(expected.length, 26);
  for (const code of expected) assert.match(migration, new RegExp(`'${code.replace(/\./g, '\\.')}'`));
  assert.match(migration, /content_moderator/);
  assert.match(migration, /support_agent/);
  assert.match(migration, /ON CONFLICT DO NOTHING/);
});
