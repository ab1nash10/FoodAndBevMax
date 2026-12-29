// What is already billed or sent stays as it was made; a later change to a price, a name, GST or
// the restaurant's own details shows only on what is made after it (the user, 2026-12-29).
//
// Runs only with DATABASE_URL_TEST. Every record is this run's own, its location included.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  day,
  firstOf,
  run,
  startHarness,
  stockCounter,
  type Body,
  type Harness,
} from '../testing/int-harness.js';
import { PosService } from './pos.service.js';

const items = (data: Body) => data.items as Body[];
const idOf = (data: Body) => data.id as string;
const RUN = run.toUpperCase();

describe.skipIf(!databaseUrl)(
  'past records stay as made (integration)',
  { timeout: 60_000 },
  () => {
    let h: Harness;
    const fx = { counterId: '', entityId: '', hospitalId: '', itemId: '', restaurantId: '' };
    let categoryId = '';
    let menuId = '';
    let storeId = '';
    let chai: Awaited<ReturnType<typeof stockCounter>>;
    const from = new Date(Date.now() - 60_000).toISOString();
    let changedAt = '';

    const bill = (name: string, extra: Body = {}) =>
      h.api('POST', '/pos/orders', {
        channel: 'COUNTER',
        clientOrderId: `past-${name}-${run}`,
        counterId: fx.counterId,
        lines: [{ ...chai, menuId, quantity: 2 }],
        paymentMode: 'CASH',
        ...extra,
      });
    /** Everything a record of the first bill shows: reprint, order list, reports. */
    const seen = async (id: string, to: string) => {
      const range = `hospitalId=${fx.hospitalId}&from=${from}&to=${to}`;
      const report = async (code: string) => (await h.ok('GET', `/reports/${code}?${range}`)).rows;
      const [invoice, orders, sales, category, tax, unpaid] = await Promise.all([
        h.ok('GET', `/pos/orders/${id}`),
        h.ok('GET', `/order-reports?hospitalId=${fx.hospitalId}`),
        report('sales-admin'),
        report('item-sales'),
        report('tax'),
        report('unpaid'),
      ]);
      return {
        category,
        invoice,
        order: items(orders).find((order) => order.id === id),
        sales,
        tax,
        unpaid,
      };
    };
    const transfer = async (id: string) =>
      (firstOf((await h.ok('GET', `/transfers/${id}`)).lines as Body[]).item as Body).itemName;

    beforeAll(async () => {
      h = await startHarness();
      fx.entityId = idOf(
        await h.ok('POST', '/legal-entities', {
          entityAddress: `Old Road ${run}`,
          entityName: `Old Entity ${run}`,
          gstNumber: '07AADCM0815B1ZQ',
          locationName: `Past ${run}`,
        }),
      );
      fx.hospitalId = idOf(
        await h.ok('POST', '/hospitals', {
          city: 'New Delhi',
          invoicePrefix: `P${RUN}`,
          legalEntityId: fx.entityId,
          locationCode: `P${RUN}`,
          state: 'Delhi',
          title: `Old Location ${run}`,
        }),
      );
      storeId = idOf(
        firstOf(items(await h.ok('GET', `/stores?hospitalId=${fx.hospitalId}&isActive=true`))),
      );
      fx.restaurantId = idOf(
        await h.ok('POST', '/restaurants', {
          hospitalId: fx.hospitalId,
          legalEntityId: fx.entityId,
          restaurantName: `Old Cafe ${run}`,
          storeId,
        }),
      );
      categoryId = idOf(
        await h.ok('POST', '/item-categories', { categoryName: `Old Category ${run}` }),
      );
      fx.itemId = idOf(await h.ok('POST', '/items', { itemName: `Old Chai ${RUN}`, type: 'VEG' }));
      await h.ok('POST', '/store-items', { categoryId, itemId: fx.itemId, storeId });
      menuId = idOf(
        await h.ok('POST', '/restaurant-menus', {
          categoryId,
          gstPercent: 5,
          isDiscountable: true,
          isGstInclusive: true,
          itemId: fx.itemId,
          price: 20,
          restaurantId: fx.restaurantId,
          serveAt: 'COUNTER',
          storeId,
        }),
      );
      const device = await h.ok('POST', '/pos-devices', {
        code: `PR${run}`,
        hospitalId: fx.hospitalId,
        hostName: `INT-PR-${run}`,
        name: `Int Past ${run}`,
        restaurantIds: [fx.restaurantId],
      });
      fx.counterId = idOf(firstOf(device.counters as Body[]));
      h.tillKey = (
        (await h.ok('POST', '/pos/till', { computerName: `INT-PR-${run}` })) as { tillKey: string }
      ).tillKey;
      chai = await stockCounter(h, fx.counterId, fx.itemId, `PAST-${run}`, 50);
      await h.ok('POST', '/pos/shifts', { counterId: fx.counterId, openingCash: 0 });
    }, 120_000);

    afterAll(() => h?.app.close());

    it('changes nothing already made, and applies to what is made next', async () => {
      const first = await bill('first');
      expect(first.status).toBe(201);
      const id = idOf(first.data);
      const sent = idOf(
        await h.ok('POST', '/transfers', {
          businessDate: day(0),
          destinationId: storeId,
          destinationType: 'STORE',
          hospitalId: fx.hospitalId,
          items: [{ ...chai, itemId: fx.itemId, sentQty: 1 }],
          sourceId: fx.counterId,
          sourceType: 'COUNTER',
          transferDate: new Date().toISOString(),
        }),
      );
      // A guest is paying ₹40 while the price changes.
      const pos = h.app.get(PosService);
      const quote = await pos.quoteBill(await pos.findCounter(fx.counterId), {
        channel: 'COUNTER',
        lines: [{ ...chai, menuId, quantity: 2 }],
      });
      expect(quote.totals.grandTotal).toBe(40);
      const paymentId = randomUUID();
      await h.rawQuery(
        `INSERT INTO online_payments (id, hospital_id, counter_id, provider, status, amount,
         provider_ref, payment_url, paid_reference, paid_at, quoted_prices, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'RAZORPAY', 'PAID', 40, $4, '', $4, now(), $5::jsonb, now())`,
        paymentId,
        fx.hospitalId,
        fx.counterId,
        `past_${run}`,
        JSON.stringify(quote.prices),
      );
      changedAt = new Date().toISOString();
      const before = await seen(id, changedAt);
      expect(before.sales).toHaveLength(1);
      expect(before.category).toHaveLength(1);

      for (const [sql, key] of [
        [
          `UPDATE restaurant_menus SET price = 30, gst_percent = 18, is_discountable = false`,
          menuId,
        ],
        [`UPDATE items SET item_name = 'New Chai ${RUN}', hsn_code = '2202'`, fx.itemId],
        [`UPDATE item_categories SET category_name = 'New Category ${run}'`, categoryId],
        [
          `UPDATE legal_entities SET entity_name = 'New Entity ${run}', entity_address = 'New Road ${run}', gst_number = '27AADCM0815B1ZQ'`,
          fx.entityId,
        ],
        [
          `UPDATE restaurants SET restaurant_name = 'New Cafe ${run}', fssai_number = '99999999999999'`,
          fx.restaurantId,
        ],
        [
          `UPDATE hospitals SET hospital_name = 'New Location ${run}', city = 'Mumbai', bill_prefix = 'N${RUN}'`,
          fx.hospitalId,
        ],
        [`UPDATE users SET name = 'New Name ${run}'`, h.superAdmin.id],
      ] as const) {
        await h.rawQuery(`${sql} WHERE id = $1::uuid`, key);
      }

      expect(await seen(id, changedAt)).toEqual(before);
      expect(await transfer(sent)).toBe(`Old Chai ${RUN}`);

      // The guest who paid ₹40 gets the order at ₹40.
      const paid = await bill('paid', { onlinePaymentId: paymentId, paymentMode: 'UPI' });
      expect(paid.body).toMatchObject({ data: { grandTotal: 40 } });
      // But that price is only that payment's: the next bill is at the new one.
      const next = await bill('next');
      expect(next.data).toMatchObject({
        cashierName: `New Name ${run}`,
        grandTotal: 60,
        hospital: { city: 'Mumbai' },
        lines: [
          { gstPercent: 18, hsnCode: '2202', isDiscountable: false, itemName: `New Chai ${RUN}` },
        ],
        restaurant: {
          fssaiNumber: '99999999999999',
          legalEntity: { entityName: `New Entity ${run}`, gstNumber: '27AADCM0815B1ZQ' },
          restaurantName: `New Cafe ${run}`,
        },
      });
      // The first bill still reads the same beside it.
      expect(await seen(id, changedAt)).toEqual(before);
    });
  },
);
