-- Chapter 132: questions to the administrators (accounts and guests) and the e-mail answer to a guest.

-- A guest has no account: the answer e-mail is the only outbox row without a user.
ALTER TABLE "auth"."email_outbox" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "auth"."email_outbox" DROP CONSTRAINT "email_outbox_message_type_chk";
ALTER TABLE "auth"."email_outbox"
    ADD CONSTRAINT "email_outbox_message_type_chk"
        CHECK ("message_type" IN ('verify_email', 'password_reset', 'support_reply')),
    ADD CONSTRAINT "email_outbox_user_chk"
        CHECK ("user_id" IS NOT NULL OR "message_type" = 'support_reply');

CREATE TABLE "app"."support_tickets" (
    "id" UUID NOT NULL,
    "subject" VARCHAR(150) NOT NULL,
    "category" VARCHAR(16) NOT NULL,
    "user_id" UUID,
    "guest_session_id" UUID,
    "contact_email" VARCHAR(254),
    "language" VARCHAR(2) NOT NULL DEFAULT 'en',
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "closed_by" VARCHAR(8),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "support_tickets_category_check" CHECK ("category" IN ('account', 'meal_plans', 'recipes', 'other')),
    CONSTRAINT "support_tickets_language_check" CHECK ("language" IN ('en', 'vi')),
    CONSTRAINT "support_tickets_status_check" CHECK ("status" IN ('open', 'answered', 'closed')),
    CONSTRAINT "support_tickets_closed_check"
      CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL) AND ("closed_at" IS NULL) = ("closed_by" IS NULL)),
    CONSTRAINT "support_tickets_closed_by_check" CHECK ("closed_by" IS NULL OR "closed_by" IN ('person', 'admin')),
    -- Accounts read the answer on the web: no e-mail address is kept for them.
    CONSTRAINT "support_tickets_email_check" CHECK ("contact_email" IS NULL OR "user_id" IS NULL),
    -- A closed question keeps no address.
    CONSTRAINT "support_tickets_email_closed_check" CHECK ("status" <> 'closed' OR "contact_email" IS NULL),
    -- An open question can be answered: by account, or by e-mail.
    CONSTRAINT "support_tickets_reachable_check"
      CHECK ("status" = 'closed' OR "user_id" IS NOT NULL OR "contact_email" IS NOT NULL),
    CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- The guest's question stays, answerable by e-mail, when the trial is cleaned up.
    CONSTRAINT "support_tickets_guest_session_id_fkey" FOREIGN KEY ("guest_session_id")
      REFERENCES "app"."guest_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "support_tickets_status_updated_idx" ON "app"."support_tickets"("status", "updated_at");
CREATE INDEX "support_tickets_user_updated_idx" ON "app"."support_tickets"("user_id", "updated_at" DESC);
CREATE INDEX "support_tickets_guest_updated_idx" ON "app"."support_tickets"("guest_session_id", "updated_at" DESC);

CREATE TABLE "app"."support_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author" VARCHAR(8) NOT NULL,
    "author_id" UUID,
    "body" VARCHAR(2000) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "support_messages_author_check" CHECK ("author" IN ('person', 'admin')),
    CONSTRAINT "support_messages_author_id_check" CHECK (("author" = 'admin') = ("author_id" IS NOT NULL)),
    CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id")
      REFERENCES "app"."support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "support_messages_ticket_created_idx" ON "app"."support_messages"("ticket_id", "created_at");
