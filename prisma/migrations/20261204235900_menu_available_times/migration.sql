-- A menu item may be on sale in several windows a day (breakfast and dinner), each "HH:mm-HH:mm".
-- None means all day, as before.
ALTER TABLE "restaurant_menus" ADD COLUMN "available_times" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Each item's one window becomes its first. The old columns stay, unread, until a later release.
UPDATE "restaurant_menus"
SET "available_times" = ARRAY["available_from" || '-' || "available_to"]
WHERE "available_from" IS NOT NULL AND "available_to" IS NOT NULL;
