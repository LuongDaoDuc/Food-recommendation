-- Chapter 47: rate-limit counters shared by every Backend instance.
--
-- One fixed-window bucket per (rule name, client key). key_hash is the SHA-256
-- of the client key (the IP address), so raw addresses are not stored. Rows
-- are short-lived: the Backend deletes buckets a minute after their window
-- ends (every 10 minutes).
CREATE TABLE "auth"."rate_limit_buckets" (
    "name" VARCHAR(64) NOT NULL,
    "key_hash" BYTEA NOT NULL,
    "count" INTEGER NOT NULL,
    "window_ends_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("name", "key_hash"),
    CONSTRAINT "rate_limit_buckets_key_hash_length_chk" CHECK (octet_length("key_hash") = 32),
    CONSTRAINT "rate_limit_buckets_count_chk" CHECK ("count" >= 1)
);

CREATE INDEX "rate_limit_buckets_window_ends_idx" ON "auth"."rate_limit_buckets"("window_ends_at");
