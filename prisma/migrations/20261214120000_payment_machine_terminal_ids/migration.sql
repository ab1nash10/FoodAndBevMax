-- Pine Labs pushes a cloud bill to a terminal only when the upload names it by Client ID (and
-- Store ID); without them the cashier types the PTRN on the machine (Smart, 2026-12-14). Two
-- optional columns: machines without them keep working as before. Safe to re-run.
ALTER TABLE "payment_machines" ADD COLUMN IF NOT EXISTS "pinelab_client_id" TEXT;
ALTER TABLE "payment_machines" ADD COLUMN IF NOT EXISTS "pinelab_store_id" TEXT;
