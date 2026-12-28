// Two or more POS devices (hostnames) may serve the same restaurant at once, each billing at its
// own counter in its own shift. One cashier ending their shift to log out leaves the other till
// billing (the user, 2026-12-27).
//
// Runs only with DATABASE_URL_TEST. Every record is this run's own.
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  firstOf,
  run,
  startHarness,
  stockCounter,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

const items = (data: Body) => data.items as Body[];
const idOf = (data: Body) => data.id as string;

describe.skipIf(!databaseUrl)(
  'two tills at one restaurant (integration)',
  { timeout: 30_000 },
  () => {
    let h: Harness;
    let menuId = '';
    let chai: Awaited<ReturnType<typeof stockCounter>>;
    const tills = [
      { code: 'TA', counterId: '', shiftId: '', tillKey: '', token: '' },
      { code: 'TB', counterId: '', shiftId: '', tillKey: '', token: '' },
    ];

    const withTill = <T>(tillKey: string, act: () => Promise<T>) => {
      const saved = h.tillKey;
      h.tillKey = tillKey;
      return act().finally(() => {
        h.tillKey = saved;
      });
    };
    const bill = (till: (typeof tills)[number], name: string) =>
      withTill(till.tillKey, () =>
        h.api(
          'POST',
          '/pos/orders',
          {
            channel: 'COUNTER',
            clientOrderId: `two-${name}-${run}`,
            counterId: till.counterId,
            lines: [{ ...chai, menuId, quantity: 1 }],
            paymentMode: 'CASH',
          },
          till.token,
        ),
      );

    beforeAll(async () => {
      h = await startHarness();
      const kitchen = firstOf(
        items(await h.ok('GET', '/kitchens?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc')),
      );
      const hospitalId = kitchen.hospitalId as string;
      const storeId = idOf(
        firstOf(
          items(
            await h.ok(
              'GET',
              `/stores?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc&hospitalId=${hospitalId}`,
            ),
          ),
        ),
      );
      const restaurantId = idOf(
        await h.ok('POST', '/restaurants', { hospitalId, restaurantName: `Int Two Tills ${run}` }),
      );
      const categoryId = idOf(
        await h.ok('POST', '/item-categories', { categoryName: `Int Two Tills ${run}` }),
      );
      const itemId = idOf(
        await h.ok('POST', '/items', { itemName: `Int Kulhad ${run}`, type: 'VEG' }),
      );
      await h.ok('POST', '/store-items', { categoryId, itemId, storeId });
      menuId = idOf(
        await h.ok('POST', '/restaurant-menus', {
          categoryId,
          gstPercent: 5,
          isGstInclusive: true,
          itemId,
          price: 20,
          restaurantId,
          serveAt: 'COUNTER',
          storeId,
        }),
      );

      for (const till of tills) {
        // Two devices for the same restaurant, each on its own computer; no users listed.
        const device = await h.ok('POST', '/pos-devices', {
          code: `${till.code}${run}`,
          hospitalId,
          hostName: `INT-${till.code}-${run}`,
          name: `Int ${till.code} ${run}`,
          restaurantIds: [restaurantId],
        });
        const counters = device.counters as Body[];
        expect(counters).toHaveLength(1);
        till.counterId = idOf(counters[0]!);

        const [user] = await h.rawQuery<{ id: string; sessionVersion: number }>(
          `INSERT INTO users (id, employee_code, name, mobile, hospital_id, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4::uuid, now())
         RETURNING id, session_version AS "sessionVersion"`,
          `${till.code}${run}`.toUpperCase(),
          `Int Cashier ${till.code} ${run}`,
          `6${String(randomInt(100_000_000, 999_999_999))}`,
          hospitalId,
        );
        await h.rawQuery(
          `INSERT INTO user_roles (id, user_id, role_id, updated_at)
         SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = 'POS Operator' AND deleted_at IS NULL`,
          user!.id,
        );
        await h.rawQuery(
          `INSERT INTO user_hospitals (id, user_id, hospital_id, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, now())`,
          user!.id,
          hospitalId,
        );
        till.token = h.signFor(user!);
        // The cashier opens the POS on their computer by its hostname alone.
        till.tillKey = (
          (await h.ok(
            'POST',
            '/pos/till',
            { computerName: `INT-${till.code}-${run}` },
            till.token,
          )) as { tillKey: string }
        ).tillKey;
      }
      chai = await stockCounter(h, tills[0]!.counterId, itemId, `KUL-${run}`, 10);
      await stockCounter(h, tills[1]!.counterId, itemId, `KUL-${run}`, 10);
    }, 120_000);

    afterAll(() => h?.app.close());

    it('each till bills at its own counter of the restaurant, in its own shift, at once', async () => {
      expect(tills[0]!.counterId).not.toBe(tills[1]!.counterId);

      for (const till of tills) {
        const counters = (await withTill(till.tillKey, () =>
          h.ok('GET', '/pos/counters?till=true', undefined, till.token),
        )) as unknown as Body[];
        expect(counters.map(idOf)).toEqual([till.counterId]);
        till.shiftId = idOf(
          await withTill(till.tillKey, () =>
            h.ok('POST', '/pos/shifts', { counterId: till.counterId, openingCash: 0 }, till.token),
          ),
        );
      }
      for (const [index, till] of tills.entries()) {
        expect((await bill(till, `first-${index}`)).status).toBe(201);
      }
    });

    it('one cashier ending their shift to log out leaves the other till billing', async () => {
      const [first, second] = tills as [(typeof tills)[number], (typeof tills)[number]];
      await withTill(first.tillKey, () =>
        h.ok(
          'PATCH',
          `/pos/shifts/${first.shiftId}/end`,
          { countedCash: 20, handover: true },
          first.token,
        ),
      );

      const shifts = await h.rawQuery<{ id: string; status: string }>(
        'SELECT id, status FROM counter_shifts WHERE id = ANY($1::uuid[]) ORDER BY id',
        [first.shiftId, second.shiftId],
      );
      expect(Object.fromEntries(shifts.map((shift) => [shift.id, shift.status]))).toEqual({
        [first.shiftId]: 'HANDED_OVER',
        [second.shiftId]: 'OPEN',
      });
      expect((await bill(second, 'after')).status).toBe(201);
      // Nothing waits on the second cashier's log-out prompt but their own shift.
      expect(
        await withTill(second.tillKey, () => h.ok('GET', '/pos/my-shift', undefined, second.token)),
      ).toMatchObject({ id: second.shiftId });
    });
  },
);
