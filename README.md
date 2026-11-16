# Molitva Identity v2

Identity — источник истины для зарегистрированных пользователей, аватаров, сессий, состояния учётных записей и RBAC.
Анонимный гость обозначается только отсутствием аутентифицированного субъекта. Identity не создаёт гостевых
пользователей, сессии, роли, разрешения или токены: временным гостевым доступом к публичным LIVE-сессиям и его
лимитом владеет Prayer.

## Технический baseline

- Node.js `22.14.0`;
- pnpm `10.15.1`;
- Prisma CLI и `@prisma/client` `6.19.3`;
- PostgreSQL `17.5-alpine`;
- Express `5.2.1`, Pino `10.3.1`, pino-http `11.0.0`;
- ESLint `9.35.0`, Prettier `3.6.2`;
- версия пакета `2.0.0`.

## Локальный запуск

Скопируйте `.env.example` в `.env`, задайте PostgreSQL, Redis и ключи, затем выполните:

```bash
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm db:migrate:deploy
pnpm start
```

API публикует `/health`, `/ready`, пользовательский JWKS `/.well-known/jwks.json`, отдельный workload JWKS
`/.well-known/service-jwks.json` и защищённые Prometheus-метрики `/metrics`.

Для проверки кода используются:

```bash
pnpm format:check
pnpm lint
pnpm test
TEST_DATABASE_URL=postgresql://... pnpm test:integration
TEST_DATABASE_URL=postgresql://... pnpm verify
```

Integration suite требует заранее созданную одноразовую PostgreSQL 17.5 с применёнными миграциями. Он не
пропускает тесты молча: без `TEST_DATABASE_URL` или `DATABASE_URL` команда завершается ошибкой.

## Конфигурация

Основной URL базы задаётся только через `DATABASE_URL`; устаревший `DB_URL` удалён. Base URL сервисов имеют
единые имена `IDENTITY_BASE_URL`, `CONTENT_BASE_URL`, `COMMUNITY_BASE_URL`, `PRAYER_BASE_URL`,
`NOTIFICATIONS_BASE_URL`. Аватары не зависят от Media Service: Identity напрямую использует private S3 bucket,
настроенный через `IDENTITY_S3_INTERNAL_ENDPOINT`, `IDENTITY_S3_PUBLIC_ENDPOINT`, `IDENTITY_S3_REGION`,
`IDENTITY_S3_BUCKET`, `IDENTITY_S3_ACCESS_KEY` и `IDENTITY_S3_SECRET_KEY`.

Адресные письма регистрируются через `POST /internal/v1/deliveries` в Notifications. Identity подписывает
короткоживущий RS256 service JWT с audience `NOTIFICATIONS_SERVICE_AUDIENCE` и scope `notifications:deliver`.
UUID локальной outbox-записи передаётся как `Idempotency-Key`; запись остаётся pending до ответа `200/202` и
повторяется с backoff после сетевой ошибки или перезапуска. Одноразовые ссылки формируются Identity из
`PUBLIC_WEB_BASE_URL` и никогда не попадают в RabbitMQ.

RabbitMQ задаётся через `RABBITMQ_URL`; в production обязателен `amqps`, отдельные credentials Identity и exchange
`molitva.events`. Publisher использует persistent messages и confirm channel, поэтому RabbitMQ outbox помечается
отправленным только после broker confirm. Старые Community/Prayer sinks остаются управляемыми флагами для
ограниченного dual-publish и отключаются после подтверждения consumer parity. Каталог событий и правила миграции
описаны в [`docs/identity-events.md`](docs/identity-events.md).

## Аватары

Локальный Compose поднимает private MinIO на `127.0.0.1:9010` (console доступна только на loopback-порту `9011`)
и идемпотентно создаёт bucket, service user, минимальную policy и lifecycle для `avatar-staging/`. Клиент сначала
получает presigned PUT через
`POST /api/v1/me/avatar/upload-url`, загружает бинарный файл напрямую, затем подтверждает `uploadId` через
`PUT /api/v1/me/avatar`. Identity проверяет объект, декодирует JPEG/PNG/WebP, применяет EXIF orientation,
удаляет метаданные и сохраняет WebP не более 1024×1024 под immutable key. Пользовательские profile DTO не
выдают `avatarStorageKey` и получают короткоживущий `avatarUrl`; доверенный internal contract может использовать
storage key для межсервисной идентификации.

Фоновые задачи помечают истёкшие upload-сессии, находят старые staging-сироты и удаляют объекты через outbox с
повторами. Подробности эксплуатации и принятые решения приведены в [`docs/avatar-storage.md`](docs/avatar-storage.md).

Для входящих service JWT используются `SERVICE_JWT_ISSUER`, `SERVICE_JWT_AUDIENCE`,
`SERVICE_JWT_MAX_TTL_SECONDS=300` и public key configuration. Для исходящего workload Identity используются
`IDENTITY_SERVICE_PRIVATE_KEY`, `IDENTITY_SERVICE_PUBLIC_KEY`, `IDENTITY_SERVICE_KEY_ID`,
`IDENTITY_SERVICE_SUBJECT=identity` и `SERVICE_JWT_TTL_SECONDS=120`. Секреты передаются через окружение или secret
manager и не записываются в Compose или Git.

Production startup требует `METRICS_BEARER_TOKEN`. При включённом Community sink также нужны совпадающая пара
`IDENTITY_SERVICE_PRIVATE_KEY`/`IDENTITY_SERVICE_PUBLIC_KEY` и `IDENTITY_SERVICE_KEY_ID`. Community должен читать
отдельный workload JWKS Identity.

## Контракт необязательной пользовательской аутентификации

Отсутствие `Authorization` означает `req.auth = null`. Переданный заголовок всегда проходит полную проверку
access token, пользователя, сессии, `sessionVersion` и `authorizationVersion`. Повреждённый, истёкший, отозванный
credential либо credential пользователя в состоянии `BLOCKED` или `DELETED` возвращает `401`; такой запрос не
понижается до гостевого. Публичное доменное чтение при отсутствии токена не должно обращаться в Identity.

Учётные записи `PENDING` могут использовать только `GET /api/v1/auth/session`,
`GET /api/v1/auth/registration-status`, `POST /api/v1/auth/logout`, ограниченный `GET /api/v1/me`,
`PATCH /api/v1/me/profile` для review profile, `GET /api/v1/me/account-review` и
`POST /api/v1/me/account-review/resubmit`. Остальные операции `/me` и OAuth account требуют `ACTIVE`.

## PHP-матрица регистрации и епархии

`POST /api/v1/auth/register` требует подтверждение пароля и применяет поля профиля по legacy-типу аккаунта:

- `LAYPERSON`: имя;
- `CLERGY`: имя, активная епархия, название и адрес храма, имя и телефон настоятеля;
- `CHURCH`: активная епархия, название и адрес храма, имя настоятеля; технический `displayName`, если он не
  передан, равен названию храма.

Правило повторно проверяется сервисным слоем при регистрации, изменении профиля, административной смене типа,
повторной отправке анкеты и одобрении модератором. Поэтому неполный clergy/church профиль или ссылка на
неактивную епархию не могут обойти контракт через другой endpoint. Телефоны сохраняются в нормализованном виде
из цифр. Миграция `20261114010000_php_identity_profile_parity` идемпотентно добавляет все 192 епархии PHP-сайта;
публичный `GET /api/v1/dioceses` возвращает только активные записи.

Вход через ВКонтакте и Яндекс входит в подтверждённый целевой контракт и включён по умолчанию. Production
конфигурация обязана оставить `FEATURE_OAUTH_ENABLED=true` и задать полный комплект client ID, client secret и
redirect URI для обоих провайдеров. Другие OAuth-провайдеры публичным контрактом не поддерживаются.

## Разрешения и системные роли

Разрешения проверяются по точному code, а не по имени роли или wildcard alias.

| Домен          | Permission codes                                                                                                                                                                                                                                                                                                    | Системные роли по умолчанию                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Identity self  | `identity.profile.read_self`, `identity.profile.update_self`, `identity.sessions.manage_self`                                                                                                                                                                                                                       | `user`, `admin`                                                                                                                     |
| Identity admin | `identity.users.read`, `identity.users.create`, `identity.users.update`, `identity.users.status_manage`, `identity.users.review`, `identity.roles.manage`, `identity.sessions.revoke_any`, `identity.audit.read`                                                                                                    | `admin`                                                                                                                             |
| Prayer         | `prayer.custom_text.use`, `prayer.requests.review`                                                                                                                                                                                                                                                                  | `blesser`, `admin`; reviewer также остаётся у `moderator` из v1                                                                     |
| Prayer admin   | `prayer.requests.manage`, `prayer.approvals.revoke`, `prayer.moderation.manage`, `prayer.sessions.manage`, `prayer.audit.read`, `prayer.operations.manage`                                                                                                                                                          | все: `admin`; `prayer.moderation.manage`: также `moderator`                                                                         |
| Content        | `content.catalog.manage`, `content.cms.manage`, `content.legal.manage`, `content.contacts.manage`, `content.requests.manage`, `content.templates.manage`, `content.review`, `content.publish`, `content.audit.read`                                                                                                 | `admin`                                                                                                                             |
| Community      | `community.groups.read`, `community.groups.create`, `community.groups.moderate`, `community.groups.delete`, `community.content.moderate`, `community.content.delete_any`, `community.members.moderate`, `community.messages.moderate`, `community.reports.read`, `community.reports.review`, `community.audit.read` | все: `admin`; `content_moderator` не получает `community.groups.create`, `community.groups.delete` и `community.content.delete_any` |
| Support        | `support.read`, `support.assign`, `support.reply`, `support.manage`                                                                                                                                                                                                                                                 | `support_agent`, `admin`                                                                                                            |

`prayer.sessions.moderate` и `support.requests.manage` сохранены как deprecated legacy codes и не являются
alias новых разрешений. Миграция v2 выводит staging NOTICE для custom roles, которые всё ещё используют эти коды.
Системная роль не назначается из `accountKind`; единственной базовой ролью остаётся `user`.

## Внутренняя service authentication

Production принимает только `Authorization: Bearer <service JWT>` с подписью RS256. JWT должен содержать
известный `kid`, настроенный issuer, `aud=identity-internal`, `sub`, `iat`, `exp` и срок жизни не более 300 секунд.
Scopes передаются строкой в claim `scope` либо массивом `scopes`.

| Endpoint                                              | Обязательный scope                                      |
| ----------------------------------------------------- | ------------------------------------------------------- |
| `POST /internal/v1/auth/introspect`                   | `identity.auth.introspect`                              |
| `GET /internal/v1/users/{id}/context` и batch context | `identity.users.context.read`                           |
| `GET /internal/v1/prayer/reviewers`                   | `identity.prayer.reviewers.read`                        |
| `GET /internal/v1/users/{id}/notification-target`     | `identity.notifications.target.read`                    |
| `GET /metrics`                                        | `identity.metrics.read` или отдельный monitoring bearer |

Статический `SERVICE_AUTH_SECRET` разрешён только как development/test fallback и отклоняется production
validation. Пользовательский access JWT не соответствует service issuer/audience contract. Успешные JSON-ответы
имеют envelope `{data, meta:{requestId}}`, ошибки — `{error:{code,message,details,requestId}}`.

Notification target содержит email только для пользователя `ACTIVE` с подтверждённым email и включёнными
уведомлениями. Ответ всегда содержит `Cache-Control: no-store`; user context не содержит notification address,
phone, address или OAuth profile.

## Версионированные события учётной записи

Каждое внешне значимое изменение состояния или effective permissions увеличивает
`users.authorization_version` в одной транзакции с audit record и outbox insert. Access JWT содержит строковый
claim `av`; introspection и context возвращают `authorizationVersion` как десятичную строку.

Канонические события — `account.state_changed` и `account.permissions_changed`:

```json
{
  "eventId": "uuid",
  "type": "account.state_changed",
  "userId": "42",
  "version": "8",
  "occurredAt": "2026-09-05T12:00:00.000Z",
  "data": {
    "previousStatus": "ACTIVE",
    "status": "BLOCKED",
    "accountKind": "LAYPERSON",
    "reviewStatus": "NOT_REQUIRED"
  }
}
```

Prayer и Community имеют независимые delivery rows, leases, attempts, backoff и acknowledgements. Prayer callback
подписывается HMAC-SHA256 по `timestamp + "." + rawBody` в `X-Callback-Timestamp` и
`X-Callback-Signature: sha256=<hex>`. Prayer получает sink-specific `account.blocked`, `account.unblocked`,
`account.restored`, `account.deleted`, `account.permissions_changed` без канонического объекта `data`.

Community callback использует `Authorization: Bearer <service JWT>` с RS256, отдельным workload key Identity,
`aud=community-internal`, `sub=identity`, обязательными `kid`, `iat`, `exp`, `jti`, scope
`community.identity.events.write` и TTL не более 300 секунд. Identity публикует public key только через
`/.well-known/service-jwks.json`. Для Community состояния преобразуются в `user.blocked`, `user.deleted` и
`user.restored`; нерелевантные события подтверждаются локально без неподдерживаемого callback.

Consumers дедуплицируют `(source,eventId)`, отклоняют тот же ID с другим payload hash и применяют snapshot только
при более новой `version`. Реализация signer находится в `src/services/service-token-service.js`.

## Docker и обновление PostgreSQL

Compose использует non-root runtime, healthcheck, log rotation, PostgreSQL `17.5-alpine` и внешнюю сеть
`molitva-backend`. Сервисный image устанавливает зависимости командой `pnpm install --frozen-lockfile`.
Production startup выполняет только `prisma migrate deploy`; `migrate dev` и `db push` при запуске запрещены.

Проверенная процедура перехода PostgreSQL 15 → 17, backup/restore и rollback описана в
[`docs/postgresql-15-to-17.md`](docs/postgresql-15-to-17.md).
