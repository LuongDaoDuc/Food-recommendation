-- Chapter 133: in-web notifications for accounts (U4) and announcements from the administrators (A5).

CREATE TABLE "app"."notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "ref_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(6),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notifications_kind_check" CHECK ("kind" IN ('report_closed', 'support_answered', 'support_closed')),
    CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "notifications_user_created_idx" ON "app"."notifications"("user_id", "created_at" DESC);

CREATE TABLE "app"."announcements" (
    "id" UUID NOT NULL,
    "title_en" VARCHAR(120) NOT NULL,
    "body_en" VARCHAR(1000) NOT NULL,
    "title_vi" VARCHAR(120) NOT NULL,
    "body_vi" VARCHAR(1000) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "withdrawn_at" TIMESTAMPTZ(6),

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "announcements_expiry_check" CHECK ("expires_at" > "created_at")
);

CREATE INDEX "announcements_expires_idx" ON "app"."announcements"("expires_at");

CREATE TABLE "app"."announcement_reads" (
    "user_id" UUID NOT NULL,
    "announcement_id" UUID NOT NULL,
    "read_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcement_reads_pkey" PRIMARY KEY ("user_id", "announcement_id"),
    CONSTRAINT "announcement_reads_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "announcement_reads_announcement_id_fkey" FOREIGN KEY ("announcement_id")
      REFERENCES "app"."announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
