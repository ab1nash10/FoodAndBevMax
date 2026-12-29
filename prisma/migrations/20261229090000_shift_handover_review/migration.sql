-- A shift closed for the day waits for its handover to be reviewed (the user, 2026-12-29): its
-- ready-made leftovers are written off or returned to the kitchen when it is approved. Shifts that
-- ended before this need no review, so they hold nothing up.
ALTER TABLE "counter_shifts"
  ADD COLUMN "review_needed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reviewed_at" TIMESTAMP(3),
  ADD COLUMN "reviewed_by" UUID;

ALTER TYPE "StockReferenceType" ADD VALUE IF NOT EXISTS 'SHIFT';
ALTER TYPE "StockTransactionType" ADD VALUE IF NOT EXISTS 'KITCHEN_RETURN_OUT';
ALTER TYPE "StockTransactionType" ADD VALUE IF NOT EXISTS 'KITCHEN_RETURN_IN';
