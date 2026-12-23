-- Multi-restaurant QR (the user, 2026-12-23): one QR for several restaurants at a location; the
-- guest orders from any of them and pays once. Each restaurant still gets its own order and bill.
BEGIN;

CREATE TABLE IF NOT EXISTS multi_restaurant_qrs (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id    UUID         NOT NULL REFERENCES hospitals(id),
  name           VARCHAR(80)  NOT NULL,
  restaurant_ids UUID[]       NOT NULL,
  is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by     UUID,
  updated_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by     UUID,
  deleted_at     TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS multi_restaurant_qrs_hospital_id_idx ON multi_restaurant_qrs (hospital_id);

-- The restaurant orders placed together (one payment) share a group.
ALTER TABLE qr_orders ADD COLUMN IF NOT EXISTS group_id UUID;
CREATE INDEX IF NOT EXISTS qr_orders_group_id_idx ON qr_orders (group_id);

-- One payment's parts share its provider reference, one part per restaurant counter.
DROP INDEX IF EXISTS online_payments_provider_provider_ref_key;
CREATE UNIQUE INDEX IF NOT EXISTS online_payments_provider_provider_ref_counter_id_key
  ON online_payments (provider, provider_ref, counter_id);

COMMIT;
