-- Readymade, Live or MRP belongs to each restaurant's menu entry (the user, 2026-12-29). It was the
-- item's: saving an item as Live on one menu made it Live on every other restaurant's too.
ALTER TABLE "restaurant_menus" ADD COLUMN "item_type" "ItemType" NOT NULL DEFAULT 'READYMADE';

-- Every entry starts with the type it had until now.
UPDATE "restaurant_menus" m
   SET "item_type" = CASE
         WHEN m."store_id" IS NOT NULL THEN 'MRP'::"ItemType"
         WHEN i."item_type" = 'LIVE' THEN 'LIVE'::"ItemType"
         ELSE 'READYMADE'::"ItemType"
       END
  FROM "items" i
 WHERE i."id" = m."item_id";

-- Then what was last chosen on the entry itself, where the activity log has it: another
-- restaurant's choice may have replaced it since. Only a save that made the entry or changed its
-- type counts; the others logged the item's type of the moment.
UPDATE "restaurant_menus" m
   SET "item_type" = said."type"::"ItemType"
  FROM (
    SELECT DISTINCT ON (a."entity_id") a."entity_id", a."new_value"->>'itemType' AS "type"
      FROM "audit_logs" a
     WHERE a."entity_name" = 'restaurant_menus'
       AND a."new_value"->>'itemType' IN ('LIVE', 'READYMADE')
       AND (a."action" = 'RESTAURANT_MENU_CREATE'
            OR a."old_value"->>'itemType' IS DISTINCT FROM a."new_value"->>'itemType')
     ORDER BY a."entity_id", a."created_at" DESC
  ) said
 WHERE said."entity_id" = m."id" AND m."kitchen_id" IS NOT NULL;
