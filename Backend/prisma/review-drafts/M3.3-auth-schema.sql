-- REVIEW DRAFT ONLY. Generated offline from prisma/schema.prisma using
-- `prisma migrate diff --from-empty --to-schema-datamodel`.
-- This file is not under prisma/migrations and was not applied to any database.
-- It creates objects only in `auth`; it does not alter the four legacy
-- tables in `public`. Review all constraints and privileges before any use.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "auth";

-- CreateTable
CREATE TABLE "auth"."users" (
    "id" UUID NOT NULL,
    "email_normalized" VARCHAR(254) NOT NULL,
    "email_display" VARCHAR(254),
    "password_hash" TEXT NOT NULL,
    "role" VARCHAR(16) NOT NULL DEFAULT 'user',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "email_verified_at" TIMESTAMPTZ(6),
    "failed_login_count" SMALLINT NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "auth_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMPTZ(6),
    "password_changed_at" TIMESTAMPTZ(6),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth"."email_verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "outbox_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth"."password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "outbox_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth"."sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(32),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth"."email_outbox" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "message_type" VARCHAR(32) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "attempt_count" SMALLINT NOT NULL DEFAULT 0,
    "max_attempts" SMALLINT NOT NULL DEFAULT 5,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_owner" VARCHAR(128),
    "lease_expires_at" TIMESTAMPTZ(6),
    "payload_ciphertext" BYTEA,
    "payload_nonce" BYTEA,
    "wrapped_data_key" BYTEA,
    "encryption_key_id" VARCHAR(128),
    "encryption_key_version" VARCHAR(64),
    "payload_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "payload_purged_at" TIMESTAMPTZ(6),
    "last_error_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth"."audit_events" (
    "id" UUID NOT NULL,
    "actor_user_id" UUID,
    "target_user_id" UUID,
    "session_id" UUID,
    "event_type" VARCHAR(64) NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "request_id" VARCHAR(64),
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_normalized_key" ON "auth"."users"("email_normalized");

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_outbox_id_key" ON "auth"."email_verification_tokens"("outbox_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "auth"."email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_verification_tokens_user_created_idx" ON "auth"."email_verification_tokens"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "email_verification_tokens_expires_idx" ON "auth"."email_verification_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_outbox_id_key" ON "auth"."password_reset_tokens"("outbox_id");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "auth"."password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_created_idx" ON "auth"."password_reset_tokens"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "password_reset_tokens_expires_idx" ON "auth"."password_reset_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refresh_token_hash_key" ON "auth"."sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_created_idx" ON "auth"."sessions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "sessions_user_expiry_idx" ON "auth"."sessions"("user_id", "absolute_expires_at");

-- CreateIndex
CREATE INDEX "email_outbox_status_next_attempt_idx" ON "auth"."email_outbox"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "email_outbox_user_created_idx" ON "auth"."email_outbox"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "email_outbox_status_lease_idx" ON "auth"."email_outbox"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "audit_events_occurred_idx" ON "auth"."audit_events"("occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_actor_occurred_idx" ON "auth"."audit_events"("actor_user_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_target_occurred_idx" ON "auth"."audit_events"("target_user_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_session_occurred_idx" ON "auth"."audit_events"("session_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_type_occurred_idx" ON "auth"."audit_events"("event_type", "occurred_at" DESC);

-- AddForeignKey
ALTER TABLE "auth"."email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_outbox_id_fkey" FOREIGN KEY ("outbox_id") REFERENCES "auth"."email_outbox"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_outbox_id_fkey" FOREIGN KEY ("outbox_id") REFERENCES "auth"."email_outbox"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."email_outbox" ADD CONSTRAINT "email_outbox_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."audit_events" ADD CONSTRAINT "audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."audit_events" ADD CONSTRAINT "audit_events_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth"."audit_events" ADD CONSTRAINT "audit_events_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "auth"."sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CHECK constraints are not represented in Prisma 6.19.3's schema DSL.
-- Keep this draft section in sync with the model-level invariants.
ALTER TABLE "auth"."users"
    ADD CONSTRAINT "users_email_normalized_nonempty_chk"
        CHECK (length(btrim("email_normalized")) > 0),
    ADD CONSTRAINT "users_role_chk"
        CHECK ("role" IN ('user', 'admin')),
    ADD CONSTRAINT "users_failed_login_count_chk"
        CHECK ("failed_login_count" >= 0),
    ADD CONSTRAINT "users_auth_version_chk"
        CHECK ("auth_version" >= 1);

ALTER TABLE "auth"."email_verification_tokens"
    ADD CONSTRAINT "email_verification_token_hash_length_chk"
        CHECK (octet_length("token_hash") = 32),
    ADD CONSTRAINT "email_verification_token_expiry_chk"
        CHECK ("expires_at" > "created_at"
          AND "expires_at" <= "created_at" + INTERVAL '24 hours'),
    ADD CONSTRAINT "email_verification_token_state_chk"
        CHECK ("consumed_at" IS NULL OR "revoked_at" IS NULL);

ALTER TABLE "auth"."password_reset_tokens"
    ADD CONSTRAINT "password_reset_token_hash_length_chk"
        CHECK (octet_length("token_hash") = 32),
    ADD CONSTRAINT "password_reset_token_expiry_chk"
        CHECK ("expires_at" > "created_at"
          AND "expires_at" <= "created_at" + INTERVAL '30 minutes'),
    ADD CONSTRAINT "password_reset_token_state_chk"
        CHECK ("consumed_at" IS NULL OR "revoked_at" IS NULL);

ALTER TABLE "auth"."sessions"
    ADD CONSTRAINT "sessions_refresh_hash_length_chk"
        CHECK (octet_length("refresh_token_hash") = 32),
    ADD CONSTRAINT "sessions_absolute_expiry_chk"
        CHECK ("absolute_expires_at" > "created_at"
          AND "absolute_expires_at" <= "created_at" + INTERVAL '7 days'),
    ADD CONSTRAINT "sessions_revocation_state_chk"
        CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL)),
    ADD CONSTRAINT "sessions_revoke_reason_chk"
        CHECK ("revoke_reason" IS NULL OR "revoke_reason" IN (
          'logout',
          'password_reset',
          'password_change',
          'account_disabled',
          'role_changed',
          'refresh_reuse',
          'admin_revoke'
        ));

ALTER TABLE "auth"."email_outbox"
    ADD CONSTRAINT "email_outbox_message_type_chk"
        CHECK ("message_type" IN ('verify_email', 'password_reset')),
    ADD CONSTRAINT "email_outbox_status_chk"
        CHECK ("status" IN (
          'pending',
          'processing',
          'retry_wait',
          'sent',
          'dead_letter',
          'expired',
          'cancelled'
        )),
    ADD CONSTRAINT "email_outbox_attempts_chk"
        CHECK ("attempt_count" >= 0
          AND "max_attempts" > 0
          AND "attempt_count" <= "max_attempts"),
    ADD CONSTRAINT "email_outbox_lease_chk"
        CHECK (
          ("status" = 'processing'
            AND "lease_owner" IS NOT NULL
            AND "lease_expires_at" IS NOT NULL)
          OR
          ("status" <> 'processing'
            AND "lease_owner" IS NULL
            AND "lease_expires_at" IS NULL)
        ),
    ADD CONSTRAINT "email_outbox_payload_state_chk"
        CHECK (
          ("payload_purged_at" IS NULL
            AND "payload_ciphertext" IS NOT NULL
            AND "payload_nonce" IS NOT NULL
            AND "wrapped_data_key" IS NOT NULL
            AND "encryption_key_id" IS NOT NULL
            AND "encryption_key_version" IS NOT NULL)
          OR
          ("payload_purged_at" IS NOT NULL
            AND "payload_ciphertext" IS NULL
            AND "payload_nonce" IS NULL
            AND "wrapped_data_key" IS NULL)
        ),
    ADD CONSTRAINT "email_outbox_payload_expiry_chk"
        CHECK ("payload_expires_at" > "created_at"),
    ADD CONSTRAINT "email_outbox_finished_state_chk"
        CHECK (
          ("status" IN ('sent', 'dead_letter', 'expired', 'cancelled'))
          = ("finished_at" IS NOT NULL)
        ),
    ADD CONSTRAINT "email_outbox_sent_state_chk"
        CHECK (("status" = 'sent') = ("sent_at" IS NOT NULL));

ALTER TABLE "auth"."audit_events"
    ADD CONSTRAINT "audit_events_outcome_chk"
        CHECK ("outcome" IN ('success', 'failure', 'blocked'));
