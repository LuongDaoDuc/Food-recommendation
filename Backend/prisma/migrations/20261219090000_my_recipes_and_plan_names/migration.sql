-- Chapter 124: recipes a person saved or does not want suggested, private notes,
-- and a name and note for meal plans. New tables and NULL columns only: existing
-- rows do not change.

-- One row per account and recipe, so a recipe is never both a favourite and blocked.
CREATE TABLE "app"."user_recipe_marks" (
    "user_id" UUID NOT NULL,
    "recipe_id" INTEGER NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    -- Name when it was marked: blocking also leaves out copies with the same name.
    "recipe_name" VARCHAR(300) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_recipe_marks_pkey" PRIMARY KEY ("user_id", "recipe_id"),
    CONSTRAINT "user_recipe_marks_kind_check" CHECK ("kind" IN ('favourite', 'blocked')),
    CONSTRAINT "user_recipe_marks_recipe_id_check" CHECK ("recipe_id" > 0),
    CONSTRAINT "user_recipe_marks_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "user_recipe_marks_user_kind_created_idx"
  ON "app"."user_recipe_marks"("user_id", "kind", "created_at" DESC);

CREATE TABLE "app"."user_recipe_notes" (
    "user_id" UUID NOT NULL,
    "recipe_id" INTEGER NOT NULL,
    "note" VARCHAR(1000) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_recipe_notes_pkey" PRIMARY KEY ("user_id", "recipe_id"),
    CONSTRAINT "user_recipe_notes_recipe_id_check" CHECK ("recipe_id" > 0),
    CONSTRAINT "user_recipe_notes_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "app"."meal_plans"
  ADD COLUMN "name" VARCHAR(80),
  ADD COLUMN "note" VARCHAR(1000);
