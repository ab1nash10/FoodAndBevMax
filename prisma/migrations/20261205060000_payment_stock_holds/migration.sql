-- An online payment sets its stock aside while it is open (2026-12-05): which items, how many.
-- Whether it still holds them is worked out from the payment, so nothing else is stored.
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "held_items" JSONB;
