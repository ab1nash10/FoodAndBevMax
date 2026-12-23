-- The Pine Labs payment codes, editable from POS & Payment Machines. No row = Plutus' own (1, 10).
CREATE TABLE IF NOT EXISTS "payment_code_settings" (
    "payment_code_setting_id" SMALLINT NOT NULL DEFAULT 1,
    "pinelabs_card_code" TEXT NOT NULL,
    "pinelabs_upi_code" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" UUID,
    CONSTRAINT "payment_code_settings_pkey" PRIMARY KEY ("payment_code_setting_id")
);
