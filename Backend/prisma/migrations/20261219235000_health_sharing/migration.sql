-- Chapter 130: a person's consent to let administrators view their health data.
-- New table only. No row = no consent, so every existing account stays "not shared".
-- Rows are kept after a withdrawal: they show when, and to which text, the person agreed.
CREATE TABLE "app"."health_sharing_consents" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    -- Version of the text the person agreed to.
    "text_version" VARCHAR(16) NOT NULL,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMPTZ(6),

    CONSTRAINT "health_sharing_consents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "health_sharing_consents_period_check" CHECK ("withdrawn_at" IS NULL OR "withdrawn_at" >= "granted_at"),
    CONSTRAINT "health_sharing_consents_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "health_sharing_consents_user_granted_idx"
  ON "app"."health_sharing_consents"("user_id", "granted_at" DESC);

-- At most one consent in force per account.
CREATE UNIQUE INDEX "health_sharing_consents_one_active_key"
  ON "app"."health_sharing_consents"("user_id") WHERE "withdrawn_at" IS NULL;
