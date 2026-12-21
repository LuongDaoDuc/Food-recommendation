-- Chapter 157 (user decision 2026-12-21): sponsored suggestions under meal plans are on by default for
-- Free accounts, with a switch to turn them off (Premium never sees them inside a plan). The app now stores
-- who turned them OFF. Former opt-in rows mean "on", which is the new default, so they are simply dropped.

CREATE TABLE "app"."sponsored_opt_outs" (
    "user_id" UUID NOT NULL,
    "disabled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sponsored_opt_outs_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "sponsored_opt_outs_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

DROP TABLE "app"."sponsored_opt_ins";
