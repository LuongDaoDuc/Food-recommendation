-- Chapter 150 (U20): a read-only link to one account meal plan. One link per plan; making a new
-- link replaces the old one and stopping sharing deletes the row. Only the SHA-256 of the token is
-- stored, so the link cannot be read back from the database.

CREATE TABLE "app"."plan_shares" (
    "meal_plan_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "plan_shares_pkey" PRIMARY KEY ("meal_plan_id"),
    CONSTRAINT "plan_shares_expiry_check" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "plan_shares_meal_plan_id_fkey" FOREIGN KEY ("meal_plan_id")
      REFERENCES "app"."meal_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "plan_shares_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "plan_shares_token_hash_key" ON "app"."plan_shares"("token_hash");
CREATE INDEX "plan_shares_user_idx" ON "app"."plan_shares"("user_id");
