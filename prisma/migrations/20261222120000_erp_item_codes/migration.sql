-- EAM sends its own item codes (FNB01720 for a Coke can); AAHAR's items have their own (ITM0001).
-- Each EAM code is mapped to an AAHAR item the first time a GRN brings it (the user, 2026-12-22).
-- grn_entries keep the code as EAM sent it, to give back to it.
-- Codes GRNs already brought were AAHAR's own item codes: each is mapped to its item.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
-- Safe to re-run.
BEGIN;

ALTER TABLE "grn_entries" ADD COLUMN IF NOT EXISTS "erp_item_code" TEXT;

CREATE TABLE IF NOT EXISTS "erp_item_codes" (
  "erp_code" TEXT NOT NULL,
  "item_id" UUID NOT NULL,
  "item_created" BOOLEAN NOT NULL DEFAULT false,
  "grn_number" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "erp_item_codes_pkey" PRIMARY KEY ("erp_code"),
  CONSTRAINT "erp_item_codes_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "erp_item_codes_item_id_idx" ON "erp_item_codes"("item_id");

INSERT INTO "erp_item_codes" ("erp_code", "item_id", "grn_number", "created_at")
SELECT DISTINCT ON (upper(i."item_code")) upper(i."item_code"), i."id", g."grn_number", g."created_at"
FROM "grn_entries" g
JOIN "items" i ON i."id" = g."item_id"
ORDER BY upper(i."item_code"), g."created_at"
ON CONFLICT ("erp_code") DO NOTHING;

COMMIT;
