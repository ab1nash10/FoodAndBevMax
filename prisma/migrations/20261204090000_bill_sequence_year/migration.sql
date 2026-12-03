-- Bill numbers name their financial year and count from 1 each 1 April (the user, 2026-12-04).
-- The counts carry on through the financial year this ships in and restart on the next 1 April.
-- Additive only. Re-runnable.
ALTER TABLE "hospitals" ADD COLUMN IF NOT EXISTS "sequence_year" INTEGER;

UPDATE "hospitals"
SET "sequence_year" = EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '3 months')::INTEGER
WHERE "sequence_year" IS NULL;
