# Хранение аватаров

## Принятые решения

- Identity напрямую владеет private S3 bucket и метаданными upload-сессий; внешний Media Service не используется.
- Для чтения в первой версии выдаётся presigned GET URL с коротким TTL. Переход на CDN возможен без изменения
  immutable object keys и схемы БД.
- Нормализация выполняется синхронно при `PUT /api/v1/me/avatar`: лимит исходного объекта — 10 МБ.
- Malware scanning в первой версии не включён. Защитная граница — allowlist форматов, проверка фактического
  декодируемого формата, pixel limits и полное перекодирование через поддерживаемый `sharp/libvips`.
- Финальный ключ детерминирован как `avatars/{userId}/{uploadId}.webp`; повторная финализация не создаёт дубликат.

## Эксплуатация

`/ready` проверяет PostgreSQL, Redis и доступ к S3 bucket через `HeadBucket`. Никогда не помещайте presigned URL,
access key или secret key в логи. Для production `IDENTITY_S3_ACCESS_KEY` и `IDENTITY_S3_SECRET_KEY` должны
поступать из secret manager. Публичный endpoint обязан использовать HTTPS, а внутренний endpoint — приватный
Docker DNS/сервисный адрес, не `localhost`.

MinIO init устанавливает lifecycle rule: объекты префикса `avatar-staging/` истекают через два дня. Это страховка
поверх прикладного cleanup worker; финальный префикс `avatars/` lifecycle-удалению не подлежит.

Outbox topics `avatar.object-delete` и переходный `media.avatar-delete` обрабатываются прямым S3 DELETE.
`NoSuchKey` идемпотентен. Перед удалением worker проверяет, что ключ не совпадает с текущим
`UserProfile.avatarStorageKey`.

Ключевые метрики: `identity_avatar_upload_sessions_total`, `identity_avatar_finalize_duration_seconds`,
`identity_avatar_storage_errors_total`, `identity_avatar_delete_queue_size`,
`identity_avatar_delete_oldest_age_seconds`, `identity_avatar_orphan_staging_detected_total` и
`identity_readiness{dependency="object_storage"}`.

## Резервное копирование и восстановление

Bucket должен иметь versioning/replication и lifecycle policy согласно инфраструктурному SLA. PostgreSQL и bucket
нужно восстанавливать в согласованную точку. Автоматическое удаление финального объекта без успешной проверки
отсутствия ссылки из БД запрещено.

## Миграция PHP-файлов

Запуск: `pnpm migrate:avatars -- --source <legacy-root> --report <report.json>`. Скрипт не удаляет исходные файлы,
использует приоритет `uploads/users/{id}.jpg`, затем `uploads/users/{id}/avatar.jpg`, затем
`uploads/photos/{id}.jpg`, и пишет воспроизводимый JSON-отчёт. До удаления legacy uploads обязательны backup,
сверка количества и выборочная визуальная проверка.
