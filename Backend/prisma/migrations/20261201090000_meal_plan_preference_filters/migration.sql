-- Each meal plan keeps the preference filters it was built with, so that a
-- later meal swap honours the same dietary flags and excluded ingredients
-- (before: a guest's swap used the preferences of the guest's latest plan).
-- Existing plans keep NULL and fall back to the previous behaviour.

ALTER TABLE "app"."meal_plans"
  ADD COLUMN "preference_filters" JSONB;
