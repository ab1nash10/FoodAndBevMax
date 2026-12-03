-- UPI on the Pine Labs machine (the till, 2026-12-03): a Pine Labs payment keeps whether the
-- machine took a card or UPI, so the bill made with it is in that mode. Unset is CARD.
-- Additive only. Re-runnable.
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "payment_mode" "PaymentMode";
