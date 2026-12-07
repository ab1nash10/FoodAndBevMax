-- Money owed back to guests is known to the server (2026-12-05). Each statement can run again safely.

-- 1. Refunded through the provider, by whom. What is owed is worked out from the payment and its
--    bill; only the refund itself is a fact to keep.
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refunded_at" TIMESTAMP(3);
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refunded_by" UUID;

-- QR and kiosk orders marked refunded so far: their payments were.
UPDATE "online_payments" p SET "refunded_at" = q."updated_at"
FROM "qr_orders" q
WHERE q."online_payment_id" = p."id" AND q."status" = 'REFUNDED' AND p."refunded_at" IS NULL;

-- 2. The staff discount OTP that proved a payment's discount when it was started.
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "staff_discount_otp_id" UUID;
