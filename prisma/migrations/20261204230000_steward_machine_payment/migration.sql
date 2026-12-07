-- A Pay later room bill's Pine Labs machine, picked with its steward, and the steward's latest
-- payment on it. Plain columns, no foreign keys: both are only read by id. Re-runnable.
ALTER TABLE "restaurant_orders"
  ADD COLUMN IF NOT EXISTS "steward_machine_id" UUID,
  ADD COLUMN IF NOT EXISTS "machine_payment_id" UUID;
