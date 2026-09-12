const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const settings = require('../config/settings');

const configured = () =>
  Boolean(
    settings.s3.internalEndpoint &&
      settings.s3.publicEndpoint &&
      settings.s3.region &&
      settings.s3.bucket &&
      settings.s3.accessKeyId &&
      settings.s3.secretAccessKey,
  );

function client(endpoint) {
  return new S3Client({
    endpoint,
    region: settings.s3.region,
    forcePathStyle: settings.s3.forcePathStyle,
    credentials: {
      accessKeyId: settings.s3.accessKeyId,
      secretAccessKey: settings.s3.secretAccessKey,
    },
  });
}

let internalClient;
let publicClient;
const internal = () => (internalClient ??= client(settings.s3.internalEndpoint));
const external = () => (publicClient ??= client(settings.s3.publicEndpoint));
const requestOptions = () => ({ abortSignal: AbortSignal.timeout(10_000) });

function assertConfigured() {
  if (!configured()) throw new Error('Object storage is not configured');
}

async function createUploadUrl(key, contentType, contentLength) {
  assertConfigured();
  return getSignedUrl(
    external(),
    new PutObjectCommand({
      Bucket: settings.s3.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    }),
    {
      expiresIn: settings.s3.uploadUrlTtlSeconds,
      signableHeaders: new Set(['content-type', 'content-length']),
    },
  );
}

async function createDownloadUrl(key) {
  assertConfigured();
  return getSignedUrl(external(), new GetObjectCommand({ Bucket: settings.s3.bucket, Key: key }), {
    expiresIn: settings.s3.downloadUrlTtlSeconds,
  });
}

async function headObject(key) {
  assertConfigured();
  return internal().send(new HeadObjectCommand({ Bucket: settings.s3.bucket, Key: key }), requestOptions());
}

async function getObjectBuffer(key, maximumBytes) {
  assertConfigured();
  const result = await internal().send(
    new GetObjectCommand({ Bucket: settings.s3.bucket, Key: key }),
    requestOptions(),
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of result.Body) {
    size += chunk.length;
    if (size > maximumBytes) {
      result.Body.destroy?.();
      const error = new Error('Object exceeds maximum buffered size');
      error.code = 'OBJECT_TOO_LARGE';
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function putCanonical(key, body, metadata = {}) {
  assertConfigured();
  return internal().send(
    new PutObjectCommand({
      Bucket: settings.s3.bucket,
      Key: key,
      Body: body,
      ContentLength: body.length,
      ContentType: 'image/webp',
      CacheControl: 'public, max-age=31536000, immutable',
      Metadata: metadata,
    }),
    requestOptions(),
  );
}

async function deleteObject(key) {
  assertConfigured();
  return internal().send(new DeleteObjectCommand({ Bucket: settings.s3.bucket, Key: key }), requestOptions());
}

async function listObjects(prefix) {
  assertConfigured();
  const objects = [];
  let ContinuationToken;
  do {
    const result = await internal().send(
      new ListObjectsV2Command({
        Bucket: settings.s3.bucket,
        Prefix: prefix,
        ContinuationToken,
        MaxKeys: 1000,
      }),
      requestOptions(),
    );
    objects.push(...(result.Contents ?? []));
    ContinuationToken = result.IsTruncated ? result.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return objects;
}

const listStagingObjects = () => listObjects('avatar-staging/');
const listCanonicalObjects = () => listObjects('avatars/');

async function ready() {
  if (!configured()) return false;
  try {
    await internal().send(new HeadBucketCommand({ Bucket: settings.s3.bucket }), requestOptions());
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  configured,
  createDownloadUrl,
  createUploadUrl,
  deleteObject,
  getObjectBuffer,
  headObject,
  listCanonicalObjects,
  listStagingObjects,
  putCanonical,
  ready,
};
