-- Restaurants' uploaded pictures (the user, 2026-12-29). They were files on the portal's own disk,
-- which it did not serve in production and lost at every deploy.
CREATE TABLE "restaurant_images" (
    "id" UUID NOT NULL,
    "content_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restaurant_images_pkey" PRIMARY KEY ("id")
);
