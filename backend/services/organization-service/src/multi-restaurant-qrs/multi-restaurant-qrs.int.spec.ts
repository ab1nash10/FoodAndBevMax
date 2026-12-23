// Multi-restaurant QR codes over HTTP: two or more of a location's own restaurants, listed with
// their names, renamed and switched off; then the guest's public view of one.
// Runs only with DATABASE_URL_TEST.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrl, run, startHarness, type Body, type Harness } from '../testing/int-harness.js';

describe.skipIf(!databaseUrl)(
  'multi-restaurant QR codes (integration)',
  { timeout: 30_000 },
  () => {
    let h: Harness;

    async function location(name: string) {
      const [row] = await h.rawQuery<{ id: string }>(
        `INSERT INTO hospitals (id, hospital_code, hospital_name, address, city, state, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'Int Road', 'New Delhi', 'Delhi', now()) RETURNING id`,
        `MQ${randomUUID().slice(0, 6)}`.toUpperCase(),
        `Int Multi ${name} ${run}`,
      );
      return row!.id;
    }

    beforeAll(async () => {
      h = await startHarness();
    }, 60_000);

    afterAll(() => h?.app.close());

    it("adds a QR over a location's own restaurants, lists them by name, edits and switches it off", async () => {
      const hospitalId = await location('PPG');
      const elsewhere = await location('Saket');
      // Kept in Title Case, as restaurant names are.
      const names = new Map<string, string>();
      const restaurant = async (at: string, name: string) => {
        const row = await h.ok('POST', '/restaurants', {
          hospitalId: at,
          restaurantName: `${name} ${run}`,
        });
        names.set(row.id as string, row.restaurantName as string);
        return row.id as string;
      };
      const cafe = await restaurant(hospitalId, 'Int Multi Cafe');
      const juice = await restaurant(hospitalId, 'Int Multi Juice');
      const far = await restaurant(elsewhere, 'Int Multi Far');

      // One restaurant is no multi-restaurant QR; another location's is not on offer.
      const one = await h.api('POST', '/multi-restaurant-qrs', {
        hospitalId,
        name: 'Court',
        restaurantIds: [cafe],
      });
      expect([one.status, one.body.message]).toEqual([400, 'Pick at least two restaurants.']);
      const mixed = await h.api('POST', '/multi-restaurant-qrs', {
        hospitalId,
        name: 'Court',
        restaurantIds: [cafe, far],
      });
      expect([mixed.status, mixed.body.message]).toEqual([
        400,
        'Pick restaurants of this location only.',
      ]);

      const qr = await h.ok('POST', '/multi-restaurant-qrs', {
        hospitalId,
        name: ' Food court ',
        restaurantIds: [juice, cafe],
      });
      expect(qr).toMatchObject({
        isActive: true,
        name: 'Food court',
        // In the order picked.
        restaurants: [
          { id: juice, restaurantName: names.get(juice) },
          { id: cafe, restaurantName: names.get(cafe) },
        ],
      });
      const listed = await h.ok('GET', `/multi-restaurant-qrs?hospitalId=${hospitalId}`);
      expect((listed.items as Body[]).map((row) => row.id)).toEqual([qr.id]);

      // The guest's view: no sign-in, the restaurants with their ordering secrets.
      const opened = await h.api('GET', `/qr/multi/${qr.id as string}`, undefined, '');
      expect(opened.status).toBe(200);
      expect(opened.data).toMatchObject({
        locationName: `Int Multi PPG ${run}`,
        name: 'Food court',
      });
      // No counter set up yet: not on the guest's list.
      expect(opened.data.restaurants).toEqual([]);

      expect(
        await h.ok('PUT', `/multi-restaurant-qrs/${qr.id as string}`, {
          isActive: false,
          name: 'Court 2',
        }),
      ).toMatchObject({ isActive: false, name: 'Court 2' });
      // Switched off, its QR no longer opens.
      expect((await h.api('GET', `/qr/multi/${qr.id as string}`, undefined, '')).status).toBe(404);
    });
  },
);
