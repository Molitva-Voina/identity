const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const prisma = require('../api/models');
const settings = require('../config/settings');
const objectStore = require('../integrations/object-store');
const { AppError, errors } = require('../errors/app-error');
const { enqueue, enqueueRabbitEvent } = require('./outbox-service');
const metrics = require('./metrics-service');
const { logger } = require('../config/logger');

const CONTENT_TYPE_BY_FORMAT = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const stagingKey = (userId, uploadId) => `avatar-staging/${userId}/${uploadId}`;
const finalKey = (userId, uploadId) => `avatars/${userId}/${uploadId}.webp`;
const elapsedSeconds = (started) => Number(process.hrtime.bigint() - started) / 1e9;
const isNotFound = (error) =>
  error?.name === 'NotFound' || error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404;
const REJECTED_ERROR_CODES = new Set([
  'AVATAR_UPLOAD_INVALID',
  'AVATAR_FILE_TOO_LARGE',
  'AVATAR_MEDIA_TYPE_UNSUPPORTED',
  'AVATAR_IMAGE_INVALID',
]);

function storageUnavailable() {
  return errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Хранилище аватаров временно недоступно');
}

async function withAvatarUrl(profile) {
  if (!profile) return profile;
  const { avatarStorageKey, ...safeProfile } = profile;
  if (!avatarStorageKey) return { ...safeProfile, avatarUrl: null };
  try {
    return { ...safeProfile, avatarUrl: await objectStore.createDownloadUrl(avatarStorageKey) };
  } catch {
    throw storageUnavailable();
  }
}

async function createAvatarUpload(userId, input, context = {}) {
  const started = process.hrtime.bigint();
  const uploadId = randomUUID();
  const key = stagingKey(userId, uploadId);
  const expiresAt = new Date(Date.now() + settings.s3.uploadUrlTtlSeconds * 1000);
  let uploadUrl;
  try {
    uploadUrl = await objectStore.createUploadUrl(key, input.contentType, input.size);
  } catch {
    metrics.increment('identity_avatar_storage_errors_total', { operation: 'presign_put' });
    throw storageUnavailable();
  }
  await prisma.avatarUpload.create({
    data: {
      id: uploadId,
      userId,
      stagingStorageKey: key,
      declaredContentType: input.contentType,
      declaredSizeBytes: BigInt(input.size),
      expiresAt,
    },
  });
  metrics.increment('identity_avatar_upload_sessions_total', { status: 'created' });
  metrics.observe('identity_avatar_upload_url_duration_seconds', {}, elapsedSeconds(started));
  logger.info(
    { requestId: context.requestId, userId: userId.toString(), uploadId, operation: 'avatar_upload_create' },
    'Avatar upload session created',
  );
  return {
    uploadId,
    uploadUrl,
    method: 'PUT',
    headers: { 'Content-Type': input.contentType },
    expiresIn: settings.s3.uploadUrlTtlSeconds,
  };
}

async function normalizeAvatar(input) {
  let metadata;
  try {
    metadata = await sharp(input, {
      animated: false,
      failOn: 'warning',
      limitInputPixels: settings.avatar.maxPixels,
    }).metadata();
  } catch {
    metrics.increment('identity_avatar_storage_errors_total', { operation: 'decode' });
    throw errors.unprocessable('AVATAR_IMAGE_INVALID', 'Файл не декодируется как допустимое изображение');
  }
  if (!CONTENT_TYPE_BY_FORMAT[metadata.format]) {
    throw errors.unsupportedMedia('AVATAR_MEDIA_TYPE_UNSUPPORTED', 'Формат изображения не поддерживается');
  }
  if (!metadata.width || !metadata.height || metadata.pages > 1) {
    throw errors.unprocessable('AVATAR_IMAGE_INVALID', 'Анимированные или повреждённые изображения запрещены');
  }
  if (
    metadata.width > settings.avatar.maxWidth ||
    metadata.height > settings.avatar.maxHeight ||
    metadata.width * metadata.height > settings.avatar.maxPixels
  ) {
    throw errors.unprocessable('AVATAR_IMAGE_INVALID', 'Размеры изображения превышают допустимые ограничения');
  }
  let output;
  try {
    output = await sharp(input, { animated: false, failOn: 'warning', limitInputPixels: settings.avatar.maxPixels })
      .rotate()
      .resize({
        width: settings.avatar.outputMaxSize,
        height: settings.avatar.outputMaxSize,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82, effort: 4 })
      .toBuffer();
  } catch {
    metrics.increment('identity_avatar_storage_errors_total', { operation: 'normalize' });
    throw errors.unprocessable('AVATAR_IMAGE_INVALID', 'Не удалось безопасно обработать изображение');
  }
  return { output, metadata, actualContentType: CONTENT_TYPE_BY_FORMAT[metadata.format] };
}

async function transitionToTerminal(session, status) {
  await prisma.$transaction(async (db) => {
    const changed = await db.avatarUpload.updateMany({
      where: { id: session.id, userId: session.userId, status: 'PENDING' },
      data: { status },
    });
    if (changed.count) {
      await enqueue(db, 'avatar.object-delete', {
        storageKey: session.stagingStorageKey,
        reason: status.toLowerCase(),
      });
    }
  });
  metrics.increment('identity_avatar_upload_sessions_total', { status: status.toLowerCase() });
}

async function committedProfile(userId) {
  const profile = await prisma.userProfile.findUnique({ where: { userId }, include: { diocese: true } });
  if (!profile) throw errors.notFound();
  return withAvatarUrl(profile);
}

async function commitAvatar(userId, uploadId, context = {}) {
  const started = process.hrtime.bigint();
  let canonicalKey;
  let canonicalCommitted = false;
  const session = await prisma.avatarUpload.findFirst({ where: { id: uploadId, userId } });
  if (!session) throw errors.notFound('AVATAR_UPLOAD_NOT_FOUND', 'Загрузка аватара не найдена');
  if (session.status === 'COMMITTED') return committedProfile(userId);
  if (session.status === 'EXPIRED') throw errors.gone('AVATAR_UPLOAD_EXPIRED', 'Срок загрузки аватара истёк');
  if (session.status !== 'PENDING') {
    throw errors.conflict('AVATAR_UPLOAD_STATE_INVALID', 'Загрузка аватара не может быть завершена');
  }
  if (session.expiresAt <= new Date()) {
    await transitionToTerminal(session, 'EXPIRED');
    throw errors.gone('AVATAR_UPLOAD_EXPIRED', 'Срок загрузки аватара истёк');
  }

  try {
    let head;
    try {
      head = await objectStore.headObject(session.stagingStorageKey);
    } catch (error) {
      metrics.increment('identity_avatar_storage_errors_total', { operation: 'head' });
      if (isNotFound(error)) {
        const missing = errors.unprocessable('AVATAR_IMAGE_INVALID', 'Загруженный объект не найден');
        missing.retryable = true;
        throw missing;
      }
      throw storageUnavailable();
    }
    const actualSize = Number(head.ContentLength ?? -1);
    if (actualSize < 1 || actualSize > settings.avatar.maxBytes) {
      throw errors.tooLarge('AVATAR_FILE_TOO_LARGE', 'Размер изображения превышает допустимый лимит');
    }
    if (BigInt(actualSize) !== session.declaredSizeBytes) {
      throw errors.badRequest('AVATAR_UPLOAD_INVALID', 'Фактический размер не совпадает с заявленным');
    }
    const actualHeader = head.ContentType?.split(';', 1)[0]?.trim().toLowerCase();
    if (actualHeader !== session.declaredContentType) {
      throw errors.badRequest('AVATAR_UPLOAD_INVALID', 'Фактический Content-Type не совпадает с заявленным');
    }
    let input;
    try {
      input = await objectStore.getObjectBuffer(session.stagingStorageKey, settings.avatar.maxBytes);
    } catch (error) {
      metrics.increment('identity_avatar_storage_errors_total', { operation: 'get' });
      if (error?.code === 'OBJECT_TOO_LARGE') {
        throw errors.tooLarge('AVATAR_FILE_TOO_LARGE', 'Размер изображения превышает допустимый лимит');
      }
      throw storageUnavailable();
    }
    const normalized = await normalizeAvatar(input);
    if (normalized.actualContentType !== session.declaredContentType) {
      throw errors.unsupportedMedia(
        'AVATAR_MEDIA_TYPE_UNSUPPORTED',
        'Фактический формат изображения не совпадает с заявленным',
      );
    }
    const key = finalKey(userId, uploadId);
    canonicalKey = key;
    try {
      await objectStore.putCanonical(key, normalized.output, {
        'avatar-upload-id': uploadId,
        'avatar-user-id': userId.toString(),
      });
    } catch {
      metrics.increment('identity_avatar_storage_errors_total', { operation: 'put' });
      throw storageUnavailable();
    }

    const result = await prisma.$transaction(async (db) => {
      const currentSession = await db.avatarUpload.findFirst({ where: { id: uploadId, userId } });
      if (currentSession?.status === 'COMMITTED') {
        return db.userProfile.findUnique({ where: { userId }, include: { diocese: true } });
      }
      if (!currentSession || currentSession.status !== 'PENDING' || currentSession.expiresAt <= new Date()) {
        throw errors.conflict('AVATAR_UPLOAD_STATE_INVALID', 'Состояние загрузки изменилось');
      }
      const current = await db.userProfile.findUnique({ where: { userId } });
      const profile = await db.userProfile.update({
        where: { userId },
        data: { avatarStorageKey: key },
        include: { diocese: true },
      });
      await db.avatarUpload.update({
        where: { id: uploadId },
        data: { status: 'COMMITTED', finalStorageKey: key, committedAt: new Date() },
      });
      if (current?.avatarStorageKey && current.avatarStorageKey !== key) {
        await enqueue(db, 'avatar.object-delete', { storageKey: current.avatarStorageKey, reason: 'replaced' });
      }
      await enqueue(db, 'avatar.object-delete', { storageKey: session.stagingStorageKey, reason: 'committed' });
      await enqueueRabbitEvent(
        db,
        'identity.profile.avatar-changed',
        { userId: userId.toString(), hasAvatar: true },
        { userId, correlationId: context.requestId },
      );
      return profile;
    });
    canonicalCommitted = true;
    metrics.increment('identity_avatar_upload_sessions_total', { status: 'committed' });
    metrics.observe('identity_avatar_finalize_duration_seconds', {}, elapsedSeconds(started));
    metrics.increment('identity_avatar_input_bytes_total', {}, input.length);
    metrics.increment('identity_avatar_output_bytes_total', {}, normalized.output.length);
    logger.info(
      {
        requestId: context.requestId,
        userId: userId.toString(),
        uploadId,
        operation: 'avatar_finalize',
        result: 'committed',
      },
      'Avatar finalized',
    );
    return withAvatarUrl(result);
  } catch (error) {
    if (canonicalKey && !canonicalCommitted) {
      try {
        await objectStore.deleteObject(canonicalKey);
      } catch (cleanupError) {
        metrics.increment('identity_avatar_storage_errors_total', { operation: 'compensating_delete' });
        logger.error(
          { cleanupError, userId: userId.toString(), uploadId, storageKey: canonicalKey },
          'Failed to remove canonical avatar after database failure',
        );
      }
    }
    if (error instanceof AppError && REJECTED_ERROR_CODES.has(error.code) && !error.retryable) {
      await transitionToTerminal(session, 'REJECTED');
    }
    logger.warn(
      {
        requestId: context.requestId,
        userId: userId.toString(),
        uploadId,
        operation: 'avatar_finalize',
        result: error.code ?? 'failure',
      },
      'Avatar finalization failed',
    );
    throw error;
  }
}

async function deleteAvatar(userId, context = {}) {
  await prisma.$transaction(async (db) => {
    const current = await db.userProfile.findUnique({ where: { userId } });
    if (!current) throw errors.notFound();
    if (!current.avatarStorageKey) return;
    await db.userProfile.update({ where: { userId }, data: { avatarStorageKey: null } });
    await enqueue(db, 'avatar.object-delete', { storageKey: current.avatarStorageKey, reason: 'user_deleted' });
    await enqueueRabbitEvent(
      db,
      'identity.profile.avatar-changed',
      { userId: userId.toString(), hasAvatar: false },
      { userId, correlationId: context.requestId },
    );
  });
  logger.info(
    { requestId: context.requestId, userId: userId.toString(), operation: 'avatar_delete' },
    'Avatar deletion scheduled',
  );
}

module.exports = {
  commitAvatar,
  createAvatarUpload,
  deleteAvatar,
  finalKey,
  normalizeAvatar,
  stagingKey,
  withAvatarUrl,
};
