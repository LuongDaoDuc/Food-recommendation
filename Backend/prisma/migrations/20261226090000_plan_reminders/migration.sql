-- Chapter 151 (U9): an e-mail on the last day of an account's newest meal plan. Off by default; the
-- account turns it on (and its language) in email_preferences. meal_plans.reminder_sent_at marks a plan
-- whose reminder was queued, so it is never sent twice.

CREATE TABLE "app"."email_preferences" (
    "user_id" UUID NOT NULL,
    "plan_reminder" BOOLEAN NOT NULL DEFAULT false,
    "language" VARCHAR(2) NOT NULL DEFAULT 'en',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_preferences_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "email_preferences_language_check" CHECK ("language" IN ('en', 'vi')),
    CONSTRAINT "email_preferences_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "app"."meal_plans" ADD COLUMN "reminder_sent_at" TIMESTAMPTZ(6);

ALTER TABLE "auth"."email_outbox" DROP CONSTRAINT "email_outbox_message_type_chk";
ALTER TABLE "auth"."email_outbox"
    ADD CONSTRAINT "email_outbox_message_type_chk"
        CHECK ("message_type" IN ('verify_email', 'password_reset', 'support_reply', 'plan_reminder'));
