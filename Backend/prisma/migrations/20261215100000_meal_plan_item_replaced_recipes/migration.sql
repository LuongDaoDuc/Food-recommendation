-- Dishes swapped away from each plan item (chapter 108): a later swap of the
-- same item leaves them out, so a dish does not come back (A -> B -> A) while
-- other dishes still fit. When none does, the swap may use them again and the
-- list starts over. Existing items start with an empty list; no row changes.

ALTER TABLE "app"."meal_plan_items"
  ADD COLUMN "replaced_recipe_ids" INTEGER[] NOT NULL DEFAULT '{}';
