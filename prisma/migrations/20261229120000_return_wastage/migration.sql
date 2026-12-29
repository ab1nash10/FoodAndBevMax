-- What the store writes off as wastage when it reviews a till's return (the user, 2026-12-29).
ALTER TABLE "transfer_lines" ADD COLUMN "wasted_qty" DECIMAL(12,3) NOT NULL DEFAULT 0;
