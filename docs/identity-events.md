# Каталог событий Identity v1

Identity публикует безопасные факты в durable topic exchange `molitva.events`. Routing key совпадает с типом и
версией события. Сообщения persistent, отправляются через confirm channel и повторяются из transactional outbox,
пока broker не подтвердит публикацию. Гарантия доставки — at-least-once; consumers обязаны дедуплицировать
`eventId` и применять событие идемпотентно.

## Envelope

```json
{
  "eventId": "uuid",
  "eventType": "identity.account.created",
  "eventVersion": 1,
  "occurredAt": "2026-09-08T00:00:00.000Z",
  "producer": "identity",
  "correlationId": "request-id-or-event-id",
  "causationId": null,
  "payload": {}
}
```

Поля payload проходят allowlist-проверку. Email, телефон, токены, password hash, адрес, приватный профиль,
service JWT и URL запрещены. Несовместимое изменение payload получает новый `eventVersion` и routing key.

## События

| Routing key                          | Payload                                    | Владелец | Начальные consumers      |
| ------------------------------------ | ------------------------------------------ | -------- | ------------------------ |
| `identity.account.created.v1`        | `userId`, `status`, `accountKind`          | Identity | Community, Prayer        |
| `identity.account.email-verified.v1` | `userId`, `status`                         | Identity | Community, Notifications |
| `identity.account.blocked.v1`        | `userId`, `status`, `authorizationVersion` | Identity | Community, Prayer        |
| `identity.account.unblocked.v1`      | `userId`, `status`, `authorizationVersion` | Identity | Community, Prayer        |
| `identity.account.deleted.v1`        | `userId`, `status`, `authorizationVersion` | Identity | Community, Prayer        |
| `identity.profile.avatar-changed.v1` | `userId`, `hasAvatar`                      | Identity | Community                |

`identity.profile.avatar-changed.v1` не содержит object key или presigned URL. Password reset, email verification,
email change и invitation являются адресными командами и отправляются напрямую в Notifications, а не в exchange.

## Миграция старых sinks

Старые sinks инвентаризированы: Prayer получает HMAC callback `/internal/v1/identity/events`, Community —
RS256 callback `/internal/v1/events/identity`. Они сохраняются за флагами `IDENTITY_EVENT_PRAYER_ENABLED` и
`IDENTITY_EVENT_COMMUNITY_ENABLED` только на период dual-publish. Перед отключением владелец каждого consumer
подтверждает inbox/dedup по `(producer,eventId)`, повторную доставку без повторного эффекта и parity состояния.
После подтверждения флаги выключаются; синхронные internal API и JWKS остаются HTTP.

Метрики сравнения каналов: `identity_outbox_delivery_attempts_total`,
`identity_outbox_delivery_failures_total`, `identity_rabbitmq_publish_total`, `identity_rabbitmq_outbox_size` и
`identity_rabbitmq_outbox_lag_seconds`. Расхождения расследуются по `eventId`/`correlationId`, без логирования
payload.
