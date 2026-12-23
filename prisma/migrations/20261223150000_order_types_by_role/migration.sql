-- The kinds of order an operator bills are no longer ticked per person (the user, 2026-12-23):
-- the role gives them. Drop the per-person overrides, so no one stays switched off with no tick
-- left to switch them back on.
DELETE FROM "user_permissions"
WHERE "permission_id" IN (
  SELECT "id" FROM "permissions"
  WHERE "code" IN ('POS_COUNTER_ORDER', 'POS_ROOM_ORDER', 'POS_TABLE_ORDER', 'POS_ONLINE_ORDER')
);
