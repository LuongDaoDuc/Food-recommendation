-- Guest role (report chapter 33): an anonymous 7-day trial session that can
-- own meal plans. Additive: existing rows keep user_id and stay valid.

CREATE TABLE "app"."guest_sessions" (
    "id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preferences" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "guest_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "guest_sessions_token_hash_key" ON "app"."guest_sessions"("token_hash");
CREATE INDEX "guest_sessions_expires_idx" ON "app"."guest_sessions"("expires_at");

ALTER TABLE "app"."guest_sessions"
    ADD CONSTRAINT "guest_sessions_token_hash_length_chk"
        CHECK (octet_length("token_hash") = 32),
    -- The trial lasts at most 7 days from creation.
    ADD CONSTRAINT "guest_sessions_expiry_chk"
        CHECK ("expires_at" > "created_at"
          AND "expires_at" <= "created_at" + INTERVAL '7 days');

ALTER TABLE "app"."meal_plans"
    ALTER COLUMN "user_id" DROP NOT NULL,
    ADD COLUMN "guest_session_id" UUID;

ALTER TABLE "app"."meal_plans"
    ADD CONSTRAINT "meal_plans_guest_session_id_fkey"
        FOREIGN KEY ("guest_session_id") REFERENCES "app"."guest_sessions"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    -- Exactly one owner: an account or a guest session.
    ADD CONSTRAINT "meal_plans_owner_chk"
        CHECK (("user_id" IS NULL) <> ("guest_session_id" IS NULL));

CREATE INDEX "meal_plans_guest_created_idx" ON "app"."meal_plans"("guest_session_id", "created_at" DESC);
