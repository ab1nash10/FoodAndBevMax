// Characterisation over HTTP of the guest-order paths: orders pushed with an order key, the
// kitchen screen's status lifecycle, the TV pickup board (its own secret link), the self-service
// kiosk (order at the kiosk, pay at a counter) and online UPI payments at the till.
//
// Online payments have no webhook or signed callback today: the till polls the provider
// (GET /pos/online-payments/:id). The provider's HTTP calls are answered here by a fake, so no
// real gateway is ever called: every request to a host other than the test server is answered
// by it.
//
// Runs only with DATABASE_URL_TEST. Every record is named with `run`; the board link is only
// ever read or made for this suite's own restaurant, never regenerated.
import { randomUUID } from 'node:crypto';
import { SmsService } from '@aahar/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  databaseUrl,
  day,
  firstOf,
  listOnTill,
  run,
  shape,
  startHarness,
  stockCounter,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

process.env.TZ = 'UTC';

const Run = run.charAt(0).toUpperCase() + run.slice(1); // names are stored title-cased

const RAZORPAY = 'https://api.razorpay.com/v1/payment_links';
const RAZORPAY_KEY_ID = 'rzp_test_int';
const RAZORPAY_KEY_SECRET = 'int-secret';

interface GatewayCall {
  authorization: string | null;
  body: Body | null;
  method: string;
  url: string;
}

describe.skipIf(!databaseUrl)(
  'restaurant orders, board, kiosk and online payments (integration)',
  { timeout: 30_000 },
  () => {
    let h: Harness;
    const fx = {
      boardToken: '',
      categoryId: '',
      counterCode: '',
      counterId: '',
      elsewhereId: '',
      hospitalId: '',
      inclusiveMenuId: '',
      menuId: '',
      orderKey: '',
      restaurantCode: '',
      restaurantId: '',
      storeId: '',
    };
    const as = { cashier: '', elsewhere: '', stock: '' };
    // Dosa and tea are MRP: the pickup counter holds one batch of each, which tills sell by.
    const itemIds: string[] = [];
    const shelf = { batchNumber: `RO-${run}`, expiryDate: day(60) };

    // The fake gateway: every call off the test server lands here and is answered with `gatewayReply`.
    const gatewayCalls: GatewayCall[] = [];
    let gatewayReply: (call: GatewayCall) => { body: unknown; status: number } = () => ({
      body: {},
      status: 500,
    });

    const idOf = (data: Body) => data.id as string;
    const listOrders = async (restaurantId = fx.restaurantId, token?: string) =>
      (await h.ok(
        'GET',
        `/restaurant-orders?restaurantId=${restaurantId}`,
        undefined,
        token,
      )) as unknown as Body[];

    /** POST /orders with an order key in x-order-key (none when key is ''). */
    async function push(body: Body, key = fx.orderKey) {
      const response = await fetch(`${h.baseUrl}/orders`, {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', ...(key ? { 'x-order-key': key } : {}) },
        method: 'POST',
      });
      const json = (await response.json()) as Body;
      return { body: json, data: (json.data ?? {}) as Body, status: response.status };
    }

    const board = (query = `?token=${fx.boardToken}`, restaurantId = fx.restaurantId) =>
      h.api('GET', `/order-board/${restaurantId}${query}`, undefined, '');

    /** A user holding one seeded role at one location, and their token. */
    async function userWith(role: string, hospitalId: string, tag: string) {
      const [user] = await h.rawQuery<{ id: string; sessionVersion: number }>(
        `INSERT INTO users (id, employee_code, name, mobile, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::uuid, now())
       RETURNING id, session_version AS "sessionVersion"`,
        `RO${tag}${run}`.toUpperCase(),
        `Orders ${tag} ${run}`,
        `6${String(Date.now()).slice(-7)}${tag.length}${Math.floor(Math.random() * 10)}`,
        hospitalId,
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
        hospitalId,
      );
      return h.signFor(user!);
    }

    beforeAll(async () => {
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
        const headers = new Headers(init?.headers);
        const call: GatewayCall = {
          authorization: headers.get('authorization'),
          body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Body) : null,
          method: init?.method ?? 'GET',
          url,
        };
        gatewayCalls.push(call);
        const reply = gatewayReply(call);
        return new Response(JSON.stringify(reply.body), {
          headers: { 'content-type': 'application/json' },
          status: reply.status,
        });
      });

      h = await startHarness();

      // Its own location (with its Main Store and Main Kitchen): the gateway tests save Razorpay
      // keys on it, which suites running beside this one on the same database must not see.
      fx.hospitalId = idOf(
        await h.ok('POST', '/hospitals', {
          city: 'Gurugram',
          locationCode: `RO${run}`,
          state: 'Haryana',
          title: `Int Orders ${Run}`,
        }),
      );
      const storeId = idOf(
        firstOf(
          (await h.ok('GET', `/stores?limit=1&isActive=true&hospitalId=${fx.hospitalId}`))
            .items as Body[],
        ),
      );
      const restaurant = await h.ok('POST', '/restaurants', {
        hospitalId: fx.hospitalId,
        open24x7: true,
        restaurantName: `Int Orders ${run}`,
      });
      fx.restaurantId = idOf(restaurant);
      fx.restaurantCode = restaurant.restaurantCode as string;
      // This run's browser is the till of a POS device for its restaurant, set up by name. Its
      // counter, made with it, is the restaurant's only one: where pushed, kiosk and QR orders go.
      const device = await h.ok('POST', '/pos-devices', {
        code: `OT${run}`,
        hospitalId: fx.hospitalId,
        hostName: `ORD-TILL-${run}`,
        name: `Orders Till ${run}`,
        restaurantIds: [fx.restaurantId],
        users: [{ hostName: `ORD-TILL-${run}`, userId: h.superAdmin.id }],
      });
      fx.counterId = idOf((device.counters as Body[])[0]!);
      h.tillKey = (
        (await h.ok('POST', '/pos/till', {
          computerName: `ORD-TILL-${run}`,
        })) as { tillKey: string }
      ).tillKey;
      const categoryId = idOf(
        await h.ok('POST', '/item-categories', { categoryName: `Int Orders ${run}` }),
      );
      Object.assign(fx, { categoryId, storeId });
      const menuItem = async (name: string, menu: Body) => {
        const itemId = idOf(
          await h.ok('POST', '/items', { itemName: `${name} ${run}`, type: 'VEG' }),
        );
        await h.ok('POST', '/store-items', { categoryId, itemId, storeId });
        itemIds.push(itemId);
        return idOf(
          await h.ok('POST', '/restaurant-menus', {
            categoryId,
            itemId,
            restaurantId: fx.restaurantId,
            serveAt: 'COUNTER',
            storeId,
            ...menu,
          }),
        );
      };
      fx.menuId = await menuItem('Int Dosa', {
        gstPercent: 18,
        isGstInclusive: false,
        price: 49.5,
      });
      fx.inclusiveMenuId = await menuItem('Int Tea', {
        gstPercent: 5,
        isGstInclusive: true,
        price: 30,
      });

      const [elsewhere] = await h.rawQuery<{ id: string }>(
        `INSERT INTO hospitals (id, hospital_code, hospital_name, updated_at)
       VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
        `RE${run}`.toUpperCase(),
        `Int Orders Elsewhere ${run}`,
      );
      fx.elsewhereId = elsewhere!.id;
      as.cashier = await userWith('POS Operator', fx.hospitalId, 'C');
      // The cashier works this run's till: listed on it, they typed its computer's name there.
      const [cashier] = await h.rawQuery<{ id: string }>(
        'SELECT id FROM users WHERE employee_code = $1',
        `ROC${run}`.toUpperCase(),
      );
      await listOnTill(h, h.tillKey, cashier!.id);
      await h.ok('POST', '/pos/till', { computerName: `ORD-TILL-${run}` }, as.cashier);
      as.elsewhere = await userWith('POS Operator', fx.elsewhereId, 'E');
      as.stock = await userWith('Store Supervisor', fx.hospitalId, 'S');

      fx.orderKey = (await h.ok('POST', `/restaurants/${fx.restaurantId}/order-key`))
        .apiKey as string;
    }, 60_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      await h?.app.close();
    });

    it('order key and board link: issued to restaurant managers only, board link stays put', async () => {
      expect(fx.orderKey).toMatch(/^rsk_/);
      const created = await h.api('POST', `/restaurants/${fx.restaurantId}/board-link`, {
        regenerate: false,
      });
      expect(created.status).toBe(201);
      expect(shape(created.body)).toEqual({
        data: { boardToken: 'string' },
        message: 'string',
        success: 'boolean',
      });
      fx.boardToken = created.data.boardToken as string;
      // Asked again (regenerate false, or left out), it is the same link.
      expect(
        (await h.ok('POST', `/restaurants/${fx.restaurantId}/board-link`, { regenerate: false }))
          .boardToken,
      ).toBe(fx.boardToken);
      expect(
        (await h.ok('POST', `/restaurants/${fx.restaurantId}/board-link`, {})).boardToken,
      ).toBe(fx.boardToken);
      const [audit] = await h.rawQuery<{ count: number }>(
        `SELECT count(*)::int AS count FROM audit_logs WHERE entity_id = $1::uuid AND action = 'RESTAURANT_BOARD_LINK_CREATE'`,
        fx.restaurantId,
      );
      expect(audit?.count).toBe(1);

      const missing = await h.api('POST', `/restaurants/${randomUUID()}/board-link`, {
        regenerate: false,
      });
      expect([missing.status, missing.body.message]).toEqual([404, 'Restaurant not found']);
      expect((await h.api('POST', '/restaurants/not-a-uuid/board-link', {})).status).toBe(400);
      expect(
        (await h.api('POST', `/restaurants/${fx.restaurantId}/board-link`, {}, '')).status,
      ).toBe(401);
      // A cashier has no RESTAURANT_UPDATE.
      expect(
        (await h.api('POST', `/restaurants/${fx.restaurantId}/board-link`, {}, as.cashier)).status,
      ).toBe(403);
      expect(
        (await h.api('POST', `/restaurants/${fx.restaurantId}/order-key`, undefined, as.cashier))
          .status,
      ).toBe(403);
      const noRestaurant = await h.api('POST', `/restaurants/${randomUUID()}/order-key`);
      expect([noRestaurant.status, noRestaurant.body.message]).toEqual([
        404,
        'Restaurant not found',
      ]);
      const noDevice = await h.api('POST', `/pos-devices/${randomUUID()}/api-key`);
      expect([noDevice.status, noDevice.body.message]).toEqual([404, 'POS device not found']);
    });

    it('push: the order key decides the restaurant; refusals for bad keys and bodies', async () => {
      fx.counterCode = `RC${run}`.toUpperCase();
      // The till's counter, renamed for the pickup point.
      await h.ok('PUT', `/counters/${fx.counterId}`, {
        counterCode: fx.counterCode,
        counterName: `Int Pickup ${run}`,
      });
      for (const itemId of itemIds) {
        await stockCounter(h, fx.counterId, itemId, shelf.batchNumber, 1000, shelf.expiryDate);
      }
      const order = {
        counterCode: fx.counterCode.toLowerCase(),
        items: [
          { name: ' Masala Dosa ', quantity: 2 },
          { name: 'Tea', note: ' less sugar ', quantity: 1 },
        ],
        orderId: `INT-${run}-1`,
        orderNumber: ' K-1 ',
        prepMinutes: 15,
        serviceType: 'TAKE_AWAY',
        source: 'KIOSK',
      };
      const placed = await push(order);
      expect(placed.status).toBe(201);
      expect(placed.data).toMatchObject({
        items: [
          { name: 'Masala Dosa', quantity: 2 },
          { name: 'Tea', note: 'less sugar', quantity: 1 },
        ],
        orderNumber: 'K-1',
        readyAt: null,
        source: 'KIOSK',
        status: 'PLACED',
      });
      expect(shape(placed.body)).toMatchInlineSnapshot(`
        {
          "data": {
            "bedNumber": null,
            "billNumber": null,
            "channel": null,
            "id": "string",
            "instructions": null,
            "items": [
              {
                "name": "string",
                "quantity": "number",
              },
            ],
            "orderNumber": "string",
            "placedAt": "string",
            "readyAt": null,
            "roomNumber": null,
            "source": "string",
            "status": "string",
            "tableName": null,
          },
          "message": "string",
          "success": "boolean",
        }
      `);

      // A resend updates the same order, it never makes a second one.
      const again = await push({ ...order, orderNumber: 'K-1b' });
      expect(idOf(again.data)).toBe(idOf(placed.data));
      expect(again.data.orderNumber).toBe('K-1b');

      // Left out, the source is OTHER.
      expect((await push({ orderId: `INT-${run}-other`, orderNumber: 'K-2' })).data.source).toBe(
        'OTHER',
      );

      const noKey = await push(order, '');
      expect([noKey.status, noKey.body.message]).toEqual([
        401,
        'Send the order key in the x-order-key header.',
      ]);
      const badKey = await push(order, 'rsk_not-a-key');
      expect([badKey.status, badKey.body.message]).toEqual([
        401,
        'This order key is not valid, or its POS is disabled.',
      ]);
      const otherRestaurant = await push({ ...order, restaurantCode: 'NOPE1' });
      expect([otherRestaurant.status, otherRestaurant.body.message]).toEqual([
        403,
        `This key is for restaurant ${fx.restaurantCode} only.`,
      ]);
      const noCounter = await push({ ...order, counterCode: 'ZZ9' });
      expect([noCounter.status, noCounter.body.message]).toEqual([
        400,
        'This restaurant has no counter ZZ9.',
      ]);

      const invalid = await push({
        items: [{ name: '', quantity: 0 }],
        orderId: `INT-${run}-bad`,
        prepMinutes: 241,
        source: 'FAX',
        status: 'READY',
      });
      expect(invalid.status).toBe(400);
      expect(invalid.body.message).toMatchInlineSnapshot(
        `"source must be one of the following values: POS, KIOSK, QR, OTHER, orderNumber must be shorter than or equal to 20 characters, orderNumber should not be empty, orderNumber must be a string, items.0.name should not be empty, items.0.quantity must not be less than 1, prepMinutes must not be greater than 240, status must be one of the following values: CANCELLED"`,
      );
      expect((await push({ ...order, extra: 1 })).status).toBe(400);
    });

    it('kitchen screen: open orders oldest first, status steps, illegal moves refused', async () => {
      const placed = await push({ orderId: `INT-${run}-life`, orderNumber: 'L-1', source: 'QR' });
      const id = idOf(placed.data);
      const setStatus = (status: unknown, token?: string, orderId = id) =>
        h.api('PATCH', `/restaurant-orders/${orderId}/status`, { status }, token);

      const listed = await listOrders();
      expect(listed.map((o) => o.orderNumber)).toEqual(
        expect.arrayContaining(['K-1b', 'K-2', 'L-1']),
      );
      expect(shape(listed.find((o) => o.id === id))).toMatchInlineSnapshot(`
        {
          "bedNumber": null,
          "billNumber": null,
          "channel": null,
          "collectedAt": null,
          "grandTotal": null,
          "hasPacks": "boolean",
          "id": "string",
          "instructions": null,
          "items": [],
          "orderNumber": "string",
          "paymentMode": null,
          "pickedUpAt": null,
          "placedAt": "string",
          "readyAt": null,
          "readyBy": null,
          "roomNumber": null,
          "source": "string",
          "status": "string",
          "stewardId": null,
          "stewardMachineId": null,
          "stewardName": null,
          "tableName": null,
          "undeliveredReason": null,
        }
      `);
      const placedAts = listed.map((o) => Date.parse(String(o.placedAt)));
      expect(placedAts).toEqual([...placedAts].sort((a, b) => a - b));

      // PLACED cannot skip to READY or COLLECTED.
      const skip = await setStatus('READY');
      expect([skip.status, skip.body.message]).toEqual([
        409,
        'An order that is PLACED cannot be marked READY.',
      ]);
      expect((await setStatus('COLLECTED')).status).toBe(409);

      const preparing = await setStatus('PREPARING');
      expect(preparing.status).toBe(200);
      expect(preparing.data).toMatchObject({ readyAt: null, status: 'PREPARING' });
      expect(shape(preparing.body)).toMatchInlineSnapshot(`
        {
          "data": {
            "bedNumber": null,
            "billNumber": null,
            "channel": null,
            "id": "string",
            "instructions": null,
            "items": [],
            "orderNumber": "string",
            "placedAt": "string",
            "readyAt": null,
            "roomNumber": null,
            "source": "string",
            "status": "string",
            "tableName": null,
          },
          "message": "string",
          "success": "boolean",
        }
      `);

      // A resend never moves the kitchen's progress back.
      expect(
        (await push({ orderId: `INT-${run}-life`, orderNumber: 'L-1', source: 'QR' })).data.status,
      ).toBe('PREPARING');

      const ready = await setStatus('READY');
      expect(ready.data.status).toBe('READY');
      expect(ready.data.readyAt).not.toBeNull();
      // READY -> PREPARING undoes a mistaken tap.
      expect((await setStatus('PREPARING')).data.status).toBe('PREPARING');
      expect((await setStatus('READY')).data.status).toBe('READY');
      // The kitchen may cancel a ready order too (the user, 2026-12-21: the unit spec covers it);
      // handed over, it is final.
      expect((await setStatus('COLLECTED')).data.status).toBe('COLLECTED');
      const after = await setStatus('CANCELLED');
      expect([after.status, after.body.message]).toEqual([
        409,
        'An order that is COLLECTED cannot be marked CANCELLED.',
      ]);
      expect((await setStatus('PLACED')).status).toBe(409);
      // Collected orders leave the kitchen screen.
      expect((await listOrders()).map((o) => o.id)).not.toContain(id);

      // A channel's cancel follows the kitchen screen's rules: a collected order stays collected.
      const late = await push({
        orderId: `INT-${run}-life`,
        orderNumber: 'L-1',
        status: 'CANCELLED',
      });
      expect([late.status, late.body.message]).toEqual([
        409,
        'An order that is COLLECTED cannot be marked CANCELLED.',
      ]);
      // A channel's order is never a counter bill: those are made in AAHAR's own till.
      const counter = await push({
        orderId: `INT-${run}-counter`,
        orderNumber: 'C-1',
        source: 'COUNTER',
      });
      expect(counter.status).toBe(400);

      // A channel cancels its own open order; it leaves the screen.
      const dropped = await push({
        orderId: `INT-${run}-other`,
        orderNumber: 'K-2',
        status: 'CANCELLED',
      });
      expect(dropped.data.status).toBe('CANCELLED');
      expect((await listOrders()).map((o) => o.orderNumber)).not.toContain('K-2');

      expect((await setStatus('DONE')).status).toBe(400);
      expect((await setStatus(undefined)).status).toBe(400);
      expect(
        (await h.api('PATCH', '/restaurant-orders/nope/status', { status: 'READY' })).status,
      ).toBe(400);
      const missing = await setStatus('PREPARING', undefined, randomUUID());
      expect([missing.status, missing.body.message]).toEqual([404, 'Order not found']);
    });

    it('kitchen screen: needs restaurantId, ORDER_VIEW / ORDER_UPDATE, and stays in the location', async () => {
      const list = await h.api('GET', '/restaurant-orders');
      expect(list.status).toBe(400);
      expect(list.body.message).toMatchInlineSnapshot(`"restaurantId must be a UUID"`);
      expect((await h.api('GET', '/restaurant-orders?restaurantId=x')).status).toBe(400);
      expect(await listOrders(randomUUID())).toEqual([]);

      const open = await push({ orderId: `INT-${run}-scope`, orderNumber: 'S-1' });
      const id = idOf(open.data);
      expect(
        (await h.api('GET', `/restaurant-orders?restaurantId=${fx.restaurantId}`, undefined, ''))
          .status,
      ).toBe(401);
      expect(
        (
          await h.api(
            'GET',
            `/restaurant-orders?restaurantId=${fx.restaurantId}`,
            undefined,
            as.stock,
          )
        ).status,
      ).toBe(403);
      expect(
        (await h.api('PATCH', `/restaurant-orders/${id}/status`, { status: 'PREPARING' }, as.stock))
          .status,
      ).toBe(403);

      // A cashier at this location sees and moves it.
      expect((await listOrders(fx.restaurantId, as.cashier)).map((o) => o.id)).toContain(id);
      // One at another location sees nothing and cannot touch it.
      expect(await listOrders(fx.restaurantId, as.elsewhere)).toEqual([]);
      const foreign = await h.api(
        'PATCH',
        `/restaurant-orders/${id}/status`,
        { status: 'PREPARING' },
        as.elsewhere,
      );
      expect([foreign.status, foreign.body.message]).toEqual([404, 'Order not found']);
      expect(
        (
          await h.api(
            'PATCH',
            `/restaurant-orders/${id}/status`,
            { status: 'PREPARING' },
            as.cashier,
          )
        ).data.status,
      ).toBe('PREPARING');
    });

    it('board: open orders by number only, through the board secret', async () => {
      const ready = await push({
        counterCode: fx.counterCode,
        items: [{ name: 'Idli', quantity: 3 }],
        orderId: `INT-${run}-board`,
        orderNumber: 'B-1',
        serviceType: 'DINE_IN',
      });
      await h.ok('PATCH', `/restaurant-orders/${idOf(ready.data)}/status`, { status: 'PREPARING' });
      await h.ok('PATCH', `/restaurant-orders/${idOf(ready.data)}/status`, { status: 'READY' });

      const shown = await board();
      expect(shown.status).toBe(200);
      expect(shown.data).toMatchObject({
        helpCounterName: `Int Pickup ${Run}`,
        isOpen: true,
        restaurantName: `Int Orders ${Run}`,
      });
      expect(typeof shown.data.locationName).toBe('string');
      expect(typeof shown.data.serverTime).toBe('string');
      const orders = shown.data.orders as Body[];
      // No guest details, ids or items: number, counter, count and timing.
      expect(orders.find((o) => o.orderNumber === 'B-1')).toEqual({
        counterName: `Int Pickup ${Run}`,
        itemCount: 3,
        orderNumber: 'B-1',
        readyAt: expect.any(String) as string,
        serviceType: 'DINE_IN',
        status: 'READY',
      });
      const preparing = orders.find((o) => o.orderNumber === 'K-1b');
      expect(preparing).toEqual({
        counterName: `Int Pickup ${Run}`,
        estimatedReadyAt: expect.any(String) as string,
        itemCount: 3,
        orderNumber: 'K-1b',
        serviceType: 'TAKE_AWAY',
        status: 'PREPARING',
      });
      // Collected and cancelled orders are off the board.
      expect(orders.map((o) => o.orderNumber)).not.toContain('L-1');
      expect(orders.map((o) => o.orderNumber)).not.toContain('K-2');

      // The secret also works as a header.
      const viaHeader = await fetch(`${h.baseUrl}/order-board/${fx.restaurantId}`, {
        headers: { 'x-board-token': fx.boardToken },
      });
      expect(viaHeader.status).toBe(200);

      for (const refused of [
        await board(''),
        await board('?token=wrong'),
        // The right secret for a different restaurant id.
        await board(`?token=${fx.boardToken}`, randomUUID()),
      ]) {
        expect([refused.status, refused.body.message]).toEqual([
          404,
          'This board link is no longer valid.',
        ]);
      }
      expect((await board(`?token=${fx.boardToken}`, 'nope')).status).toBe(400);
    });

    it('kiosk: the menu on the board secret, priced by the server', async () => {
      const kiosk = (path: string, token = fx.boardToken) =>
        `/kiosk/${fx.restaurantId}/${path}?token=${token}`;
      const menu = await h.api('GET', kiosk('menu'), undefined, '');
      expect(menu.status).toBe(200);
      expect(menu.data).toMatchObject({
        restaurantName: `Int Orders ${Run}`,
      });
      const items = menu.data.items as Body[];
      expect(items.map((i) => i.itemName)).toEqual([`Int Dosa ${Run}`, `Int Tea ${Run}`]);
      expect(firstOf(items)).toMatchObject({ gstPercent: 18, isGstInclusive: false, price: 49.5 });
      expect(shape(menu.body)).toMatchInlineSnapshot(`
        {
          "data": {
            "items": [
              {
                "category": {
                  "categoryName": "string",
                  "id": "string",
                  "sortOrder": "number",
                },
                "foodType": "string",
                "gstPercent": "number",
                "id": "string",
                "isDiscountable": "boolean",
                "isFeatured": "boolean",
                "isGstInclusive": "boolean",
                "itemName": "string",
                "preparationTimeMinutes": null,
                "price": "number",
                "stock": null,
              },
            ],
            "locationName": "string",
            "open": "boolean",
            "payWith": [],
            "restaurantName": "string",
          },
          "message": "string",
          "success": "boolean",
        }
      `);

      const wrongLink = await h.api('GET', kiosk('menu', 'wrong'), undefined, '');
      expect([wrongLink.status, wrongLink.body.message]).toEqual([
        404,
        'This kiosk link is no longer valid.',
      ]);
    });

    it('kiosk: a restaurant with no kiosk counter shows the menu but takes no orders', async () => {
      const quiet = await h.ok('POST', '/restaurants', {
        hospitalId: fx.hospitalId,
        restaurantName: `Int Orders Quiet ${run}`,
      });
      const token = (
        await h.ok('POST', `/restaurants/${idOf(quiet)}/board-link`, { regenerate: false })
      ).boardToken as string;
      const menu = await h.ok('GET', `/kiosk/${idOf(quiet)}/menu?token=${token}`, undefined, '');
      expect(menu).toMatchObject({ items: [], open: false, payWith: [] });
      // Its board opens on its own secret, and this restaurant's secret does not open it.
      expect((await board(`?token=${token}`, idOf(quiet))).status).toBe(200);
      expect((await board(`?token=${fx.boardToken}`, idOf(quiet))).status).toBe(404);
    });

    describe('online UPI payments (Razorpay answered by a fake gateway)', () => {
      const draft = () => ({
        channel: 'COUNTER',
        counterId: fx.counterId,
        lines: [{ ...shelf, menuId: fx.menuId, quantity: 1 }],
        provider: 'RAZORPAY',
      });
      const created = (id: string) => ({
        body: { id, short_url: `https://rzp.io/i/${id}`, status: 'created' },
        status: 200,
      });

      const setOption = (option: string) =>
        h.rawQuery(
          `UPDATE hospitals SET online_payment_option = $1::"OnlinePaymentOption",
             razorpay_key_id = $3, razorpay_key_secret = $4 WHERE id = $2::uuid`,
          option,
          fx.hospitalId,
          RAZORPAY_KEY_ID,
          RAZORPAY_KEY_SECRET,
        );
      // The counter’s location picks Razorpay, with its own (fake) keys; the fake gateway answers.
      beforeAll(() => setOption('RAZORPAY'));

      it('lists the gateway the counter’s location picked, if set up', async () => {
        const providers = `/pos/online-payments/providers/${fx.counterId}`;
        expect(await h.ok('GET', providers)).toEqual(['RAZORPAY']);
        expect((await h.api('GET', providers, undefined, '')).status).toBe(401);
        expect((await h.api('GET', providers, undefined, as.stock)).status).toBe(403);

        await setOption('NONE');
        expect(await h.ok('GET', providers)).toEqual([]);
        await setOption('RAZORPAY');
      });

      it('start: the server prices the bill, asks the gateway for a link, and keeps it PENDING', async () => {
        gatewayCalls.length = 0;
        gatewayReply = () => created(`plink_${run}_a`);
        const started = await h.api('POST', '/pos/online-payments', draft(), as.cashier);
        expect(started.status).toBe(201);
        expect(started.data).toMatchObject({
          amount: 59,
          paidReference: null,
          paymentUrl: `https://rzp.io/i/plink_${run}_a`,
          provider: 'RAZORPAY',
          status: 'PENDING',
        });
        expect(shape(started.body)).toMatchInlineSnapshot(`
        {
          "data": {
            "amount": "number",
            "id": "string",
            "machineReference": null,
            "paidReference": null,
            "paymentMode": "string",
            "paymentUrl": "string",
            "provider": "string",
            "status": "string",
          },
          "message": "string",
          "success": "boolean",
        }
      `);
        // One call: amount in paise, our payment id as the reference, Basic auth with the keys.
        expect(gatewayCalls).toEqual([
          {
            authorization: `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`,
            body: {
              amount: 5900,
              currency: 'INR',
              description: `Int Orders ${Run}`,
              reference_id: started.data.id,
            },
            method: 'POST',
            url: RAZORPAY,
          },
        ]);
        const [row] = await h.rawQuery<Body>(
          `SELECT provider_ref AS "providerRef", amount::float AS amount, hospital_id::text AS "hospitalId"
         FROM online_payments WHERE id = $1::uuid`,
          started.data.id,
        );
        expect(row).toEqual({
          amount: 59,
          hospitalId: fx.hospitalId,
          providerRef: `plink_${run}_a`,
        });

        // While the gateway says unpaid, it stays PENDING.
        gatewayCalls.length = 0;
        gatewayReply = () => ({ body: { status: 'created' }, status: 200 });
        const id = idOf(started.data);
        expect((await h.ok('GET', `/pos/online-payments/${id}`)).status).toBe('PENDING');
        expect(gatewayCalls.map((c) => [c.method, c.url])).toEqual([
          ['GET', `${RAZORPAY}/plink_${run}_a`],
        ]);

        // Paid: settled with the gateway's payment id, and never asked again.
        gatewayReply = () => ({
          body: { payments: [{ payment_id: `pay_${run}` }], status: 'paid' },
          status: 200,
        });
        expect(await h.ok('GET', `/pos/online-payments/${id}`)).toMatchObject({
          paidReference: `pay_${run}`,
          status: 'PAID',
        });
        gatewayCalls.length = 0;
        gatewayReply = () => ({ body: { status: 'expired' }, status: 200 });
        expect((await h.ok('GET', `/pos/online-payments/${id}`)).status).toBe('PAID');
        // Cancelling a paid one hands it back PAID.
        expect((await h.ok('POST', `/pos/online-payments/${id}/cancel`)).status).toBe('PAID');
        expect(gatewayCalls).toEqual([]);
      });

      it('cancel lets an unpaid one go; a link the gateway closed is EXPIRED', async () => {
        gatewayReply = () => created(`plink_${run}_c`);
        const toCancel = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        gatewayCalls.length = 0;
        gatewayReply = (call) =>
          call.method === 'POST'
            ? { body: { status: 'cancelled' }, status: 200 }
            : { body: { status: 'created' }, status: 200 };
        expect((await h.ok('POST', `/pos/online-payments/${toCancel}/cancel`)).status).toBe(
          'CANCELLED',
        );
        expect(gatewayCalls.map((c) => [c.method, c.url])).toEqual([
          ['GET', `${RAZORPAY}/plink_${run}_c`],
          ['POST', `${RAZORPAY}/plink_${run}_c/cancel`],
        ]);

        // The gateway refuses the cancel because the guest just paid: it comes back PAID.
        gatewayReply = () => created(`plink_${run}_r`);
        const raced = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        let reads = 0;
        gatewayReply = (call) => {
          if (call.method === 'POST')
            return { body: { error: { description: 'paid' } }, status: 400 };
          reads += 1;
          return reads === 1
            ? { body: { status: 'created' }, status: 200 }
            : { body: { payments: [{ payment_id: `pay_${run}_r` }], status: 'paid' }, status: 200 };
        };
        expect(await h.ok('POST', `/pos/online-payments/${raced}/cancel`)).toMatchObject({
          paidReference: `pay_${run}_r`,
          status: 'PAID',
        });

        gatewayReply = () => created(`plink_${run}_x`);
        const expired = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        gatewayReply = () => ({ body: { status: 'expired' }, status: 200 });
        expect((await h.ok('GET', `/pos/online-payments/${expired}`)).status).toBe('EXPIRED');
      });

      it('gateway refusals and bad replies save nothing', async () => {
        const count = async () =>
          Number(
            (
              await h.rawQuery<{ n: number }>(
                'SELECT count(*)::int AS n FROM online_payments WHERE counter_id = $1::uuid',
                fx.counterId,
              )
            )[0]?.n,
          );
        const before = await count();

        gatewayReply = () => ({
          body: { error: { description: 'Authentication failed' } },
          status: 401,
        });
        const refused = await h.api('POST', '/pos/online-payments', draft());
        expect([refused.status, refused.body.message]).toEqual([
          502,
          'Razorpay refused it: Authentication failed',
        ]);

        // A reply without a link is refused rather than saved as "undefined".
        gatewayReply = () => ({ body: { id: `plink_${run}_n` }, status: 200 });
        const noLink = await h.api('POST', '/pos/online-payments', draft());
        expect([noLink.status, noLink.body.message]).toEqual([
          502,
          'Razorpay did not send a payment link. Try again, or take the payment another way.',
        ]);
        expect(await count()).toBe(before);

        // A gateway that errors on a check leaves the payment PENDING for the next check.
        gatewayReply = () => created(`plink_${run}_d`);
        const id = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        gatewayReply = () => ({ body: { error: { description: 'Server down' } }, status: 500 });
        const down = await h.api('GET', `/pos/online-payments/${id}`);
        expect([down.status, down.body.message]).toEqual([502, 'Razorpay refused it: Server down']);
        const [row] = await h.rawQuery<{ status: string }>(
          'SELECT status::text FROM online_payments WHERE id = $1::uuid',
          id,
        );
        expect(row?.status).toBe('PENDING');
      });

      it('validation, provider not set up, permissions and location', async () => {
        const payu = await h.api('POST', '/pos/online-payments', { ...draft(), provider: 'PAYU' });
        expect([payu.status, payu.body.message]).toEqual([
          400,
          "PayU is not set up for this location. Pick it as the location's Online Payment Option, with its keys.",
        ]);
        const invalid = await h.api('POST', '/pos/online-payments', {
          ...draft(),
          lines: [],
          provider: 'PAYTM',
        });
        expect(invalid.status).toBe(400);
        expect(invalid.body.message).toMatchInlineSnapshot(
          `"provider must be one of the following values: RAZORPAY, PAYU, PINELABS, lines must contain at least 1 elements"`,
        );
        // Fields a bill has but a payment does not are refused.
        expect(
          (await h.api('POST', '/pos/online-payments', { ...draft(), isComplimentary: true }))
            .status,
        ).toBe(400);
        const offMenu = await h.api('POST', '/pos/online-payments', {
          ...draft(),
          lines: [{ menuId: randomUUID(), quantity: 1 }],
        });
        expect([offMenu.status, offMenu.body.message]).toEqual([
          400,
          'An item on this bill is not on this counter’s menu.',
        ]);
        const missing = await h.api('GET', `/pos/online-payments/${randomUUID()}`);
        expect([missing.status, missing.body.message]).toEqual([404, 'Payment not found.']);
        expect((await h.api('GET', '/pos/online-payments/nope')).status).toBe(400);
        expect((await h.api('POST', '/pos/online-payments', draft(), '')).status).toBe(401);
        expect((await h.api('POST', '/pos/online-payments', draft(), as.stock)).status).toBe(403);

        // Another location's cashier can neither start one at this counter nor read one made here:
        // not listed on this till's POS device, this browser is no till for them.
        gatewayCalls.length = 0;
        const foreignStart = await h.api('POST', '/pos/online-payments', draft(), as.elsewhere);
        expect(foreignStart.status).toBe(403);
        expect(String(foreignStart.body.message)).toMatch(/not set up as a till/);
        expect(gatewayCalls).toEqual([]);
        gatewayReply = () => created(`plink_${run}_l`);
        const id = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        for (const path of [`/pos/online-payments/${id}`, `/pos/online-payments/${id}/cancel`]) {
          const foreign = await h.api(
            path.endsWith('cancel') ? 'POST' : 'GET',
            path,
            undefined,
            as.elsewhere,
          );
          expect([foreign.status, String(foreign.body.message)]).toEqual([
            403,
            expect.stringMatching(/not set up as a till/),
          ]);
        }
      });

      it('billing: UPI here comes with the paid payment, unless the restaurant has its own QR', async () => {
        const shift = await h.ok('POST', '/pos/shifts', {
          counterId: fx.counterId,
          openingCash: 0,
        });
        const billWith = (name: string, extra: Body) =>
          h.api('POST', '/pos/orders', {
            channel: 'COUNTER',
            clientOrderId: `${name}-${run}`,
            counterId: fx.counterId,
            lines: draft().lines,
            ...extra,
          });

        // UPI taken off the machine (the till's Other) is billed only with its transaction ID.
        const typed = await billWith('upi-typed', { paymentMode: 'UPI' });
        expect([typed.status, typed.body.message]).toEqual([400, 'Enter the transaction ID.']);

        // Paid through Razorpay, the bill takes the payment and its reference.
        gatewayReply = () => created(`plink_${run}_b`);
        const id = idOf(await h.ok('POST', '/pos/online-payments', draft()));
        gatewayReply = () => ({
          body: { payments: [{ payment_id: `pay_${run}_b` }], status: 'paid' },
          status: 200,
        });
        expect((await h.ok('GET', `/pos/online-payments/${id}`)).status).toBe('PAID');
        const paid = await billWith('upi-paid', { onlinePaymentId: id, paymentMode: 'UPI' });
        expect(paid.status).toBe(201);
        expect(paid.data).toMatchObject({
          grandTotal: 59,
          paymentMode: 'UPI',
          paymentReference: `pay_${run}_b`,
        });

        // The restaurant's own UPI QR pays its own account: no gateway to ask, typed in.
        await h.rawQuery(
          `UPDATE restaurants SET upi_id = 'int@upi' WHERE id = $1::uuid`,
          fx.restaurantId,
        );
        try {
          const ownQr = await billWith('upi-own', { paymentMode: 'UPI', paymentReference: 'X2' });
          expect([ownQr.status, ownQr.data.paymentReference]).toEqual([201, 'X2']);
        } finally {
          await h.rawQuery(
            'UPDATE restaurants SET upi_id = NULL WHERE id = $1::uuid',
            fx.restaurantId,
          );
        }
        // No card machine at this counter: a card is typed in, with its transaction ID.
        const card = await billWith('card-typed', { paymentMode: 'CARD', paymentReference: 'C1' });
        expect(card.status).toBe(201);
        await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
      });

      // A payment sets its stock aside while it is open (the user, 2026-12-05): no one else sells
      // what a guest is paying for, so a paid order always has its stock.
      it('an open payment holds its stock until it is billed or let go', async () => {
        const item = await h.ok('POST', '/items', { itemName: `Int Chips ${run}`, type: 'VEG' });
        const itemId = idOf(item);
        // As saved (names are recased).
        const chips = item.itemName as string;
        await h.ok('POST', '/store-items', {
          categoryId: fx.categoryId,
          itemId,
          storeId: fx.storeId,
        });
        const menuId = idOf(
          await h.ok('POST', '/restaurant-menus', {
            categoryId: fx.categoryId,
            gstPercent: 5,
            isGstInclusive: true,
            itemId,
            price: 20,
            restaurantId: fx.restaurantId,
            serveAt: 'COUNTER',
            storeId: fx.storeId,
          }),
        );
        const pack = await stockCounter(h, fx.counterId, itemId, `CH-${run}`, 2);
        const lines = (quantity: number) => [{ ...pack, menuId, quantity }];
        const shift = await h.ok('POST', '/pos/shifts', {
          counterId: fx.counterId,
          openingCash: 0,
        });
        const bill = (name: string, quantity: number, extra: Body = { paymentMode: 'CASH' }) =>
          h.api('POST', '/pos/orders', {
            channel: 'COUNTER',
            clientOrderId: `hold-${name}-${run}`,
            counterId: fx.counterId,
            lines: lines(quantity),
            ...extra,
          });
        const pay = (name: string, quantity: number) => {
          gatewayReply = () => created(`plink_${run}_hold_${name}`);
          return h.api('POST', '/pos/online-payments', { ...draft(), lines: lines(quantity) });
        };
        const onSale = async () =>
          (
            (await h.ok('GET', `/pos/menu?counterId=${fx.counterId}&channel=COUNTER`))
              .items as Body[]
          ).find((item) => item.id === menuId)?.stock;

        try {
          // Paying for both packs: the till's menu shows none, a cash sale and a second payment
          // are refused.
          const first = await pay('first', 2);
          expect(first.status).toBe(201);
          expect(await onSale()).toBe(0);
          const refused = await bill('refused', 1);
          expect([refused.status, refused.body.message]).toEqual([
            400,
            `Only 0 of ${chips} batch CH-${run} can be sold at this counter: 2 more are set aside for an online payment in progress. Take the rest off the bill.`,
          ]);
          expect((await pay('second', 1)).status).toBe(400);

          // Let go: the packs are on sale again.
          gatewayReply = (call) =>
            call.method === 'POST'
              ? { body: { status: 'cancelled' }, status: 200 }
              : { body: { status: 'created' }, status: 200 };
          const cancelled = await h.ok('POST', `/pos/online-payments/${idOf(first.data)}/cancel`);
          expect(cancelled.status).toBe('CANCELLED');
          expect(await onSale()).toBe(2);

          // Paid, they stay set aside until its own bill takes them.
          const paid = await pay('paid', 2);
          gatewayReply = () => ({
            body: { payments: [{ payment_id: `pay_${run}_hold` }], status: 'paid' },
            status: 200,
          });
          expect((await h.ok('GET', `/pos/online-payments/${idOf(paid.data)}`)).status).toBe(
            'PAID',
          );
          expect(await onSale()).toBe(0);
          expect((await bill('cash-after-paid', 1)).status).toBe(400);
          const billed = await bill('paid', 2, {
            onlinePaymentId: idOf(paid.data),
            paymentMode: 'UPI',
          });
          expect(billed.status).toBe(201);
          const [left] = await h.rawQuery<{ qty: number }>(
            `SELECT available_qty::float AS qty FROM stock_balances
             WHERE location_id = $1::uuid AND item_id = $2::uuid`,
            fx.counterId,
            itemId,
          );
          expect(left?.qty).toBe(0);
        } finally {
          await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, {
            countedCash: 0,
            handover: false,
          });
          await h.ok('DELETE', `/restaurant-menus/${menuId}`);
        }
      });

      it('QR ordering: a guest orders on their phone, pays by UPI, and the paid order is billed at the QR counter', async () => {
        // Typed unknown: expect.any() is any, which the lint refuses in object literals.
        const anyString: unknown = expect.any(String);
        const anyNumber: unknown = expect.any(Number);
        const guest = (method: string, path: string, body?: unknown) =>
          h.api(method, path, body, '');
        const qr = (path: string) => `/qr/${fx.restaurantId}${path}?token=${fx.boardToken}`;
        // Room service: In Room Dining on, and a bed whose QR orders to it.
        await h.rawQuery(
          `UPDATE restaurants SET in_room_dining_enabled = true WHERE id = $1::uuid`,
          fx.restaurantId,
        );
        const bedName = `Int Bed ${run}`;
        const [bed] = await h.rawQuery<{ id: string }>(
          `INSERT INTO rooms (id, hospital_id, room_code, room_name, updated_at)
           VALUES (gen_random_uuid(), $1::uuid, $2, $3, now()) RETURNING id`,
          fx.hospitalId,
          `INT-${run}`,
          bedName,
        );
        const roomId = bed!.id;
        // Every QR order is a signed-in guest's (name and mobile, confirmed by OTP).
        let guestToken = '';
        const order = (name: string, extra: Body = {}) =>
          guest('POST', qr('/orders'), {
            clientOrderId: `qr-${name}-${run}`,
            guestToken,
            lines: [{ menuId: fx.menuId, quantity: 1 }],
            returnUrl: 'http://localhost:3000/fandb/order/status',
            roomId,
            ...extra,
          });
        // The room menu (a ROOM order; pickup orders use the counter menu): the dosa is sold for
        // rooms too, the tea at the counter only.
        await h.rawQuery(
          `UPDATE restaurant_menus SET serve_at = 'BOTH' WHERE id = $1::uuid`,
          fx.menuId,
        );

        // QR orders go to the restaurant's first counter, with nothing to set up; while it has no
        // shift open the menu shows, but no order is taken.
        expect(await h.ok('GET', qr('/menu'), undefined, '')).toMatchObject({
          open: false,
          restaurantName: anyString,
          roomDelivery: true,
        });
        expect((await guest('GET', `/qr/${fx.restaurantId}/menu?token=wrong`)).status).toBe(404);

        // Staff discount: an employee whose registered mobile this is gets 10% by themselves.
        await h.rawQuery(
          `UPDATE restaurant_menus SET is_discountable = true WHERE id = $1::uuid`,
          fx.menuId,
        );
        await h.ok('POST', '/employee-discounts', {
          discountPercent: 10,
          employmentType: 'ON_ROLL',
          name: `Int QR Staff ${run}`,
          restaurantId: fx.restaurantId,
        });
        const staffMobile = `9${String(Date.now()).slice(-9)}`;
        const staffCode = (
          await h.ok('POST', '/employees', {
            employeeCode: `QR${run}`.toUpperCase(),
            employeeName: `Int QR Staff ${run}`,
            employmentType: 'ON_ROLL',
            hospitalId: fx.hospitalId,
            mobile: staffMobile,
          })
        ).employeeCode as string;

        // The guest signs in: name and mobile, an OTP to that mobile, a sign-in for the phone.
        const sent: Array<{ mobile: string; otp: string }> = [];
        vi.spyOn(SmsService.prototype, 'isConfigured').mockReturnValue(true);
        vi.spyOn(SmsService.prototype, 'sendOtp').mockImplementation((mobile, otp) => {
          sent.push({ mobile, otp });
          return Promise.resolve();
        });
        const guestName = `Int Guest ${run}`;
        const otpSent = await guest('POST', qr('/guest-otp'), {
          mobile: staffMobile,
          name: guestName,
        });
        expect([otpSent.status, otpSent.data.sentTo]).toEqual([
          201,
          `******${staffMobile.slice(-4)}`,
        ]);
        expect(sent.map((entry) => entry.mobile)).toEqual([staffMobile]);
        const again = await guest('POST', qr('/guest-otp'), {
          mobile: staffMobile,
          name: guestName,
        });
        expect([again.status, again.body.message]).toEqual([
          429,
          'An OTP was just sent. Wait 30 seconds before asking for another.',
        ]);
        const wrong = await guest('POST', qr('/guest-verify'), {
          mobile: staffMobile,
          otp: sent[0]!.otp === '111111' ? '222222' : '111111',
        });
        expect([wrong.status, wrong.body.message]).toEqual([400, 'That OTP is not right.']);
        const verified = await guest('POST', qr('/guest-verify'), {
          mobile: staffMobile,
          otp: sent[0]!.otp,
        });
        expect(verified.status).toBe(201);
        expect(verified.data).toMatchObject({
          guestToken: anyString,
          mobile: staffMobile,
          name: guestName,
        });
        // A used OTP does not work twice.
        expect(
          (await guest('POST', qr('/guest-verify'), { mobile: staffMobile, otp: sent[0]!.otp }))
            .status,
        ).toBe(400);
        guestToken = verified.data.guestToken as string;
        // Theirs is an employee's mobile: the staff discount, with nothing more to show.
        expect((await guest('POST', qr('/guest-discount'), { guestToken })).data).toEqual({
          discountPercent: 10,
        });
        // No sign-in, no order.
        expect((await order('forged', { guestToken: 'forged.token' })).status).toBe(403);

        const closed = await order('closed');
        expect([closed.status, closed.body.message]).toEqual([
          409,
          'Ordering is closed right now. Please try again later.',
        ]);

        const shift = await h.ok('POST', '/pos/shifts', {
          counterId: fx.counterId,
          openingCash: 0,
        });
        const menu = await h.ok('GET', qr('/menu'), undefined, '');
        expect(menu).toMatchObject({ open: true });
        // The room menu: what is sold for rooms, at the room price.
        expect((menu.items as Body[]).map((item) => item.id)).toContain(fx.menuId);
        expect((menu.items as Body[]).map((item) => item.id)).not.toContain(fx.inclusiveMenuId);
        // Staff and visitors pick up at the counter: the counter menu, the tea on it too.
        const pickup = await h.ok('GET', `${qr('/menu')}&channel=COUNTER`, undefined, '');
        expect(pickup).toMatchObject({ open: true, pickupCounter: anyString });
        expect((pickup.items as Body[]).map((item) => item.id)).toContain(fx.inclusiveMenuId);

        // The counter's shelf of dosa empty (a kiosk guest once paid for chai there was none of,
        // 2026-12-05): refused in the guest's words before any payment is opened.
        const shelfQty = (qty: number) =>
          h.rawQuery(
            `UPDATE stock_balances SET available_qty = $3
             WHERE location_id = $1::uuid AND location_type = 'COUNTER'
               AND item_id = (SELECT item_id FROM restaurant_menus WHERE id = $2::uuid)`,
            fx.counterId,
            fx.menuId,
            qty,
          );
        await shelfQty(0);
        gatewayCalls.length = 0;
        const soldOut = await order('sold-out');
        expect(soldOut.status).toBe(400);
        expect(soldOut.body.message).toMatch(
          / is sold out right now\. Please take it off your order\.$/,
        );
        expect(gatewayCalls).toHaveLength(0);
        await shelfQty(1000);

        // The order: priced by the server with the discount, paid in Razorpay's checkout on the
        // guest's own page (a Razorpay order, not a link page that asks for the mobile again).
        gatewayCalls.length = 0;
        gatewayReply = () => created(`order_${run}_qr`);
        const placed = await order('paid');
        expect(placed.status).toBe(201);
        expect(placed.data).toMatchObject({
          // Their confirmed name and number, filled in: nothing to type there.
          checkout: {
            amount: 5300,
            keyId: anyString,
            orderId: `order_${run}_qr`,
            prefill: { contact: `+91${staffMobile}`, name: guestName },
          },
          discountTotal: anyNumber,
          grandTotal: 53,
          paymentUrl: null,
          status: 'AWAITING_PAYMENT',
        });
        expect(gatewayCalls[0]).toMatchObject({
          body: { amount: 5300, currency: 'INR' },
          url: 'https://api.razorpay.com/v1/orders',
        });
        const { id, key } = placed.data as { id: string; key: string };
        // Sending it again (a double tap) is the same order and no second link.
        const twice = await order('paid');
        expect([twice.data.id, gatewayCalls.length]).toEqual([id, 1]);
        const status = (orderKey = key) => guest('GET', `/qr/orders/${id}?key=${orderKey}`);
        expect((await status('wrong-key')).status).toBe(404);
        gatewayReply = () => ({ body: { status: 'created' }, status: 200 });
        expect((await status()).data).toMatchObject({ status: 'AWAITING_PAYMENT' });

        // Paid (Razorpay holds a captured payment for the order): billed at the QR counter as UPI,
        // and on the kitchen screen.
        gatewayReply = () => ({
          body: { items: [{ id: `pay_${run}_qr`, status: 'captured' }] },
          status: 200,
        });
        const billed = (await status()).data;
        expect(billed).toMatchObject({
          billNumber: anyString,
          kitchenStatus: 'PLACED',
          lines: [{ amount: anyNumber, itemName: anyString, quantity: 1 }],
          orderNumber: anyString,
          paidAt: anyString,
          status: 'BILLED',
        });
        const [bill] = (
          await h.ok(
            'GET',
            `/pos/orders?counterId=${fx.counterId}&search=${billed.billNumber as string}`,
          )
        ).items as Body[];
        // The bed's own name, and the guest's confirmed name and mobile, on the bill.
        expect(bill).toMatchObject({
          channel: 'ROOM',
          customerMobile: staffMobile,
          customerName: guestName,
          employeeCode: staffCode,
          grandTotal: 53,
          paymentMode: 'UPI',
          paymentReference: `pay_${run}_qr`,
          roomNumber: bedName,
        });
        expect(billed).toMatchObject({ channel: 'ROOM', roomNumber: bedName });
        // The guest scans no pack: the bill took the batch on the counter's shelf.
        expect(
          await h.rawQuery(
            `SELECT batch_number, qty_out::int AS qty FROM stock_ledgers
              WHERE reference_id = $1::uuid AND transaction_type = 'SALE_OUT'`,
            idOf(bill!),
          ),
        ).toEqual([{ batch_number: shelf.batchNumber, qty: 1 }]);
        expect((await listOrders()).map((o) => o.billNumber)).toContain(billed.billNumber);
        const [row] = (await h.ok('GET', `/order-reports?search=${billed.billNumber as string}`))
          .items as Body[];
        expect(row).toMatchObject({ online: true, posOrder: false });
        // Asked again, the same bill: billed once.
        expect((await status()).data.billNumber).toBe(billed.billNumber);
        // The guest's own tax invoice, the bill the till prints: their key opens it, no other.
        const invoice = (orderKey = key) =>
          guest('GET', `/qr/orders/${id}/invoice?key=${orderKey}`);
        expect((await invoice('wrong-key')).status).toBe(404);
        expect((await invoice()).data).toMatchObject({
          billNumber: billed.billNumber,
          grandTotal: 53,
          id: idOf(bill!),
          lines: [{ itemName: anyString, quantity: 1 }],
          paymentMode: 'UPI',
          restaurant: { restaurantName: anyString },
        });

        // A dine-in table (At Table Dining on): its own QR orders from the counter menu, and the
        // table's name goes on the bill. Staff bring it over, so it stays off the pickup board.
        await h.rawQuery(
          `UPDATE restaurants SET at_table_dining = true WHERE id = $1::uuid`,
          fx.restaurantId,
        );
        const tableName = `Int T5 ${run}`;
        const [table] = await h.rawQuery<{ id: string }>(
          `INSERT INTO rooms (id, hospital_id, restaurant_id, room_code, room_name, updated_at)
           VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, $4, now()) RETURNING id`,
          fx.hospitalId,
          fx.restaurantId,
          `INT-T-${run}`,
          tableName,
        );
        const atTable = (name: string, extra: Body = {}) =>
          order(name, {
            channel: 'TABLE',
            lines: [{ menuId: fx.inclusiveMenuId, quantity: 1 }],
            roomId: undefined,
            tableId: table!.id,
            ...extra,
          });
        expect((await h.ok('GET', `/qr/tables/${table!.id}`, undefined, '')).restaurantId).toBe(
          fx.restaurantId,
        );
        gatewayReply = () => created(`order_${run}_table`);
        const tableOrder = await atTable('table');
        expect(tableOrder.status).toBe(201);
        expect(tableOrder.data).toMatchObject({ channel: 'TABLE', roomNumber: null, tableName });
        gatewayReply = () => ({
          body: { items: [{ id: `pay_${run}_table`, status: 'captured' }] },
          status: 200,
        });
        const served = (
          await guest(
            'GET',
            `/qr/orders/${tableOrder.data.id as string}?key=${tableOrder.data.key as string}`,
          )
        ).data;
        expect(served).toMatchObject({ channel: 'TABLE', status: 'BILLED', tableName });
        const [tableBill] = (
          await h.ok(
            'GET',
            `/pos/orders?counterId=${fx.counterId}&search=${served.billNumber as string}`,
          )
        ).items as Body[];
        expect(tableBill).toMatchObject({ channel: 'TABLE', roomNumber: null, tableName });
        expect((await listOrders()).find((o) => o.billNumber === served.billNumber)).toMatchObject({
          channel: 'TABLE',
          tableName,
        });
        expect(((await board()).data.orders as Body[]).map((o) => o.orderNumber)).not.toContain(
          served.orderNumber,
        );
        const [tableRow] = (
          await h.ok('GET', `/order-reports?search=${served.billNumber as string}`)
        ).items as Body[];
        expect(tableRow).toMatchObject({ inRoom: false, tableName });
        // Cancelled at the till once billed: the guest's money is owed back, and their page says
        // why and stops asking.
        expect(
          (
            await h.api('PATCH', `/pos/orders/${idOf(tableBill!)}/cancel`, {
              reason: 'Guest left',
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await guest(
              'GET',
              `/qr/orders/${tableOrder.data.id as string}?key=${tableOrder.data.key as string}`,
            )
          ).data,
        ).toMatchObject({
          message: 'Your order was cancelled. Please show this screen at the counter for a refund.',
          settled: true,
          status: 'PAID_NOT_BILLED',
        });
        expect(
          ((await h.ok('GET', '/order-reports/refunds')).items as Body[]).find(
            (entry) => entry.billNumber === served.billNumber,
          ),
        ).toMatchObject({
          reason: `Bill ${served.billNumber as string} was cancelled: Guest left`,
        });
        // Only a table's own QR orders to it.
        const noTable = await atTable('table-2', { tableId: undefined });
        expect([noTable.status, noTable.body.message]).toEqual([
          400,
          'To order at your table, scan the QR code on it.',
        ]);

        // A room order comes from a bed's QR; the restaurant's own QR is pickup only.
        const noRoom = await order('room', { roomId: undefined });
        expect([noRoom.status, noRoom.body.message]).toEqual([
          400,
          'To order to your room, scan the QR code on your bed.',
        ]);
        // Pickup at the counter: no room, and the counter menu (the tea).
        gatewayReply = () => created(`order_${run}_pickup`);
        const pickupOrder = await order('pickup', {
          channel: 'COUNTER',
          lines: [{ menuId: fx.inclusiveMenuId, quantity: 1 }],
          roomId: undefined,
        });
        expect(pickupOrder.status).toBe(201);
        expect(pickupOrder.data).toMatchObject({ channel: 'COUNTER', roomNumber: null });
        // The guest lets it go unpaid: closed, yet their page keeps asking for half an hour, as a
        // payment made just before can still arrive (and becomes paid, not billed).
        gatewayReply = (call) =>
          call.method === 'POST'
            ? { body: {}, status: 200 }
            : { body: { status: 'created' }, status: 200 };
        const pickupPage = `/qr/orders/${pickupOrder.data.id as string}?key=${pickupOrder.data.key as string}`;
        const letGo = await guest(
          'POST',
          `/qr/orders/${pickupOrder.data.id as string}/cancel?key=${pickupOrder.data.key as string}`,
        );
        expect([letGo.status, letGo.data.status, letGo.data.settled]).toEqual([
          201,
          'CLOSED',
          false,
        ]);
        await h.rawQuery(
          `UPDATE online_payments SET updated_at = now() - interval '31 minutes'
             WHERE id = (SELECT online_payment_id FROM qr_orders WHERE id = $1::uuid)`,
          pickupOrder.data.id,
        );
        expect((await guest('GET', pickupPage)).data).toMatchObject({
          settled: true,
          status: 'CLOSED',
        });
        gatewayReply = () => created(`order_${run}_room`);
        const counterOnly = await order('room-2', {
          lines: [{ menuId: fx.inclusiveMenuId, quantity: 1 }],
        });
        expect([counterOnly.status, counterOnly.body.message]).toEqual([
          400,
          expect.stringMatching(/is not sold for rooms\.$/),
        ]);

        // Paid after the shift ended: kept as paid, not billed, for a refund.
        gatewayReply = () => created(`order_${run}_late`);
        const late = await order('late');
        expect(late.status).toBe(201);
        await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
        gatewayReply = () => ({
          body: { items: [{ id: `pay_${run}_late`, status: 'captured' }] },
          status: 200,
        });
        const lateStatus = await guest(
          'GET',
          `/qr/orders/${late.data.id as string}?key=${late.data.key as string}`,
        );
        expect(lateStatus.data).toMatchObject({
          message:
            'Your payment was received, but the order could not be placed. Please show this screen at the counter for a refund.',
          settled: true,
          status: 'PAID_NOT_BILLED',
        });
        const [paidWith] = await h.rawQuery<{ paymentId: string }>(
          'SELECT online_payment_id::text AS "paymentId" FROM qr_orders WHERE id = $1::uuid',
          late.data.id,
        );
        const paymentId = paidWith!.paymentId;
        const owed = (await h.ok('GET', '/order-reports/refunds')).items as Body[];
        expect(owed.find((entry) => entry.id === paymentId)).toMatchObject({
          // The same signed-in employee: their 10% staff discount, by itself.
          amount: 53,
          paymentReference: `pay_${run}_late`,
          reason: 'Open a shift at this counter before billing.',
        });
        // Refunded through Razorpay: once, and the guest's page says so.
        const refund = () => h.api('POST', `/order-reports/refunds/${paymentId}/refunded`);
        expect((await refund()).status).toBe(201);
        const refundAgain = await refund();
        expect([refundAgain.status, refundAgain.body.message]).toEqual([
          409,
          'This payment is no longer owed back: a bill took it, or it is already marked refunded.',
        ]);
        expect(
          (
            await guest(
              'GET',
              `/qr/orders/${late.data.id as string}?key=${late.data.key as string}`,
            )
          ).data,
        ).toMatchObject({
          message: 'The order could not be placed, and your payment has been refunded.',
          settled: true,
          status: 'REFUNDED',
        });
        expect(
          ((await h.ok('GET', '/order-reports/refunds')).items as Body[]).map((entry) => entry.id),
        ).not.toContain(paymentId);
      });

      it('money owed back: a till payment no bill took, and a bill paid online then cancelled', async () => {
        const shift = await h.ok('POST', '/pos/shifts', {
          counterId: fx.counterId,
          openingCash: 0,
        });
        const paidPayment = async (name: string) => {
          gatewayReply = () => created(`plink_${run}_${name}`);
          const id = idOf(await h.ok('POST', '/pos/online-payments', draft()));
          gatewayReply = () => ({
            body: { payments: [{ payment_id: `pay_${run}_${name}` }], status: 'paid' },
            status: 200,
          });
          expect((await h.ok('GET', `/pos/online-payments/${id}`)).status).toBe('PAID');
          return id;
        };
        const owedIds = async () =>
          ((await h.ok('GET', '/order-reports/refunds')).items as Body[]).map((entry) => entry.id);
        const billWith = (name: string, onlinePaymentId: string) =>
          h.api('POST', '/pos/orders', {
            channel: 'COUNTER',
            clientOrderId: `${name}-${run}`,
            counterId: fx.counterId,
            lines: draft().lines,
            onlinePaymentId,
            paymentMode: 'UPI',
          });

        // Paid at the till, and no bill took it (given up, or its queued bill thrown away): the
        // till has 15 minutes to bill it, then the server lists it to refund.
        const unbilled = await paidPayment('unbilled');
        expect(await owedIds()).not.toContain(unbilled);
        await h.rawQuery(
          `UPDATE online_payments SET paid_at = now() - interval '20 minutes' WHERE id = $1::uuid`,
          unbilled,
        );
        expect(
          ((await h.ok('GET', '/order-reports/refunds')).items as Body[]).find(
            (entry) => entry.id === unbilled,
          ),
        ).toMatchObject({ amount: 59, reason: 'Paid at the till, but no bill took it.' });

        // Paid online, billed, then cancelled at the till: owed back, and the report says so.
        const billed = await paidPayment('billed');
        const made = await billWith('refund-billed', billed);
        expect(made.status).toBe(201);
        const cancelled = await h.api('PATCH', `/pos/orders/${idOf(made.data)}/cancel`, {
          reason: 'Wrong order',
        });
        expect(cancelled.status).toBe(200);
        expect(
          ((await h.ok('GET', '/order-reports/refunds')).items as Body[]).find(
            (entry) => entry.id === billed,
          ),
        ).toMatchObject({
          billNumber: made.data.billNumber,
          reason: `Bill ${made.data.billNumber as string} was cancelled: Wrong order`,
        });
        const reportRow = async () =>
          firstOf(
            (await h.ok('GET', `/order-reports?search=${made.data.billNumber as string}`))
              .items as Body[],
          );
        expect(await reportRow()).toMatchObject({
          cancelled: true,
          refundDue: true,
          refunded: false,
        });

        // Refund: Razorpay sends the cancelled bill's money back (no webhook). Refused, it stays owed.
        gatewayReply = () => ({
          body: {
            error: { description: 'The refund amount provided is greater than amount captured.' },
          },
          status: 400,
        });
        const refused = await h.api('POST', `/order-reports/refunds/${billed}/refund`);
        expect([refused.status, refused.body.message]).toEqual([
          502,
          'Razorpay refused it: The refund amount provided is greater than amount captured.',
        ]);
        expect(await owedIds()).toContain(billed);
        gatewayReply = () => ({ body: { id: `rfnd_${run}`, status: 'processed' }, status: 200 });
        expect((await h.api('POST', `/order-reports/refunds/${billed}/refund`)).status).toBe(201);
        expect(gatewayCalls.at(-1)).toMatchObject({
          body: { amount: 5900, receipt: billed },
          method: 'POST',
          url: `https://api.razorpay.com/v1/payments/pay_${run}_billed/refund`,
        });
        // Refunded by hand in the gateway, then marked: off the list too.
        expect((await h.api('POST', `/order-reports/refunds/${unbilled}/refunded`)).status).toBe(
          201,
        );
        expect(await owedIds()).not.toContain(unbilled);
        expect(await reportRow()).toMatchObject({ refundDue: false, refunded: true });
        const late = await billWith('refund-late', unbilled);
        expect([late.status, late.body.message]).toEqual([
          409,
          'This payment was refunded to the guest, so no bill can take it. Take the payment again.',
        ]);
        // Only an admin who amends bills refunds, or marks refunds.
        for (const action of ['refund', 'refunded']) {
          expect(
            (
              await h.api(
                'POST',
                `/order-reports/refunds/${unbilled}/${action}`,
                undefined,
                as.cashier,
              )
            ).status,
          ).toBe(403);
        }
        await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
      });

      it('kiosk: the guest pays at the kiosk by UPI (a QR for the amount) or card, and the paid order is billed at the kiosk counter', async () => {
        const guest = (method: string, path: string, body?: unknown) =>
          h.api(method, path, body, '');
        const kiosk = (path: string) => `/kiosk/${fx.restaurantId}${path}?token=${fx.boardToken}`;
        const qr = (path: string) => `/qr/${fx.restaurantId}${path}?token=${fx.boardToken}`;
        // The guest signs in on the kiosk for this order: name and mobile, an OTP to that mobile.
        const sent: string[] = [];
        vi.spyOn(SmsService.prototype, 'isConfigured').mockReturnValue(true);
        vi.spyOn(SmsService.prototype, 'sendOtp').mockImplementation((_mobile, otp) => {
          sent.push(otp);
          return Promise.resolve();
        });
        const visitorMobile = `7${String(Date.now()).slice(-9)}`;
        expect(
          (await guest('POST', qr('/guest-otp'), { mobile: visitorMobile, name: 'Kiosk Guest' }))
            .status,
        ).toBe(201);
        const signedIn = await guest('POST', qr('/guest-verify'), {
          mobile: visitorMobile,
          otp: sent[0],
        });
        const guestToken = signedIn.data.guestToken as string;
        const pay = (name: string, method: string, signIn = guestToken) =>
          guest('POST', kiosk('/paid-orders'), {
            clientOrderId: `kiosk-pay-${name}-${run}`,
            guestToken: signIn,
            lines: [{ menuId: fx.menuId, quantity: 1 }],
            method,
          });
        // No sign-in, no kiosk order.
        expect((await pay('anonymous', 'UPI', '')).status).toBe(403);
        const setKioskCounter = (counterId: string | null, token?: string) =>
          h.api('PUT', `/restaurants/${fx.restaurantId}/kiosk-counter`, { counterId }, token);

        // No kiosk counter: the menu shows, the kiosk takes no payment.
        expect(await h.ok('GET', kiosk('/menu'), undefined, '')).toMatchObject({
          open: false,
          payWith: [],
        });
        expect((await setKioskCounter(fx.counterId, as.cashier)).status).toBe(403);
        expect((await setKioskCounter(fx.counterId)).status).toBe(200);
        const closed = await pay('closed', 'UPI');
        expect([closed.status, closed.body.message]).toEqual([
          409,
          'This kiosk is not taking orders right now. Please order at the counter.',
        ]);

        // Its counter's shift is open: UPI through the location's gateway; no card machine here.
        const shift = await h.ok('POST', '/pos/shifts', {
          counterId: fx.counterId,
          openingCash: 0,
        });
        expect(await h.ok('GET', kiosk('/menu'), undefined, '')).toMatchObject({
          open: true,
          payWith: ['UPI'],
        });
        const card = await pay('card', 'CARD');
        expect([card.status, card.body.message]).toEqual([
          409,
          'This kiosk has no card machine. Please pay by UPI.',
        ]);

        // UPI: a Razorpay order paid in its checkout on the guest's phone (the kiosk's QR opens
        // their order page), their confirmed name and number filled in: nothing typed twice.
        gatewayCalls.length = 0;
        gatewayReply = () => created(`order_${run}_kiosk`);
        const placed = await pay('upi', 'UPI');
        expect(placed.status).toBe(201);
        expect(placed.data).toMatchObject({
          checkout: {
            amount: 5900,
            orderId: `order_${run}_kiosk`,
            prefill: {
              contact: expect.stringMatching(/^\+91\d{10}$/) as unknown,
              name: expect.any(String) as unknown,
            },
          },
          grandTotal: 59,
          paymentUrl: null,
          status: 'AWAITING_PAYMENT',
        });
        expect(gatewayCalls[0]?.url).toBe('https://api.razorpay.com/v1/orders');
        const { id, key } = placed.data as { id: string; key: string };
        const status = () => guest('GET', `/qr/orders/${id}?key=${key}`);

        // Paid: a counter bill (not a room order) at the kiosk counter, in its open shift.
        gatewayReply = () => ({
          body: { items: [{ id: `pay_${run}_kiosk`, status: 'captured' }] },
          status: 200,
        });
        const billed = (await status()).data;
        expect(billed).toMatchObject({
          channel: 'COUNTER',
          kitchenStatus: 'PLACED',
          status: 'BILLED',
        });
        const [bill] = (
          await h.ok(
            'GET',
            `/pos/orders?counterId=${fx.counterId}&search=${billed.billNumber as string}`,
          )
        ).items as Body[];
        expect(bill).toMatchObject({
          channel: 'COUNTER',
          grandTotal: 59,
          paymentMode: 'UPI',
          paymentReference: `pay_${run}_kiosk`,
        });

        // The guest walks away from the QR: cancelling closes it, and nothing is billed.
        gatewayReply = () => created(`order_${run}_kiosk_x`);
        const left = await pay('left', 'UPI');
        gatewayReply = (call) =>
          call.method === 'POST'
            ? { body: {}, status: 200 }
            : { body: { status: 'created' }, status: 200 };
        const cancelled = await guest(
          'POST',
          `/qr/orders/${left.data.id as string}/cancel?key=${left.data.key as string}`,
        );
        expect([cancelled.status, cancelled.data.status]).toEqual([201, 'CLOSED']);

        await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
        await setKioskCounter(null);
      });
    });

    it('Pay later at the bed: the steward collects on the Pine Labs machine given with the order, then delivers', async () => {
      // A room bill on Pay later, made at this run's till while its shift is open.
      await h.rawQuery(
        `UPDATE restaurants SET in_room_dining_enabled = true WHERE id = $1::uuid`,
        fx.restaurantId,
      );
      await h.rawQuery(
        `UPDATE restaurant_menus SET serve_at = 'BOTH' WHERE id = $1::uuid`,
        fx.menuId,
      );
      const shift = await h.ok('POST', '/pos/shifts', { counterId: fx.counterId, openingCash: 0 });
      const bill = await h.ok('POST', '/pos/orders', {
        bedNumber: 'B',
        channel: 'ROOM',
        clientOrderId: `later-bed-${run}`,
        counterId: fx.counterId,
        lines: [{ ...shelf, menuId: fx.menuId, quantity: 1 }],
        paymentMode: 'PAY_LATER',
        roomNumber: '210',
      });
      const billId = idOf(bill);
      const total = bill.grandTotal as number;
      expect(bill.paymentMode).toBe('PAY_LATER');

      // The ward's card machine (on a POS device of its own) and two stewards of the location.
      const device = idOf(
        await h.ok('POST', '/pos-devices', {
          code: `WD${run}`,
          hospitalId: fx.hospitalId,
          name: `Int Ward Device ${run}`,
        }),
      );
      const machine = await h.ok('POST', '/payment-machines', {
        hospitalId: fx.hospitalId,
        name: `Int Ward EDC ${run}`,
        pinelabImei: `IMEI-${run}`,
        pinelabMerchantId: '29610',
        pinelabMerchantStorePosCode: '1221258437',
        pinelabSecurityToken: 'int-token',
        posDeviceId: device,
      });
      // As stored (names are title-cased).
      const machineId = idOf(machine);
      const machineName = machine.name as string;
      const stewardToken = await userWith('Delivery Operator', fx.hospitalId, 'D');
      const otherSteward = await userWith('Delivery Operator', fx.hospitalId, 'DD');
      const [steward] = await h.rawQuery<{ id: string }>(
        'SELECT id FROM users WHERE employee_code = $1',
        `ROD${run}`.toUpperCase(),
      );
      const asSteward = (method: string, path: string, body?: Body) =>
        h.api(method, path, body, stewardToken);

      try {
        // Whoever gives the order to a steward picks the machine they take with it.
        expect(
          await h.ok('GET', `/restaurant-orders/steward-machines?restaurantId=${fx.restaurantId}`),
        ).toContainEqual({ id: machineId, name: machineName });
        const give = (body: Body) => h.api('PATCH', `/restaurant-orders/${billId}/steward`, body);
        const noMachine = await give({ stewardId: steward!.id });
        expect([noMachine.status, noMachine.body.message]).toEqual([
          409,
          'This bill is Pay later: pick the Pine Labs machine the steward takes, to collect it at the bed.',
        ]);
        const given = await give({ paymentMachineId: machineId, stewardId: steward!.id });
        expect([given.status, given.data.stewardMachineId]).toEqual([200, machineId]);
        expect((await listOrders()).find((order) => order.id === billId)).toMatchObject({
          collectedAt: null,
          paymentMode: 'PAY_LATER',
          stewardId: steward!.id,
          stewardMachineId: machineId,
        });
        await h.ok('PATCH', `/restaurant-orders/${billId}/status`, { status: 'READY' });

        // The steward's list says what to collect, on which machine; Delivered waits for it.
        const mine = (await asSteward('GET', '/restaurant-orders/deliveries'))
          .data as unknown as Body[];
        expect(mine.find((order) => order.id === billId)?.collect).toEqual({
          amount: total,
          machineName,
        });
        const early = await asSteward('POST', `/restaurant-orders/${billId}/delivered`);
        expect([early.status, String(early.body.message)]).toEqual([
          409,
          expect.stringMatching(/^Collect ₹\d+\.\d\d before marking it delivered/),
        ]);

        // Collect: the bill's total goes to that machine, and waits there for the guest's card.
        // Its own per run: the test database keeps earlier runs' payments, one per provider ref.
        const plutusRef = Date.now() % 1_000_000_000;
        gatewayCalls.length = 0;
        gatewayReply = (call) =>
          call.url.endsWith('/UploadBilledTransaction')
            ? { body: { PlutusTransactionReferenceID: plutusRef, ResponseCode: 0 }, status: 200 }
            : { body: { ResponseCode: 1001, ResponseMessage: 'TXN UPLOADED' }, status: 200 };
        const started = await asSteward('POST', `/restaurant-orders/${billId}/machine-payment`, {
          paymentMode: 'CARD',
        });
        expect(started.status).toBe(201);
        expect(started.data).toMatchObject({
          collected: false,
          payment: { amount: total, paymentMode: 'CARD', provider: 'PINELABS', status: 'PENDING' },
        });
        expect(gatewayCalls[0]?.url).toMatch(/\/UploadBilledTransaction$/);
        expect(gatewayCalls[0]?.body).toMatchObject({
          AllowedPaymentMode: '1',
          Amount: Math.round(total * 100),
          IMEI: `IMEI-${run}`,
        });
        const check = () => asSteward('GET', `/restaurant-orders/${billId}/machine-payment`);
        expect((await check()).data).toMatchObject({
          collected: false,
          payment: { status: 'PENDING' },
        });
        // Only the steward it was given to.
        const foreign = await h.api(
          'GET',
          `/restaurant-orders/${billId}/machine-payment`,
          undefined,
          otherSteward,
        );
        expect(foreign.status).toBe(404);

        // Paid on the machine: collected onto the bill, into the till's open shift.
        gatewayReply = () => ({
          body: {
            ResponseCode: 0,
            ResponseMessage: 'TXN APPROVED',
            TransactionData: [{ Tag: 'RRN', Value: `RRN${run}` }],
          },
          status: 200,
        });
        expect((await check()).data).toMatchObject({
          collected: true,
          payment: { status: 'PAID' },
        });
        const [stored] = await h.rawQuery<Body>(
          `SELECT o.collected_mode::text AS mode, o.collected_reference AS reference,
                  o.collected_shift_id::text AS "shiftId", o.collected_by::text AS "collectedBy",
                  p.order_id::text AS "paymentOrderId"
             FROM restaurant_orders o JOIN online_payments p ON p.id = o.machine_payment_id
            WHERE o.id = $1::uuid`,
          billId,
        );
        expect(stored).toEqual({
          collectedBy: steward!.id,
          mode: 'CARD',
          paymentOrderId: billId,
          reference: `RRN${run}`,
          shiftId: idOf(shift),
        });
        // Asked again, it stays collected, once.
        gatewayCalls.length = 0;
        expect((await check()).data).toEqual({ collected: true, payment: null });
        expect(gatewayCalls).toEqual([]);

        // Paid: handed over at the bed, and its history shows the payment by the steward.
        expect((await asSteward('POST', `/restaurant-orders/${billId}/delivered`)).status).toBe(
          201,
        );
        // Steps are audit rows, written off the request (they never fail it): wait for them.
        await vi.waitFor(async () => {
          const history = (await h.ok(
            'GET',
            `/restaurant-orders/${billId}/history`,
          )) as unknown as Array<{
            text: string;
          }>;
          expect(history.slice(-2).map((step) => step.text)).toEqual([
            'Payment collected · Card',
            'Delivered at the bed',
          ]);
        });
      } finally {
        await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
        // Its location's later Pay later room bills go back to needing no machine.
        await h.api('DELETE', `/payment-machines/${machineId}`);
      }
    });

    // The user, 2026-12-29: cash, UPI, card and other on the delivery person's app.
    it('Pay later at the bed: the steward takes cash, or a payment made elsewhere, with no machine', async () => {
      const shift = await h.ok('POST', '/pos/shifts', { counterId: fx.counterId, openingCash: 0 });
      const stewardToken = await userWith('Delivery Operator', fx.hospitalId, 'DC');
      const [steward] = await h.rawQuery<{ id: string }>(
        'SELECT id FROM users WHERE employee_code = $1',
        `RODC${run}`.toUpperCase(),
      );
      const asSteward = (method: string, path: string, body?: Body) =>
        h.api(method, path, body, stewardToken);
      const roomBill = async (name: string) => {
        const bill = await h.ok('POST', '/pos/orders', {
          bedNumber: 'B',
          channel: 'ROOM',
          clientOrderId: `${name}-${run}`,
          counterId: fx.counterId,
          lines: [{ ...shelf, menuId: fx.menuId, quantity: 1 }],
          paymentMode: 'PAY_LATER',
          roomNumber: '211',
        });
        await h.ok('PATCH', `/restaurant-orders/${idOf(bill)}/steward`, { stewardId: steward!.id });
        await h.ok('PATCH', `/restaurant-orders/${idOf(bill)}/status`, { status: 'READY' });
        return bill;
      };
      let cashTaken = 0;

      try {
        const cash = await roomBill('bed-cash');
        const path = `/restaurant-orders/${idOf(cash)}`;
        const mine = (await asSteward('GET', '/restaurant-orders/deliveries'))
          .data as unknown as Body[];
        expect(mine.find((order) => order.id === idOf(cash))?.collect).toEqual({
          amount: cash.grandTotal,
          machineName: null,
        });
        expect((await asSteward('POST', `${path}/delivered`)).status).toBe(409);
        const taken = await asSteward('POST', `${path}/collect`, { paymentMode: 'CASH' });
        expect([taken.status, taken.data]).toEqual([201, { collected: true, payment: null }]);
        cashTaken = cash.grandTotal as number;
        expect((await asSteward('POST', `${path}/collect`, { paymentMode: 'CASH' })).status).toBe(
          409,
        );
        expect((await asSteward('POST', `${path}/delivered`)).status).toBe(201);

        const other = await roomBill('bed-other');
        const collect = (body: Body) =>
          asSteward('POST', `/restaurant-orders/${idOf(other)}/collect`, body);
        const noId = await collect({ paymentMode: 'UPI' });
        expect([noId.status, noId.body.message]).toEqual([400, 'Enter the transaction ID.']);
        expect((await collect({ paymentMode: 'PAY_LATER' })).status).toBe(400);
        expect((await collect({ paymentMode: 'UPI', paymentReference: 'TXN-77' })).status).toBe(
          201,
        );

        // Both count in the open shift of the till that billed them, by who took them.
        const stored = await h.rawQuery<Body>(
          `SELECT collected_mode::text AS mode, collected_reference AS reference,
                  collected_shift_id::text AS "shiftId", collected_by::text AS "collectedBy"
             FROM restaurant_orders WHERE id = ANY($1::uuid[]) ORDER BY placed_at`,
          [idOf(cash), idOf(other)],
        );
        const byThem = { collectedBy: steward!.id, shiftId: idOf(shift) };
        expect(stored).toEqual([
          { ...byThem, mode: 'CASH', reference: null },
          { ...byThem, mode: 'UPI', reference: 'TXN-77' },
        ]);
      } finally {
        const ended = await h.ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, {
          countedCash: cashTaken,
          handover: false,
        });
        expect(ended.expectedCash).toBe(cashTaken);
      }
    });
  },
);
