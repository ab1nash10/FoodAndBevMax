-- In-house consumption (complimentary) bills get their own number series per location (the user,
-- 2026-12-03): IHC + the bill prefix. Existing bills keep their numbers. Additive only. Re-runnable.
ALTER TABLE "hospitals" ADD COLUMN IF NOT EXISTS "ihc_sequence" INTEGER NOT NULL DEFAULT 0;
