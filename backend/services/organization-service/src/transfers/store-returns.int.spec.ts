// Restaurants send stock back to the store, and a transfer names the operator who must
// acknowledge it. The store counts a return in; stock reaching the store runs any ERP reverse
// waiting for that batch. Runs only with DATABASE_URL_TEST.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  firstOf,
  receiveStock,
  run,
  startHarness,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

describe.skipIf(!databaseUrl)(
  'restaurant returns and named operators (integration)',
  { timeout: 30_000 },
  () => {
    let h: Harness;
    const fx = { hospitalId: '', itemId: '', restaurantId: '', storeId: '' };
    const operators = {
      other: '',
      otherToken: '',
      receiver: '',
      receiverName: '',
      receiverToken: '',
    };
    const today = new Date().toISOString().slice(0, 10);
    const idOf = (body: Body) => body.id as string;

    const qtyAt = async (locationId: string, batchNumber: string) => {
      const rows = await h.rawQuery<{ qty: string }>(
        `SELECT COALESCE(SUM(available_qty), 0)::text AS qty FROM stock_balances
        WHERE item_id = $1::uuid AND location_id = $2::uuid AND batch_number = $3 AND deleted_at IS NULL`,
        fx.itemId,
        locationId,
        batchNumber,
      );
      return Number(rows[0]!.qty);
    };

    /** A fresh batch of `qty` in the Main Store, as the ERP sends goods in. */
    const stockBatch = (label: string, qty: number) =>
      receiveStock(h, {
        batchNumber: `${label}-${run}`,
        itemId: fx.itemId,
        qty,
        storeId: fx.storeId,
      });

    type Batch = Awaited<ReturnType<typeof stockBatch>>;

    const transfer = (
      from: { id: string; type: string },
      to: { id: string; type: string },
      batch: Partial<Batch>,
      sentQty: number,
      extra: Body = {},
    ) =>
      h.api('POST', '/transfers', {
        businessDate: today,
        destinationId: to.id,
        destinationType: to.type,
        hospitalId: fx.hospitalId,
        items: [{ ...batch, itemId: fx.itemId, sentQty }],
        sourceId: from.id,
        sourceType: from.type,
        transferDate: new Date().toISOString(),
        ...extra,
      });

    const store = () => ({ id: fx.storeId, type: 'STORE' });
    const restaurant = () => ({ id: fx.restaurantId, type: 'RESTAURANT' });

    const acknowledge = (sent: Body, acceptedQty: number, rejectedQty: number, as?: string) =>
      h.api(
        'POST',
        '/transfer-acknowledgements',
        {
          items: [
            {
              acceptedQty,
              rejectedQty,
              ...(rejectedQty ? { rejectionReason: 'Missing at count' } : {}),
              transferLineId: idOf(firstOf(sent.lines as Body[])),
            },
          ],
          transferId: idOf(sent),
        },
        as,
      );

    /** A role that may receive transfers, and a user at the location who has it. */
    async function operator(name: string) {
      const id = randomUUID();
      await h.rawQuery(
        `INSERT INTO users (id, employee_code, name, mobile, status, hospital_id, updated_at)
       VALUES ($1::uuid, $2, $3, $4, 'ACTIVE', $5::uuid, now())`,
        id,
        `OP-${run}-${name}`,
        `${name} ${run}`,
        `7${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 10)}`,
        fx.hospitalId,
      );
      await h.rawQuery(
        `INSERT INTO user_roles (id, user_id, role_id, updated_at)
       SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = $2`,
        id,
        `Int Receiver ${run}`,
      );
      return { id, token: h.signFor({ id, sessionVersion: 0 }) };
    }

    /** A user at the location with only these permissions. */
    const withOnly = async (label: string, codes: string[]) => {
      const role = `Int ${label} ${run}`;
      await h.rawQuery(
        `INSERT INTO roles (id, name, location_scope, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'SINGLE', 'ACTIVE', now())`,
        role,
      );
      await h.rawQuery(
        `INSERT INTO role_permissions (id, role_id, permission_id, updated_at)
       SELECT gen_random_uuid(), r.id, p.id, now() FROM roles r, permissions p
        WHERE r.name = $1 AND p.code = ANY($2)`,
        role,
        codes,
      );
      const id = randomUUID();
      await h.rawQuery(
        `INSERT INTO users (id, employee_code, name, mobile, status, hospital_id, updated_at)
       VALUES ($1::uuid, $2, $3, $4, 'ACTIVE', $5::uuid, now())`,
        id,
        `${label}-${run}`,
        `${label} ${run}`,
        `8${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 10)}`,
        fx.hospitalId,
      );
      await h.rawQuery(
        `INSERT INTO user_roles (id, user_id, role_id, updated_at)
       SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = $2`,
        id,
        role,
      );
      return h.signFor({ id, sessionVersion: 0 });
    };

    beforeAll(async () => {
      h = await startHarness();
      // The oldest restaurant at a location with a Main Store, where returns and ERP GRNs land.
      const site = firstOf(
        await h.rawQuery<{ hospital_id: string; restaurant_id: string; store_id: string }>(
          `SELECT r.hospital_id, r.id AS restaurant_id, s.id AS store_id
             FROM restaurants r
             JOIN hospitals h ON h.id = r.hospital_id AND h.is_active AND h.deleted_at IS NULL
             JOIN stores s ON s.hospital_id = r.hospital_id AND s.store_name = 'Main Store'
                          AND s.is_active AND s.deleted_at IS NULL
            WHERE r.is_active AND r.deleted_at IS NULL
            ORDER BY r.created_at LIMIT 1`,
        ),
      );
      Object.assign(fx, {
        hospitalId: site.hospital_id,
        restaurantId: site.restaurant_id,
        storeId: site.store_id,
      });
      const categoryId = idOf(
        await h.ok('POST', '/item-categories', { categoryName: `Returns ${run}` }),
      );
      fx.itemId = idOf(
        await h.ok('POST', '/items', { itemName: `Returns cola ${run}`, type: 'VEG' }),
      );
      await h.ok('POST', '/store-items', { categoryId, itemId: fx.itemId, storeId: fx.storeId });

      await h.rawQuery(
        `INSERT INTO roles (id, name, location_scope, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'SINGLE', 'ACTIVE', now())`,
        `Int Receiver ${run}`,
      );
      await h.rawQuery(
        `INSERT INTO role_permissions (id, role_id, permission_id, updated_at)
       SELECT gen_random_uuid(), r.id, p.id, now() FROM roles r, permissions p
        WHERE r.name = $1 AND p.code IN ('TRANSFER_ACKNOWLEDGE', 'TRANSFER_VIEW')`,
        `Int Receiver ${run}`,
      );
      const receiver = await operator('Ravi');
      const other = await operator('Meena');
      Object.assign(operators, {
        other: other.id,
        otherToken: other.token,
        receiver: receiver.id,
        receiverName: `Ravi ${run}`,
        receiverToken: receiver.token,
      });
    }, 60_000);

    afterAll(() => h?.app.close());

    it('lists the operators of a location who can receive stock', async () => {
      const receivers = (await h.ok(
        'GET',
        `/transfers/receivers?hospitalId=${fx.hospitalId}`,
      )) as unknown as Body[];
      const ids = receivers.map((user) => user.id);
      expect(ids).toEqual(expect.arrayContaining([operators.receiver, operators.other]));
      expect(receivers.find((user) => user.id === operators.receiver)).toMatchObject({
        name: operators.receiverName,
      });
    });

    it('a transfer named for an operator is acknowledged by that operator only', async () => {
      const batch = await stockBatch('NO', 4);
      const draft = await transfer(store(), restaurant(), batch, 4, {
        receiverId: operators.receiver,
      });
      expect(draft.status).toBe(201);
      expect(draft.data).toMatchObject({
        receiverId: operators.receiver,
        receiverName: operators.receiverName,
      });
      const sent = await h.ok('PATCH', `/transfers/${idOf(draft.data)}/dispatch`);

      const someoneElse = await acknowledge(sent, 4, 0, operators.otherToken);
      expect([someoneElse.status, someoneElse.body.message]).toEqual([
        403,
        `Only ${operators.receiverName}, the operator it was sent to, can acknowledge it`,
      ]);
      expect((await acknowledge(sent, 4, 0, operators.receiverToken)).status).toBe(201);
      expect(await qtyAt(fx.restaurantId, batch.batchNumber)).toBe(4);

      // A Super Admin may acknowledge one named for someone else.
      const more = await stockBatch('NS', 2);
      const named = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(store(), restaurant(), more, 2, { receiverId: operators.receiver })).data)}/dispatch`,
      );
      expect((await acknowledge(named, 2, 0)).status).toBe(201);

      // Only an operator of the location who can receive stock can be named.
      const stranger = await transfer(store(), restaurant(), batch, 1, {
        receiverId: randomUUID(),
      });
      expect([stranger.status, stranger.body.message]).toEqual([
        400,
        'Choose an operator of this location who can receive stock',
      ]);
    });

    it("stock distributed to a counter goes to one of its location's POS operators", async () => {
      const posOperator = randomUUID();
      await h.rawQuery(
        `INSERT INTO users (id, employee_code, name, mobile, status, hospital_id, updated_at)
       VALUES ($1::uuid, $2, $3, $4, 'ACTIVE', $5::uuid, now())`,
        posOperator,
        `POS-${run}`,
        `Pos operator ${run}`,
        `6${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 10)}`,
        fx.hospitalId,
      );
      await h.rawQuery(
        `INSERT INTO user_roles (id, user_id, role_id, updated_at)
       SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = 'POS Operator'`,
        posOperator,
      );
      const receivers = (await h.ok(
        'GET',
        `/transfers/receivers?hospitalId=${fx.hospitalId}&destinationType=COUNTER`,
      )) as unknown as Body[];
      const ids = receivers.map((user) => user.id);
      expect(ids).toContain(posOperator);
      expect(ids).not.toContain(operators.receiver);
      // An operator works at one location (the user, 2026-12-17): one whose operator location is
      // elsewhere is no operator here, wherever else their login reaches.
      await h.rawQuery(
        'UPDATE users SET operator_hospital_id = $1::uuid WHERE id = $2::uuid',
        randomUUID(),
        posOperator,
      );
      expect(
        (
          (await h.ok(
            'GET',
            `/transfers/receivers?hospitalId=${fx.hospitalId}&destinationType=COUNTER`,
          )) as unknown as Body[]
        ).map((user) => user.id),
      ).not.toContain(posOperator);
      await h.rawQuery(
        'UPDATE users SET operator_hospital_id = $1::uuid WHERE id = $2::uuid',
        fx.hospitalId,
        posOperator,
      );

      const counter = idOf(
        await h.ok('POST', '/counters', {
          counterCode: `OC${run}`,
          counterName: `Operator counter ${run}`,
          hospitalId: fx.hospitalId,
          restaurantId: fx.restaurantId,
        }),
      );
      const batch = await stockBatch('OC', 3);
      const toCounter = { id: counter, type: 'COUNTER' };
      const notOperator = await transfer(store(), toCounter, batch, 1, {
        receiverId: operators.receiver,
      });
      expect([notOperator.status, notOperator.body.message]).toEqual([
        400,
        'Choose an operator of this location who can receive stock',
      ]);
      const sent = await transfer(store(), toCounter, batch, 1, { receiverId: posOperator });
      expect(sent.status).toBe(201);
      expect(sent.data).toMatchObject({ receiverId: posOperator });
      // Receive inventory lists it for that operator only.
      const listed = async (who: string) =>
        (
          (await h.ok('GET', `/transfers?destinationId=${counter}&forReceiverId=${who}&limit=100`))
            .items as Body[]
        ).map(idOf);
      expect(await listed(posOperator)).toContain(idOf(sent.data));
      expect(await listed(operators.other)).not.toContain(idOf(sent.data));
      // The memo's shift: none open at that counter yet.
      expect(await h.ok('GET', `/transfers/${idOf(sent.data)}`)).toMatchObject({ shift: null });
    });

    it('a restaurant sends stock back to the store, and the store counts it in', async () => {
      const batch = await stockBatch('RT', 10);
      const out = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(store(), restaurant(), batch, 6)).data)}/dispatch`,
      );
      await acknowledge(out, 6, 0);
      expect([
        await qtyAt(fx.storeId, batch.batchNumber),
        await qtyAt(fx.restaurantId, batch.batchNumber),
      ]).toEqual([4, 6]);

      // Back to the store, batch by batch, as the restaurant holds it.
      const draft = await transfer(restaurant(), store(), batch, 5);
      expect(draft.status).toBe(201);
      const sent = await h.ok('PATCH', `/transfers/${idOf(draft.data)}/dispatch`);
      // On its way: gone from the restaurant, not yet in the store.
      expect([
        await qtyAt(fx.storeId, batch.batchNumber),
        await qtyAt(fx.restaurantId, batch.batchNumber),
      ]).toEqual([4, 1]);

      // The store counts 4 of the 5: they go into the store, the missing 1 back to the restaurant.
      const counted = await acknowledge(sent, 4, 1);
      expect(counted.status).toBe(201);
      expect([
        await qtyAt(fx.storeId, batch.batchNumber),
        await qtyAt(fx.restaurantId, batch.batchNumber),
      ]).toEqual([8, 2]);

      const ledger = await h.rawQuery<{ transaction_type: string; qty: string }>(
        `SELECT transaction_type, (qty_in + qty_out)::text AS qty FROM stock_ledgers
        WHERE item_id = $1::uuid AND batch_number = $2
          AND transaction_type IN ('RESTAURANT_RETURN_OUT', 'STORE_RETURN_IN')
        ORDER BY transaction_type`,
        fx.itemId,
        batch.batchNumber,
      );
      expect(ledger.map((r) => [r.transaction_type, Number(r.qty)])).toEqual([
        ['RESTAURANT_RETURN_OUT', 5],
        ['STORE_RETURN_IN', 4],
      ]);
    });

    it('a store keeper who may post GRNs counts a return in; restaurant staff find the store', async () => {
      const keeper = await withOnly('Keeper', ['GRN_POST']);
      const cafe = await withOnly('Cafe', ['RESTAURANT_TRANSFER_SEND']);

      // Restaurant staff can see which store to send stock back to.
      expect(
        (await h.api('GET', `/stores?hospitalId=${fx.hospitalId}`, undefined, cafe)).status,
      ).toBe(200);

      const batch = await stockBatch('KP', 2);
      await acknowledge(
        await h.ok(
          'PATCH',
          `/transfers/${idOf((await transfer(store(), restaurant(), batch, 2)).data)}/dispatch`,
        ),
        2,
        0,
      );
      const sent = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(restaurant(), store(), batch, 2)).data)}/dispatch`,
      );
      // The keeper sees the return and counts it in with GRN_POST alone.
      expect((await h.api('GET', `/transfers/${idOf(sent)}`, undefined, keeper)).status).toBe(200);
      expect((await acknowledge(sent, 2, 0, keeper)).status).toBe(201);
      expect(await qtyAt(fx.storeId, batch.batchNumber)).toBe(2);

      // GRN_POST alone does not receive a delivery at a restaurant.
      const delivery = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(store(), restaurant(), batch, 1)).data)}/dispatch`,
      );
      expect((await acknowledge(delivery, 1, 0, keeper)).status).toBe(403);
    });

    it('what was sent and not yet received is recalled by its sender: the stock goes back', async () => {
      const cafe = await withOnly('Sender', ['RESTAURANT_TRANSFER_SEND', 'TRANSFER_VIEW']);
      const batch = await stockBatch('RC', 5);
      await acknowledge(
        await h.ok(
          'PATCH',
          `/transfers/${idOf((await transfer(store(), restaurant(), batch, 5)).data)}/dispatch`,
        ),
        5,
        0,
      );
      const returnBody = (sentQty: number) => ({
        businessDate: today,
        destinationId: fx.storeId,
        destinationType: 'STORE',
        hospitalId: fx.hospitalId,
        items: [{ ...batch, itemId: fx.itemId, sentQty }],
        sourceId: fx.restaurantId,
        sourceType: 'RESTAURANT',
        transferDate: new Date().toISOString(),
      });

      // Restaurant staff send 3 back; before the store counts them in, they take them back.
      const draft = await h.api('POST', '/transfers', returnBody(3), cafe);
      expect(draft.status).toBe(201);
      const sent = await h.api('PATCH', `/transfers/${idOf(draft.data)}/dispatch`, {}, cafe);
      expect(await qtyAt(fx.restaurantId, batch.batchNumber)).toBe(2);
      // Only those who may send from the restaurant (or cancel transfers) recall it.
      expect(
        (await h.api('PATCH', `/transfers/${idOf(sent.data)}/cancel`, {}, operators.otherToken))
          .status,
      ).toBe(403);
      const recalled = await h.api('PATCH', `/transfers/${idOf(sent.data)}/cancel`, {}, cafe);
      expect([recalled.status, recalled.data.status]).toEqual([200, 'CANCELLED']);
      expect(await qtyAt(fx.restaurantId, batch.batchNumber)).toBe(5);
      const [recallRow] = await h.rawQuery<{ qty: string; type: string }>(
        `SELECT qty_in::text AS qty, transaction_type::text AS type FROM stock_ledgers
          WHERE reference_id = $1::uuid AND qty_in > 0`,
        idOf(sent.data),
      );
      expect([recallRow?.type, Number(recallRow?.qty)]).toEqual(['TRANSFER_RECALL_IN', 3]);
      // Recalled, it is no longer there to count in.
      const late = await acknowledge(sent.data, 3, 0);
      expect([late.status, late.body.message]).toEqual([
        400,
        'Only pending transfers can be acknowledged',
      ]);

      // A draft whose dispatch failed is the sender's to cancel too.
      const stuck = await h.api('POST', '/transfers', returnBody(1), cafe);
      expect(
        (await h.api('PATCH', `/transfers/${idOf(stuck.data)}/cancel`, {}, cafe)).data.status,
      ).toBe('CANCELLED');

      // Once counted in, it stays counted in.
      const counted = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(restaurant(), store(), batch, 1)).data)}/dispatch`,
      );
      await acknowledge(counted, 1, 0);
      const tooLate = await h.api('PATCH', `/transfers/${idOf(counted)}/cancel`);
      expect([tooLate.status, tooLate.body.message]).toEqual([
        400,
        'Only a draft, or a sent transfer not yet received, can be cancelled',
      ]);
    });

    it('an expired batch stays at the store: it is not sent out, only discarded', async () => {
      const batchNumber = `EXP-${run}`;
      await h.rawQuery(
        `INSERT INTO stock_balances (stock_balance_id, hospital_id, location_type, location_id,
           item_id, item_type, batch_number, expiry_date, available_qty, last_updated_on,
           created_at, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, 'STORE', $2::uuid, $3::uuid, 'MRP', $4,
           '2020-01-31', 4, now(), now(), now())`,
        fx.hospitalId,
        fx.storeId,
        fx.itemId,
        batchNumber,
      );
      const refused = await transfer(
        store(),
        restaurant(),
        { batchNumber, expiryDate: '2020-01-31' },
        1,
      );
      // Item names are saved in title case, so the name part is matched loosely.
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(
        new RegExp(
          `^Returns cola ${run}: batch ${batchNumber} expired on 2020-01-31\\. It cannot be sent out: discard it\\.$`,
          'i',
        ),
      );
      expect(await qtyAt(fx.storeId, batchNumber)).toBe(4);
    });

    it('a return names its batch, and only a restaurant or counter sends stock to a store', async () => {
      const batch = await stockBatch('RV', 3);
      const noBatch = await transfer(restaurant(), store(), {}, 1);
      expect([noBatch.status, noBatch.body.message]).toEqual([
        400,
        'Line 1: batch number is required',
      ]);
      const storeToStore = await transfer(store(), store(), batch, 1);
      expect(storeToStore.status).toBe(400);
      const tooMuch = await transfer(restaurant(), store(), batch, 1);
      expect(tooMuch.status).toBe(400);
      expect(String(tooMuch.body.message)).toContain('has available stock 0');
    });

    it('a counter sends its batch back to the store too, and stock nowhere else', async () => {
      const counter = {
        id: idOf(
          await h.ok('POST', '/counters', {
            counterCode: `RTC${run}`,
            counterName: `Returns counter ${run}`,
            hospitalId: fx.hospitalId,
            restaurantId: fx.restaurantId,
          }),
        ),
        type: 'COUNTER',
      };
      const batch = await stockBatch('CT', 3);
      await acknowledge(
        await h.ok(
          'PATCH',
          `/transfers/${idOf((await transfer(store(), counter, batch, 3)).data)}/dispatch`,
        ),
        3,
        0,
      );

      // Held for an ERP return, say: the counter sends 2 back, and the store counts them in.
      const draft = await transfer(counter, store(), batch, 2);
      expect(draft.status).toBe(201);
      const sent = await h.ok('PATCH', `/transfers/${idOf(draft.data)}/dispatch`);
      expect(await qtyAt(counter.id, batch.batchNumber)).toBe(1);
      expect((await acknowledge(sent, 2, 0)).status).toBe(201);
      expect([
        await qtyAt(fx.storeId, batch.batchNumber),
        await qtyAt(counter.id, batch.batchNumber),
      ]).toEqual([2, 1]);

      // To the store only: never to a restaurant or another counter.
      const toRestaurant = await transfer(counter, restaurant(), batch, 1);
      expect([toRestaurant.status, toRestaurant.body.message]).toEqual([
        400,
        'A counter sends stock back to its store only',
      ]);
    });

    it('the store reviews a till’s return: its sales on the sheet, wastage written off, the rest in', async () => {
      const counter = {
        id: idOf(
          await h.ok('POST', '/counters', {
            counterCode: `RVC${run}`,
            counterName: `Review counter ${run}`,
            hospitalId: fx.hospitalId,
            restaurantId: fx.restaurantId,
          }),
        ),
        type: 'COUNTER',
      };
      const batch = await stockBatch('SH', 12);
      await acknowledge(
        await h.ok(
          'PATCH',
          `/transfers/${idOf((await transfer(store(), counter, batch, 12)).data)}/dispatch`,
        ),
        12,
        0,
      );
      // The till sells 2 and a guest's kiosk order takes 1 more.
      const kioskOrder = randomUUID();
      await h.rawQuery(
        `INSERT INTO restaurant_orders (id, order_number, hospital_id, restaurant_id,
           source, sender_id, external_order_id, updated_at)
         VALUES ($1::uuid, $2, $3::uuid, $4::uuid, 'KIOSK', $4::uuid, $2, now())`,
        kioskOrder,
        `RVW-${run}`,
        fx.hospitalId,
        fx.restaurantId,
      );
      for (const [sold, order] of [
        [2, null],
        [1, kioskOrder],
      ] as const) {
        await h.rawQuery(
          `WITH sold AS (
             UPDATE stock_balances SET available_qty = available_qty - $1::numeric
              WHERE location_id = $2::uuid AND batch_number = $3 RETURNING *)
           INSERT INTO stock_ledgers (stock_ledger_id, hospital_id, location_type, location_id,
             item_id, item_type, batch_number, expiry_date, transaction_type, qty_in, qty_out,
             balance_after, transaction_datetime, business_date, reference_type, reference_id,
             updated_at)
           SELECT gen_random_uuid(), hospital_id, location_type, location_id, item_id, item_type,
                  batch_number, expiry_date, 'SALE_OUT', 0, $1::numeric, available_qty,
                  now() AT TIME ZONE 'UTC', $4::date, 'ORDER', $5::uuid, now()
             FROM sold`,
          sold,
          counter.id,
          batch.batchNumber,
          today,
          order,
        );
      }

      const operator = await withOnly('Till', ['RESTAURANT_TRANSFER_SEND', 'COUNTER_STOCK_VIEW']);
      const keeper = await withOnly('Reviewer', ['GRN_POST']);
      const send = async (sentQty: number) => {
        const draft = await h.api(
          'POST',
          '/transfers',
          {
            destinationId: fx.storeId,
            destinationType: 'STORE',
            hospitalId: fx.hospitalId,
            items: [{ ...batch, itemId: fx.itemId, sentQty }],
            sourceId: counter.id,
            sourceType: 'COUNTER',
            transferDate: new Date().toISOString(),
          },
          operator,
        );
        expect(draft.status).toBe(201);
        // Not sent yet: nothing to review.
        expect(
          (await h.api('GET', `/transfers/${idOf(draft.data)}`, undefined, keeper)).data
            .returnSheet,
        ).toBeNull();
        return (
          await h.api('PATCH', `/transfers/${idOf(draft.data)}/dispatch`, undefined, operator)
        ).data;
      };
      const sheetOf = async (sent: Body) =>
        (await h.api('GET', `/transfers/${idOf(sent)}`, undefined, keeper)).data;

      const sent = await send(8);
      expect(await sheetOf(sent)).toMatchObject({
        lines: [{ sentQty: 8, wastedQty: 0 }],
        returnSheet: {
          reviewedByName: null,
          rows: [{ closing: 9, onlineSale: 1, posSale: 2, received: 12 }],
        },
      });

      const review = (wastedQty: number, sentBack: Body = sent, as = keeper) => {
        const line = firstOf(sentBack.lines as Body[]);
        return h.api(
          'POST',
          '/transfer-acknowledgements',
          {
            items: [
              {
                acceptedQty: line.sentQty,
                rejectedQty: 0,
                transferLineId: idOf(line),
                wastedQty,
              },
            ],
            transferId: idOf(sentBack),
          },
          as,
        );
      };
      const tooMuch = await review(9);
      expect([tooMuch.status, tooMuch.body.message]).toEqual([
        400,
        'Line 1: wastage cannot be more than the quantity received',
      ]);
      // The operator who sent it does not review it.
      expect((await review(3, sent, operator)).status).toBe(403);
      expect((await review(3)).status).toBe(201);
      expect([
        await qtyAt(fx.storeId, batch.batchNumber),
        await qtyAt(counter.id, batch.batchNumber),
      ]).toEqual([5, 1]);
      const moves = await h.rawQuery<{ after: string; qty: string; type: string }>(
        `SELECT transaction_type::text AS type, (qty_in - qty_out)::text AS qty,
                balance_after::text AS after
           FROM stock_ledgers
          WHERE item_id = $1::uuid AND batch_number = $2 AND location_id = $3::uuid
            AND transaction_type IN ('STORE_RETURN_IN', 'DISCARD_OUT')
          ORDER BY qty_in DESC`,
        fx.itemId,
        batch.batchNumber,
        fx.storeId,
      );
      expect(moves.map((move) => [move.type, Number(move.qty), Number(move.after)])).toEqual([
        ['STORE_RETURN_IN', 8, 8],
        ['DISCARD_OUT', -3, 5],
      ]);
      expect(await sheetOf(sent)).toMatchObject({
        lines: [{ acceptedQty: 8, wastedQty: 3 }],
        returnSheet: { reviewedByName: `Reviewer ${run}` },
        status: 'ACKNOWLEDGED',
      });

      // The next return's sheet starts after this one: the 1 left, nothing sold since.
      expect(await sheetOf(await send(1))).toMatchObject({
        returnSheet: { rows: [{ closing: 1, onlineSale: 0, posSale: 0, received: 1 }] },
      });

      // Wastage is for a return to the store only.
      const delivery = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(store(), counter, batch, 1)).data)}/dispatch`,
      );
      const refused = await review(1, delivery, h.token);
      expect([refused.status, refused.body.message]).toEqual([
        400,
        'Line 1: only a return to the store has wastage',
      ]);
    });

    it('stock reaching the store runs an ERP reverse waiting for that batch', async () => {
      const batch = await stockBatch('WR', 3);
      const out = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(store(), restaurant(), batch, 3)).data)}/dispatch`,
      );
      await acknowledge(out, 3, 0);
      // An ERP reverse of the 3, waiting: the store has none of the batch.
      const grnNumber = `WR-${run}`;
      await h.rawQuery(
        `INSERT INTO grn_entries (grn_entry_id, transaction_number, grn_number, flag, hospital_id,
         store_id, item_id, hospital_code, store_code, item_code, batch_number, expiry_date,
         sent_qty, accepted_qty, rejected_qty, transaction_date, status, updated_at)
       SELECT gen_random_uuid(), gen_random_uuid()::text, $1, 1, $2::uuid, $3::uuid, $4::uuid,
              h.hospital_code, s.store_code, i.item_code, $5, $6::date, 3, 0, 0, now(), 'PENDING'::"GrnEntryStatus", now()
         FROM hospitals h, stores s, items i
        WHERE h.id = $2::uuid AND s.id = $3::uuid AND i.id = $4::uuid`,
        grnNumber,
        fx.hospitalId,
        fx.storeId,
        fx.itemId,
        batch.batchNumber,
        batch.expiryDate,
      );

      // The restaurant sends 2 back; once counted in, the reverse takes them at once.
      const sent = await h.ok(
        'PATCH',
        `/transfers/${idOf((await transfer(restaurant(), store(), batch, 2)).data)}/dispatch`,
      );
      await acknowledge(sent, 2, 0);
      expect(await qtyAt(fx.storeId, batch.batchNumber)).toBe(0);
      const [reverse] = await h.rawQuery<{ accepted: string; status: string }>(
        `SELECT accepted_qty::text AS accepted, status::text FROM grn_entries WHERE grn_number = $1`,
        grnNumber,
      );
      expect([Number(reverse!.accepted), reverse!.status]).toEqual([2, 'PENDING']);

      // A later ERP delivery of the batch counts too: the last 1 finishes it.
      await receiveStock(h, {
        ...batch,
        grnNumber: `WR-IN-${run}`,
        itemId: fx.itemId,
        qty: 1,
        storeId: fx.storeId,
      });
      const [finished] = await h.rawQuery<{ accepted: string; status: string }>(
        `SELECT accepted_qty::text AS accepted, status::text FROM grn_entries WHERE grn_number = $1`,
        grnNumber,
      );
      expect([Number(finished!.accepted), finished!.status]).toEqual([3, 'VERIFIED']);
      expect(await qtyAt(fx.storeId, batch.batchNumber)).toBe(0);
    });
  },
);
