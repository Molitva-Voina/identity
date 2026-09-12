-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "identity";

-- CreateEnum
CREATE TYPE "identity"."user_status" AS ENUM ('pending', 'active', 'blocked', 'deleted');

-- CreateEnum
CREATE TYPE "identity"."account_kind" AS ENUM ('layperson', 'clergy', 'church');

-- CreateEnum
CREATE TYPE "identity"."account_review_status" AS ENUM ('not_required', 'pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "identity"."oauth_provider" AS ENUM ('vk', 'yandex');

-- CreateEnum
CREATE TYPE "identity"."auth_method" AS ENUM ('password', 'oauth');

-- CreateEnum
CREATE TYPE "identity"."auth_session_status" AS ENUM ('active', 'revoked', 'compromised');

-- CreateEnum
CREATE TYPE "identity"."action_token_type" AS ENUM ('email_verification', 'password_reset', 'email_change');

-- CreateEnum
CREATE TYPE "identity"."auth_event_type" AS ENUM ('registration', 'email_verification_requested', 'email_verified', 'email_change_requested', 'email_changed', 'login_success', 'login_failed', 'oauth_login_success', 'oauth_login_failed', 'oauth_account_linked', 'oauth_account_unlinked', 'session_created', 'session_refreshed', 'session_revoked', 'session_compromised', 'logout', 'password_changed', 'password_reset_requested', 'password_reset_completed', 'account_review_submitted', 'account_review_approved', 'account_review_rejected', 'user_created_by_admin', 'user_updated_by_admin', 'user_status_changed', 'role_created', 'role_updated', 'role_disabled', 'role_permission_changed', 'role_granted', 'role_revoked', 'consent_accepted', 'consent_revoked');

-- CreateTable
CREATE TABLE "identity"."account_reviews" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "status" "identity"."account_review_status" NOT NULL,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by_user_id" BIGINT,
    "reviewed_at" TIMESTAMPTZ(6),
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."action_tokens" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "token_type" "identity"."action_token_type" NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "requested_ip" INET,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "action_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."auth_events" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT,
    "actor_user_id" BIGINT,
    "session_id" UUID,
    "oauth_account_id" BIGINT,
    "event_type" "identity"."auth_event_type" NOT NULL,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "ip_address" INET,
    "user_agent" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."auth_session_tokens" (
    "id" BIGSERIAL NOT NULL,
    "session_id" UUID NOT NULL,
    "parent_token_id" BIGINT,
    "token_hash" VARCHAR(128) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "reuse_detected_at" TIMESTAMPTZ(6),

    CONSTRAINT "auth_session_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."auth_sessions" (
    "id" UUID NOT NULL,
    "user_id" BIGINT NOT NULL,
    "oauth_account_id" BIGINT,
    "auth_method" "identity"."auth_method" NOT NULL,
    "status" "identity"."auth_session_status" NOT NULL DEFAULT 'active',
    "user_session_version" INTEGER NOT NULL,
    "client_type" VARCHAR(32) NOT NULL DEFAULT 'web',
    "device_name" VARCHAR(150),
    "ip_address" INET,
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idle_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" BIGINT,
    "revoked_reason" TEXT,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."dioceses" (
    "id" BIGSERIAL NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dioceses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."oauth_accounts" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "provider" "identity"."oauth_provider" NOT NULL,
    "provider_subject" VARCHAR(255) NOT NULL,
    "provider_email" VARCHAR(320),
    "provider_email_verified" BOOLEAN NOT NULL DEFAULT false,
    "profile" JSONB NOT NULL DEFAULT '{}',
    "linked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."permissions" (
    "id" BIGSERIAL NOT NULL,
    "code" VARCHAR(128) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."role_permissions" (
    "role_id" BIGINT NOT NULL,
    "permission_id" BIGINT NOT NULL,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "identity"."roles" (
    "id" BIGSERIAL NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."user_consents" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "document_code" VARCHAR(64) NOT NULL,
    "document_version" VARCHAR(64) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_ip" INET,
    "user_agent" TEXT,
    "revoked_at" TIMESTAMPTZ(6),
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "user_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."user_preferences" (
    "user_id" BIGINT NOT NULL,
    "notifications_enabled" BOOLEAN NOT NULL DEFAULT true,
    "locale" VARCHAR(16) NOT NULL DEFAULT 'ru',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Europe/Moscow',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "identity"."user_profiles" (
    "user_id" BIGINT NOT NULL,
    "display_name" VARCHAR(192) NOT NULL,
    "phone" VARCHAR(50),
    "address" VARCHAR(300),
    "diocese_id" BIGINT,
    "church_name" VARCHAR(150),
    "church_address" VARCHAR(300),
    "supervisor_name" VARCHAR(192),
    "supervisor_phone" VARCHAR(50),
    "avatar_storage_key" VARCHAR(500),
    "social_links" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "identity"."user_roles" (
    "id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "role_id" BIGINT NOT NULL,
    "granted_by_user_id" BIGINT,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" BIGINT,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."users" (
    "id" BIGSERIAL NOT NULL,
    "email" VARCHAR(320),
    "password_hash" VARCHAR(255),
    "account_kind" "identity"."account_kind" NOT NULL DEFAULT 'layperson',
    "status" "identity"."user_status" NOT NULL DEFAULT 'pending',
    "email_verified_at" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "status_changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blocked_at" TIMESTAMPTZ(6),
    "blocked_reason" TEXT,
    "deleted_at" TIMESTAMPTZ(6),
    "session_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_account_reviews_user" ON "identity"."account_reviews"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "action_tokens_token_hash_key" ON "identity"."action_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "idx_identity_action_tokens_user_type" ON "identity"."action_tokens"("user_id", "token_type", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_identity_auth_events_user_created" ON "identity"."auth_events"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_identity_auth_events_type_created" ON "identity"."auth_events"("event_type", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_auth_session_tokens_child" ON "identity"."auth_session_tokens"("parent_token_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_session_tokens_token_hash_key" ON "identity"."auth_session_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_dioceses_name" ON "identity"."dioceses"("name");

-- CreateIndex
CREATE INDEX "idx_identity_oauth_accounts_user" ON "identity"."oauth_accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_oauth_provider_subject" ON "identity"."oauth_accounts"("provider", "provider_subject");

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_oauth_user_provider" ON "identity"."oauth_accounts"("user_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "identity"."permissions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "identity"."roles"("code");

-- CreateIndex
CREATE INDEX "idx_identity_user_consents_user" ON "identity"."user_consents"("user_id", "accepted_at" DESC);

-- CreateIndex
CREATE INDEX "idx_identity_profiles_diocese" ON "identity"."user_profiles"("diocese_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_identity_users_email" ON "identity"."users"("email");

-- CreateIndex
CREATE INDEX "idx_identity_users_status_created" ON "identity"."users"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_identity_users_kind_status" ON "identity"."users"("account_kind", "status");

-- AddForeignKey
ALTER TABLE "identity"."account_reviews" ADD CONSTRAINT "account_reviews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."account_reviews" ADD CONSTRAINT "account_reviews_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "identity"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."action_tokens" ADD CONSTRAINT "action_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_events" ADD CONSTRAINT "auth_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_events" ADD CONSTRAINT "auth_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_events" ADD CONSTRAINT "auth_events_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "identity"."auth_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_events" ADD CONSTRAINT "auth_events_oauth_account_id_fkey" FOREIGN KEY ("oauth_account_id") REFERENCES "identity"."oauth_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_session_tokens" ADD CONSTRAINT "auth_session_tokens_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "identity"."auth_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_session_tokens" ADD CONSTRAINT "auth_session_tokens_parent_token_id_fkey" FOREIGN KEY ("parent_token_id") REFERENCES "identity"."auth_session_tokens"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_sessions" ADD CONSTRAINT "auth_sessions_oauth_account_id_fkey" FOREIGN KEY ("oauth_account_id") REFERENCES "identity"."oauth_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."auth_sessions" ADD CONSTRAINT "auth_sessions_revoked_by_user_id_fkey" FOREIGN KEY ("revoked_by_user_id") REFERENCES "identity"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."oauth_accounts" ADD CONSTRAINT "oauth_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "identity"."permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_consents" ADD CONSTRAINT "user_consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_preferences" ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_profiles" ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_profiles" ADD CONSTRAINT "user_profiles_diocese_id_fkey" FOREIGN KEY ("diocese_id") REFERENCES "identity"."dioceses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_roles" ADD CONSTRAINT "user_roles_granted_by_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "identity"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."user_roles" ADD CONSTRAINT "user_roles_revoked_by_user_id_fkey" FOREIGN KEY ("revoked_by_user_id") REFERENCES "identity"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Domain invariants that Prisma 6 cannot express in its schema DSL.
ALTER TABLE "identity"."users"
    ADD CONSTRAINT "ck_identity_users_email"
        CHECK ("email" IS NULL OR (LENGTH(BTRIM("email")) > 0 AND "email" = LOWER(BTRIM("email")))),
    ADD CONSTRAINT "ck_identity_users_session_version"
        CHECK ("session_version" > 0),
    ADD CONSTRAINT "ck_identity_users_blocked_state"
        CHECK (("status" = 'blocked' AND "blocked_at" IS NOT NULL) OR "status" <> 'blocked'),
    ADD CONSTRAINT "ck_identity_users_deleted_state"
        CHECK (("status" = 'deleted' AND "deleted_at" IS NOT NULL) OR ("status" <> 'deleted' AND "deleted_at" IS NULL));

ALTER TABLE "identity"."user_profiles"
    ADD CONSTRAINT "ck_identity_profiles_social_links_object"
        CHECK (jsonb_typeof("social_links") = 'object');

ALTER TABLE "identity"."account_reviews"
    ADD CONSTRAINT "ck_identity_account_reviews_result"
        CHECK (
            ("status" IN ('not_required', 'pending') AND "reviewed_at" IS NULL AND "reviewed_by_user_id" IS NULL)
            OR
            ("status" IN ('approved', 'rejected') AND "reviewed_at" IS NOT NULL AND "reviewed_by_user_id" IS NOT NULL)
        ),
    ADD CONSTRAINT "ck_identity_account_reviews_metadata_object"
        CHECK (jsonb_typeof("metadata") = 'object');

ALTER TABLE "identity"."roles"
    ADD CONSTRAINT "ck_identity_roles_code"
        CHECK ("code" ~ '^[a-z][a-z0-9_.-]{1,63}$');

ALTER TABLE "identity"."permissions"
    ADD CONSTRAINT "ck_identity_permissions_code"
        CHECK ("code" ~ '^[a-z][a-z0-9_.-]{2,127}$');

ALTER TABLE "identity"."user_roles"
    ADD CONSTRAINT "ck_identity_user_roles_expiry"
        CHECK ("expires_at" IS NULL OR "expires_at" > "granted_at"),
    ADD CONSTRAINT "ck_identity_user_roles_revocation"
        CHECK (("revoked_at" IS NULL AND "revoked_by_user_id" IS NULL) OR "revoked_at" IS NOT NULL);

ALTER TABLE "identity"."oauth_accounts"
    ADD CONSTRAINT "ck_identity_oauth_profile_object"
        CHECK (jsonb_typeof("profile") = 'object');

ALTER TABLE "identity"."auth_sessions"
    ADD CONSTRAINT "ck_identity_auth_sessions_version"
        CHECK ("user_session_version" > 0),
    ADD CONSTRAINT "ck_identity_auth_sessions_expiry"
        CHECK (
            "idle_expires_at" > "created_at"
            AND "absolute_expires_at" > "created_at"
            AND "idle_expires_at" <= "absolute_expires_at"
        ),
    ADD CONSTRAINT "ck_identity_auth_sessions_revocation"
        CHECK (
            ("status" = 'active' AND "revoked_at" IS NULL)
            OR ("status" IN ('revoked', 'compromised') AND "revoked_at" IS NOT NULL)
        ),
    ADD CONSTRAINT "ck_identity_auth_sessions_method"
        CHECK (
            ("auth_method" = 'password' AND "oauth_account_id" IS NULL)
            OR ("auth_method" = 'oauth' AND "oauth_account_id" IS NOT NULL)
        );

ALTER TABLE "identity"."auth_session_tokens"
    ADD CONSTRAINT "ck_identity_auth_session_tokens_expiry"
        CHECK ("expires_at" > "issued_at"),
    ADD CONSTRAINT "ck_identity_auth_session_tokens_reuse"
        CHECK ("reuse_detected_at" IS NULL OR "used_at" IS NOT NULL);

ALTER TABLE "identity"."action_tokens"
    ADD CONSTRAINT "ck_identity_action_tokens_expiry"
        CHECK ("expires_at" > "created_at"),
    ADD CONSTRAINT "ck_identity_action_tokens_payload_object"
        CHECK (jsonb_typeof("payload") = 'object');

ALTER TABLE "identity"."user_consents"
    ADD CONSTRAINT "ck_identity_user_consents_document_code"
        CHECK ("document_code" ~ '^[a-z][a-z0-9_.-]{1,63}$'),
    ADD CONSTRAINT "ck_identity_user_consents_metadata_object"
        CHECK (jsonb_typeof("metadata") = 'object');

ALTER TABLE "identity"."auth_events"
    ADD CONSTRAINT "ck_identity_auth_events_metadata_object"
        CHECK (jsonb_typeof("metadata") = 'object');

-- Partial indexes are kept in migration SQL because Prisma 6 does not model them.
CREATE INDEX "idx_identity_account_reviews_queue"
    ON "identity"."account_reviews" ("status", "submitted_at")
    WHERE "status" = 'pending';

CREATE UNIQUE INDEX "uq_identity_user_roles_active"
    ON "identity"."user_roles" ("user_id", "role_id")
    WHERE "revoked_at" IS NULL;

CREATE INDEX "idx_identity_user_roles_effective"
    ON "identity"."user_roles" ("user_id", "expires_at")
    WHERE "revoked_at" IS NULL;

CREATE INDEX "idx_identity_auth_sessions_user_active"
    ON "identity"."auth_sessions" ("user_id", "last_seen_at" DESC)
    WHERE "status" = 'active';

CREATE INDEX "idx_identity_auth_sessions_expiry"
    ON "identity"."auth_sessions" ("absolute_expires_at")
    WHERE "status" = 'active';

CREATE UNIQUE INDEX "uq_identity_auth_session_tokens_active"
    ON "identity"."auth_session_tokens" ("session_id")
    WHERE "used_at" IS NULL AND "revoked_at" IS NULL;

CREATE INDEX "idx_identity_auth_session_tokens_expiry"
    ON "identity"."auth_session_tokens" ("expires_at")
    WHERE "used_at" IS NULL AND "revoked_at" IS NULL;

CREATE UNIQUE INDEX "uq_identity_action_tokens_active"
    ON "identity"."action_tokens" ("user_id", "token_type")
    WHERE "used_at" IS NULL AND "revoked_at" IS NULL;

CREATE INDEX "idx_identity_action_tokens_active_expiry"
    ON "identity"."action_tokens" ("expires_at")
    WHERE "used_at" IS NULL AND "revoked_at" IS NULL;

CREATE UNIQUE INDEX "uq_identity_user_consents_active"
    ON "identity"."user_consents" ("user_id", "document_code", "document_version")
    WHERE "revoked_at" IS NULL;

CREATE INDEX "idx_identity_auth_events_actor_created"
    ON "identity"."auth_events" ("actor_user_id", "created_at" DESC)
    WHERE "actor_user_id" IS NOT NULL;

CREATE INDEX "idx_identity_auth_events_failed"
    ON "identity"."auth_events" ("created_at" DESC)
    WHERE "success" = FALSE;

-- Base roles and permissions required by the Identity administration API.
INSERT INTO "identity"."roles" ("code", "name", "description", "is_system") VALUES
    ('user',      'Пользователь',    'Базовые возможности авторизованного пользователя', TRUE),
    ('blesser',   'Благословляющий', 'Работа с собственными текстами и благословением молитв', TRUE),
    ('moderator', 'Модератор',       'Модерация пользовательского контента и молитвенных сессий', TRUE),
    ('admin',     'Администратор',    'Управление пользователями, ролями и настройками', TRUE);

INSERT INTO "identity"."permissions" ("code", "name") VALUES
    ('identity.profile.read_self',    'Просмотр своего профиля'),
    ('identity.profile.update_self',  'Изменение своего профиля'),
    ('identity.sessions.manage_self', 'Управление своими сессиями'),
    ('identity.users.read',           'Просмотр пользователей'),
    ('identity.users.create',         'Создание пользователей'),
    ('identity.users.update',         'Изменение пользователей'),
    ('identity.users.status_manage',  'Управление статусами пользователей'),
    ('identity.users.review',         'Модерация типов аккаунтов'),
    ('identity.roles.manage',         'Управление ролями и назначениями'),
    ('identity.sessions.revoke_any',  'Отзыв сессий других пользователей'),
    ('identity.audit.read',           'Просмотр журнала безопасности'),
    ('prayer.custom_text.use',        'Использование собственного текста молитвы'),
    ('prayer.requests.review',        'Благословение или отклонение заявок на молитву'),
    ('prayer.sessions.moderate',      'Модерация участников молитвенных сессий'),
    ('community.content.moderate',    'Модерация групп, постов и комментариев'),
    ('content.catalog.manage',        'Управление молитвословом и библиотекой'),
    ('support.requests.manage',       'Работа с обращениями поддержки');

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
JOIN "identity"."permissions" p ON p."code" IN (
    'identity.profile.read_self',
    'identity.profile.update_self',
    'identity.sessions.manage_self'
)
WHERE r."code" = 'user';

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
JOIN "identity"."permissions" p ON p."code" IN (
    'prayer.custom_text.use',
    'prayer.requests.review'
)
WHERE r."code" = 'blesser';

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
JOIN "identity"."permissions" p ON p."code" IN (
    'prayer.requests.review',
    'prayer.sessions.moderate',
    'community.content.moderate'
)
WHERE r."code" = 'moderator';

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'admin';
