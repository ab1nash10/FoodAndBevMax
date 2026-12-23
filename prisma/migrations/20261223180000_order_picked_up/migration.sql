-- A ready room order is "to be picked" until someone takes it, then "to be delivered" (the user, 2026-12-23).
ALTER TABLE "restaurant_orders" ADD COLUMN "picked_up_at" TIMESTAMP(3);
