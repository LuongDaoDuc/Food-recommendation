-- Chapter 131: problems with recipes reported by accounts and guests, and recipes administrators hid.
-- New tables only; nothing existing changes. The recipe data itself is never edited.
CREATE TABLE "app"."recipe_reports" (
    "id" UUID NOT NULL,
    "recipe_id" INTEGER NOT NULL,
    "recipe_name" VARCHAR(300) NOT NULL,
    "category" VARCHAR(16) NOT NULL,
    "message" VARCHAR(1000) NOT NULL DEFAULT '',
    "user_id" UUID,
    "guest_session_id" UUID,
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "recipe_hidden" BOOLEAN NOT NULL DEFAULT false,
    "reply" VARCHAR(500),
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recipe_reports_category_check"
      CHECK ("category" IN ('ingredients', 'nutrition', 'photo', 'translation', 'other')),
    CONSTRAINT "recipe_reports_status_check" CHECK ("status" IN ('open', 'resolved', 'dismissed')),
    CONSTRAINT "recipe_reports_closed_check" CHECK (("status" = 'open') = ("resolved_at" IS NULL)),
    CONSTRAINT "recipe_reports_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- A guest's report stays, without the session, when the trial is cleaned up.
    CONSTRAINT "recipe_reports_guest_session_id_fkey" FOREIGN KEY ("guest_session_id")
      REFERENCES "app"."guest_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "recipe_reports_status_created_idx" ON "app"."recipe_reports"("status", "created_at" DESC);
CREATE INDEX "recipe_reports_recipe_idx" ON "app"."recipe_reports"("recipe_id");
CREATE INDEX "recipe_reports_user_created_idx" ON "app"."recipe_reports"("user_id", "created_at" DESC);
CREATE INDEX "recipe_reports_guest_created_idx" ON "app"."recipe_reports"("guest_session_id", "created_at" DESC);

-- One open report per person and recipe.
CREATE UNIQUE INDEX "recipe_reports_one_open_user_key"
  ON "app"."recipe_reports"("user_id", "recipe_id") WHERE "status" = 'open' AND "user_id" IS NOT NULL;
CREATE UNIQUE INDEX "recipe_reports_one_open_guest_key"
  ON "app"."recipe_reports"("guest_session_id", "recipe_id") WHERE "status" = 'open' AND "guest_session_id" IS NOT NULL;

CREATE TABLE "app"."hidden_recipes" (
    "recipe_id" INTEGER NOT NULL,
    "recipe_name" VARCHAR(300) NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "hidden_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hidden_recipes_pkey" PRIMARY KEY ("recipe_id")
);

CREATE INDEX "hidden_recipes_created_idx" ON "app"."hidden_recipes"("created_at" DESC);
