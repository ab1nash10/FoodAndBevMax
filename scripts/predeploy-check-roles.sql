-- Pre-deploy check for 20261223120000_roles_without_admin (the Admin role goes). READ-ONLY.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/predeploy-check-roles.sql
--
-- 1. BLOCKER if any row: the new name is taken already, so that old role would NOT be renamed.
--    Rename the clashing role first.
-- 2. Who becomes a Super Admin (Admin is their only role): full access, every location.
-- 3. Who loses Admin and keeps their other roles.
-- 4. Who holds more than one operator role: the one given last stays.
-- 5. Every other role and its holders: these are left as they are, but lose approval rights.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

\echo '1. BLOCKERS: new role name already taken'
SELECT o."name" AS old_role, n."name" AS already_there, n."deleted_at" IS NOT NULL AS deleted
FROM (VALUES
  ('Restaurant/POS Operator', 'POS Operator'),
  ('Inventory Manager', 'Store Supervisor'),
  ('Supervisor', 'Kitchen Supervisor')
) AS x(old_name, new_name)
JOIN "roles" o ON o."name" = x.old_name
JOIN "roles" n ON n."name" = x.new_name;

\echo '2. Become Super Admin'
WITH held AS (
  SELECT u."id", u."name" AS person, u."status"::text AS status, r."name" AS role
  FROM "user_roles" ur
  JOIN "users" u ON u."id" = ur."user_id" AND u."deleted_at" IS NULL
  JOIN "roles" r ON r."id" = ur."role_id" AND r."deleted_at" IS NULL
  WHERE ur."deleted_at" IS NULL
)
SELECT person, status FROM held GROUP BY "id", person, status
HAVING array_agg(role) = ARRAY['Admin'] ORDER BY person;

\echo '3. Lose Admin, keep the rest'
WITH held AS (
  SELECT u."id", u."name" AS person, u."status"::text AS status, r."name" AS role
  FROM "user_roles" ur
  JOIN "users" u ON u."id" = ur."user_id" AND u."deleted_at" IS NULL
  JOIN "roles" r ON r."id" = ur."role_id" AND r."deleted_at" IS NULL
  WHERE ur."deleted_at" IS NULL
)
SELECT person, status, string_agg(role, ', ' ORDER BY role) FILTER (WHERE role <> 'Admin') AS keeps
FROM held GROUP BY "id", person, status
HAVING bool_or(role = 'Admin') AND count(*) > 1 ORDER BY person;

\echo '4. More than one operator role'
WITH held AS (
  SELECT u."id", u."name" AS person, u."status"::text AS status, r."name" AS role
  FROM "user_roles" ur
  JOIN "users" u ON u."id" = ur."user_id" AND u."deleted_at" IS NULL
  JOIN "roles" r ON r."id" = ur."role_id" AND r."deleted_at" IS NULL
  WHERE ur."deleted_at" IS NULL
)
SELECT person, string_agg(role, ', ' ORDER BY role) AS operator_roles FROM held
WHERE role IN ('Delivery Operator', 'Kitchen Operator', 'POS Operator', 'Restaurant/POS Operator')
GROUP BY "id", person HAVING count(*) > 1 ORDER BY person;

\echo '5. Other roles, left as they are'
SELECT r."name", count(ur."id") AS holders FROM "roles" r
LEFT JOIN "user_roles" ur ON ur."role_id" = r."id" AND ur."deleted_at" IS NULL
WHERE r."deleted_at" IS NULL AND r."name" NOT IN (
  'Super Admin', 'Admin', 'Supervisor', 'Inventory Manager', 'Restaurant/POS Operator',
  'Kitchen Operator', 'Delivery Operator', 'Store Supervisor', 'Kitchen Supervisor',
  'POS Operator', 'Auditor')
GROUP BY r."id" ORDER BY r."name";

ROLLBACK;
