-- ERP GRNs keep each row's own facts (2026-12-05). Each statement can run again safely.

-- 1. When a store admin wrote a row off by closing its GRN. The GRN is CLOSED while any of its
--    rows is, so a later request of its number can no longer forget the close. Rows of GRNs
--    closed so far were all stamped by the close.
ALTER TABLE "grn_entries" ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMP(3);
UPDATE "grn_entries" SET "closed_at" = "verified_at"
WHERE "status" = 'CLOSED' AND "closed_at" IS NULL AND "verified_at" IS NOT NULL;

-- 2. Automatic rerun is a setting of the GRN: rows added after a store paused it came in on, so a
--    GRN with any paused row was paused by the store.
UPDATE "grn_entries" SET "rerun_active" = false
WHERE "rerun_active"
  AND "grn_number" IN (
    SELECT "grn_number" FROM "grn_entries" GROUP BY "grn_number" HAVING bool_or(NOT "rerun_active")
  );

-- 3. Never used.
DROP TABLE IF EXISTS "erp_request_nonces";
