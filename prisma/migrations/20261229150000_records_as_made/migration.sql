-- What is already billed or sent stays as it was made (the user, 2026-12-29): a later change to a
-- name, a category, GST or the restaurant's own details shows only on what is made after it.
-- Existing records had none of this saved, so they take what they show today and keep it.

-- Who issued a bill, for whom and by whom, as it was billed.
ALTER TABLE "restaurant_orders" ADD COLUMN "billed_as" JSONB;
ALTER TABLE "restaurant_order_lines"
  ADD COLUMN "category_name" TEXT,
  ADD COLUMN "is_discountable" BOOLEAN;
-- The item's name as it was sent.
ALTER TABLE "transfer_lines" ADD COLUMN "item_name" TEXT;
-- What an online payment was priced at, so its bill comes to what the guest paid.
ALTER TABLE "online_payments" ADD COLUMN "quoted_prices" JSONB;

UPDATE "restaurant_orders" o
   SET "billed_as" = jsonb_build_object(
     'cashier', (
       SELECT jsonb_build_object('employeeCode', u."employee_code", 'name', u."name")
         FROM "users" u WHERE u."id" = o."created_by"
     ),
     'employee', (
       SELECT jsonb_build_object('department', e."department", 'name', e."employee_name")
         FROM "employees" e WHERE upper(e."employee_code") = upper(o."employee_code") LIMIT 1
     ),
     'hospital', jsonb_build_object(
       'address', h."address", 'billPrefix', h."bill_prefix", 'city', h."city",
       'hospitalCode', h."hospital_code", 'hospitalName', h."hospital_name", 'state', h."state"
     ),
     'restaurant', jsonb_build_object(
       'address', r."address", 'fssaiNumber', r."fssai_number", 'gstAddress', r."gst_address",
       'gstNumber', r."gst_number",
       'legalEntity', (
         SELECT jsonb_build_object('entityAddress', l."entity_address",
                                   'entityName', l."entity_name", 'gstNumber', l."gst_number")
           FROM "legal_entities" l WHERE l."id" = r."legal_entity_id"
       ),
       'legalName', r."legal_name", 'restaurantName', r."restaurant_name"
     )
   )
  FROM "hospitals" h, "restaurants" r
 WHERE o."source" = 'COUNTER' AND h."id" = o."hospital_id" AND r."id" = o."restaurant_id";

UPDATE "restaurant_order_lines" l
   SET "category_name" = coalesce(
         (SELECT c."category_name" FROM "item_categories" c WHERE c."id" = m."category_id"), ''),
       "is_discountable" = m."is_discountable"
  FROM "restaurant_menus" m
 WHERE m."id" = l."restaurant_menu_id";

UPDATE "transfer_lines" l SET "item_name" = i."item_name" FROM "items" i WHERE i."id" = l."item_id";

-- Old kiosk orders nobody paid for (none are made now): the Unpaid Bills report priced them from
-- the live menu each time it was run.
UPDATE "kiosk_orders" k
   SET "lines" = (
     SELECT coalesce(jsonb_agg(line || coalesce((
              SELECT jsonb_build_object(
                       'category', coalesce(c."category_name", ''), 'code', m."menu_item_code",
                       'gstPercent', CASE WHEN h."gst_applicable" THEN m."gst_percent" ELSE 0 END,
                       'hsn', coalesce(i."hsn_code", ''), 'isGstInclusive', m."is_gst_inclusive",
                       'name', i."item_name", 'unitPrice', coalesce(m."price", 0))
                FROM "restaurant_menus" m
                JOIN "items" i ON i."id" = m."item_id"
                JOIN "restaurants" r ON r."id" = m."restaurant_id"
                JOIN "hospitals" h ON h."id" = r."hospital_id"
                LEFT JOIN "item_categories" c ON c."id" = m."category_id"
               WHERE m."id"::text = line->>'menuId'), '{}'::jsonb) ORDER BY at), '[]'::jsonb)
       FROM jsonb_array_elements(k."lines") WITH ORDINALITY AS listed(line, at)
   )
 WHERE k."billed_order_id" IS NULL AND jsonb_typeof(k."lines") = 'array';
