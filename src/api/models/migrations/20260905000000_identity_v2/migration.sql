-- Identity v2: exact domain permissions, monotonic authorization state and
-- independent integration-event delivery state.
ALTER TABLE "identity"."users"
    ADD COLUMN "authorization_version" BIGINT NOT NULL DEFAULT 1,
    ADD CONSTRAINT "ck_identity_users_authorization_version" CHECK ("authorization_version" > 0);

ALTER TABLE "identity"."outbox_events"
    ADD COLUMN "event_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN "user_id" BIGINT;

CREATE UNIQUE INDEX "uq_identity_outbox_event_id"
    ON "identity"."outbox_events" ("event_id");

ALTER TABLE "identity"."outbox_events"
    ADD CONSTRAINT "outbox_events_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "identity"."outbox_deliveries" (
    "id" BIGSERIAL PRIMARY KEY,
    "event_id" BIGINT NOT NULL,
    "sink" VARCHAR(32) NOT NULL,
    "status" "identity"."outbox_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "outbox_deliveries_event_id_fkey"
      FOREIGN KEY ("event_id") REFERENCES "identity"."outbox_events"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ck_identity_outbox_delivery_attempts" CHECK ("attempts" >= 0)
);

CREATE UNIQUE INDEX "uq_identity_outbox_delivery_sink"
    ON "identity"."outbox_deliveries" ("event_id", "sink");
CREATE INDEX "idx_identity_outbox_deliveries_claim"
    ON "identity"."outbox_deliveries" ("status", "available_at");

INSERT INTO "identity"."permissions" ("code", "name") VALUES
    ('prayer.requests.manage', 'Управление очередью молитвенных заявок'),
    ('prayer.approvals.revoke', 'Отзыв благословения'),
    ('prayer.moderation.manage', 'Глобальная модерация Prayer'),
    ('prayer.sessions.manage', 'Административное управление сессиями Prayer'),
    ('prayer.audit.read', 'Чтение аудита Prayer'),
    ('prayer.operations.manage', 'Операционное управление Prayer'),
    ('content.cms.manage', 'Управление CMS'),
    ('content.legal.manage', 'Управление юридическими материалами'),
    ('content.contacts.manage', 'Управление контактами'),
    ('content.requests.manage', 'Управление заявками Content'),
    ('content.templates.manage', 'Управление шаблонами Content'),
    ('content.review', 'Рецензирование Content'),
    ('content.publish', 'Публикация Content'),
    ('content.audit.read', 'Чтение аудита Content'),
    ('community.groups.read', 'Чтение групп для модерации'),
    ('community.groups.moderate', 'Модерация групп'),
    ('community.groups.delete', 'Удаление групп'),
    ('community.members.moderate', 'Модерация участников'),
    ('community.messages.moderate', 'Модерация сообщений'),
    ('community.reports.read', 'Чтение жалоб Community'),
    ('community.reports.review', 'Рассмотрение жалоб Community'),
    ('community.audit.read', 'Чтение аудита Community'),
    ('support.read', 'Чтение обращений поддержки'),
    ('support.assign', 'Назначение обращений поддержки'),
    ('support.reply', 'Ответ на обращения поддержки'),
    ('support.manage', 'Управление поддержкой')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "identity"."roles" ("code", "name", "description", "is_system") VALUES
    ('content_moderator', 'Модератор контента', 'Модерация Community без права удаления групп', TRUE),
    ('support_agent', 'Специалист поддержки', 'Обработка обращений поддержки', TRUE)
ON CONFLICT ("code") DO UPDATE SET "is_system" = TRUE, "is_active" = TRUE;

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "identity"."roles" r CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'admin' AND p."code" IN (
  'prayer.requests.manage','prayer.approvals.revoke','prayer.moderation.manage',
  'prayer.sessions.manage','prayer.audit.read','prayer.operations.manage',
  'content.cms.manage','content.legal.manage','content.contacts.manage',
  'content.requests.manage','content.templates.manage','content.review','content.publish','content.audit.read',
  'community.groups.read','community.groups.moderate','community.groups.delete',
  'community.members.moderate','community.messages.moderate','community.reports.read',
  'community.reports.review','community.audit.read','support.read','support.assign','support.reply','support.manage'
) ON CONFLICT DO NOTHING;

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "identity"."roles" r JOIN "identity"."permissions" p
  ON p."code" = 'prayer.moderation.manage'
WHERE r."code" = 'moderator' ON CONFLICT DO NOTHING;

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "identity"."roles" r CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'content_moderator' AND p."code" IN (
  'community.groups.read','community.groups.moderate','community.content.moderate',
  'community.members.moderate','community.messages.moderate','community.reports.read',
  'community.reports.review','community.audit.read'
) ON CONFLICT DO NOTHING;

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "identity"."roles" r CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'support_agent' AND p."code" IN
  ('support.read','support.assign','support.reply','support.manage')
ON CONFLICT DO NOTHING;

CREATE INDEX "idx_identity_reviewers_status_kind"
    ON "identity"."users" ("status", "account_kind", "id");
CREATE INDEX "idx_identity_user_roles_role_effective"
    ON "identity"."user_roles" ("role_id", "expires_at", "user_id")
    WHERE "revoked_at" IS NULL;

-- Staging rehearsal surfaces custom roles that require a manual mapping.
DO $$
DECLARE role_codes TEXT;
BEGIN
  SELECT string_agg(DISTINCT r."code", ', ' ORDER BY r."code") INTO role_codes
  FROM "identity"."roles" r
  JOIN "identity"."role_permissions" rp ON rp."role_id" = r."id"
  JOIN "identity"."permissions" p ON p."id" = rp."permission_id"
  WHERE NOT r."is_system" AND p."code" IN ('prayer.sessions.moderate', 'support.requests.manage');
  RAISE NOTICE 'Identity v2 deprecated-permission custom roles: %', COALESCE(role_codes, '<none>');
END $$;
