-- Ch.170 (user request 2026-12-23): a refund is the part of the Premium period not used yet, which the administrator
-- may change, so the amount refunded is kept apart from the amount paid. Refunds made before were always in full.
ALTER TABLE "app"."payments" ADD COLUMN "refund_amount_vnd" INTEGER;

UPDATE "app"."payments" SET "refund_amount_vnd" = "amount_vnd" WHERE "status" IN ('refunding', 'refunded');

ALTER TABLE "app"."payments"
  ADD CONSTRAINT "payments_refund_amount_check"
  CHECK ("refund_amount_vnd" IS NULL OR ("refund_amount_vnd" BETWEEN 1 AND "amount_vnd"));
