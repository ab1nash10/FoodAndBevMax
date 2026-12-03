-- Secrets kept where they need not be (threat model gaps 15 and 17, 2026-12-04).
-- Data only, no functions or temporary objects. Re-runnable: masked values and cleared hashes are
-- left as they are.

-- 1. Restaurant audit rows held the bank account number in plain text (the column itself is
--    sealed). Keep the last four digits, as the service now does for every new row.
UPDATE "audit_logs" AS a
SET "old_value" = jsonb_set(
  a."old_value",
  '{accountNumber}',
  to_jsonb(CASE
    WHEN length(s.digits) >= 4
      THEN repeat('*', greatest(length(s.digits) - 4, 2)) || right(s.digits, 4)
    ELSE '[REDACTED]'
  END)
)
FROM (
  SELECT "id", regexp_replace("old_value" ->> 'accountNumber', '\D', '', 'g') AS digits
  FROM "audit_logs"
  WHERE jsonb_typeof("old_value") = 'object'
    AND jsonb_typeof("old_value" -> 'accountNumber') = 'string'
    AND ("old_value" ->> 'accountNumber') !~ '^(\*|\[REDACTED\])'
) AS s
WHERE a."id" = s."id";

UPDATE "audit_logs" AS a
SET "new_value" = jsonb_set(
  a."new_value",
  '{accountNumber}',
  to_jsonb(CASE
    WHEN length(s.digits) >= 4
      THEN repeat('*', greatest(length(s.digits) - 4, 2)) || right(s.digits, 4)
    ELSE '[REDACTED]'
  END)
)
FROM (
  SELECT "id", regexp_replace("new_value" ->> 'accountNumber', '\D', '', 'g') AS digits
  FROM "audit_logs"
  WHERE jsonb_typeof("new_value") = 'object'
    AND jsonb_typeof("new_value" -> 'accountNumber') = 'string'
    AND ("new_value" ->> 'accountNumber') !~ '^(\*|\[REDACTED\])'
) AS s
WHERE a."id" = s."id";

-- 2. Sign-in by password ended on 2026-11-20; the old hashes serve nothing. The column goes later.
UPDATE "users" SET "password_hash" = NULL WHERE "password_hash" IS NOT NULL;
