-- Rooms & beds: "Room no." (room_name, unchanged) and its own Bed ID (the user, 2026-12-23).
-- Existing rooms keep their name as the room no.; their bed ID starts blank.
BEGIN;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS bed_id VARCHAR(50);
COMMIT;
