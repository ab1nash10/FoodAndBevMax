-- The one location a login works at as an operator when its operator role sits beside an admin
-- role (the user, 2026-12-17). Additive and nullable: nothing existing changes.
ALTER TABLE "users" ADD COLUMN "operator_hospital_id" UUID;

-- Logins that already hold an operator role beside an admin role operate at their default
-- location from now on (they can be moved on the Operators screen).
UPDATE "users" u
SET "operator_hospital_id" = u."hospital_id"
WHERE u."hospital_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "user_roles" ur JOIN "roles" r ON r."id" = ur."role_id"
    WHERE ur."user_id" = u."id" AND ur."deleted_at" IS NULL
      AND r."name" IN ('Delivery Operator', 'Kitchen Operator', 'Restaurant/POS Operator')
  )
  AND EXISTS (
    SELECT 1 FROM "user_roles" ur JOIN "roles" r ON r."id" = ur."role_id"
    WHERE ur."user_id" = u."id" AND ur."deleted_at" IS NULL
      AND r."name" NOT IN ('Delivery Operator', 'Kitchen Operator', 'Restaurant/POS Operator')
  );
