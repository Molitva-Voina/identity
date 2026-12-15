const test = require('node:test');
const { setImmediate } = require('node:timers');
const assert = require('node:assert/strict');
const db = { $transaction() {}, userProfile: { findMany() {} }, avatarUpload: { findMany() {} } };
globalThis.__identityPrismaClient = db;
test.after(() => {
  delete globalThis.__identityPrismaClient;
});
const storage = require('../../src/integrations/object-store');
const outbox = require('../../src/jobs/outbox');
const { logger } = require('../../src/config/logger');

test('outbox keeps progressing during avatar list failure and a stalled scan', async (t) => {
  const calls = [];
  const updateMany = async () => ({ count: 0 });
  const findMany = async () => [];
  const deleteMany = async () => ({ count: 0 });
  const model = { updateMany, findMany, deleteMany };
  t.mock.method(db, '$transaction', async (work) =>
    work({ actionToken: model, authSession: model, userRole: model, avatarUpload: model }),
  );
  t.mock.method(storage, 'configured', () => true);
  t.mock.method(outbox, 'processIntegration', async () => {});
  t.mock.method(outbox, 'processAvatarDeletes', async () => {});
  t.mock.method(outbox, 'processMail', async () => {
    calls.push('sent');
  });
  const log = t.mock.method(logger, 'error', () => {});
  const gate = Promise.withResolvers();
  let scans = 0;
  t.mock.method(storage, 'listStagingObjects', () => {
    scans++;
    if (scans === 1) throw Error('list failed');
    return (async function* () {
      await gate.promise;
      yield [];
    })();
  });
  t.mock.method(storage, 'listCanonicalObjects', () => []);
  const jobs = require('../../src/jobs');
  await jobs.run();
  assert.equal(log.mock.callCount(), 1);
  assert.equal(calls.length, 1);
  const a = jobs.run();
  await new Promise((resolve) => setImmediate(resolve));
  const b = jobs.run();
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  await Promise.all([a, b, jobs.stopJobs()]);
  assert.equal(scans, 2);
  assert.equal(calls.length, 3);
});

test('avatar references are checked once per page and linked files survive', async (t) => {
  const old = (Key) => ({ Key, LastModified: new Date(0) });
  t.mock.method(storage, 'configured', () => true);
  t.mock.method(storage, 'listStagingObjects', () => [[old('staging/1')]]);
  t.mock.method(storage, 'listCanonicalObjects', () => [[old('a'), old('b')], [old('c')]]);
  const profiles = t.mock.method(db.userProfile, 'findMany', async () => [{ avatarStorageKey: 'a' }]);
  const uploads = t.mock.method(db.avatarUpload, 'findMany', async () => [
    { stagingStorageKey: 'staging/1', finalStorageKey: 'b' },
  ]);
  const queued = [];
  const { decrypt } = require('../../src/services/outbox-service');
  t.mock.method(db, '$transaction', async (work) =>
    work({ outboxEvent: { create: async ({ data }) => queued.push(decrypt(data.payload).storageKey) } }),
  );
  await require('../../src/jobs/cleanup').auditAvatars();
  assert.equal(profiles.mock.callCount(), 3);
  assert.equal(uploads.mock.callCount(), 3);
  assert.deepEqual(queued, ['c']);
});
