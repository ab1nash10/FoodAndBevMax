-- One table's QR may order from several restaurants (the user, 2026-12-29). rooms.restaurant_id
-- stays the table's main restaurant; the others are here (A: restaurant, B: table).
CREATE TABLE "_TableMoreRestaurants" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_TableMoreRestaurants_AB_pkey" PRIMARY KEY ("A","B")
);

CREATE INDEX "_TableMoreRestaurants_B_index" ON "_TableMoreRestaurants"("B");

ALTER TABLE "_TableMoreRestaurants" ADD CONSTRAINT "_TableMoreRestaurants_A_fkey" FOREIGN KEY ("A") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "_TableMoreRestaurants" ADD CONSTRAINT "_TableMoreRestaurants_B_fkey" FOREIGN KEY ("B") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
