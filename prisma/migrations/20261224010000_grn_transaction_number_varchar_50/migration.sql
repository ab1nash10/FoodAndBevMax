-- The GRN transaction number AAHAR gives each ERP request: VARCHAR(50), was unlimited text (the
-- user, 2026-12-24). Every one is a 36-character id, so nothing is cut.
ALTER TABLE "grn_entries" ALTER COLUMN "transaction_number" SET DATA TYPE VARCHAR(50);
ALTER TABLE "erp_grn_refusals" ALTER COLUMN "transaction_number" SET DATA TYPE VARCHAR(50);
