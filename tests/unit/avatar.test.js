const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';

const validators = require('../../src/api/validators');
const { finalKey, normalizeAvatar, stagingKey, withAvatarUrl } = require('../../src/services/avatar-service');

test('avatar validators accept uploadId and reject client-owned storageKey', () => {
  const uploadId = '10cf5124-638d-40b2-a19f-8ec823097429';
  const valid = validators.avatarSet.validate({ body: { uploadId }, params: {}, query: {} });
  assert.equal(valid.error, undefined);
  const unsafe = validators.avatarSet.validate({
    body: { storageKey: 'avatars/another-user/object.webp' },
    params: {},
    query: {},
  });
  assert.ok(unsafe.error);
});

test('avatar upload validation rejects empty and unsupported files', () => {
  for (const body of [
    { fileName: 'empty.png', contentType: 'image/png', size: 0 },
    { fileName: 'vector.svg', contentType: 'image/svg+xml', size: 10 },
  ]) {
    assert.ok(validators.avatarUpload.validate({ body, params: {}, query: {} }).error);
  }
});

test('avatar keys are server-owned and scoped to the authenticated user', () => {
  const uploadId = '10cf5124-638d-40b2-a19f-8ec823097429';
  assert.equal(stagingKey(42n, uploadId), `avatar-staging/42/${uploadId}`);
  assert.equal(finalKey(42n, uploadId), `avatars/42/${uploadId}.webp`);
});

test('normalization rotates, bounds and strips metadata into canonical WebP', async () => {
  const input = await sharp({
    create: { width: 1600, height: 800, channels: 3, background: '#336699' },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const normalized = await normalizeAvatar(input);
  const metadata = await sharp(normalized.output).metadata();
  assert.equal(metadata.format, 'webp');
  assert.ok(metadata.width <= 1024);
  assert.ok(metadata.height <= 1024);
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.exif, undefined);
});

test('public profile DTO never exposes the storage key', async () => {
  const result = await withAvatarUrl({ displayName: 'Test', avatarStorageKey: null });
  assert.deepEqual(result, { displayName: 'Test', avatarUrl: null });
});

test('OpenAPI exposes exact avatar schemas and no client storageKey commit contract', () => {
  const contract = fs.readFileSync('openapi.yaml', 'utf8');
  assert.match(contract, /AvatarUploadRequest:/);
  assert.match(contract, /AvatarCommitRequest:[\s\S]*required: \[uploadId\]/);
  const avatarPath = contract.slice(
    contract.indexOf('/api/v1/me/avatar/upload-url:'),
    contract.indexOf('/api/v1/me/oauth-accounts:'),
  );
  assert.doesNotMatch(avatarPath, /storageKey/);
});
