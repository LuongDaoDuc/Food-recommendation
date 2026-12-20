-- Chapter 142: what an administrator needs to publish a sponsored offer: pictures (logo, product, campaign), the
-- sponsor's website, description and contact, a product page and reference price, a campaign headline and a coupon.
-- Pictures are stored here (not on disk) so that backups and the same-origin deployment need nothing more; they are
-- served by GET /api/v1/sponsored/images/:id. JPEG, PNG or WebP only (never SVG), at most 512 KB, checked by their
-- first bytes in the Backend. An image never changes: a new upload is a new row.

CREATE TABLE "app"."sponsor_images" (
    "id" UUID NOT NULL,
    "content_type" VARCHAR(16) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsor_images_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sponsor_images_type_check" CHECK ("content_type" IN ('image/jpeg', 'image/png', 'image/webp')),
    CONSTRAINT "sponsor_images_size_check" CHECK (octet_length("bytes") BETWEEN 1 AND 524288)
);

-- Shown to people: logo, description, website. For administrators only: the contact person, email, phone and notes.
ALTER TABLE "app"."sponsors"
    ADD COLUMN "website_url" VARCHAR(300),
    ADD COLUMN "description" VARCHAR(300),
    ADD COLUMN "logo_image_id" UUID,
    ADD COLUMN "contact_name" VARCHAR(80),
    ADD COLUMN "contact_email" VARCHAR(254),
    ADD COLUMN "contact_phone" VARCHAR(20),
    ADD COLUMN "notes" VARCHAR(500),
    ADD CONSTRAINT "sponsors_website_url_check" CHECK ("website_url" IS NULL OR "website_url" ~ '^https?://[^\s/$.?#][^\s]*$'),
    ADD CONSTRAINT "sponsors_contact_phone_check" CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^[+0-9 ().-]{6,20}$'),
    ADD CONSTRAINT "sponsors_logo_image_id_fkey" FOREIGN KEY ("logo_image_id")
      REFERENCES "app"."sponsor_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A product: its picture, its page at the sponsor and a reference price (the app sells nothing).
ALTER TABLE "app"."sponsored_products"
    ADD COLUMN "image_id" UUID,
    ADD COLUMN "product_url" VARCHAR(300),
    ADD COLUMN "price_vnd" INTEGER,
    ADD CONSTRAINT "sponsored_products_product_url_check" CHECK ("product_url" IS NULL OR "product_url" ~ '^https?://[^\s/$.?#][^\s]*$'),
    ADD CONSTRAINT "sponsored_products_price_check" CHECK ("price_vnd" IS NULL OR "price_vnd" BETWEEN 0 AND 100000000),
    ADD CONSTRAINT "sponsored_products_image_id_fkey" FOREIGN KEY ("image_id")
      REFERENCES "app"."sponsor_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A campaign: its picture, a headline and text, and a coupon valid while the campaign runs.
ALTER TABLE "app"."sponsor_campaigns"
    ADD COLUMN "image_id" UUID,
    ADD COLUMN "headline" VARCHAR(100),
    ADD COLUMN "body" VARCHAR(300),
    ADD COLUMN "coupon_code" VARCHAR(30),
    ADD COLUMN "coupon_text" VARCHAR(120),
    ADD CONSTRAINT "sponsor_campaigns_coupon_code_check" CHECK ("coupon_code" IS NULL OR "coupon_code" ~ '^[A-Za-z0-9_-]{3,30}$'),
    ADD CONSTRAINT "sponsor_campaigns_coupon_check" CHECK (("coupon_code" IS NULL) = ("coupon_text" IS NULL)),
    ADD CONSTRAINT "sponsor_campaigns_image_id_fkey" FOREIGN KEY ("image_id")
      REFERENCES "app"."sponsor_images"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The sample sponsors are not real brands: their website is a page of example.com (RFC 2606, reserved for examples).
UPDATE "app"."sponsors" SET "website_url" = 'https://example.com/sample-dairy' WHERE "id" = '5a000000-0000-4000-8000-000000000001';
UPDATE "app"."sponsors" SET "website_url" = 'https://example.com/sample-soy-and-fish' WHERE "id" = '5a000000-0000-4000-8000-000000000002';
UPDATE "app"."sponsors" SET "website_url" = 'https://example.com/sample-supplements' WHERE "id" = '5a000000-0000-4000-8000-000000000003';
