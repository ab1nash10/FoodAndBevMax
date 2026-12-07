// A POS device's till bills at its own counter in each restaurant it serves. Saving the device
// makes or links those counters; nothing is set up on a separate counters screen.
//
// Runs only with DATABASE_URL_TEST. Every record is this run's own.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  firstOf,
  run,
  startHarness,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

const items = (data: Body) => data.items as Body[];
const idOf = (data: Body) => data.id as string;
const countersOf = (device: Body) => device.counters as Body[];

describe.skipIf(!databaseUrl)('POS device counters (integration)', { timeout: 30_000 }, () => {
  let h: Harness;
  let hospitalId = '';
  const restaurant = {
    cafe: '',
    canteen: '',
    juice: '',
    names: { cafe: '', canteen: '', juice: '' },
  };
  let oldCounterId = ''; // the café's counter from before, no device's

  const device = (code: string, restaurantIds: string[]) =>
    h.ok('POST', '/pos-devices', {
      code: `${code}${run}`,
      hospitalId,
      name: `Int ${code} ${run}`,
      restaurantIds,
    });
  const openShiftAt = async (counterId: string) =>
    (
      await h.rawQuery<{ id: string }>(
        `INSERT INTO counter_shifts (id, hospital_id, counter_id, opened_by, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, now()) RETURNING id`,
        hospitalId,
        counterId,
        h.superAdmin.id,
      )
    )[0]!.id;
  const closeShift = (id: string) =>
    h.rawQuery(`UPDATE counter_shifts SET status = 'CLOSED' WHERE id = $1::uuid`, id);

  beforeAll(async () => {
    h = await startHarness();
    hospitalId = firstOf(
      items(await h.ok('GET', '/kitchens?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc')),
    ).hospitalId as string;
    for (const name of ['cafe', 'canteen', 'juice'] as const) {
      const made = await h.ok('POST', '/restaurants', {
        hospitalId,
        restaurantName: `Int DC ${name} ${run}`,
      });
      restaurant[name] = idOf(made);
      restaurant.names[name] = made.restaurantName as string;
    }
    // The café had a counter before devices made their own.
    oldCounterId = idOf(
      await h.ok('POST', '/counters', {
        counterCode: `OLD${run}`,
        counterName: `Int Old ${run}`,
        hospitalId,
        restaurantId: restaurant.cafe,
      }),
    );
  }, 120_000);

  afterAll(() => h?.app.close());

  it('a new device takes the restaurant’s counter no device has, else makes one', async () => {
    const first = await device('D1', [restaurant.cafe, restaurant.canteen]);
    const counters = countersOf(first);

    expect(counters).toHaveLength(2);
    // The café's old counter, as it was; the canteen had none, so it gets one named for the device.
    expect(counters.find((entry) => entry.restaurantId === restaurant.cafe)).toMatchObject({
      counterCode: `OLD${run}`.toUpperCase(),
      hasTill: false,
      id: oldCounterId,
      isActive: true,
      openShift: null,
    });
    const made = counters.find((entry) => entry.restaurantId === restaurant.canteen)!;
    expect(made).toMatchObject({
      counterCode: `D1${run}`.toUpperCase(),
      restaurant: { restaurantName: restaurant.names.canteen },
    });

    // The counters list sees the links; the new counter is logged as made by the admin.
    const listed = await h.ok('GET', `/counters/${oldCounterId}`);
    expect(listed.posDeviceId).toBe(idOf(first));
    const [audit] = await h.rawQuery<{ actorId: string }>(
      `SELECT user_id AS "actorId" FROM audit_logs
       WHERE entity_id = $1::uuid AND action = 'COUNTER_CREATE'`,
      idOf(made),
    );
    expect(audit?.actorId).toBe(h.superAdmin.id);

    // A second till at the café gets its own counter: two tills cannot share one shift.
    const second = await device('D2', [restaurant.cafe]);
    expect(countersOf(second)).toMatchObject([{ counterCode: `D2${run}`.toUpperCase() }]);
    expect(countersOf(second)[0]!.id).not.toBe(oldCounterId);
  });

  it('a new counter never takes a code the restaurant has, even a switched-off counter’s', async () => {
    const off = await h.ok('POST', '/counters', {
      counterCode: `D3${run}`,
      counterName: `Int Off ${run}`,
      hospitalId,
      restaurantId: restaurant.juice,
    });
    await h.ok('PUT', `/counters/${idOf(off)}`, { isActive: false });

    // A switched-off counter is not taken, so the device makes one, numbered on.
    const third = await device('D3', [restaurant.juice]);
    expect(countersOf(third)).toMatchObject([
      { counterCode: `D3${run}-2`.toUpperCase(), isActive: true },
    ]);
  });

  it('a counter named for a deleted device, or for no device at all, is free to take', async () => {
    const spare = async (name: string) =>
      idOf(
        await h.ok('POST', '/restaurants', { hospitalId, restaurantName: `Int DC ${name} ${run}` }),
      );
    // Typed in by hand on the old counters screen: text that names no device.
    const typed = await h.ok('POST', '/counters', {
      counterCode: `TYPED${run}`,
      counterName: `Int Typed ${run}`,
      hospitalId,
      posDeviceId: 'TILL-1',
      restaurantId: await spare('typed'),
    });
    const taker = await device('D7', [typed.restaurantId as string]);
    expect(countersOf(taker)).toMatchObject([{ id: idOf(typed) }]);

    // A device deleted before deleting let go of its counters.
    const left = await spare('left');
    const gone = await device('D8', [left]);
    await h.rawQuery(`UPDATE pos_devices SET deleted_at = now() WHERE id = $1::uuid`, idOf(gone));
    const heir = await device('D9', [left]);
    expect(countersOf(heir)).toMatchObject([{ id: idOf(countersOf(gone)[0]!) }]);
  });

  it('a counter it lets go of becomes no device’s; one switched off is switched on again', async () => {
    const till = await device('D5', [restaurant.canteen]);
    const counterId = idOf(countersOf(till)[0]!);

    await h.ok('PUT', `/counters/${counterId}`, { isActive: false });
    const renamed = await h.ok('PUT', `/pos-devices/${idOf(till)}`, { name: `Int D5b ${run}` });
    expect(countersOf(renamed)).toMatchObject([{ id: counterId, isActive: true }]);

    const dropped = await h.ok('PUT', `/pos-devices/${idOf(till)}`, { restaurantIds: [] });
    expect(countersOf(dropped)).toEqual([]);
    expect((await h.ok('GET', `/counters/${counterId}`)).posDeviceId).toBeNull();

    // Served again, it takes its old counter back rather than making another.
    const back = await h.ok('PUT', `/pos-devices/${idOf(till)}`, {
      restaurantIds: [restaurant.canteen],
    });
    expect(countersOf(back)).toMatchObject([{ id: counterId }]);
  });

  it('a counter with a shift open is not let go of: the shift could be ended nowhere', async () => {
    const till = await device('D6', [restaurant.juice]);
    const counter = countersOf(till)[0]!;
    const shiftId = await openShiftAt(idOf(counter));

    // The device shows the open shift; with no till set up, only an admin can end it.
    const listed = items(await h.ok('GET', `/pos-devices?search=D6${run}`));
    expect(countersOf(listed[0]!)[0]).toMatchObject({
      hasTill: false,
      openShift: { id: shiftId, openedByName: expect.any(String) as unknown },
    });

    const refused = await h.api('PUT', `/pos-devices/${idOf(till)}`, { restaurantIds: [] });
    expect([refused.status, refused.body.message]).toEqual([
      409,
      `A shift is still open at ${restaurant.names.juice}. End it before taking ${restaurant.names.juice} off this device.`,
    ]);
    const kept = await h.api('DELETE', `/pos-devices/${idOf(till)}`);
    expect([kept.status, kept.body.message]).toEqual([
      409,
      `A shift is still open at ${restaurant.names.juice}. End it before deleting this device.`,
    ]);
    // Nothing changed.
    expect(countersOf(await h.ok('GET', `/pos-devices/${idOf(till)}`))).toHaveLength(1);

    await closeShift(shiftId);
    expect(await h.ok('DELETE', `/pos-devices/${idOf(till)}`)).toEqual({ id: idOf(till) });
    expect((await h.ok('GET', `/counters/${idOf(counter)}`)).posDeviceId).toBeNull();
  });
});
