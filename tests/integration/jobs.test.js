const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required for jobs integration tests');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const db = require('../../src/api/models');
const { enqueue, enqueueRabbitEvent } = require('../../src/services/outbox-service');
const store = require('../../src/integrations/object-store');
const mail = require('../../src/integrations/notifications');
const rabbit = require('../../src/integrations/rabbitmq-publisher');
const settings = require('../../src/config/settings');
const jobs = require('../../src/jobs');
const { logger } = require('../../src/config/logger');

test('stalled avatar deletions and failed listing do not block mail or account events across ticks', async (t) => {
  const gate = Promise.withResolvers();
  const ids = [];
  const sent = [];
  const oldUrl = settings.rabbitmq.url;
  t.after(async () => {
    gate.resolve();
    await jobs.stopJobs();
    settings.rabbitmq.url = oldUrl;
    await db.outboxEvent.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  settings.rabbitmq.url = 'mock';
  t.mock.method(store, 'configured', () => true);
  t.mock.method(store, 'listStagingObjects', () => {
    throw Error('listing failed');
  });
  const errors = t.mock.method(logger, 'error', () => {});
  const deletes = t.mock.method(store, 'deleteObject', () => gate.promise);
  // Other integration fixtures can leave pending deliveries in the same test database.
  t.mock.method(mail, 'deliver', async (item) => {
    if (ids.includes(item.id)) sent.push(item.topic);
  });
  const queue = async (topic, body = {}) => {
    const { id } = await enqueue(db, topic, body);
    ids.push(id);
    return id;
  };
  // Fill an entire legacy batch ahead of both letters.
  for (let i = 0; i < 20; i++)
    await queue(i % 2 ? 'avatar.object-delete' : 'media.avatar-delete', { storageKey: 'fixture/' + i });
  const first = await queue('mail.email-verification');
  const { event } = await enqueueRabbitEvent(db, 'identity.account.blocked', { userId: '1', status: 'BLOCKED' });
  ids.push(event.id);
  t.mock.method(rabbit, 'publish', async (message) => {
    if (message.eventId === event.eventId) sent.push(message.eventType);
  });
  const waitForSent = async (expected) => {
    const until = Date.now() + 2500;
    while ((await db.outboxEvent.count({ where: { id: { in: expected }, status: 'SENT' } })) < expected.length) {
      assert.ok(Date.now() < until, 'mail or account event waiting on avatar cleanup');
      await delay(10);
    }
  };
  const initial = jobs.run();
  await waitForSent([first, event.id]);
  const second = await queue('mail.password-reset');
  const next = jobs.run();
  await waitForSent([second]);
  assert.equal(deletes.mock.callCount(), 1);
  gate.resolve();
  await Promise.all([initial, next]);
  assert.deepEqual(sent.sort(), ['identity.account.blocked', 'mail.email-verification', 'mail.password-reset']);
  assert.ok(errors.mock.calls.some((call) => call.arguments[0].job === 'auditAvatars'));
  assert.equal(deletes.mock.callCount(), 20);
});

for (const integration of [false, true]) {
  for (const lateFailure of [false, true]) {
    test(`expired ${integration ? 'integration' : 'mail'} lease ignores late ${lateFailure ? 'failure' : 'success'}`, async (t) => {
      const job = require('../../src/jobs/outbox');
      const processOnce = integration ? job.processIntegration : job.processMail;
      const gate = Promise.withResolvers();
      const started = Promise.withResolvers();
      const oldUrl = settings.rabbitmq.url;
      settings.rabbitmq.url = 'mock';
      const event = integration
        ? (await enqueueRabbitEvent(db, 'identity.account.blocked', { userId: '1', status: 'BLOCKED' })).event
        : await enqueue(db, 'mail.email-verification', {});
      t.after(async () => {
        gate.resolve();
        settings.rabbitmq.url = oldUrl;
        await db.outboxEvent.deleteMany({ where: { id: event.id } });
        await db.$disconnect();
      });
      const parent = () => db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      const model = integration ? db.outboxDelivery : db.outboxEvent;
      const read = integration ? () => model.findFirstOrThrow({ where: { eventId: event.id } }) : parent;
      let calls = 0;
      t.mock.method(integration ? rabbit : mail, integration ? 'publish' : 'deliver', async (msg) => {
        if (integration ? msg.eventId !== event.eventId : msg.id !== event.id) return;
        if (++calls === 1) {
          started.resolve();
          await gate.promise;
          if (lateFailure) throw Error('expired');
        } else if (!lateFailure) throw Error('current');
      });
      const first = processOnce();
      await Promise.race([started.promise, first]);
      assert.equal(calls, 1);
      const old = await read();
      await model.update({ where: { id: old.id }, data: { lockedAt: new Date(0) } });
      await processOnce();
      const latest = await read();
      const latestParent = await parent();
      gate.resolve();
      await first;
      assert.equal(calls, 2);
      assert.equal(latest.attempts, 2);
      assert.equal(latest.status, lateFailure ? 'SENT' : 'FAILED');
      assert.equal(latestParent.status, latest.status);
      assert.deepEqual(await read(), latest);
      assert.deepEqual(await parent(), latestParent);
    });
  }
}
