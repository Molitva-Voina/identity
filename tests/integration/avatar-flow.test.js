const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const prisma = require('../../src/api/models');
const objectStore = require('../../src/integrations/object-store');
const avatars = require('../../src/services/avatar-service');
const { processOutbox } = require('../../src/jobs/outbox');
const { cleanupExpired } = require('../../src/jobs/cleanup');
const { cleanupTestData } = require('./test-data');
const { migrateOne } = require('../../scripts/migrate-legacy-avatars');

let owner;
let stranger;
const objectKeys = new Set();

async function createUser(label) {
  return prisma.user.create({
    data: {
      email: `avatar-${label}-${Date.now()}@example.org`,
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      profile: { create: { displayName: `Avatar ${label}` } },
      preferences: { create: {} },
      accountReview: { create: { status: 'NOT_REQUIRED' } },
    },
  });
}

async function image(color) {
  return sharp({ create: { width: 1200, height: 800, channels: 3, background: color } })
    .png()
    .toBuffer();
}

async function upload(userId, buffer, contentType = 'image/png') {
  const session = await avatars.createAvatarUpload(userId, {
    fileName: 'avatar.png',
    contentType,
    size: buffer.length,
  });
  const signedHeaders = new URL(session.uploadUrl).searchParams.get('X-Amz-SignedHeaders');
  assert.match(signedHeaders, /content-type/);
  const response = await fetch(session.uploadUrl, {
    method: 'PUT',
    headers: session.headers,
    body: buffer,
  });
  assert.ok(response.ok, `MinIO PUT failed with ${response.status}`);
  objectKeys.add(avatars.stagingKey(userId, session.uploadId));
  return session;
}

test.before(async () => {
  await cleanupTestData(prisma);
  assert.equal(await objectStore.ready(), true, 'real S3-compatible storage must be available');
  owner = await createUser('owner');
  stranger = await createUser('stranger');
});

test.after(async () => {
  for (const key of objectKeys) await objectStore.deleteObject(key).catch(() => {});
  await cleanupTestData(prisma);
  await prisma.$disconnect();
});

test('real MinIO flow enforces ownership, commits, replaces and deletes avatars idempotently', async () => {
  const firstUpload = await upload(owner.id, await image('#336699'));
  await assert.rejects(
    avatars.commitAvatar(stranger.id, firstUpload.uploadId),
    (error) => error.code === 'AVATAR_UPLOAD_NOT_FOUND',
  );

  const firstProfile = await avatars.commitAvatar(owner.id, firstUpload.uploadId);
  const firstKey = avatars.finalKey(owner.id, firstUpload.uploadId);
  objectKeys.add(firstKey);
  assert.match(firstProfile.avatarUrl, /^http/);
  assert.equal((await objectStore.headObject(firstKey)).ContentType, 'image/webp');
  await avatars.commitAvatar(owner.id, firstUpload.uploadId);
  assert.equal(await prisma.avatarUpload.count({ where: { id: firstUpload.uploadId, status: 'COMMITTED' } }), 1);

  const secondUpload = await upload(owner.id, await image('#663399'));
  await avatars.commitAvatar(owner.id, secondUpload.uploadId);
  const secondKey = avatars.finalKey(owner.id, secondUpload.uploadId);
  objectKeys.add(secondKey);
  assert.equal((await prisma.userProfile.findUnique({ where: { userId: owner.id } })).avatarStorageKey, secondKey);
  await processOutbox();
  await assert.rejects(objectStore.headObject(firstKey), (error) => error.$metadata?.httpStatusCode === 404);

  await avatars.deleteAvatar(owner.id);
  await avatars.deleteAvatar(owner.id);
  await processOutbox();
  assert.equal((await prisma.userProfile.findUnique({ where: { userId: owner.id } })).avatarStorageKey, null);
  await assert.rejects(objectStore.headObject(secondKey), (error) => error.$metadata?.httpStatusCode === 404);
});

test('real MinIO flow rejects a corrupt object and marks the session rejected', async () => {
  const uploadSession = await upload(owner.id, Buffer.from('not-a-real-png'));
  await assert.rejects(
    avatars.commitAvatar(owner.id, uploadSession.uploadId),
    (error) => error.code === 'AVATAR_IMAGE_INVALID',
  );
  assert.equal((await prisma.avatarUpload.findUnique({ where: { id: uploadSession.uploadId } })).status, 'REJECTED');
});

test('finalizing before upload is retryable until the upload session expires', async () => {
  const input = await image('#224466');
  const uploadSession = await avatars.createAvatarUpload(owner.id, {
    fileName: 'delayed.png',
    contentType: 'image/png',
    size: input.length,
  });
  await assert.rejects(
    avatars.commitAvatar(owner.id, uploadSession.uploadId),
    (error) => error.code === 'AVATAR_IMAGE_INVALID',
  );
  assert.equal((await prisma.avatarUpload.findUnique({ where: { id: uploadSession.uploadId } })).status, 'PENDING');
  const response = await fetch(uploadSession.uploadUrl, {
    method: 'PUT',
    headers: uploadSession.headers,
    body: input,
  });
  assert.equal(response.ok, true);
  await avatars.commitAvatar(owner.id, uploadSession.uploadId);
  objectKeys.add(avatars.finalKey(owner.id, uploadSession.uploadId));
});

test('cleanup expires unfinished uploads and removes their staging objects through outbox', async () => {
  const uploadSession = await upload(owner.id, await image('#993333'));
  const key = avatars.stagingKey(owner.id, uploadSession.uploadId);
  await prisma.avatarUpload.update({
    where: { id: uploadSession.uploadId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  await cleanupExpired();
  assert.equal((await prisma.avatarUpload.findUnique({ where: { id: uploadSession.uploadId } })).status, 'EXPIRED');
  await processOutbox();
  await assert.rejects(objectStore.headObject(key), (error) => error.$metadata?.httpStatusCode === 404);
});

test('legacy migration transfers a real sample once and reports repeated runs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'identity-avatar-sample-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, `${stranger.id}.jpg`);
  await fs.writeFile(
    source,
    await sharp({ create: { width: 320, height: 240, channels: 3, background: '#669933' } })
      .jpeg()
      .toBuffer(),
  );
  const files = [{ rank: 1, filePath: source }];
  const migrated = await migrateOne(stranger.id.toString(), files, false);
  assert.equal(migrated.status, 'migrated');
  objectKeys.add(migrated.finalStorageKey);
  assert.equal((await objectStore.headObject(migrated.finalStorageKey)).ContentType, 'image/webp');
  const repeated = await migrateOne(stranger.id.toString(), files, false);
  assert.equal(repeated.status, 'already_migrated');
});
