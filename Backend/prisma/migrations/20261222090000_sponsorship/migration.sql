-- Chapter 138 (U10, A7): sponsored products, sponsors, campaigns, daily views and clicks, and the opt-in of accounts.
-- User decisions 2026-12-20: ordinary foods first, supplements second; sample data only, shown as illustrative;
-- Free accounts see a block under a meal plan only after turning it on; Premium accounts never see it in a plan and
-- have an "Offers from sponsors" page they open themselves; sponsors get totals only.

CREATE TABLE "app"."sponsors" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sample" BOOLEAN NOT NULL DEFAULT TRUE,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsors_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sponsors_name_check" CHECK (length(btrim("name")) BETWEEN 2 AND 80)
);

CREATE TABLE "app"."sponsored_products" (
    "id" UUID NOT NULL,
    "sponsor_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "side_food_key" VARCHAR(48),
    "portion" VARCHAR(60),
    "amounts" JSONB,
    "dietary" VARCHAR(32)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(32)[],
    "words" VARCHAR(60)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(60)[],
    "description" VARCHAR(300),
    "sample" BOOLEAN NOT NULL DEFAULT TRUE,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsored_products_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sponsored_products_kind_check" CHECK ("kind" IN ('food', 'supplement')),
    -- A food has the amounts of a USDA side food; a supplement has its own amounts per dose.
    CONSTRAINT "sponsored_products_shape_check" CHECK (
      ("kind" = 'food' AND "side_food_key" IS NOT NULL AND "amounts" IS NULL)
      OR ("kind" = 'supplement' AND "side_food_key" IS NULL AND "amounts" IS NOT NULL AND "portion" IS NOT NULL)),
    CONSTRAINT "sponsored_products_sponsor_id_fkey" FOREIGN KEY ("sponsor_id")
      REFERENCES "app"."sponsors"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "sponsored_products_sponsor_idx" ON "app"."sponsored_products"("sponsor_id");

CREATE TABLE "app"."sponsor_campaigns" (
    "id" UUID NOT NULL,
    "sponsor_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "click_rate_vnd" INTEGER NOT NULL DEFAULT 0,
    "product_ids" UUID[] NOT NULL,
    "disabled_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsor_campaigns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sponsor_campaigns_period_check" CHECK ("ends_on" >= "starts_on"),
    CONSTRAINT "sponsor_campaigns_rate_check" CHECK ("click_rate_vnd" BETWEEN 0 AND 100000),
    CONSTRAINT "sponsor_campaigns_products_check" CHECK (cardinality("product_ids") BETWEEN 1 AND 20),
    CONSTRAINT "sponsor_campaigns_sponsor_id_fkey" FOREIGN KEY ("sponsor_id")
      REFERENCES "app"."sponsors"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "sponsor_campaigns_sponsor_idx" ON "app"."sponsor_campaigns"("sponsor_id");

-- Counts only: nothing links a row to an account.
CREATE TABLE "app"."sponsor_daily_stats" (
    "campaign_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "audience" VARCHAR(8) NOT NULL,
    "placement" VARCHAR(8) NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "sponsor_daily_stats_pkey" PRIMARY KEY ("campaign_id", "product_id", "day", "audience", "placement"),
    CONSTRAINT "sponsor_daily_stats_audience_check" CHECK ("audience" IN ('free', 'premium')),
    CONSTRAINT "sponsor_daily_stats_placement_check" CHECK ("placement" IN ('plan', 'offers')),
    CONSTRAINT "sponsor_daily_stats_counts_check" CHECK ("views" >= 0 AND "clicks" >= 0),
    CONSTRAINT "sponsor_daily_stats_campaign_id_fkey" FOREIGN KEY ("campaign_id")
      REFERENCES "app"."sponsor_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "sponsor_daily_stats_day_idx" ON "app"."sponsor_daily_stats"("day");

-- Off by default: no row = off. Separate from the general terms.
CREATE TABLE "app"."sponsored_opt_ins" (
    "user_id" UUID NOT NULL,
    "enabled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsored_opt_ins_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "sponsored_opt_ins_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Sample data (illustrative; no real brand). Foods take the USDA amounts of a side food (SR Legacy, CC0).
-- Supplement amounts are illustrative label values.
INSERT INTO "app"."sponsors" ("id", "name") VALUES
    ('5a000000-0000-4000-8000-000000000001', 'Sample Dairy Co.'),
    ('5a000000-0000-4000-8000-000000000002', 'Sample Soy & Fish Co.'),
    ('5a000000-0000-4000-8000-000000000003', 'Sample Supplements Co.');

INSERT INTO "app"."sponsored_products" ("id", "sponsor_id", "name", "kind", "side_food_key", "description") VALUES
    ('5b000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'Calcium-added skim milk', 'food', 'skim_milk_calcium_added', NULL),
    ('5b000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000001', 'Yogurt with vitamin D', 'food', 'yogurt_d', NULL),
    ('5b000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000001', 'Orange juice with vitamin D', 'food', 'orange_juice_d', NULL),
    ('5b000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000002', 'Fortified soy milk', 'food', 'soy_milk_enhanced', NULL),
    ('5b000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000002', 'Tofu made with nigari', 'food', 'tofu_nigari', NULL),
    ('5b000000-0000-4000-8000-000000000006', '5a000000-0000-4000-8000-000000000002', 'Canned pink salmon with bones', 'food', 'canned_pink_salmon_with_bones', NULL),
    ('5b000000-0000-4000-8000-000000000007', '5a000000-0000-4000-8000-000000000002', 'UV-exposed mushrooms', 'food', 'uv_mushrooms', NULL);

INSERT INTO "app"."sponsored_products" ("id", "sponsor_id", "name", "kind", "portion", "amounts", "dietary", "words") VALUES
    ('5b000000-0000-4000-8000-000000000008', '5a000000-0000-4000-8000-000000000003', 'Calcium and vitamin D tablet', 'supplement', '1 tablet',
     '{"calcium": 500, "vitaminD": 10}', ARRAY['vegetarian', 'gluten_free', 'dairy_free', 'nut_free'], ARRAY['calcium carbonate', 'lanolin']),
    ('5b000000-0000-4000-8000-000000000009', '5a000000-0000-4000-8000-000000000003', 'Iron tablet', 'supplement', '1 tablet',
     '{"iron": 18}', ARRAY['vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'nut_free'], ARRAY['ferrous fumarate']),
    ('5b000000-0000-4000-8000-000000000010', '5a000000-0000-4000-8000-000000000003', 'Potassium capsule', 'supplement', '1 capsule',
     '{"potassium": 99}', ARRAY['vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'nut_free'], ARRAY['potassium gluconate']);

INSERT INTO "app"."sponsor_campaigns" ("id", "sponsor_id", "name", "starts_on", "ends_on", "click_rate_vnd", "product_ids") VALUES
    ('5c000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'Dairy sample campaign', '2026-12-01', '2027-12-31', 1000,
     ARRAY['5b000000-0000-4000-8000-000000000001', '5b000000-0000-4000-8000-000000000002', '5b000000-0000-4000-8000-000000000003']::UUID[]),
    ('5c000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000002', 'Soy and fish sample campaign', '2026-12-01', '2027-12-31', 800,
     ARRAY['5b000000-0000-4000-8000-000000000004', '5b000000-0000-4000-8000-000000000005', '5b000000-0000-4000-8000-000000000006', '5b000000-0000-4000-8000-000000000007']::UUID[]),
    ('5c000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000003', 'Supplements sample campaign', '2026-12-01', '2027-12-31', 1500,
     ARRAY['5b000000-0000-4000-8000-000000000008', '5b000000-0000-4000-8000-000000000009', '5b000000-0000-4000-8000-000000000010']::UUID[]);
