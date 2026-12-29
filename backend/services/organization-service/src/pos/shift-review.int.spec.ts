// The day-end handover and its review (the user, 2026-12-29): a shift closed for the day waits for
// a Kitchen Supervisor or Super Admin; until they approve it the counter sells MRP items but no
// kitchen items. Approving writes the wastage off and returns the ready-made leftovers to the
// kitchen. A shift handed over passes its leftovers to the next one instead.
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

describe.skipIf(!databaseUrl)('day-end handover review (integration)', { timeout: 30_000 }, () => {
  let h: Harness;
  let water: Awaited<ReturnType<typeof stockCounter>>;
  let bills = 0;
  const fx = {
    counterId: '',
    hospitalId: '',
    kitchenId: '',
    restaurantId: '',
    samosa: { itemId: '', menuId: '' },
    water: { itemId: '', menuId: '' },
  };
  const users = { cashier: '', supervisor: '' };

  async function newUser(role: string, prefix: string) {
    const [user] = await h.rawQuery<{ id: string; sessionVersion: number }>(
      `INSERT INTO users (id, employee_code, name, mobile, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::uuid, now())
       RETURNING id, session_version AS "sessionVersion"`,
      `${prefix}${run}`.toUpperCase(),
      `Int ${role} ${run}`,
      `6${String(randomInt(100_000_000, 999_999_999))}`,
      fx.hospitalId,
    );
    await h.rawQuery(
      `INSERT INTO user_roles (id, user_id, role_id, updated_at)
       SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = $2 AND deleted_at IS NULL`,
      user!.id,
      role,
    );
    await h.rawQuery(
      `INSERT INTO user_hospitals (id, user_id, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, now())`,
      user!.id,
      fx.hospitalId,
    );
    return h.signFor(user!);
  }

  /** Samosas received at the counter from the kitchen: today's stock, and its ledger line. */
  async function receiveSamosas(qty: number) {
    await h.rawQuery(
      `INSERT INTO stock_balances (stock_balance_id, hospital_id, location_type, location_id,
         item_id, item_type, business_date, available_qty, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, 'COUNTER', $2::uuid, $3::uuid, 'READYMADE',
         (now() AT TIME ZONE 'Asia/Kolkata')::date, $4, now())
       ON CONFLICT (hospital_id, location_type, location_id, item_id, batch_number, expiry_date,
         business_date)
       DO UPDATE SET available_qty = stock_balances.available_qty + EXCLUDED.available_qty`,
      fx.hospitalId,
      fx.counterId,
      fx.samosa.itemId,
      qty,
    );
    await h.rawQuery(
      `INSERT INTO stock_ledgers (stock_ledger_id, hospital_id, location_type, location_id, item_id,
         item_type, transaction_type, qty_in, balance_after, business_date, transaction_datetime,
         updated_at)
       VALUES (gen_random_uuid(), $1::uuid, 'COUNTER', $2::uuid, $3::uuid, 'READYMADE',
         'COUNTER_RECEIVE_IN', $4, $4, (now() AT TIME ZONE 'Asia/Kolkata')::date,
         now() AT TIME ZONE 'UTC', now())`,
      fx.hospitalId,
      fx.counterId,
      fx.samosa.itemId,
      qty,
    );
  }

  const samosas = async (locationId: string) => {
    const [row] = await h.rawQuery<{ qty: string }>(
      `SELECT COALESCE(sum(available_qty), 0)::text AS qty FROM stock_balances
        WHERE location_id = $1::uuid AND item_id = $2::uuid AND deleted_at IS NULL`,
      locationId,
      fx.samosa.itemId,
    );
    return Number(row!.qty);
  };
  const open = async () =>
    idOf(
      await h.ok('POST', '/pos/shifts', { counterId: fx.counterId, openingCash: 0 }, users.cashier),
    );
  const end = (id: string, handover: boolean) =>
    h.ok('PATCH', `/pos/shifts/${id}/end`, { handover }, users.cashier);
  const sheet = (id: string) => h.ok('GET', `/pos/shift-stock/${id}`, undefined, users.supervisor);
  const approve = (id: string, wastage: number | null, as = users.supervisor) =>
    h.api(
      'POST',
      `/pos/shift-stock/${id}/approve`,
      { rows: wastage === null ? [] : [{ itemId: fx.samosa.itemId, wastage }] },
      as,
    );
  const bill = (item: 'samosa' | 'water', quantity: number) =>
    h.api(
      'POST',
      '/pos/orders',
      {
        channel: 'COUNTER',
        clientOrderId: `review-${++bills}-${run}`,
        counterId: fx.counterId,
        lines: [{ ...(item === 'water' ? water : {}), menuId: fx[item].menuId, quantity }],
        paymentMode: 'CASH',
      },
      users.cashier,
    );
  const tillMenu = () =>
    h.ok('GET', `/pos/menu?counterId=${fx.counterId}&channel=COUNTER`, undefined, users.cashier);
  const onSale = (menu: Body, item: 'samosa' | 'water') =>
    items(menu).find((entry) => entry.id === fx[item].menuId)!.isOnSale;

  beforeAll(async () => {
    h = await startHarness();
    const kitchen = firstOf(
      items(await h.ok('GET', '/kitchens?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc')),
    );
    fx.hospitalId = kitchen.hospitalId as string;
    // The kitchen Distribute stock uses: the Main Kitchen, else the first by name.
    const kitchens = await h.rawQuery<{ id: string; kitchen_name: string }>(
      `SELECT id, kitchen_name FROM kitchens
        WHERE hospital_id = $1::uuid AND is_active AND deleted_at IS NULL ORDER BY kitchen_name`,
      fx.hospitalId,
    );
    fx.kitchenId = (
      kitchens.find((entry) => /main kitchen/i.test(entry.kitchen_name)) ?? kitchens[0]!
    ).id;
    const storeId = idOf(
      firstOf(
        items(
          await h.ok(
            'GET',
            `/stores?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc&hospitalId=${fx.hospitalId}`,
          ),
        ),
      ),
    );
    fx.restaurantId = idOf(
      await h.ok('POST', '/restaurants', {
        hospitalId: fx.hospitalId,
        restaurantName: `Int Review ${run}`,
      }),
    );
    const categoryId = idOf(
      await h.ok('POST', '/item-categories', { categoryName: `Int Review ${run}` }),
    );
    for (const [key, source] of [
      ['samosa', { kitchenId: fx.kitchenId }],
      ['water', { storeId }],
    ] as const) {
      const itemId = idOf(
        await h.ok('POST', '/items', { itemName: `Int Review ${key} ${run}`, type: 'VEG' }),
      );
      fx[key] = {
        itemId,
        menuId: idOf(
          await h.ok('POST', '/restaurant-menus', {
            categoryId,
            itemId,
            price: 20,
            restaurantId: fx.restaurantId,
            serveAt: 'COUNTER',
            ...source,
          }),
        ),
      };
    }
    const device = await h.ok('POST', '/pos-devices', {
      code: `RV${run}`,
      hospitalId: fx.hospitalId,
      hostName: `INT-RV-${run}`,
      name: `Int Review ${run}`,
      restaurantIds: [fx.restaurantId],
    });
    fx.counterId = idOf((device.counters as Body[])[0]!);
    users.cashier = await newUser('POS Operator', 'RC');
    users.supervisor = await newUser('Kitchen Supervisor', 'RS');
    h.tillKey = (
      (await h.ok('POST', '/pos/till', { computerName: `INT-RV-${run}` }, users.cashier)) as {
        tillKey: string;
      }
    ).tillKey;
    water = await stockCounter(h, fx.counterId, fx.water.itemId, `WTR-${run}`, 100);
  }, 120_000);

  afterAll(() => h?.app.close());

  it('hands the leftovers over, then returns them to the kitchen when the day is reviewed', async () => {
    const kitchenBefore = await samosas(fx.kitchenId);

    // The morning shift: 50 in, 4 sold (one of them a guest's online order), handed over.
    const morning = await open();
    await receiveSamosas(50);
    const guest = await bill('samosa', 1);
    expect([guest.status, (await bill('samosa', 3)).status]).toEqual([201, 201]);
    expect((await bill('water', 2)).status).toBe(201);
    const [payment] = await h.rawQuery<{ id: string }>(
      `INSERT INTO online_payments (id, hospital_id, counter_id, provider_ref, payment_url, provider,
         status, amount, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, '', 'RAZORPAY', 'PAID', 20, now())
       RETURNING id`,
      fx.hospitalId,
      fx.counterId,
      `review-${run}`,
    );
    await h.rawQuery(
      `INSERT INTO qr_orders (id, hospital_id, restaurant_id, counter_id, client_order_id, channel,
         lines, grand_total, online_payment_id, billed_order_id, status, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4, 'COUNTER', '[]', 20, $5::uuid,
         $6::uuid, 'BILLED', now())`,
      fx.hospitalId,
      fx.restaurantId,
      fx.counterId,
      `review-${run}`,
      payment!.id,
      idOf(guest.data),
    );
    await end(morning, true);

    // Ready-made only, the rest passed to the next shift.
    const handed = await sheet(morning);
    expect(handed).toMatchObject({ canDownload: false, reviewNeeded: false });
    expect(handed.rows).toMatchObject([
      {
        closing: 46,
        itemId: fx.samosa.itemId,
        left: 46,
        onlineSale: 1,
        posSale: 3,
        received: 50,
        returned: 46,
        totalSale: 4,
        wastage: 0,
      },
    ]);

    // The evening shift takes them on, with 10 more; it closes for the day.
    const evening = await open();
    await receiveSamosas(10);
    expect((await bill('samosa', 6)).status).toBe(201);
    await end(evening, false);
    expect(await sheet(evening)).toMatchObject({
      canDownload: false,
      reviewNeeded: true,
      reviewedAt: null,
      rows: [{ closing: 50, left: 50, posSale: 6, received: 56, returned: 50 }],
    });

    // Next morning, before the review: MRP items sell, kitchen items do not.
    const next = await open();
    const waiting = await tillMenu();
    expect([waiting.handoverWaiting, onSale(waiting, 'samosa'), onSale(waiting, 'water')]).toEqual([
      true,
      false,
      true,
    ]);
    const refused = await bill('samosa', 1);
    expect([refused.status, refused.body.message]).toEqual([
      400,
      expect.stringMatching(/not available right now: the last shift’s handover is waiting/),
    ]);
    expect((await bill('water', 1)).status).toBe(201);
    const [shelf] = await h.rawQuery<{ id: string }>(
      `SELECT stock_balance_id AS id FROM stock_balances
        WHERE location_id = $1::uuid AND item_id = $2::uuid`,
      fx.counterId,
      fx.samosa.itemId,
    );
    expect(
      (
        await h.api('POST', '/stock-discards', {
          quantity: 1,
          reason: 'EXPIRED',
          stockBalanceId: shelf!.id,
        })
      ).status,
    ).toBe(409);
    // Fresh samosas may arrive meanwhile: they are not the closed shift's to send back.
    await receiveSamosas(20);

    // Only a supervisor or Super Admin approves, and only a wastage the shift can have.
    expect((await approve(evening, 5, users.cashier)).status).toBe(403);
    expect((await approve(evening, 51)).status).toBe(400);
    expect((await approve(morning, 0)).status).toBe(409);
    expect((await approve(next, 0)).status).toBe(409);
    expect((await approve(evening, -1)).status).toBe(400);

    const approved = await approve(evening, 9);
    expect(approved.status).toBe(201);
    expect(approved.data).toMatchObject({
      canDownload: true,
      reviewNeeded: true,
      reviewedByName: `Int Kitchen Supervisor ${run}`,
      rows: [{ closing: 50, left: 0, received: 56, returned: 41, wastage: 9 }],
    });
    expect((await approve(evening, 9)).status).toBe(409);

    // 41 back in the kitchen, the 20 fresh ones still at the counter and on sale again.
    expect([(await samosas(fx.kitchenId)) - kitchenBefore, await samosas(fx.counterId)]).toEqual([
      41, 20,
    ]);
    const after = await tillMenu();
    expect([after.handoverWaiting, onSale(after, 'samosa')]).toEqual([false, true]);
    expect((await bill('samosa', 2)).status).toBe(201);

    // The next shift never held the leftovers, though the review came after it opened.
    expect((await sheet(next)).rows).toMatchObject([
      { closing: 18, posSale: 2, received: 20, wastage: 0 },
    ]);
    // The day is reviewed: its earlier shift can be downloaded too, its figures unchanged.
    expect(await sheet(morning)).toMatchObject({ canDownload: true, rows: [{ returned: 46 }] });

    const ledger = await h.rawQuery<{ line: string }>(
      `SELECT location_type || ' ' || transaction_type || ' ' || (qty_in - qty_out)::float AS line
         FROM stock_ledgers WHERE reference_type = 'SHIFT' AND reference_id = $1::uuid ORDER BY 1`,
      evening,
    );
    expect(ledger.map((row) => row.line)).toEqual([
      'COUNTER DISCARD_OUT -9',
      'COUNTER KITCHEN_RETURN_OUT -41',
      'KITCHEN KITCHEN_RETURN_IN 41',
    ]);

    // Two days closed without a review: the older one first.
    await end(next, false);
    const later = await open();
    await end(later, false);
    const tooSoon = await approve(later, null);
    expect([tooSoon.status, tooSoon.body.message]).toEqual([
      409,
      'Approve this counter’s earlier handover first.',
    ]);
    expect([(await approve(next, null)).status, (await approve(later, null)).status]).toEqual([
      201, 201,
    ]);
    expect(await samosas(fx.counterId)).toBe(0);
  });

  // The user, 2026-12-29: a QR order is the sale of whoever accepts it.
  it('a QR order goes to the shift of the operator who accepts it, with its stock', async () => {
    const other = await newUser('POS Operator', 'RD');
    const kitchen = await newUser('Kitchen Operator', 'RK');
    const device = await h.ok('POST', '/pos-devices', {
      code: `RW${run}`,
      hospitalId: fx.hospitalId,
      hostName: `INT-RW-${run}`,
      name: `Int Review two ${run}`,
      restaurantIds: [fx.restaurantId],
    });
    const counter2 = idOf((device.counters as Body[])[0]!);
    const firstTill = h.tillKey;
    const secondTill = (
      (await h.ok('POST', '/pos/till', { computerName: `INT-RW-${run}` }, other)) as {
        tillKey: string;
      }
    ).tillKey;
    // Ten samosas on the second counter; whatever is left on the first.
    const first = fx.counterId;
    fx.counterId = counter2;
    await receiveSamosas(10);
    fx.counterId = first;

    // Any shift the last test left open there is not this one's.
    await h.rawQuery(
      `UPDATE counter_shifts SET status = 'CLOSED', closed_at = now()
        WHERE counter_id = $1::uuid AND status = 'OPEN'`,
      first,
    );
    await receiveSamosas(10);
    const shiftA = await open();
    h.tillKey = secondTill;
    const shiftB = idOf(
      await h.ok('POST', '/pos/shifts', { counterId: counter2, openingCash: 0 }, other),
    );
    h.tillKey = firstTill;

    /** A guest's paid QR order as it is billed: at the first counter, by no one, not accepted. */
    let guests = 0;
    const guestOrder = async (item: 'samosa' | 'water', quantity: number) => {
      const made = await bill(item, quantity);
      expect(made.status).toBe(201);
      const id = idOf(made.data);
      await h.rawQuery(
        `UPDATE restaurant_orders SET created_by = NULL, accepted_at = NULL, status = 'PLACED',
           billed_as = jsonb_set(billed_as, '{cashier}', 'null') WHERE id = $1::uuid`,
        id,
      );
      const ref = `accept-${++guests}-${run}`;
      const [payment] = await h.rawQuery<{ id: string }>(
        `INSERT INTO online_payments (id, hospital_id, counter_id, provider_ref, payment_url,
           provider, status, amount, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, '', 'RAZORPAY', 'PAID', 20, now())
         RETURNING id`,
        fx.hospitalId,
        first,
        ref,
      );
      await h.rawQuery(
        `INSERT INTO qr_orders (id, hospital_id, restaurant_id, counter_id, client_order_id, channel,
           lines, grand_total, online_payment_id, billed_order_id, status, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4, 'COUNTER', '[]', 20, $5::uuid,
           $6::uuid, 'BILLED', now())`,
        fx.hospitalId,
        fx.restaurantId,
        first,
        ref,
        payment!.id,
        id,
      );
      return { id, orderNumber: made.data.orderNumber as string };
    };
    const accept = async (id: string, as: string) =>
      expect(
        (await h.api('PATCH', `/restaurant-orders/${id}/status`, { status: 'PREPARING' }, as))
          .status,
      ).toBe(200);
    const saved = async (id: string) =>
      (
        await h.rawQuery<{ cashier: string | null; counterId: string; shiftId: string }>(
          `SELECT billed_as->'cashier'->>'name' AS cashier, counter_id AS "counterId",
             shift_id AS "shiftId" FROM restaurant_orders WHERE id = $1::uuid`,
          id,
        )
      )[0]!;
    const onlineSold = async (id: string) =>
      ((await sheet(id)).rows as Body[]).find((row) => row.itemId === fx.samosa.itemId)?.onlineSale;

    // B accepts: B's name, counter and shift, and the samosas come off B's shelf, not A's.
    const [a, b] = [await samosas(first), await samosas(counter2)];
    const taken = await guestOrder('samosa', 2);
    expect(await samosas(first)).toBe(a - 2);
    await accept(taken.id, other);
    expect(await saved(taken.id)).toEqual({
      cashier: `Int POS Operator ${run}`,
      counterId: counter2,
      shiftId: shiftB,
    });
    expect([await samosas(first), await samosas(counter2)]).toEqual([a, b - 2]);
    expect([await onlineSold(shiftA), await onlineSold(shiftB)]).toEqual([0, 2]);

    // The first counter's order numbers go on: the one that moved is never given again.
    const water2 = await guestOrder('water', 1);
    expect(Number(water2.orderNumber)).toBe(Number(taken.orderNumber) + 1);
    // No water on B's counter: the sale is B's, the bottle came off A's shelf.
    await accept(water2.id, other);
    expect(await saved(water2.id)).toMatchObject({ counterId: counter2, shiftId: shiftB });
    const [bottle] = await h.rawQuery<{ n: number }>(
      `SELECT count(*)::int AS n FROM stock_ledgers
        WHERE reference_id = $1::uuid AND location_id <> $2::uuid`,
      water2.id,
      first,
    );
    expect(bottle!.n).toBe(0);

    // A Kitchen Operator bills nothing: the sale stays where it was billed.
    const kept = await guestOrder('samosa', 1);
    await accept(kept.id, kitchen);
    expect(await saved(kept.id)).toEqual({ cashier: null, counterId: first, shiftId: shiftA });

    // A's shift ends before anyone accepts: the sale is B's and off A's figures; the stock A
    // handed over was already counted, so it stays as it is.
    const late = await guestOrder('samosa', 1);
    const salesOf = async (id: string) =>
      (
        await h.rawQuery<{ sales: number }>(
          `SELECT (summary->>'sales')::float AS sales FROM counter_shifts WHERE id = $1::uuid`,
          id,
        )
      )[0]!.sales;
    await end(shiftA, true);
    const before = await salesOf(shiftA);
    const shelves = [await samosas(first), await samosas(counter2)];
    await accept(late.id, other);
    expect(await saved(late.id)).toMatchObject({ counterId: counter2, shiftId: shiftB });
    expect(await salesOf(shiftA)).toBe(before - 20);
    expect([await samosas(first), await samosas(counter2)]).toEqual(shelves);
  });
});
