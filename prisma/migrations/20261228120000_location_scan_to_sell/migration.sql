-- Whether a location's tills sell MRP items by scanning the pack, or by tapping them (the user,
-- 2026-12-28). On for every location, as the tills have worked since 2026-12-04.
ALTER TABLE "hospitals" ADD COLUMN "scan_to_sell" BOOLEAN NOT NULL DEFAULT true;
