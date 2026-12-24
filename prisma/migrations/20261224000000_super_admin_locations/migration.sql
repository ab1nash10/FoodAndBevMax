-- A Super Admin no longer reaches every location by role alone: only the ticked ones (the user,
-- 2026-12-24). Everyone who reaches every location today gets every location ticked, so nothing
-- changes for them until one is unticked.
INSERT INTO "user_hospitals" ("id", "user_id", "hospital_id", "updated_at")
SELECT gen_random_uuid(), holders."user_id", h."id", now()
FROM (
  SELECT DISTINCT ur."user_id"
  FROM "user_roles" ur
  JOIN "roles" r ON r."id" = ur."role_id"
  WHERE ur."deleted_at" IS NULL AND r."deleted_at" IS NULL AND r."location_scope" = 'ALL'
) holders
CROSS JOIN "hospitals" h
WHERE h."deleted_at" IS NULL
ON CONFLICT ("user_id", "hospital_id") DO UPDATE SET "deleted_at" = NULL, "updated_at" = now();
