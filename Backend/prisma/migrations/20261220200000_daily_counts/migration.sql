-- Chapter 135 (A6): counts per day of new guest sessions and guest meal plans, for the administrators' charts.
-- Only (day, metric, count): nothing links a row to a guest session or an account. Counting starts when this is deployed.

CREATE TABLE "app"."daily_counts" (
    "day" DATE NOT NULL,
    "metric" VARCHAR(32) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_counts_pkey" PRIMARY KEY ("day", "metric"),
    CONSTRAINT "daily_counts_metric_check" CHECK ("metric" IN ('guest_sessions', 'guest_plans')),
    CONSTRAINT "daily_counts_count_check" CHECK ("count" >= 0)
);
