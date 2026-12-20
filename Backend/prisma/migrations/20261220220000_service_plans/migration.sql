-- Chapter 136 (U11, A8 part 1): Free / Premium plans, the monthly number of meal plans on Free, and discount codes.
-- No payment yet: the payment gateway, transactions, refunds and revenue come in a later chapter.

-- The Premium plans on sale. Prices are illustrative (the project has no real sales); administrators change them.
CREATE TABLE "app"."service_plans" (
    "code" VARCHAR(32) NOT NULL,
    "months" SMALLINT NOT NULL,
    "price_vnd" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "service_plans_pkey" PRIMARY KEY ("code"),
    CONSTRAINT "service_plans_code_check" CHECK ("code" IN ('premium_month', 'premium_year')),
    CONSTRAINT "service_plans_months_check" CHECK ("months" IN (1, 12)),
    CONSTRAINT "service_plans_price_check" CHECK ("price_vnd" BETWEEN 1000 AND 10000000)
);

INSERT INTO "app"."service_plans" ("code", "months", "price_vnd") VALUES
    ('premium_month', 1, 49000),
    ('premium_year', 12, 490000);

-- Premium periods of an account. Active while starts_at <= now < ends_at and not refunded.
CREATE TABLE "app"."subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "plan_code" VARCHAR(32) NOT NULL,
    "price_vnd" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "refunded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscriptions_period_check" CHECK ("ends_at" > "starts_at"),
    CONSTRAINT "subscriptions_price_check" CHECK ("price_vnd" >= 0),
    CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "subscriptions_plan_code_fkey" FOREIGN KEY ("plan_code")
      REFERENCES "app"."service_plans"("code") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "subscriptions_user_ends_idx" ON "app"."subscriptions"("user_id", "ends_at");

-- Meal plans made by an account in a calendar month (APP_TIME_ZONE). Kept when a plan is deleted, so deleting
-- does not give plans back.
CREATE TABLE "app"."plan_usage" (
    "user_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "plan_usage_pkey" PRIMARY KEY ("user_id", "month"),
    CONSTRAINT "plan_usage_used_check" CHECK ("used" >= 0),
    CONSTRAINT "plan_usage_month_check" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "plan_usage_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Discount codes for Premium. Used when payment exists (later chapter).
CREATE TABLE "app"."discount_codes" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "percent" SMALLINT NOT NULL,
    "max_uses" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6),
    "disabled_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discount_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "discount_codes_code_check" CHECK ("code" ~ '^[A-Z0-9]{4,32}$'),
    CONSTRAINT "discount_codes_percent_check" CHECK ("percent" BETWEEN 1 AND 90),
    CONSTRAINT "discount_codes_max_uses_check" CHECK ("max_uses" IS NULL OR "max_uses" > 0),
    CONSTRAINT "discount_codes_used_check" CHECK ("used_count" >= 0)
);

CREATE UNIQUE INDEX "discount_codes_code_key" ON "app"."discount_codes"("code");
