-- The kitchen delays an order by 5, 10 or 15 minutes (the user, 2026-12-23).
ALTER TABLE "restaurant_orders" ADD COLUMN "delay_minutes" INTEGER NOT NULL DEFAULT 0;
