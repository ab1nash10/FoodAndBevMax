-- The Pine Labs payment methods and their codes, editable on Payment codes. NULL = the document list.
ALTER TABLE "payment_code_settings" ADD COLUMN IF NOT EXISTS "pinelabs_modes" JSONB;
