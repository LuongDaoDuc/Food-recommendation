-- Ch.146: Premium plans can be up to 14 days (ch.145), but the first menu migration still capped
-- meal_plans.days at 7 and meal_plan_items.day_index at 6, so saving a 14-day plan failed with 500.
-- The API keeps its own limits (Guest 3, Free 7, Premium 14); the database only allows up to 14.
ALTER TABLE "app"."meal_plans" DROP CONSTRAINT "meal_plans_days_check";
ALTER TABLE "app"."meal_plans"
  ADD CONSTRAINT "meal_plans_days_check" CHECK ("days" BETWEEN 1 AND 14);

ALTER TABLE "app"."meal_plan_items" DROP CONSTRAINT "meal_plan_items_day_index_check";
ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_day_index_check" CHECK ("day_index" BETWEEN 0 AND 13);
