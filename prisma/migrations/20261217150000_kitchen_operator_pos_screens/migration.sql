-- Kitchen operators get the old app's POS screens (the user, 2026-12-17): Orders, Bill history,
-- Complimentary, Counter menu, Counter stock and Receive inventory. Still no Billing or Day summary
-- (POS_ORDER_CREATE) and no shifts (POS_SHIFT_MANAGE). The seed gives the same on every deploy.
-- Safe to re-run.
INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "updated_at")
SELECT gen_random_uuid(), r."id", p."id", now()
FROM "roles" r
JOIN "permissions" p ON p."code" IN (
  'COUNTER_STOCK_RECEIVE', 'COUNTER_STOCK_VIEW', 'POS_MENU_UPDATE', 'POS_ORDER_HISTORY', 'POS_ORDER_VIEW'
)
WHERE r."name" = 'Kitchen Operator' AND r."deleted_at" IS NULL
ON CONFLICT DO NOTHING;
