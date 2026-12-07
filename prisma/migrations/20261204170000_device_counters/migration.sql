-- Counters are set up from the POS devices screen now (the user, 2026-12-04): a device's till
-- bills at its own counter in each restaurant it serves, made or linked when the device is saved
-- (pos-devices/device-counters.ts). This gives existing devices theirs, the same way: each pair
-- (live device, active restaurant it serves) with no counter of the device's takes the
-- restaurant's counter no live device has (one with a shift open first, else the oldest; the
-- oldest device first), else gets a new one named after the device. Data only; re-runnable (a
-- pair that has its counter is skipped). Undo: UPDATE counters SET pos_device_id = NULL for the
-- rows this changed (audit-free; note them with the query in the comment at the end first).

-- 1. Take a free counter.
WITH pairs AS (
  SELECT d.id::text AS device_id, r.id AS restaurant_id,
         row_number() OVER (PARTITION BY r.id ORDER BY d.created_at, d.id) AS n
  FROM pos_devices d
  JOIN pos_device_restaurants l
    ON l.pos_device_id = d.id AND l.deleted_at IS NULL AND l.is_active
  JOIN restaurants r ON r.id = l.restaurant_id AND r.deleted_at IS NULL AND r.is_active
  WHERE d.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM counters c
      WHERE c.pos_device_id = d.id::text AND c.restaurant_id = r.id AND c.deleted_at IS NULL
    )
),
free AS (
  SELECT c.id, c.restaurant_id,
         row_number() OVER (
           PARTITION BY c.restaurant_id
           ORDER BY EXISTS (
                      SELECT 1 FROM counter_shifts s WHERE s.counter_id = c.id AND s.status = 'OPEN'
                    ) DESC,
                    c.created_at, c.id
         ) AS n
  FROM counters c
  WHERE c.deleted_at IS NULL AND c.is_active
    AND NOT EXISTS (
      SELECT 1 FROM pos_devices d WHERE d.id::text = c.pos_device_id AND d.deleted_at IS NULL
    )
)
UPDATE counters c
SET pos_device_id = p.device_id, updated_at = now()
FROM pairs p
JOIN free f ON f.restaurant_id = p.restaurant_id AND f.n = p.n
WHERE c.id = f.id;

-- 2. The rest get a new counter: the device's code in upper case (as counter codes are saved),
-- with part of the device's id after it when the restaurant already has that code.
WITH pairs AS (
  SELECT d.id AS device_id, d.name, upper(btrim(d.code)) AS code, r.id AS restaurant_id,
         r.hospital_id,
         row_number() OVER (PARTITION BY r.id, upper(btrim(d.code)) ORDER BY d.created_at, d.id) AS n
  FROM pos_devices d
  JOIN pos_device_restaurants l
    ON l.pos_device_id = d.id AND l.deleted_at IS NULL AND l.is_active
  JOIN restaurants r ON r.id = l.restaurant_id AND r.deleted_at IS NULL AND r.is_active
  WHERE d.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM counters c
      WHERE c.pos_device_id = d.id::text AND c.restaurant_id = r.id AND c.deleted_at IS NULL
    )
)
INSERT INTO counters (
  id, hospital_id, restaurant_id, counter_code, counter_name, pos_device_id, is_active,
  created_at, updated_at
)
SELECT gen_random_uuid(), p.hospital_id, p.restaurant_id,
       CASE
         WHEN p.n > 1 OR EXISTS (
           SELECT 1 FROM counters x WHERE x.restaurant_id = p.restaurant_id AND x.counter_code = p.code
         )
         THEN p.code || '-' || upper(left(replace(p.device_id::text, '-', ''), 6))
         ELSE p.code
       END,
       p.name, p.device_id::text, true, now(), now()
FROM pairs p;

-- To see what this did: SELECT id, counter_code, pos_device_id FROM counters
--   WHERE updated_at >= <deploy time> AND pos_device_id IS NOT NULL;
