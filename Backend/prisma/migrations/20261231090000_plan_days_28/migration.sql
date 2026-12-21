-- Ch.166 (user request 2026-12-21): accounts with the 12-month plan can make plans of up to 28 days.
-- The API keeps the limits of each tier (Guest 3, Free 7, Premium 14, 12-month plan 28); the database only allows
-- up to 28. Only widens two checks, so no stored plan can break them.
ALTER TABLE "app"."meal_plans" DROP CONSTRAINT "meal_plans_days_check";
ALTER TABLE "app"."meal_plans"
  ADD CONSTRAINT "meal_plans_days_check" CHECK ("days" BETWEEN 1 AND 28);

ALTER TABLE "app"."meal_plan_items" DROP CONSTRAINT "meal_plan_items_day_index_check";
ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_day_index_check" CHECK ("day_index" BETWEEN 0 AND 27);
