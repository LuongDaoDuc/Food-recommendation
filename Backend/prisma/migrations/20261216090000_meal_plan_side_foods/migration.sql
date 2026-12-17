-- Side foods (chapter 111): per day, one or two USDA foods that fill the 10 %
-- of the calories kept from the dishes, chosen for the vitamins and minerals
-- the dishes lack; stored with their nutrients and the goals they were chosen
-- for, so swaps reuse them. Nullable: plans stored before this migration (and
-- plans whose filters leave no side food) have none and show as before.
-- No existing row changes.

ALTER TABLE "app"."meal_plans"
  ADD COLUMN "side_foods" JSONB;
