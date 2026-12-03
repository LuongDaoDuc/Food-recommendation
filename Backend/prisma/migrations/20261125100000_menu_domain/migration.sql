-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "app";

-- CreateTable
CREATE TABLE "app"."user_profiles" (
    "user_id" UUID NOT NULL,
    "display_name" VARCHAR(80),
    "dietary_flags" VARCHAR(32)[] DEFAULT ARRAY[]::VARCHAR(32)[],
    "cuisines" VARCHAR(40)[] DEFAULT ARRAY[]::VARCHAR(40)[],
    "favorite_ingredients" VARCHAR(60)[] DEFAULT ARRAY[]::VARCHAR(60)[],
    "excluded_ingredients" VARCHAR(60)[] DEFAULT ARRAY[]::VARCHAR(60)[],
    "max_cook_minutes" SMALLINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "app"."health_profiles" (
    "user_id" UUID NOT NULL,
    "gender" VARCHAR(8) NOT NULL,
    "age" SMALLINT NOT NULL,
    "height_cm" DOUBLE PRECISION NOT NULL,
    "weight_kg" DOUBLE PRECISION NOT NULL,
    "activity_level" VARCHAR(16) NOT NULL,
    "goal" VARCHAR(16) NOT NULL,
    "bmi" DOUBLE PRECISION NOT NULL,
    "bmi_category" VARCHAR(16) NOT NULL,
    "body_fat_percentage" DOUBLE PRECISION NOT NULL,
    "body_fat_category" VARCHAR(16) NOT NULL,
    "bmr_kcal" INTEGER NOT NULL,
    "tdee_kcal" INTEGER NOT NULL,
    "target_daily_calories" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "health_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "app"."recipe_ratings" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "recipe_id" INTEGER NOT NULL,
    "rating" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."meal_plans" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "days" SMALLINT NOT NULL,
    "meals_per_day" SMALLINT NOT NULL,
    "target_daily_calories" INTEGER NOT NULL,
    "goal" VARCHAR(16) NOT NULL,
    "strategy" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."meal_plan_items" (
    "id" UUID NOT NULL,
    "meal_plan_id" UUID NOT NULL,
    "day_index" SMALLINT NOT NULL,
    "position" SMALLINT NOT NULL,
    "slot" VARCHAR(16) NOT NULL,
    "recipe_id" INTEGER NOT NULL,
    "recipe_name" VARCHAR(300) NOT NULL,
    "category" VARCHAR(32),
    "calories" DOUBLE PRECISION,
    "target_calories" INTEGER NOT NULL,
    "protein_pdv" DOUBLE PRECISION,
    "score" DOUBLE PRECISION,

    CONSTRAINT "meal_plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recipe_ratings_user_updated_idx" ON "app"."recipe_ratings"("user_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "recipe_ratings_recipe_idx" ON "app"."recipe_ratings"("recipe_id");

-- CreateIndex
CREATE UNIQUE INDEX "recipe_ratings_user_recipe_key" ON "app"."recipe_ratings"("user_id", "recipe_id");

-- CreateIndex
CREATE INDEX "meal_plans_user_created_idx" ON "app"."meal_plans"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "meal_plan_items_plan_day_position_key" ON "app"."meal_plan_items"("meal_plan_id", "day_index", "position");

-- AddForeignKey
ALTER TABLE "app"."user_profiles" ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."health_profiles" ADD CONSTRAINT "health_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."recipe_ratings" ADD CONSTRAINT "recipe_ratings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."meal_plans" ADD CONSTRAINT "meal_plans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."meal_plan_items" ADD CONSTRAINT "meal_plan_items_meal_plan_id_fkey" FOREIGN KEY ("meal_plan_id") REFERENCES "app"."meal_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Domain CHECK constraints (not expressible in Prisma schema)
ALTER TABLE "app"."user_profiles"
  ADD CONSTRAINT "user_profiles_max_cook_minutes_check"
  CHECK ("max_cook_minutes" IS NULL OR "max_cook_minutes" BETWEEN 1 AND 1440);

ALTER TABLE "app"."health_profiles"
  ADD CONSTRAINT "health_profiles_gender_check" CHECK ("gender" IN ('male', 'female')),
  ADD CONSTRAINT "health_profiles_age_check" CHECK ("age" BETWEEN 18 AND 100),
  ADD CONSTRAINT "health_profiles_height_check" CHECK ("height_cm" BETWEEN 120 AND 230),
  ADD CONSTRAINT "health_profiles_weight_check" CHECK ("weight_kg" BETWEEN 30 AND 300),
  ADD CONSTRAINT "health_profiles_activity_check"
    CHECK ("activity_level" IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
  ADD CONSTRAINT "health_profiles_goal_check"
    CHECK ("goal" IN ('lose_weight', 'maintain', 'gain_weight')),
  ADD CONSTRAINT "health_profiles_target_check" CHECK ("target_daily_calories" > 0);

ALTER TABLE "app"."recipe_ratings"
  ADD CONSTRAINT "recipe_ratings_rating_check" CHECK ("rating" BETWEEN 1 AND 5),
  ADD CONSTRAINT "recipe_ratings_recipe_id_check" CHECK ("recipe_id" > 0);

ALTER TABLE "app"."meal_plans"
  ADD CONSTRAINT "meal_plans_days_check" CHECK ("days" BETWEEN 1 AND 7),
  ADD CONSTRAINT "meal_plans_meals_per_day_check" CHECK ("meals_per_day" BETWEEN 3 AND 6),
  ADD CONSTRAINT "meal_plans_target_check" CHECK ("target_daily_calories" > 0);

ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_day_index_check" CHECK ("day_index" BETWEEN 0 AND 6),
  ADD CONSTRAINT "meal_plan_items_position_check" CHECK ("position" BETWEEN 0 AND 5),
  ADD CONSTRAINT "meal_plan_items_slot_check"
    CHECK ("slot" IN ('breakfast', 'lunch', 'dinner', 'snack')),
  ADD CONSTRAINT "meal_plan_items_target_calories_check" CHECK ("target_calories" > 0);