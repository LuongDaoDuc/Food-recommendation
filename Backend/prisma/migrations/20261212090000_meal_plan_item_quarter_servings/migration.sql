-- Quarter servings (chapter 94): a user may set 0.25 to 2 servings in quarter
-- steps, and the other dishes of the day can be adjusted to the same steps.
-- Every value allowed before is still allowed; no row changes.

ALTER TABLE "app"."meal_plan_items"
  DROP CONSTRAINT "meal_plan_items_servings_check";

ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_servings_check"
  CHECK ("servings" IN (0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2));
