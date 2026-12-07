-- Goods come in only by ERP GRN now: the in-app GRN create, edit and delete routes are gone, so
-- GRN_CREATE, GRN_UPDATE and GRN_DELETE guard nothing (GRN_VIEW and GRN_POST still guard the ERP
-- GRN list, scan and reverse). Remove them with the roles and user overrides that hold them (both
-- reference a permission ON DELETE RESTRICT, so they go first). Safe to re-run.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
BEGIN;

DELETE FROM "role_permissions"
WHERE "permission_id" IN (
  SELECT "id" FROM "permissions" WHERE "code" IN ('GRN_CREATE', 'GRN_UPDATE', 'GRN_DELETE')
);

DELETE FROM "user_permissions"
WHERE "permission_id" IN (
  SELECT "id" FROM "permissions" WHERE "code" IN ('GRN_CREATE', 'GRN_UPDATE', 'GRN_DELETE')
);

DELETE FROM "permissions" WHERE "code" IN ('GRN_CREATE', 'GRN_UPDATE', 'GRN_DELETE');

COMMIT;
