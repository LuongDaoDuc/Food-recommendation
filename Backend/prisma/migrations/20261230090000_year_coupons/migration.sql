-- Chapter 164 (user decision 2026-12-21): a campaign may carry a second, deeper coupon that only accounts with the
-- 12-month Premium plan receive, and both coupons may state a percentage so the page can work out the price with the code.
-- Money still never changes which products are shown or their order.

ALTER TABLE "app"."sponsor_campaigns"
    ADD COLUMN "coupon_percent" INTEGER,
    ADD COLUMN "year_coupon_code" VARCHAR(30),
    ADD COLUMN "year_coupon_text" VARCHAR(120),
    ADD COLUMN "year_coupon_percent" INTEGER,
    ADD CONSTRAINT "sponsor_campaigns_coupon_percent_check"
      CHECK ("coupon_percent" IS NULL OR ("coupon_percent" BETWEEN 1 AND 90 AND "coupon_code" IS NOT NULL)),
    ADD CONSTRAINT "sponsor_campaigns_year_coupon_code_check"
      CHECK ("year_coupon_code" IS NULL OR "year_coupon_code" ~ '^[A-Za-z0-9_-]{3,30}$'),
    ADD CONSTRAINT "sponsor_campaigns_year_coupon_check" CHECK (
      ("year_coupon_code" IS NULL) = ("year_coupon_text" IS NULL)
      AND ("year_coupon_code" IS NULL) = ("year_coupon_percent" IS NULL)
    ),
    -- "Deeper" is checked, not only said: above the ordinary percentage, which must then be known, under another code.
    ADD CONSTRAINT "sponsor_campaigns_year_coupon_deeper_check" CHECK (
      "year_coupon_percent" IS NULL OR (
        "year_coupon_percent" BETWEEN 1 AND 90
        AND ("coupon_code" IS NULL OR (
          "coupon_percent" IS NOT NULL AND "year_coupon_percent" > "coupon_percent"
          AND upper("year_coupon_code") <> upper("coupon_code")))
      )
    );

-- Sample data only (rows made by the project, shown as "Sample"): illustrative prices and coupons, not real offers.
-- A price or coupon an administrator already set is kept.
UPDATE "app"."sponsored_products" AS p SET "price_vnd" = v.price
FROM (VALUES
    ('5b000000-0000-4000-8000-000000000001'::uuid, 35000),
    ('5b000000-0000-4000-8000-000000000002'::uuid, 30000),
    ('5b000000-0000-4000-8000-000000000003'::uuid, 45000),
    ('5b000000-0000-4000-8000-000000000004'::uuid, 32000),
    ('5b000000-0000-4000-8000-000000000005'::uuid, 20000),
    ('5b000000-0000-4000-8000-000000000006'::uuid, 80000),
    ('5b000000-0000-4000-8000-000000000007'::uuid, 40000),
    ('5b000000-0000-4000-8000-000000000008'::uuid, 150000),
    ('5b000000-0000-4000-8000-000000000009'::uuid, 120000),
    ('5b000000-0000-4000-8000-000000000010'::uuid, 180000)
) AS v(id, price)
WHERE p."id" = v.id AND p."sample" AND p."price_vnd" IS NULL;

UPDATE "app"."sponsor_campaigns" AS c SET
    "coupon_code" = v.code, "coupon_text" = v.txt, "coupon_percent" = v.pct,
    "year_coupon_code" = v.ycode, "year_coupon_text" = v.ytxt, "year_coupon_percent" = v.ypct
FROM (VALUES
    ('5c000000-0000-4000-8000-000000000001'::uuid, 'DAIRY5', '5% off', 5, 'DAIRYYEAR20', '20% off', 20),
    ('5c000000-0000-4000-8000-000000000002'::uuid, 'SOYFISH5', '5% off', 5, 'SOYFISHYEAR20', '20% off', 20),
    ('5c000000-0000-4000-8000-000000000003'::uuid, 'SUPP5', '5% off', 5, 'SUPPYEAR15', '15% off', 15)
) AS v(id, code, txt, pct, ycode, ytxt, ypct)
WHERE c."id" = v.id AND c."coupon_code" IS NULL;
