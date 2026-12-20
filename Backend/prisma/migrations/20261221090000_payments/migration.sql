-- Chapter 137 (A8 part 2): paying for Premium through VNPay (sandbox), refunds and revenue.
-- One row per attempt to pay. The account may be deleted later: the row stays without the account (user_id NULL),
-- so revenue and refunds still add up; it holds no other data about the person.
CREATE TABLE "app"."payments" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "gateway" VARCHAR(16) NOT NULL DEFAULT 'vnpay',
    -- vnp_TxnRef: unique, letters and digits only.
    "txn_ref" VARCHAR(32) NOT NULL,
    "plan_code" VARCHAR(32) NOT NULL,
    "months" SMALLINT NOT NULL,
    "list_price_vnd" INTEGER NOT NULL,
    "discount_code_id" UUID,
    "discount_percent" SMALLINT NOT NULL DEFAULT 0,
    "amount_vnd" INTEGER NOT NULL,
    -- pending | paid | failed | refunding | refunded
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    -- vnp_CreateDate (yyyyMMddHHmmss, GMT+7): querydr and refund send it back as vnp_TransactionDate.
    "gateway_create_date" VARCHAR(14) NOT NULL,
    "gateway_txn_no" VARCHAR(32),
    "bank_code" VARCHAR(32),
    "response_code" VARCHAR(8),
    "gateway_pay_date" VARCHAR(14),
    "subscription_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "refunded_at" TIMESTAMPTZ(6),
    "refund_txn_no" VARCHAR(32),
    -- The administrator; no relation, never shown to people.
    "refunded_by" UUID,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payments_gateway_check" CHECK ("gateway" IN ('vnpay')),
    CONSTRAINT "payments_txn_ref_check" CHECK ("txn_ref" ~ '^[A-Za-z0-9]{8,32}$'),
    CONSTRAINT "payments_status_check" CHECK ("status" IN ('pending', 'paid', 'failed', 'refunding', 'refunded')),
    CONSTRAINT "payments_months_check" CHECK ("months" IN (1, 12)),
    CONSTRAINT "payments_amount_check" CHECK ("amount_vnd" > 0 AND "amount_vnd" <= "list_price_vnd"),
    CONSTRAINT "payments_discount_check" CHECK ("discount_percent" BETWEEN 0 AND 90),
    CONSTRAINT "payments_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "auth"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "payments_plan_code_fkey" FOREIGN KEY ("plan_code")
      REFERENCES "app"."service_plans"("code") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payments_discount_code_id_fkey" FOREIGN KEY ("discount_code_id")
      REFERENCES "app"."discount_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "payments_subscription_id_fkey" FOREIGN KEY ("subscription_id")
      REFERENCES "app"."subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "payments_txn_ref_key" ON "app"."payments"("txn_ref");
CREATE INDEX "payments_user_created_idx" ON "app"."payments"("user_id", "created_at");
CREATE INDEX "payments_status_created_idx" ON "app"."payments"("status", "created_at");
CREATE INDEX "payments_discount_code_idx" ON "app"."payments"("discount_code_id");
