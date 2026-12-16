-- Menu order (the user, 2026-12-09): each restaurant's own order of its menu's categories, which
-- guests see on the kiosk, the QR order page and the till. A new table only: a restaurant with no
-- rows keeps the order on Item Categories, so nothing changes until someone arranges it.
-- Safe to re-run.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
BEGIN;

CREATE TABLE IF NOT EXISTS "restaurant_category_orders" (
    "id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "restaurant_category_orders_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "restaurant_category_orders_restaurant_id_category_id_key"
  ON "restaurant_category_orders"("restaurant_id", "category_id");

DO $$ BEGIN
  ALTER TABLE "restaurant_category_orders"
    ADD CONSTRAINT "restaurant_category_orders_restaurant_id_fkey"
    FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "restaurant_category_orders"
    ADD CONSTRAINT "restaurant_category_orders_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "item_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
