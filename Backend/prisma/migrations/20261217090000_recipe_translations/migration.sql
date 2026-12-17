-- Recipe translations (chapter 117): Vietnamese text of recipes shown in Vietnamese,
-- translated by DeepL API Free the first time and stored here so each recipe is
-- sent only once. Only public recipe text is stored and sent, nothing about a person.
-- New table; no existing row changes.

CREATE TABLE "app"."recipe_translations" (
  "recipe_id"  INTEGER      NOT NULL,
  "language"   VARCHAR(5)   NOT NULL,
  "glossary"   VARCHAR(40)  NOT NULL,
  "content"    JSONB        NOT NULL,
  "chars"      INTEGER      NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recipe_translations_pkey" PRIMARY KEY ("recipe_id", "language", "glossary"),
  CONSTRAINT "recipe_translations_chars_check" CHECK ("chars" >= 0),
  CONSTRAINT "recipe_translations_language_check" CHECK ("language" IN ('vi'))
);

CREATE INDEX "recipe_translations_created_idx" ON "app"."recipe_translations" ("created_at");
