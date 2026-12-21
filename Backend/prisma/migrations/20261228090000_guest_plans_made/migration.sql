-- Chapter 158 (logic review, user decision 2026-12-21 "fix all"): a guest session makes at most
-- GUEST_MAX_PLANS (2) meal plans in its 3-day trial. Before, a guest could make any number of 3-day plans while a
-- Free account had 4 plans a month. Counted like the Free month (app.plan_usage): taken before the plan is made,
-- given back when making it failed; deleting a plan does not give it back.

ALTER TABLE "app"."guest_sessions"
  ADD COLUMN "plans_made" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "guest_sessions_plans_made_check" CHECK ("plans_made" >= 0);

-- Sessions already open keep the plans they made (a session made earlier than this has its plans counted).
UPDATE "app"."guest_sessions" AS g
SET "plans_made" = c.n
FROM (SELECT "guest_session_id" AS id, COUNT(*)::int AS n FROM "app"."meal_plans"
      WHERE "guest_session_id" IS NOT NULL GROUP BY "guest_session_id") AS c
WHERE g."id" = c.id;
