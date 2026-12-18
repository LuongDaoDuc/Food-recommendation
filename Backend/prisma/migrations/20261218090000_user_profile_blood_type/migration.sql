-- Optional blood type food list (chapter 122). Stored only when the person asks
-- meal plans to prefer the foods of that list; null = off, as for every
-- existing profile. No row changes.

ALTER TABLE "app"."user_profiles"
  ADD COLUMN "blood_type" VARCHAR(2),
  ADD CONSTRAINT "user_profiles_blood_type_check"
    CHECK ("blood_type" IS NULL OR "blood_type" IN ('A', 'B', 'AB', 'O'));
