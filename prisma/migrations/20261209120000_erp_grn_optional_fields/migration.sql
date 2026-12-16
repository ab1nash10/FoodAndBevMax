-- ERP GRN rows may leave fields out (the user, 2026-12-09): a batch may come with no expiry,
-- a Super Admin chooses which of the optional fields must be sent after all, and a refused GRN
-- can be fixed and received from ERP GRN errors.
BEGIN;

ALTER TABLE "grn_entries" ALTER COLUMN "expiry_date" DROP NOT NULL;

ALTER TABLE "erp_grn_refusals"
  ADD COLUMN "fixed_at" TIMESTAMP(3),
  ADD COLUMN "fixed_by" UUID,
  ADD COLUMN "transaction_number" TEXT;

CREATE TABLE "erp_grn_settings" (
  "erp_grn_setting_id" SMALLINT NOT NULL DEFAULT 1,
  "required_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updated_at" TIMESTAMP(3) NOT NULL,
  "updated_by" UUID,
  CONSTRAINT "erp_grn_settings_pkey" PRIMARY KEY ("erp_grn_setting_id"),
  CONSTRAINT "erp_grn_settings_one_row" CHECK ("erp_grn_setting_id" = 1)
);

COMMIT;
