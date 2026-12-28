-- How many times each bill's invoice and KOT were printed: the first is the original, every later
-- one is printed marked DUPLICATE (the user, 2026-12-27).
ALTER TABLE "restaurant_orders" ADD COLUMN "invoice_prints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "restaurant_orders" ADD COLUMN "kot_prints" INTEGER NOT NULL DEFAULT 0;
