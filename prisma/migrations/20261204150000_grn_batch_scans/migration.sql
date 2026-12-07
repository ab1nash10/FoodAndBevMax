-- The storeman scans each ERP goods-in batch with the barcode gun (2026-12-04): the stock is in
-- the store on arrival, but a batch leaves the store only once scanned. Additive; no lock beyond
-- the brief ALTER.
ALTER TABLE "grn_entries" ADD COLUMN "scanned_at" TIMESTAMP(3),
                          ADD COLUMN "scanned_by" UUID;

-- Deliveries already in the stores were checked the old way: they count as scanned.
UPDATE "grn_entries" SET "scanned_at" = "created_at" WHERE "flag" = 0;
