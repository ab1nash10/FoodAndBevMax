-- Order amendments cancel bills too (the user, 2026-12-12): paid by hand or online alike, by an
-- admin, a Supervisor or whoever holds ORDER_AMEND. Each cancel is kept as an amendment.
-- ADD VALUE cannot run in a transaction block, and is safe to re-run.
ALTER TYPE "OrderAmendmentType" ADD VALUE IF NOT EXISTS 'CANCEL';

-- One transaction: Prisma does not wrap a migration. The seed gives the same on every deploy.
-- Safe to re-run.
BEGIN;

UPDATE "permissions"
SET "description" = 'Change a bill''s payment mode or cancel it within 48 hours', "updated_at" = now()
WHERE "code" = 'ORDER_AMEND';

-- Supervisors: the amendments live under Orders & reports, so they see it too.
INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "updated_at")
SELECT gen_random_uuid(), r."id", p."id", now()
FROM "roles" r
JOIN "permissions" p ON p."code" IN ('ORDER_AMEND', 'ORDER_REPORT_VIEW')
WHERE r."name" = 'Supervisor' AND r."deleted_at" IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
