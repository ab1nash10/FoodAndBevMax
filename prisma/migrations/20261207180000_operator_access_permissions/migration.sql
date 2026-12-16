-- Per-operator access ticks on the Operators screen (the user, 2026-12-07): each kind of order,
-- bill history, each print and adding a complimentary meal get their own permission, so they can
-- be ticked per person. Nobody loses anything: every role (and every user override) that does the
-- job today is given the new permission here. The seed adds the same rows on every deploy; this
-- runs first, so tills keep billing between the two.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
-- Safe to re-run.
BEGIN;

INSERT INTO "permissions" ("id", "code", "module", "action", "description", "updated_at")
VALUES
  (gen_random_uuid(), 'POS_COUNTER_ORDER', 'POS_ORDER', 'COUNTER', 'Bill counter (walk-in) orders', now()),
  (gen_random_uuid(), 'POS_TABLE_ORDER', 'POS_ORDER', 'TABLE', 'Bill table orders at a counter', now()),
  (gen_random_uuid(), 'POS_ORDER_HISTORY', 'POS_ORDER', 'HISTORY', 'See past bills (Bill history)', now()),
  (gen_random_uuid(), 'POS_PRINT_BILL', 'POS_PRINT', 'BILL', 'Print bills (invoices)', now()),
  (gen_random_uuid(), 'POS_PRINT_KOT', 'POS_PRINT', 'KOT', 'Print kitchen order tickets (KOT)', now()),
  (gen_random_uuid(), 'POS_PRINT_COLLECTION', 'POS_PRINT', 'COLLECTION', 'Print the collection report (day summary)', now()),
  (gen_random_uuid(), 'POS_COMPLIMENTARY_ADD', 'POS_ORDER', 'COMPLIMENTARY_ADD', 'Add complimentary meals (an approver approves them)', now())
ON CONFLICT ("code") DO NOTHING;

-- new permission <- the permission whose holders do that job today
CREATE TEMP TABLE "access_from" ("code" text, "from_code" text) ON COMMIT DROP;
INSERT INTO "access_from" VALUES
  ('POS_COUNTER_ORDER', 'POS_ORDER_CREATE'),
  ('POS_TABLE_ORDER', 'POS_ORDER_CREATE'),
  ('POS_ORDER_HISTORY', 'POS_ORDER_VIEW'),
  ('POS_PRINT_BILL', 'POS_ORDER_VIEW'),
  ('POS_PRINT_KOT', 'POS_ORDER_VIEW'),
  ('POS_PRINT_COLLECTION', 'POS_ORDER_VIEW'),
  ('POS_COMPLIMENTARY_ADD', 'POS_COMPLIMENTARY_APPROVE');

INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "updated_at")
SELECT gen_random_uuid(), x."role_id", x."id", now() FROM (
SELECT DISTINCT rp."role_id", np."id"
FROM "access_from" af
JOIN "permissions" fp ON fp."code" = af."from_code"
JOIN "role_permissions" rp ON rp."permission_id" = fp."id" AND rp."deleted_at" IS NULL
JOIN "permissions" np ON np."code" = af."code"
) x
ON CONFLICT DO NOTHING;

INSERT INTO "user_permissions" ("id", "user_id", "permission_id", "granted", "updated_at")
SELECT gen_random_uuid(), x."user_id", x."id", true, now() FROM (
SELECT DISTINCT up."user_id", np."id"
FROM "access_from" af
JOIN "permissions" fp ON fp."code" = af."from_code"
JOIN "user_permissions" up ON up."permission_id" = fp."id" AND up."deleted_at" IS NULL AND up."granted"
JOIN "permissions" np ON np."code" = af."code"
) x
ON CONFLICT DO NOTHING;

COMMIT;
