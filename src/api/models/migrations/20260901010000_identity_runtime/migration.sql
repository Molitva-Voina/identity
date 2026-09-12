ALTER TYPE "identity"."action_token_type" ADD VALUE IF NOT EXISTS 'account_invitation';

ALTER TABLE "identity"."users" ADD COLUMN "deleted_reason" TEXT;

CREATE TYPE "identity"."outbox_status" AS ENUM ('pending', 'processing', 'sent', 'failed');

CREATE TABLE "identity"."outbox_events" (
    "id" BIGSERIAL PRIMARY KEY,
    "topic" VARCHAR(128) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "identity"."outbox_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "idx_identity_outbox_delivery"
    ON "identity"."outbox_events" ("status", "available_at");
