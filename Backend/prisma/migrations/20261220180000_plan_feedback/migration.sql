-- Chapter 134: feedback on account meal plans (U17), counted for the administrators (A9).

CREATE TABLE "app"."plan_feedback" (
    "meal_plan_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "satisfied" BOOLEAN NOT NULL,
    "reasons" VARCHAR(16)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(16)[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_feedback_pkey" PRIMARY KEY ("meal_plan_id"),
    CONSTRAINT "plan_feedback_reasons_check" CHECK (
      "reasons" <@ ARRAY['hard_to_cook', 'hard_to_buy', 'repeated', 'taste', 'portions', 'other']::VARCHAR(16)[]
      AND (NOT "satisfied" OR cardinality("reasons") = 0)
    ),
    CONSTRAINT "plan_feedback_meal_plan_id_fkey" FOREIGN KEY ("meal_plan_id")
      REFERENCES "app"."meal_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "plan_feedback_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "plan_feedback_user_idx" ON "app"."plan_feedback"("user_id");
