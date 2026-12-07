-- Goes up on every till revoke and is part of the till key, so a revoke is final: setting the
-- computer up again makes a new key. 0 keeps the keys tills already hold. Safe to re-run.
ALTER TABLE "pos_devices" ADD COLUMN IF NOT EXISTS "till_key_version" INTEGER NOT NULL DEFAULT 0;
