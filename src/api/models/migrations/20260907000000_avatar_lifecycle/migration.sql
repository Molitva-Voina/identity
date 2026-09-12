-- CreateEnum
CREATE TYPE "identity"."avatar_upload_status" AS ENUM ('pending', 'committed', 'expired', 'rejected');

-- CreateTable
CREATE TABLE "identity"."avatar_uploads" (
    "id" UUID NOT NULL,
    "user_id" BIGINT NOT NULL,
    "staging_storage_key" VARCHAR(500) NOT NULL,
    "final_storage_key" VARCHAR(500),
    "declared_content_type" VARCHAR(64) NOT NULL,
    "declared_size_bytes" BIGINT NOT NULL,
    "status" "identity"."avatar_upload_status" NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "committed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "avatar_uploads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_identity_avatar_uploads_staging_key"
ON "identity"."avatar_uploads"("staging_storage_key");

CREATE INDEX "idx_identity_avatar_uploads_user_status"
ON "identity"."avatar_uploads"("user_id", "status");

CREATE INDEX "idx_identity_avatar_uploads_expires"
ON "identity"."avatar_uploads"("expires_at");

ALTER TABLE "identity"."avatar_uploads"
ADD CONSTRAINT "avatar_uploads_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
