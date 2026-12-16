-- "Other/online orders" on the Operators screen (2026-12-07): kiosk, QR and other apps' orders on
-- the Orders board, ticked per person like counter, room and table orders. Everyone who sees the
-- board today (ORDER_VIEW: kitchen operators, restaurant/POS operators, admins) keeps every kind
-- of order on it. Billing still needs POS_ORDER_CREATE, so a kitchen operator holding the counter,
-- room and table kinds sees those orders but bills none. Safe to re-run.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
BEGIN;

INSERT INTO "permissions" ("id", "code", "module", "action", "description", "updated_at")
VALUES (gen_random_uuid(), 'POS_ONLINE_ORDER', 'POS_ORDER', 'ONLINE', 'Handle kiosk, QR and other apps'' orders on the Orders board', now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "updated_at")
SELECT gen_random_uuid(), x."role_id", x."id", now() FROM (
SELECT DISTINCT rp."role_id", np."id"
FROM "permissions" fp
JOIN "role_permissions" rp ON rp."permission_id" = fp."id" AND rp."deleted_at" IS NULL
JOIN "permissions" np
  ON np."code" IN ('POS_COUNTER_ORDER', 'POS_ROOM_ORDER', 'POS_TABLE_ORDER', 'POS_ONLINE_ORDER')
WHERE fp."code" = 'ORDER_VIEW'
) x
ON CONFLICT DO NOTHING;

INSERT INTO "user_permissions" ("id", "user_id", "permission_id", "granted", "updated_at")
SELECT gen_random_uuid(), x."user_id", x."id", true, now() FROM (
SELECT DISTINCT up."user_id", np."id"
FROM "permissions" fp
JOIN "user_permissions" up
  ON up."permission_id" = fp."id" AND up."deleted_at" IS NULL AND up."granted"
JOIN "permissions" np
  ON np."code" IN ('POS_COUNTER_ORDER', 'POS_ROOM_ORDER', 'POS_TABLE_ORDER', 'POS_ONLINE_ORDER')
WHERE fp."code" = 'ORDER_VIEW'
) x
ON CONFLICT DO NOTHING;

COMMIT;
