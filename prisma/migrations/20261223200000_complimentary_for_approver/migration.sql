ALTER TABLE "restaurant_orders" ADD COLUMN IF NOT EXISTS "complimentary_for" TEXT;
ALTER TABLE "restaurant_orders" ADD COLUMN IF NOT EXISTS "complimentary_approved_by" UUID;
