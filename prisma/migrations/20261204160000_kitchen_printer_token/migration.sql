-- The kitchen printer's secret link per restaurant (the user, 2026-12-04): a browser beside the
-- kitchen's printer prints each new order's KOT. Additive only. Re-runnable.
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "kitchen_printer_token" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "restaurants_kitchen_printer_token_key" ON "restaurants"("kitchen_printer_token");
