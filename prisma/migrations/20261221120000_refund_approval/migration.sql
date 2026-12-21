-- Refunds are approved like complimentary (IHC) meals (the user, 2026-12-21): someone without
-- REFUND_APPROVE asks for a refund, an approver approves (which sends it) or rejects it with why.
-- REFUND_APPROVE goes to whoever approves complimentary meals today (roles and user ticks); the
-- seed gives it to Admin and Super Admin on every deploy.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
-- Safe to re-run.
BEGIN;

ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refund_requested_at" TIMESTAMP(3);
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refund_requested_by" UUID;
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refund_request_send" BOOLEAN;
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refund_rejected_by" UUID;
ALTER TABLE "online_payments" ADD COLUMN IF NOT EXISTS "refund_reject_reason" TEXT;

INSERT INTO "permissions" ("id", "code", "module", "action", "description", "updated_at")
VALUES (gen_random_uuid(), 'REFUND_APPROVE', 'ORDER_REPORT', 'REFUND_APPROVE', 'Approve and send refunds of online payments owed back', now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "updated_at")
SELECT gen_random_uuid(), x."role_id", x."id", now() FROM (
SELECT DISTINCT rp."role_id", np."id"
FROM "permissions" fp
JOIN "role_permissions" rp ON rp."permission_id" = fp."id" AND rp."deleted_at" IS NULL
JOIN "permissions" np ON np."code" = 'REFUND_APPROVE'
WHERE fp."code" = 'POS_COMPLIMENTARY_APPROVE'
) x
ON CONFLICT DO NOTHING;

INSERT INTO "user_permissions" ("id", "user_id", "permission_id", "granted", "updated_at")
SELECT gen_random_uuid(), x."user_id", x."id", true, now() FROM (
SELECT DISTINCT up."user_id", np."id"
FROM "permissions" fp
JOIN "user_permissions" up ON up."permission_id" = fp."id" AND up."deleted_at" IS NULL AND up."granted"
JOIN "permissions" np ON np."code" = 'REFUND_APPROVE'
WHERE fp."code" = 'POS_COMPLIMENTARY_APPROVE'
) x
ON CONFLICT DO NOTHING;

COMMIT;
