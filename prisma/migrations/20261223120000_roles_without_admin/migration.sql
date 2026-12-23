-- The user's role list of 2026-12-23: Super Admin, Store Supervisor, Kitchen Supervisor, Auditor,
-- and the operators (POS, Kitchen, Delivery). The Admin role goes.
--   * Renamed in place, keeping their holders: Restaurant/POS Operator -> POS Operator, Inventory
--     Manager -> Store Supervisor, Supervisor -> Kitchen Supervisor.
--   * Whoever holds only Admin becomes a Super Admin (the user's choice). Whoever holds another
--     role too keeps that one and loses Admin: nobody is given more than was decided.
--   * Approving shifts, refunds and complimentary meals is the Super Admin's alone.
-- The seed, which runs after this on every deploy, creates Auditor and sets what each role may do.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
-- Safe to re-run.
BEGIN;

-- Skipped where a role by the new name exists already (scripts/predeploy-check-roles.sql says so).
UPDATE "roles" r
SET "name" = x."new_name", "location_scope" = x."scope"::"LocationScope", "updated_at" = now()
FROM (VALUES
  ('Restaurant/POS Operator', 'POS Operator', 'SINGLE'),
  ('Inventory Manager', 'Store Supervisor', 'MULTI'),
  ('Supervisor', 'Kitchen Supervisor', 'MULTI')
) AS x("old_name", "new_name", "scope")
WHERE r."name" = x."old_name"
  AND NOT EXISTS (SELECT 1 FROM "roles" t WHERE t."name" = x."new_name");

-- Everyone who holds Admin now, and whether it is their only role.
CREATE TEMP TABLE "_admins" ON COMMIT DROP AS
SELECT ur."user_id",
       NOT EXISTS (
         SELECT 1 FROM "user_roles" o JOIN "roles" r2 ON r2."id" = o."role_id"
         WHERE o."user_id" = ur."user_id" AND o."deleted_at" IS NULL
           AND r2."deleted_at" IS NULL AND r2."name" <> 'Admin'
       ) AS "only_admin"
FROM "user_roles" ur
JOIN "roles" r ON r."id" = ur."role_id"
JOIN "users" u ON u."id" = ur."user_id"
WHERE r."name" = 'Admin' AND ur."deleted_at" IS NULL AND u."deleted_at" IS NULL;

INSERT INTO "user_roles" ("id", "user_id", "role_id", "updated_at")
SELECT gen_random_uuid(), a."user_id", r."id", now()
FROM "_admins" a CROSS JOIN "roles" r
WHERE a."only_admin" AND r."name" = 'Super Admin'
ON CONFLICT ("user_id", "role_id") DO UPDATE SET "deleted_at" = NULL, "updated_at" = now();

-- A Super Admin holds everything: permissions once taken from them as an Admin come back.
UPDATE "user_permissions" up SET "deleted_at" = now(), "updated_at" = now()
FROM "_admins" a
WHERE a."only_admin" AND up."user_id" = a."user_id" AND up."deleted_at" IS NULL;

UPDATE "user_roles" ur SET "deleted_at" = now(), "updated_at" = now()
FROM "roles" r
WHERE r."id" = ur."role_id" AND r."name" = 'Admin' AND ur."deleted_at" IS NULL;

UPDATE "role_permissions" rp SET "deleted_at" = now(), "updated_at" = now()
FROM "roles" r
WHERE r."id" = rp."role_id" AND r."name" = 'Admin' AND rp."deleted_at" IS NULL;

UPDATE "roles" SET "deleted_at" = now(), "status" = 'INACTIVE', "updated_at" = now()
WHERE "name" = 'Admin' AND "deleted_at" IS NULL;

-- At most one operator role a login: the one given last stays.
UPDATE "user_roles" ur SET "deleted_at" = now(), "updated_at" = now()
FROM (
  SELECT ur2."id", row_number() OVER (
    PARTITION BY ur2."user_id" ORDER BY ur2."updated_at" DESC, r."name" DESC
  ) AS "nth"
  FROM "user_roles" ur2 JOIN "roles" r ON r."id" = ur2."role_id"
  WHERE ur2."deleted_at" IS NULL
    AND r."name" IN ('Delivery Operator', 'Kitchen Operator', 'POS Operator')
) x
WHERE x."id" = ur."id" AND x."nth" > 1;

-- Left with an operator role alone, they work at one location: where they operated beside Admin,
-- else their default one.
CREATE TEMP TABLE "_operators" ON COMMIT DROP AS
SELECT u."id" AS "user_id", COALESCE(u."operator_hospital_id", u."hospital_id") AS "hospital_id"
FROM "_admins" a JOIN "users" u ON u."id" = a."user_id"
WHERE NOT a."only_admin"
  AND COALESCE(u."operator_hospital_id", u."hospital_id") IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "user_roles" ur JOIN "roles" r ON r."id" = ur."role_id"
    WHERE ur."user_id" = u."id" AND ur."deleted_at" IS NULL AND r."deleted_at" IS NULL
      AND r."name" NOT IN ('Delivery Operator', 'Kitchen Operator', 'POS Operator')
  );

UPDATE "user_hospitals" uh SET "deleted_at" = now(), "updated_at" = now()
FROM "_operators" o
WHERE uh."user_id" = o."user_id" AND uh."hospital_id" <> o."hospital_id" AND uh."deleted_at" IS NULL;

INSERT INTO "user_hospitals" ("id", "user_id", "hospital_id", "updated_at")
SELECT gen_random_uuid(), o."user_id", o."hospital_id", now() FROM "_operators" o
ON CONFLICT ("user_id", "hospital_id") DO UPDATE SET "deleted_at" = NULL, "updated_at" = now();

UPDATE "users" u SET "hospital_id" = o."hospital_id", "operator_hospital_id" = NULL
FROM "_operators" o WHERE u."id" = o."user_id";

-- Their access changed, so they sign in again.
UPDATE "users" u SET "session_version" = u."session_version" + 1, "last_active_at" = NULL
FROM "_admins" a WHERE u."id" = a."user_id";

-- Approvals: no other role, and nobody by a tick of their own.
UPDATE "role_permissions" rp SET "deleted_at" = now(), "updated_at" = now()
FROM "permissions" p, "roles" r
WHERE p."id" = rp."permission_id" AND r."id" = rp."role_id" AND rp."deleted_at" IS NULL
  AND r."name" <> 'Super Admin'
  AND p."code" IN ('POS_COMPLIMENTARY_APPROVE', 'REFUND_APPROVE', 'SHIFT_APPROVE');

UPDATE "user_permissions" up SET "deleted_at" = now(), "updated_at" = now()
FROM "permissions" p
WHERE p."id" = up."permission_id" AND up."deleted_at" IS NULL AND up."granted"
  AND p."code" IN ('POS_COMPLIMENTARY_APPROVE', 'REFUND_APPROVE', 'SHIFT_APPROVE');

COMMIT;
