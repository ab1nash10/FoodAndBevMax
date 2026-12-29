// Characterisation of the stock and money paths over HTTP: store stock → store transfer →
// acknowledgement (full, partial, rejected), kitchen production → kitchen transfer, and the stock
// views. It pins today's behaviour (statuses, quantities, ledger rows, messages and response
// shapes) so refactors can be checked against it.
//
// Runs only with DATABASE_URL_TEST: a migrated and seeded database it may write to. Each run adds
// its own uniquely named items, so it never touches existing stock and needs no cleanup.
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billNumber, financialYear } from './pos/pos-pricing';
import { listOnTill, receiveStock, stockCounter } from './testing/int-harness.js';
import { everyLocationTicked, superAdminForRun } from './testing/super-admin-for-run.js';
import { staffToken } from './testing/staff-token';

type Body = Record<string, unknown>;
interface Batch {
  batchNumber: string;
  expiryDate: string;
}

// The images set no TZ, so production runs in UTC and so does this suite. The last block pins
// what a server east of UTC (a developer laptop in IST) does differently.
process.env.TZ = 'UTC';

const databaseUrl = process.env.DATABASE_URL_TEST;
const run = Date.now().toString(36);
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);

/** Keys and value types only, so a shape change shows up without pinning ids and dates. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : [];
  if (value === null) return null;
  if (typeof value !== 'object') return typeof value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, shape((value as Body)[key])]),
  );
}

function signAccessToken(secret: string, user: { id: string; sessionVersion: number }): string {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { exp: now + 3600, iat: now, sub: user.id, sv: user.sessionVersion };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

/** [transactionType, referenceType, locationType, qtyIn, qtyOut, balanceAfter] of a ledger row. */
const ledgerRow = (e: Body): unknown[] => [
  e.transactionType,
  e.referenceType,
  e.locationType,
  e.qtyIn,
  e.qtyOut,
  e.balanceAfter,
];
const ledgerRows = (entries: Body[]) => entries.map(ledgerRow);

function firstOf(list: Body[]): Body {
  const [value] = list;
  if (!value) throw new Error('expected at least one row');
  return value;
}

describe.skipIf(!databaseUrl)('stock and money paths (integration)', { timeout: 30_000 }, () => {
  let app: INestApplication | undefined;
  let rawQuery: <T>(sql: string, ...values: unknown[]) => Promise<T[]> = () => Promise.resolve([]);
  let baseUrl = '';
  let token = '';
  let signFor: (user: { id: string; sessionVersion: number }) => string = () => '';
  const fx = {
    categoryId: '',
    // The run's till: each test bills at a counter of its own, linked to it.
    deviceId: '',
    hospitalId: '',
    kitchenId: '',
    mrpItemId: '',
    readyItemId: '',
    restaurantId: '',
    storeId: '',
  };

  // This run's browser is a till once beforeAll sets one up: sent with /pos/ calls, as the portal does.
  let tillKey = '';
  async function api(method: string, path: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(tillKey && path.startsWith('/pos/') ? { 'x-till-key': tillKey } : {}),
      },
      method,
    });
    const json = (await response.json()) as Body;
    return { body: json, data: (json.data ?? {}) as Body, status: response.status };
  }

  async function ok(method: string, path: string, body?: unknown): Promise<Body> {
    const result = await api(method, path, body);
    if (result.status >= 300) {
      throw new Error(`${method} ${path} -> ${result.status} ${JSON.stringify(result.body)}`);
    }
    return result.data;
  }

  const items = (data: Body) => data.items as Body[];
  const idOf = (data: Body) => data.id as string;
  const first = async (path: string) => firstOf(items(await ok('GET', path)));
  const balances = async (itemId: string, locationType: string) =>
    items(
      await ok('GET', `/stock-balances?itemId=${itemId}&locationType=${locationType}&limit=100`),
    );
  const ledger = async (itemId: string, referenceId: string) =>
    items(await ok('GET', `/stock-ledgers?itemId=${itemId}&limit=100`)).filter(
      (entry) => entry.referenceId === referenceId,
    );
  const storeBatch = async (batchNumber: string) =>
    (await balances(fx.mrpItemId, 'STORE')).find((b) => b.batchNumber === batchNumber);
  const restaurantBatch = async (batchNumber: string) =>
    (await balances(fx.mrpItemId, 'RESTAURANT')).find((b) => b.batchNumber === batchNumber);
  const lineIdOf = (transfer: Body) => idOf(firstOf(transfer.lines as Body[]));

  /** Puts `qty` of a fresh batch (60 days to expiry) into the store. */
  const stockBatch = (label: string, qty: number): Promise<Batch> =>
    receiveStock(
      { app: app!, baseUrl, rawQuery },
      { batchNumber: `${label}-${run}`, itemId: fx.mrpItemId, qty, storeId: fx.storeId },
    );

  const storeTransfer = (batch: Batch, sentQty: number) =>
    ok('POST', '/transfers', {
      businessDate: today,
      destinationId: fx.restaurantId,
      destinationType: 'RESTAURANT',
      hospitalId: fx.hospitalId,
      items: [{ ...batch, itemId: fx.mrpItemId, sentQty }],
      sourceId: fx.storeId,
      sourceType: 'STORE',
      transferDate: new Date().toISOString(),
    });

  const acknowledge = (transfer: Body, line: Body) =>
    api('POST', '/transfer-acknowledgements', {
      items: [{ ...line, transferLineId: lineIdOf(transfer) }],
      transferId: idOf(transfer),
    });

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl,
      NODE_ENV: 'test',
      REDIS_URL: '',
      SWAGGER_ENABLED: 'false',
      THROTTLE_LIMIT: '100000',
    });
    process.env.JWT_ACCESS_SECRET ||= 'characterisation-access-secret-0123456789';
    process.env.JWT_REFRESH_SECRET ||= 'characterisation-refresh-secret-0123456789';

    // Imported here: ConfigModule reads the environment when app.module is first evaluated.
    const { AccessResolver, configureSecurityBaseline, getSharedRedis } =
      await import('@aahar/auth');
    // Caches "no Redis" while REDIS_URL is still blank: ConfigModule refills it from .env.
    getSharedRedis();
    const { ConfigService } = await import('@nestjs/config');
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('./app.module.js');
    const { PrismaService } = await import('./common/prisma/prisma.service.js');

    const nest = await NestFactory.create(AppModule, { logger: false });
    app = nest;
    const config = nest.get(ConfigService);
    configureSecurityBaseline(nest, config, {
      serviceName: 'organization-service',
      swaggerDescription: '',
      swaggerTitle: '',
    });
    await nest.listen(0, '127.0.0.1');
    const { port } = (nest.getHttpServer() as { address(): AddressInfo }).address();
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    const prisma = nest.get(PrismaService);
    rawQuery = <T>(sql: string, ...values: unknown[]) =>
      prisma.$queryRawUnsafe<T[]>(sql, ...values);

    const superAdmin = await superAdminForRun(prisma, 'sf');
    everyLocationTicked(nest.get(AccessResolver), superAdmin.id);
    signFor = (user) => signAccessToken(config.getOrThrow<string>('JWT_ACCESS_SECRET'), user);
    token = signFor(superAdmin);

    const kitchen = await first('/kitchens?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc');
    fx.hospitalId = kitchen.hospitalId as string;
    fx.kitchenId = idOf(kitchen);
    fx.storeId = idOf(await first(`/stores?limit=1&isActive=true&hospitalId=${fx.hospitalId}`));
    fx.restaurantId = idOf(
      // The oldest one: later runs add restaurants of their own (restaurant leftovers).
      await first(
        `/restaurants?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc&hospitalId=${fx.hospitalId}`,
      ),
    );
    // A till of this run's own for that restaurant, set up by its computer's name.
    fx.deviceId = idOf(
      await ok('POST', '/pos-devices', {
        code: `ST${run}`,
        hospitalId: fx.hospitalId,
        hostName: `STOCK-TILL-${run}`,
        name: `Stock Till ${run}`,
        restaurantIds: [fx.restaurantId],
        users: [{ hostName: `STOCK-TILL-${run}`, userId: superAdmin.id }],
      }),
    );
    tillKey = (
      (await ok('POST', '/pos/till', {
        computerName: `STOCK-TILL-${run}`,
      })) as { tillKey: string }
    ).tillKey;
    const categoryId = (fx.categoryId = idOf(
      await ok('POST', '/item-categories', { categoryName: `Characterisation ${run}` }),
    ));
    // An item's type comes from its first mapping: a store makes it MRP, a kitchen READYMADE.
    const item = async (itemType: string) =>
      idOf(
        await ok('POST', '/items', {
          itemName: `Characterisation ${itemType} ${run}`,
          type: 'VEG',
        }),
      );
    fx.mrpItemId = await item('MRP');
    fx.readyItemId = await item('READYMADE');
    await ok('POST', '/store-items', { categoryId, itemId: fx.mrpItemId, storeId: fx.storeId });
    await ok('POST', '/kitchen-items', {
      categoryId,
      itemId: fx.readyItemId,
      kitchenId: fx.kitchenId,
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it('store transfer: nothing moves on create, dispatch deducts, ACCEPTED_FULL credits the restaurant', async () => {
    const batch = await stockBatch('TF', 30);

    const created = await api('POST', '/transfers', {
      businessDate: today,
      destinationId: fx.restaurantId,
      destinationType: 'RESTAURANT',
      hospitalId: fx.hospitalId,
      items: [{ ...batch, itemId: fx.mrpItemId, sentQty: 10 }],
      sourceId: fx.storeId,
      sourceType: 'STORE',
      transferDate: new Date().toISOString(),
    });
    expect(created.status).toBe(201);
    expect(created.data.status).toBe('DRAFT');
    expect(shape(created.body)).toMatchSnapshot('transfer created');
    // Creating a transfer neither deducts nor reserves stock.
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 30 });

    const transferId = idOf(created.data);
    const dispatched = await api('PATCH', `/transfers/${transferId}/dispatch`);
    expect(dispatched.status).toBe(200);
    expect(dispatched.data.status).toBe('PENDING_ACKNOWLEDGEMENT');
    expect(shape(dispatched.body)).toMatchSnapshot('transfer dispatched');
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 20 });

    const ack = await acknowledge(dispatched.data, { acceptedQty: 10, rejectedQty: 0 });
    expect(ack.status).toBe(201);
    expect(ack.data.status).toBe('ACCEPTED_FULL');
    expect(shape(ack.body)).toMatchSnapshot('acknowledgement created');
    expect((await ok('GET', `/transfers/${transferId}`)).status).toBe('ACKNOWLEDGED');

    expect(await restaurantBatch(batch.batchNumber)).toMatchObject({
      availableQty: 10,
      locationId: fx.restaurantId,
    });
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 20 });
    expect(ledgerRows(await ledger(fx.mrpItemId, transferId))).toEqual([
      ['STORE_TO_RESTAURANT_OUT', 'TRANSFER', 'STORE', 0, 10, 20],
    ]);
    expect(ledgerRows(await ledger(fx.mrpItemId, idOf(ack.data)))).toEqual([
      ['RESTAURANT_TRANSFER_IN', 'TRANSFER_ACKNOWLEDGEMENT', 'RESTAURANT', 10, 0, 10],
    ]);

    const twice = await acknowledge(dispatched.data, { acceptedQty: 10, rejectedQty: 0 });
    expect([twice.status, twice.body.message]).toEqual([
      400,
      'Only pending transfers can be acknowledged',
    ]);
  });

  it('store transfer: a part cannot be accepted, and a refused receipt moves no stock', async () => {
    const batch = await stockBatch('TP', 20);
    const transfer = await ok(
      'PATCH',
      `/transfers/${idOf(await storeTransfer(batch, 6))}/dispatch`,
    );
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 14 });

    const noReason = await acknowledge(transfer, { acceptedQty: 4, rejectedQty: 2 });
    expect([noReason.status, noReason.body.message]).toEqual([
      400,
      'Line 1: rejection reason is required',
    ]);
    const overCount = await acknowledge(transfer, {
      acceptedQty: 5,
      rejectedQty: 2,
      rejectionReason: 'Damaged',
    });
    expect([overCount.status, overCount.body.message]).toEqual([
      400,
      'Line 1: accepted plus rejected quantity must equal sent quantity',
    ]);

    // Whole or nothing (the user, 2026-12-23): no stock moves for a part.
    const part = await acknowledge(transfer, {
      acceptedQty: 4,
      rejectedQty: 2,
      rejectionReason: 'Damaged',
    });
    expect([part.status, part.body.message]).toEqual([
      400,
      'Accept the whole transfer or reject the whole transfer',
    ]);
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 14 });
    expect(await restaurantBatch(batch.batchNumber)).toBeUndefined();
  });

  it('store transfer: REJECTED_FULL puts it all back and credits the restaurant nothing', async () => {
    const batch = await stockBatch('TR', 12);
    const transfer = await ok(
      'PATCH',
      `/transfers/${idOf(await storeTransfer(batch, 5))}/dispatch`,
    );
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 7 });

    const ack = await acknowledge(transfer, {
      acceptedQty: 0,
      rejectedQty: 5,
      rejectionReason: 'Expired',
    });
    expect(ack.data.status).toBe('REJECTED_FULL');
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 12 });
    expect(await restaurantBatch(batch.batchNumber)).toBeUndefined();
    expect(ledgerRows(await ledger(fx.mrpItemId, idOf(ack.data)))).toEqual([
      ['TRANSFER_REJECTED_RETURN_IN', 'TRANSFER_ACKNOWLEDGEMENT', 'STORE', 5, 0, 12],
    ]);
  });

  it('store transfer: refuses more than the batch holds, and dispatches drafts only', async () => {
    const batch = await stockBatch('TX', 8);
    const tooMuch = await api('POST', '/transfers', {
      businessDate: today,
      destinationId: fx.restaurantId,
      destinationType: 'RESTAURANT',
      hospitalId: fx.hospitalId,
      items: [{ ...batch, itemId: fx.mrpItemId, sentQty: 1000 }],
      sourceId: fx.storeId,
      sourceType: 'STORE',
      transferDate: new Date().toISOString(),
    });
    expect([tooMuch.status, tooMuch.body.message]).toEqual([
      400,
      `Selected batch ${batch.batchNumber} has available stock 8. Requested quantity 1000.`,
    ]);

    const transferId = idOf(await storeTransfer(batch, 3));
    await ok('PATCH', `/transfers/${transferId}/dispatch`);
    const again = await api('PATCH', `/transfers/${transferId}/dispatch`);
    expect([again.status, again.body.message]).toEqual([
      400,
      'Only draft transfers can be dispatched',
    ]);
  });

  it('kitchen production: accepted = produced − wastage, posted to kitchen stock, then transferred', async () => {
    const production = (line: Body) =>
      api('POST', '/kitchen-productions', {
        businessDate: today,
        hospitalId: fx.hospitalId,
        items: [{ itemId: fx.readyItemId, ...line }],
        kitchenId: fx.kitchenId,
        productionDate: new Date().toISOString(),
      });

    // With no explicit accepted quantity, too much wastage reads as a negative acceptance.
    const negative = await production({ producedQty: 12, wastageQty: 15 });
    expect([negative.status, negative.body.message]).toEqual([
      400,
      'Line 1: accepted quantity cannot be negative',
    ]);
    const wastage = await production({ acceptedQty: 0, producedQty: 12, wastageQty: 15 });
    expect([wastage.status, wastage.body.message]).toEqual([
      400,
      'Line 1: wastage quantity cannot exceed produced quantity',
    ]);

    const created = await production({ producedQty: 12, wastageQty: 2 });
    expect(created.status).toBe(201);
    expect(created.data.status).toBe('DRAFT');
    expect((created.data.lines as Body[])[0]).toMatchObject({
      acceptedQty: 10,
      producedQty: 12,
      wastageQty: 2,
    });
    expect(shape(created.body)).toMatchSnapshot('production created');

    const productionId = idOf(created.data);
    const posted = await api('PATCH', `/kitchen-productions/${productionId}/post`);
    expect(posted.status).toBe(200);
    expect(posted.data.status).toBe('POSTED');
    const kitchenStock = (await balances(fx.readyItemId, 'KITCHEN')).find(
      (b) => b.locationId === fx.kitchenId,
    );
    expect(kitchenStock).toMatchObject({
      availableQty: 10,
      batchNumber: null,
      expiryDate: null,
    });
    // Nothing reserves stock: the always-0 reserved quantity is no longer sent.
    expect(kitchenStock).not.toHaveProperty('reservedQty');
    expect(String(kitchenStock?.businessDate).slice(0, 10)).toBe(today);
    expect(ledgerRows(await ledger(fx.readyItemId, productionId))).toEqual([
      ['KITCHEN_PRODUCTION_IN', 'KITCHEN_PRODUCTION', 'KITCHEN', 10, 0, 10],
    ]);

    const again = await api('PATCH', `/kitchen-productions/${productionId}/post`);
    expect([again.status, again.body.message]).toEqual([
      400,
      'Kitchen production is already posted',
    ]);

    const draft = await ok('POST', '/transfers', {
      businessDate: today,
      destinationId: fx.restaurantId,
      destinationType: 'RESTAURANT',
      hospitalId: fx.hospitalId,
      items: [{ itemId: fx.readyItemId, sentQty: 4 }],
      sourceId: fx.kitchenId,
      sourceType: 'KITCHEN',
      transferDate: new Date().toISOString(),
    });
    const transfer = await ok('PATCH', `/transfers/${idOf(draft)}/dispatch`);
    expect(ledgerRows(await ledger(fx.readyItemId, idOf(draft)))).toEqual([
      ['KITCHEN_TRANSFER_OUT', 'TRANSFER', 'KITCHEN', 0, 4, 6],
    ]);
    const ack = await acknowledge(transfer, { acceptedQty: 4, rejectedQty: 0 });
    expect(ack.data.status).toBe('ACCEPTED_FULL');
    const restaurant = (await balances(fx.readyItemId, 'RESTAURANT')).find(
      (b) => b.locationId === fx.restaurantId,
    );
    expect(restaurant).toMatchObject({ availableQty: 4, batchNumber: null });
    expect(String(restaurant?.businessDate).slice(0, 10)).toBe(today);
  });

  it('restaurant leftovers: ready-made only, to another restaurant, the receiver accepts', async () => {
    const other = idOf(
      await ok('POST', '/restaurants', {
        hospitalId: fx.hospitalId,
        restaurantName: `Leftovers ${run}`,
      }),
    );
    const production = await ok('POST', '/kitchen-productions', {
      businessDate: today,
      hospitalId: fx.hospitalId,
      items: [{ itemId: fx.readyItemId, producedQty: 6, wastageQty: 0 }],
      kitchenId: fx.kitchenId,
      productionDate: new Date().toISOString(),
    });
    await ok('PATCH', `/kitchen-productions/${idOf(production)}/post`);
    const fromKitchen = await ok('POST', '/transfers', {
      businessDate: today,
      destinationId: fx.restaurantId,
      destinationType: 'RESTAURANT',
      hospitalId: fx.hospitalId,
      items: [{ itemId: fx.readyItemId, sentQty: 6 }],
      sourceId: fx.kitchenId,
      sourceType: 'KITCHEN',
      transferDate: new Date().toISOString(),
    });
    await acknowledge(await ok('PATCH', `/transfers/${idOf(fromKitchen)}/dispatch`), {
      acceptedQty: 6,
      rejectedQty: 0,
    });
    const atRestaurant = async (restaurantId: string) =>
      Number(
        (await balances(fx.readyItemId, 'RESTAURANT')).find((b) => b.locationId === restaurantId)
          ?.availableQty ?? 0,
      );
    const before = await atRestaurant(fx.restaurantId);
    const leftovers = (body: Body) =>
      api('POST', '/transfers', {
        businessDate: today,
        destinationId: other,
        destinationType: 'RESTAURANT',
        hospitalId: fx.hospitalId,
        items: [{ itemId: fx.readyItemId, sentQty: 3 }],
        sourceId: fx.restaurantId,
        sourceType: 'RESTAURANT',
        transferDate: new Date().toISOString(),
        ...body,
      });

    const toCounter = await leftovers({ destinationType: 'COUNTER' });
    expect([toCounter.status, toCounter.body.message]).toEqual([
      400,
      'A restaurant sends its leftovers to another restaurant only',
    ]);
    const mrp = await leftovers({ items: [{ itemId: fx.mrpItemId, sentQty: 1 }] });
    // Leftovers are ready-made stock (2026-12-23: by the transfer, not the item): it has none.
    expect([mrp.status, String(mrp.body.message).includes('has available stock 0')]).toEqual([
      400,
      true,
    ]);

    const draft = await leftovers({});
    expect(draft.status).toBe(201);
    const sent = await ok('PATCH', `/transfers/${idOf(draft.data)}/dispatch`);
    expect(ledgerRows(await ledger(fx.readyItemId, idOf(sent)))).toEqual([
      ['RESTAURANT_TRANSFER_OUT', 'TRANSFER', 'RESTAURANT', 0, 3, before - 3],
    ]);
    // Nothing reaches the other restaurant until it accepts. Its till lists it beside what was
    // sent to the counter itself.
    expect(await atRestaurant(other)).toBe(0);
    const waiting = await ok(
      'GET',
      `/transfers?destinationId=${randomUUID()},${other}&destinationType=COUNTER,RESTAURANT&status=PENDING_ACKNOWLEDGEMENT`,
    );
    expect((waiting.items as Body[]).map(idOf)).toContain(idOf(sent));
    const ack = await acknowledge(sent, { acceptedQty: 3, rejectedQty: 0 });
    expect(ack.data.status).toBe('ACCEPTED_FULL');
    expect(await atRestaurant(other)).toBe(3);
    expect(await atRestaurant(fx.restaurantId)).toBe(before - 3);
  });

  it('stock rows: receipts at the same moment add to one row; an empty batch or expiry is one value', async () => {
    const { PrismaService } = await import('./common/prisma/prisma.service.js');
    const { addStock } = await import('./common/stock-balances.js');
    const prisma = app!.get(PrismaService);
    // A business day no other test uses, so the row starts empty.
    const businessDay = day(-400);
    const key = {
      batchNumber: null,
      businessDate: new Date(`${businessDay}T00:00:00Z`),
      expiryDate: null,
      hospitalId: fx.hospitalId,
      itemId: fx.readyItemId,
      itemType: 'READYMADE' as const,
      locationId: fx.kitchenId,
      locationType: 'KITCHEN' as const,
    };

    await Promise.all([2, 3, 5].map((qty) => prisma.$transaction((tx) => addStock(tx, key, qty))));

    expect(
      await rawQuery(
        `SELECT available_qty::text AS qty FROM stock_balances
         WHERE item_id = $1::uuid AND location_id = $2::uuid AND business_date = $3::date`,
        fx.readyItemId,
        fx.kitchenId,
        businessDay,
      ),
    ).toEqual([{ qty: '10.000' }]);
    // The unique index itself refuses a second row of that key.
    await expect(
      rawQuery(
        `INSERT INTO stock_balances (stock_balance_id, hospital_id, location_type, location_id,
           item_id, item_type, business_date, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, 'KITCHEN', $2::uuid, $3::uuid, 'READYMADE', $4::date, now())`,
        fx.hospitalId,
        fx.kitchenId,
        fx.readyItemId,
        businessDay,
      ),
    ).rejects.toThrow(/unique/i);
  });

  it('stock views: balances list and the grouped store summary agree', async () => {
    await stockBatch('SV', 9);
    const list = await api(
      'GET',
      `/stock-balances?itemId=${fx.mrpItemId}&locationType=STORE&limit=100`,
    );
    expect(list.status).toBe(200);
    expect(shape(list.body)).toMatchSnapshot('stock balances');

    const summary = await api(
      'GET',
      `/store-stock/summary?itemId=${fx.mrpItemId}&locationType=STORE&limit=100`,
    );
    expect(summary.status).toBe(200);
    expect(shape(summary.body)).toMatchSnapshot('store stock summary');
    const rows = items(list.data);
    expect(items(summary.data)).toHaveLength(1);
    expect(items(summary.data)[0]).toMatchObject({
      batchCount: rows.length,
      totalAvailableQty: rows.reduce((sum, b) => sum + Number(b.availableQty), 0),
    });
  });

  it('kitchen production lifecycle: edit recalculates acceptance; cancel and delete drafts only', async () => {
    const body = (line: Body) => ({
      businessDate: today,
      hospitalId: fx.hospitalId,
      items: [{ itemId: fx.readyItemId, ...line }],
      kitchenId: fx.kitchenId,
      productionDate: new Date().toISOString(),
    });
    const draft = await ok('POST', '/kitchen-productions', body({ producedQty: 3 }));
    const edited = await api(
      'PUT',
      `/kitchen-productions/${idOf(draft)}`,
      body({ producedQty: 9, wastageQty: 1.5 }),
    );
    expect(edited.status).toBe(200);
    expect((edited.data.lines as Body[])[0]).toMatchObject({
      acceptedQty: 7.5,
      producedQty: 9,
      wastageQty: 1.5,
    });

    const cancelled = await api('PATCH', `/kitchen-productions/${idOf(draft)}/cancel`);
    expect([cancelled.status, cancelled.data.status]).toEqual([200, 'CANCELLED']);
    for (const [method, path, message] of [
      [
        'PATCH',
        `/kitchen-productions/${idOf(draft)}/cancel`,
        'Kitchen production is already cancelled',
      ],
      [
        'PATCH',
        `/kitchen-productions/${idOf(draft)}/post`,
        'Cancelled kitchen production cannot be posted',
      ],
      [
        'PUT',
        `/kitchen-productions/${idOf(draft)}`,
        'Cancelled kitchen production cannot be edited',
      ],
    ] as const) {
      const refused = await api(method, path, method === 'PUT' ? { remarks: 'x' } : undefined);
      expect([refused.status, refused.body.message]).toEqual([400, message]);
    }

    const doomed = await ok('POST', '/kitchen-productions', body({ producedQty: 1 }));
    expect((await api('DELETE', `/kitchen-productions/${idOf(doomed)}`)).status).toBe(200);
    const gone = await api('GET', `/kitchen-productions/${idOf(doomed)}`);
    expect([gone.status, gone.body.message]).toEqual([404, 'Kitchen production not found']);

    const posted = await ok('POST', '/kitchen-productions', body({ producedQty: 1 }));
    await ok('PATCH', `/kitchen-productions/${idOf(posted)}/post`);
    for (const [method, path, message] of [
      [
        'PATCH',
        `/kitchen-productions/${idOf(posted)}/cancel`,
        'Posted kitchen production cannot be cancelled',
      ],
      ['PUT', `/kitchen-productions/${idOf(posted)}`, 'Posted kitchen production cannot be edited'],
      [
        'DELETE',
        `/kitchen-productions/${idOf(posted)}`,
        'Posted kitchen production cannot be edited',
      ],
    ] as const) {
      const refused = await api(method, path, method === 'PUT' ? { remarks: 'x' } : undefined);
      expect([refused.status, refused.body.message]).toEqual([400, message]);
    }
  });

  it('store transfer: a cancelled draft moves no stock; a sent one not yet received is recalled', async () => {
    const batch = await stockBatch('TC', 6);
    const transferId = idOf(await storeTransfer(batch, 4));
    const cancelled = await api('PATCH', `/transfers/${transferId}/cancel`);
    expect([cancelled.status, cancelled.data.status]).toEqual([200, 'CANCELLED']);
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 6 });
    const dispatch = await api('PATCH', `/transfers/${transferId}/dispatch`);
    expect([dispatch.status, dispatch.body.message]).toEqual([
      400,
      'Only draft transfers can be dispatched',
    ]);

    // Sent and not yet received: recalled, its stock back at the store.
    const sent = idOf(await storeTransfer(batch, 1));
    await ok('PATCH', `/transfers/${sent}/dispatch`);
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 5 });
    const recalled = await api('PATCH', `/transfers/${sent}/cancel`);
    expect([recalled.status, recalled.data.status]).toEqual([200, 'CANCELLED']);
    expect(await storeBatch(batch.batchNumber)).toMatchObject({ availableQty: 6 });
    const again = await api('PATCH', `/transfers/${sent}/cancel`);
    expect([again.status, again.body.message]).toEqual([
      400,
      'Only a draft, or a sent transfer not yet received, can be cancelled',
    ]);
  });

  // The number defaults used to pad with lpad, which also truncates, so the 10,000th transfer or
  // production repeated an earlier number and every create failed from then on (migration
  // 20261006030000). Read-only: each column's real default is evaluated with a given sequence
  // value.
  it('document numbers keep their padding, then keep growing past it', async () => {
    const nextNumber = async (table: string, column: string, sequenceValue: number) => {
      const [row] = await rawQuery<{ expr: string }>(
        'SELECT column_default AS expr FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
        table,
        column,
      );
      const expression = (row?.expr ?? '').replace(
        /nextval\('[^']+'::regclass\)/,
        String(sequenceValue),
      );
      const [result] = await rawQuery<{ value: string }>(`SELECT ${expression} AS value`);
      return result?.value;
    };
    expect(await nextNumber('transfers', 'transfer_number', 42)).toBe('TRF0042');
    expect(await nextNumber('transfers', 'transfer_number', 9_999)).toBe('TRF9999');
    expect(await nextNumber('transfers', 'transfer_number', 10_000)).toBe('TRF10000');
    expect(await nextNumber('kitchen_productions', 'production_number', 7)).toBe('PRD0007');
    expect(await nextNumber('kitchen_productions', 'production_number', 10_000)).toBe('PRD10000');
  });

  // Sorting the number's text would put TRF10000 between TRF1000 and TRF1001; a sort by number
  // follows creation order instead, which is the numbers' own order.
  it('sorting by document number follows the numbers, not their text', async () => {
    for (const [path, field] of [
      ['/transfers', 'transferNumber'],
      ['/kitchen-productions', 'productionNumber'],
    ] as const) {
      for (const order of ['asc', 'desc'] as const) {
        const rows = items(
          await ok('GET', `${path}?page=1&limit=100&sortBy=${field}&sortOrder=${order}`),
        );
        const numbers = rows.map((row) => Number(String(row[field]).replace(/^\D+/, '')));
        const expected = [...numbers].sort((a, b) => (order === 'asc' ? a - b : b - a));
        expect(rows.length).toBeGreaterThan(0);
        expect(numbers).toEqual(expected);
      }
    }
  });

  it('counter POS: receive at a counter, bill from its stock, resend, comp, cancel and restock', async () => {
    const counter = await ok('POST', '/counters', {
      counterCode: `PC${run}`,
      counterName: `POS ${run}`,
      hospitalId: fx.hospitalId,
      posDeviceId: fx.deviceId,
      restaurantId: fx.restaurantId,
    });
    const counterId = idOf(counter);
    const menu = await ok('POST', '/restaurant-menus', {
      categoryId: fx.categoryId,
      gstPercent: 18,
      isGstInclusive: false,
      isDiscountable: true,
      itemId: fx.mrpItemId,
      price: 49.5,
      restaurantId: fx.restaurantId,
      roomPrice: 60,
      serveAt: 'BOTH',
      storeId: fx.storeId,
    });
    const menuId = idOf(menu);
    const counterQty = async () =>
      items(
        await ok('GET', `/counter-stock?itemId=${fx.mrpItemId}&locationId=${counterId}`),
      ).reduce((sum, balance) => sum + Number(balance.availableQty), 0);

    // Stock reaches the counter through a transfer the counter acknowledges.
    const batch = await stockBatch('PC', 10);
    const transfer = await ok('POST', '/transfers', {
      businessDate: today,
      destinationId: counterId,
      destinationType: 'COUNTER',
      hospitalId: fx.hospitalId,
      items: [{ ...batch, itemId: fx.mrpItemId, sentQty: 5 }],
      sourceId: fx.storeId,
      sourceType: 'STORE',
      transferDate: new Date().toISOString(),
    });
    const dispatched = await ok('PATCH', `/transfers/${idOf(transfer)}/dispatch`);
    // The Transfers list filtered to the restaurant shows what went to its counter too, and no
    // returns to the store.
    const toRestaurant = items(
      await ok(
        'GET',
        `/transfers?toRestaurantId=${fx.restaurantId}&destinationType=RESTAURANT,COUNTER&limit=100`,
      ),
    );
    expect(toRestaurant.map(idOf)).toContain(idOf(transfer));
    expect(new Set(toRestaurant.map((entry) => entry.destinationType))).toEqual(
      new Set(['COUNTER', 'RESTAURANT']),
    );
    const ack = await acknowledge(dispatched, { acceptedQty: 5, rejectedQty: 0 });
    expect(ack.status).toBe(201);
    expect(await counterQty()).toBe(5);
    expect(ledgerRows(await ledger(fx.mrpItemId, idOf(ack.data)))).toEqual([
      ['COUNTER_RECEIVE_IN', 'TRANSFER_ACKNOWLEDGEMENT', 'COUNTER', 5, 0, 5],
    ]);

    const menuFor = async (channel: string) =>
      firstOf(
        (
          (await ok('GET', `/pos/menu?counterId=${counterId}&channel=${channel}`)).items as Body[]
        ).filter((entry) => entry.id === menuId),
      );
    expect(await menuFor('COUNTER')).toMatchObject({ isOnSale: true, price: 49.5, stock: 5 });
    expect(await menuFor('ROOM')).toMatchObject({ price: 60 });

    // 2 x 49.50 + 18% = 116.82, rounded to 117. The till's prices are never used.
    const bill = {
      channel: 'COUNTER',
      clientOrderId: `bill-${run}`,
      counterId,
      lines: [{ ...batch, menuId, quantity: 2 }],
      paymentMode: 'UPI',
      paymentReference: 'TXN-1',
    };
    // A till bills only inside an open shift.
    const noShift = await api('POST', '/pos/orders', bill);
    expect([noShift.status, noShift.body.message]).toEqual([
      400,
      'Open a shift at this counter before billing.',
    ]);
    const till = await ok('POST', '/pos/shifts', { counterId, openingCash: 0 });
    const created = await api('POST', '/pos/orders', bill);
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      grandTotal: 117,
      gstTotal: 17.82,
      isComplimentary: false,
      paymentMode: 'UPI',
      roundOff: 0.18,
      // Billed at the till: straight to the kitchen.
      status: 'PREPARING',
      subtotal: 99,
    });
    // The location's invoice series with its financial year (PPG/26-27/000042); the
    // counter's first order of the day.
    expect(created.data.billNumber).toMatch(/^[^/]+\/\d{2}(-\d{2})?\/\d{6}$/);
    expect(created.data.orderNumber).toBe('0001');
    const invoiceNo = (bill: Body) => Number(String(bill.billNumber).split('/').pop());
    expect(await counterQty()).toBe(3);
    expect(ledgerRows(await ledger(fx.mrpItemId, idOf(created.data)))).toEqual([
      ['SALE_OUT', 'ORDER', 'COUNTER', 0, 2, 3],
    ]);

    // A resend (double tap, retry) returns the same bill and takes no more stock.
    const resent = await ok('POST', '/pos/orders', bill);
    expect(idOf(resent)).toBe(idOf(created.data));
    expect(await counterQty()).toBe(3);

    const oversold = await api('POST', '/pos/orders', {
      ...bill,
      clientOrderId: `over-${run}`,
      lines: [{ ...batch, menuId, quantity: 4 }],
    });
    expect(oversold.status).toBe(400);
    expect(String(oversold.body.message)).toMatch(/^Only 3 of /);

    const noReason = await api('POST', '/pos/orders', {
      ...bill,
      clientOrderId: `comp0-${run}`,
      isComplimentary: true,
      paymentMode: undefined,
    });
    expect(noReason.status).toBe(400);
    const comp = await ok('POST', '/pos/orders', {
      ...bill,
      clientOrderId: `comp-${run}`,
      complimentaryReason: 'Duty doctor',
      isComplimentary: true,
      lines: [{ ...batch, menuId, quantity: 1 }],
      paymentMode: undefined,
    });
    expect(comp).toMatchObject({ isComplimentary: true, paymentMode: null });
    // Failed bills use no number: the next bill is the counter's next order. A complimentary bill
    // is an in-house consumption slip, numbered in its own IHC series (the user, 2026-12-03), so
    // it takes no tax invoice number.
    expect(comp.billNumber).toBe(
      billNumber(
        `IHC${String(created.data.billNumber).split('/')[0]}`,
        financialYear(new Date()),
        invoiceNo(comp),
      ),
    );
    expect(invoiceNo(comp)).toBeGreaterThan(0);
    // Its order number too is counted apart from paid bills (the user, 2026-12-27).
    expect(comp.orderNumber).toBe('0001');
    expect(await counterQty()).toBe(2);

    const cancelled = await api('PATCH', `/pos/orders/${idOf(created.data)}/cancel`, {
      reason: 'Wrong item',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.data).toMatchObject({ cancelReason: 'Wrong item', status: 'CANCELLED' });
    expect(await counterQty()).toBe(4);
    expect(ledgerRows(await ledger(fx.mrpItemId, idOf(created.data)))).toEqual(
      expect.arrayContaining([['SALE_CANCEL_IN', 'ORDER', 'COUNTER', 2, 0, 4]]),
    );
    const twice = await api('PATCH', `/pos/orders/${idOf(created.data)}/cancel`, { reason: 'x' });
    expect(twice.status).toBe(409);

    // Counter shifts (the user's old app, 2026-12-17): the list numbers each shift. Its handover
    // shows ready-made items only (2026-12-29; shift-review.int.spec.ts), so not this MRP one.
    const listed = firstOf(
      (
        (await ok('GET', `/pos/shift-stock?hospitalId=${fx.hospitalId}`)) as unknown as Body[]
      ).filter((shift) => shift.id === idOf(till)),
    );
    expect(String(listed.shiftNumber)).toMatch(/^SHIFT-\d{6}-\d{4,}$/);
    expect(listed).toMatchObject({ closedAt: null, reviewedAt: null, reviewedByName: null });
    const report = await ok('GET', `/pos/shift-stock/${idOf(till)}`);
    expect(report.shiftNumber).toBe(listed.shiftNumber);
    expect((report.rows as Body[]).map((row) => row.itemId)).not.toContain(fx.mrpItemId);
    // The operator opened the shift signed in, and has not signed out since.
    expect(report.sessions).toEqual([
      expect.objectContaining({ endsAt: null, startsAt: listed.openedAt }),
    ]);
    // A transfer to the counter now names the shift it was received in, for its memo.
    expect(await ok('GET', `/transfers/${idOf(transfer)}`)).toMatchObject({ shift: null });

    expect(await ok('GET', `/pos/summary?counterId=${counterId}`)).toMatchObject({
      bills: 0,
      cancelled: { amount: 117, count: 1 },
      complimentary: { count: 1 },
      sales: 0,
    });
    expect(items(await ok('GET', `/pos/orders?counterId=${counterId}`))).toHaveLength(2);
    expect(
      items(await ok('GET', `/pos/orders?counterId=${counterId}&isComplimentary=true`)),
    ).toHaveLength(1);

    // Staff discount: the restaurant's Employee Discount rule for the employee's level, off the
    // value before GST.
    for (const [employmentType, discountPercent] of [
      ['ON_ROLL', 10],
      ['OUTSOURCED', 5],
    ] as const) {
      await ok('POST', '/employee-discounts', {
        discountPercent,
        employmentType,
        name: `Staff ${employmentType} ${run}`,
        restaurantId: fx.restaurantId,
      });
    }
    await ok('POST', '/employees', {
      employeeCode: `E${run}`,
      employeeName: 'Staff Member',
      employmentType: 'ON_ROLL',
      hospitalId: fx.hospitalId,
    });
    expect(await ok('GET', `/pos/employee?counterId=${counterId}&code=e${run}`)).toMatchObject({
      discountPercent: 10,
      employmentType: 'ON_ROLL',
    });

    // 49.50 - 10% = 44.55, GST 2 x 4.01 = 8.02, 52.57 -> 53.
    const staffBill = await ok('POST', '/pos/orders', {
      ...bill,
      clientOrderId: `staff-${run}`,
      employeeCode: `E${run}`,
      employeeToken: await staffToken(rawQuery, `E${run}`, fx.restaurantId),
      lines: [{ ...batch, menuId, quantity: 1 }],
    });
    expect(staffBill).toMatchObject({
      discountPercent: 10,
      discountTotal: 4.95,
      grandTotal: 53,
      gstTotal: 8.02,
      subtotal: 49.5,
    });
    expect((staffBill.lines as Body[])[0]).toMatchObject({
      discountAmount: 4.95,
      taxableAmount: 44.55,
    });

    const unknown = await api('POST', '/pos/orders', {
      ...bill,
      clientOrderId: `nobody-${run}`,
      employeeCode: 'NOBODY',
    });
    expect([unknown.status, unknown.body.message]).toEqual([
      400,
      'No active employee with ID NOBODY.',
    ]);

    // Staff get their discount at every Max location: a cashier who sees only this location
    // still finds an employee registered at another one; nothing else widens.
    const [elsewhere] = await rawQuery<{ id: string }>(
      `INSERT INTO hospitals (id, hospital_code, hospital_name, updated_at)
       VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
      `OT${run}`.toUpperCase(),
      `Other ${run}`,
    );
    await rawQuery(
      `INSERT INTO employees (id, employee_code, employee_name, employment_type, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1, 'Elsewhere Staff', 'OUTSOURCED', $2::uuid, now())`,
      `X${run}`.toUpperCase(),
      elsewhere!.id,
    );
    const [cashier] = await rawQuery<{ id: string; sessionVersion: number }>(
      `INSERT INTO users (id, employee_code, name, mobile, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1, 'Test Cashier', $2, $3::uuid, now())
       RETURNING id, session_version AS "sessionVersion"`,
      `C${run}`.toUpperCase(),
      `7${String(Date.now()).slice(-9)}`,
      fx.hospitalId,
    );
    await rawQuery(
      `INSERT INTO user_roles (id, user_id, role_id, updated_at)
       SELECT gen_random_uuid(), $1::uuid, id, now() FROM roles WHERE name = 'POS Operator'`,
      cashier!.id,
    );
    await rawQuery(
      `INSERT INTO user_hospitals (id, user_id, hospital_id, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, now())`,
      cashier!.id,
      fx.hospitalId,
    );
    // The cashier works this run's till: listed on it, they typed its computer's name there.
    await listOnTill({ rawQuery }, tillKey, cashier!.id);
    const admin = token;
    token = signFor(cashier!);
    try {
      await ok('POST', '/pos/till', { computerName: `STOCK-TILL-${run}` });
      expect(await ok('GET', `/pos/employee?counterId=${counterId}&code=X${run}`)).toMatchObject({
        discountPercent: 5,
        employeeName: 'Elsewhere Staff',
      });
      // Everything else stays limited to the cashier's own location.
      expect((await api('GET', `/pos/orders?hospitalId=${elsewhere!.id}`)).status).toBe(403);
      // A cashier bills room orders, but only an approver may make a meal complimentary.
      const comp = await api('POST', '/pos/orders', {
        channel: 'COUNTER',
        clientOrderId: `cashier-comp-${run}`,
        complimentaryReason: 'Duty doctor',
        counterId,
        isComplimentary: true,
        lines: [{ menuId: randomUUID(), quantity: 1 }],
      });
      expect(comp.status).toBe(403);
      expect(String(comp.body.message)).toMatch(/complimentary/);
    } finally {
      token = admin;
    }
    // One open shift per user: close this till so the next tests can open their own.
    await ok('PATCH', `/pos/shifts/${idOf(till)}/end`, { countedCash: 0, handover: false });
  });

  it("every stock screen reads back its location's stock: levels, movements, balances, ledgers", async () => {
    const read = async (path: string) => {
      const response = await api('GET', path);
      expect(response.status, path).toBe(200);
      return response.data;
    };
    const has = (rows: Body[], match: Body) =>
      rows.some((row) => Object.entries(match).every(([key, value]) => row[key] === value));

    // The store: its items against their days of cover, and what came in and went out per day.
    const storeLevels = await read(
      `/store-stock/levels?hospitalId=${fx.hospitalId}&storeId=${fx.storeId}`,
    );
    expect([typeof storeLevels.lowCoverDays, typeof storeLevels.windowDays]).toEqual([
      'number',
      'number',
    ]);
    expect(has(items(storeLevels), { itemId: fx.mrpItemId, storeId: fx.storeId })).toBe(true);
    const moves = await read(
      `/store-stock/movements?storeId=${fx.storeId}&itemId=${fx.mrpItemId}&days=7`,
    );
    const days = moves.days as Body[];
    expect(days).toHaveLength(7);
    // Received by GRN and sent out by transfer, all within the week.
    expect(days.reduce((sum, day) => sum + Number(day.qtyIn), 0)).toBeGreaterThan(0);
    expect(days.reduce((sum, day) => sum + Number(day.qtyOut), 0)).toBeGreaterThan(0);
    expect((await api('GET', '/store-stock/movements?days=0')).status).toBe(400);
    expect((await api('GET', '/store-stock/movements?days=91')).status).toBe(400);

    // The restaurant: what transfers credited, its ledger, and its items' cover.
    const at = `hospitalId=${fx.hospitalId}&locationId=${fx.restaurantId}`;
    expect(
      has(items(await read(`/restaurant-stock?${at}&itemId=${fx.mrpItemId}`)), {
        itemId: fx.mrpItemId,
      }),
    ).toBe(true);
    expect(
      items(await read(`/restaurant-stock-ledgers?${at}&itemId=${fx.mrpItemId}`)).length,
    ).toBeGreaterThan(0);
    expect(has(items(await read(`/restaurant-stock/levels?${at}`)), { itemId: fx.mrpItemId })).toBe(
      true,
    );

    // The kitchen: production posted there, then sent on.
    const kitchen = `hospitalId=${fx.hospitalId}&locationId=${fx.kitchenId}`;
    expect(Array.isArray(items(await read(`/kitchen-stock?${kitchen}`)))).toBe(true);
    expect(items(await read(`/kitchen-stock-ledgers?${kitchen}`)).length).toBeGreaterThan(0);

    // The counters: received there and billed from.
    const counters = `hospitalId=${fx.hospitalId}&itemId=${fx.mrpItemId}`;
    expect(items(await read(`/counter-stock?${counters}`)).length).toBeGreaterThan(0);
    expect(items(await read(`/counter-stock-ledgers?${counters}`)).length).toBeGreaterThan(0);
    expect(
      has(items(await read(`/counter-stock/levels?hospitalId=${fx.hospitalId}`)), {
        itemId: fx.mrpItemId,
      }),
    ).toBe(true);
  });

  // The user, 2026-12-29: Distribute stock shows the chosen restaurant's items only.
  it("kitchen stock of one restaurant's menu only", async () => {
    const restaurantId = idOf(
      await ok('POST', '/restaurants', {
        hospitalId: fx.hospitalId,
        restaurantName: `Menu stock ${run}`,
      }),
    );
    const itemId = idOf(await ok('POST', '/items', { itemName: `Menu Stock ${run}`, type: 'VEG' }));
    await ok('POST', '/kitchen-items', {
      categoryId: fx.categoryId,
      itemId,
      kitchenId: fx.kitchenId,
    });
    const production = await ok('POST', '/kitchen-productions', {
      businessDate: today,
      hospitalId: fx.hospitalId,
      items: [{ itemId, producedQty: 2, wastageQty: 0 }],
      kitchenId: fx.kitchenId,
      productionDate: new Date().toISOString(),
    });
    await ok('PATCH', `/kitchen-productions/${idOf(production)}/post`);
    const onMenu = async () =>
      (
        (await ok(
          'GET',
          `/kitchen-stock?hospitalId=${fx.hospitalId}&businessDate=${today}&menuRestaurantId=${restaurantId}`,
        )) as { items: Body[] }
      ).items.map((row) => row.itemId);

    // Add stock asks for the location's items on a menu: one no till can sell is not among them.
    const toAdd = async () =>
      (
        (await ok(
          'GET',
          `/kitchen-items?hospitalId=${fx.hospitalId}&itemId=${itemId}&onMenu=true`,
        )) as {
          items: Body[];
        }
      ).items.map((row) => row.itemId);

    expect(await onMenu()).toEqual([]);
    expect(await toAdd()).toEqual([]);
    const menu = await ok('POST', '/restaurant-menus', {
      categoryId: fx.categoryId,
      gstPercent: 5,
      itemId,
      kitchenId: fx.kitchenId,
      price: 10,
      restaurantId,
      roomPrice: 12,
    });
    expect(await onMenu()).toEqual([itemId]);
    expect(await toAdd()).toEqual([itemId]);

    // Kitchen → Current stock: the restaurant's items from its menu at 0, then what its counters
    // hold, days added up.
    const current = async () =>
      (
        (await ok('GET', `/kitchen-stock/restaurants?hospitalId=${fx.hospitalId}`)) as {
          items: Body[];
          restaurants: Body[];
        }
      ).items
        .filter((row) => row.restaurantId === restaurantId)
        .map((row) => [row.itemId, row.quantity]);
    expect(await current()).toEqual([[itemId, 0]]);
    const counterId = idOf(
      await ok('POST', '/counters', {
        counterCode: `CS${run}`,
        counterName: `Current ${run}`,
        hospitalId: fx.hospitalId,
        restaurantId,
      }),
    );
    for (const [day, qty] of [
      ['2026-12-01', 3],
      ['2026-12-02', 4],
    ] as const) {
      await rawQuery(
        `INSERT INTO stock_balances (stock_balance_id, hospital_id, location_type, location_id,
           item_id, item_type, business_date, available_qty, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, 'COUNTER', $2::uuid, $3::uuid, 'READYMADE', $4::date, $5::numeric, now())`,
        fx.hospitalId,
        counterId,
        itemId,
        day,
        qty,
      );
    }
    expect(await current()).toEqual([[itemId, 7]]);
    // Taken off the menu: not sent there any more.
    await ok('DELETE', `/restaurant-menus/${idOf(menu)}`);
    expect(await onMenu()).toEqual([]);
    // What is still at its counter is still its stock.
    expect(await current()).toEqual([[itemId, 7]]);
  });

  it('shifts: count the cash, hand over, close; a closed day bills on the next one', async () => {
    const counterId = idOf(
      await ok('POST', '/counters', {
        counterCode: `SH${run}`,
        counterName: `Shift ${run}`,
        hospitalId: fx.hospitalId,
        posDeviceId: fx.deviceId,
        restaurantId: fx.restaurantId,
      }),
    );
    // The counter POS test put this item on the restaurant's menu; this counter holds a batch of
    // it, which the till sells by.
    const shelf = await stockCounter({ rawQuery }, counterId, fx.mrpItemId, `SH-${run}`, 50);
    const menuId = idOf(
      firstOf(
        (
          (await ok('GET', `/pos/menu?counterId=${counterId}&channel=COUNTER`)).items as Body[]
        ).filter((entry) => entry.itemId === fx.mrpItemId),
      ),
    );
    const bill = (name: string, paymentMode = 'CASH') =>
      api('POST', '/pos/orders', {
        channel: 'COUNTER',
        clientOrderId: `shift-${name}-${run}`,
        counterId,
        lines: [{ ...shelf, menuId, quantity: 1 }],
        paymentMode,
        ...(paymentMode === 'CASH' ? {} : { paymentReference: 'TXN-S' }),
      });
    const shiftState = async () =>
      ((await ok('GET', '/pos/counters')) as unknown as Body[]).find(
        (counter) => counter.id === counterId,
      )?.shift as Body;

    const first = await ok('POST', '/pos/shifts', { counterId, openingCash: 500 });
    expect(first).toMatchObject({ openingCash: 500, status: 'OPEN', takenOverFromId: null });
    expect((await api('POST', '/pos/shifts', { counterId, openingCash: 0 })).status).toBe(409);
    expect((await shiftState()).open).toMatchObject({ id: idOf(first) });

    // 49.50 + 18% = 58.41 -> 59 each; only the cash one is in the till.
    const cashBill = await bill('cash');
    expect(cashBill.data.grandTotal).toBe(59);
    expect((await bill('upi', 'UPI')).status).toBe(201);

    const handed = await ok('PATCH', `/pos/shifts/${idOf(first)}/end`, {
      countedCash: 550,
      handover: true,
    });
    expect(handed).toMatchObject({ countedCash: 550, expectedCash: 559, status: 'HANDED_OVER' });
    expect(handed.summary).toMatchObject({ bills: 2, sales: 118 });
    expect(
      (
        await api('PATCH', `/pos/shifts/${idOf(first)}/end`, {
          countedCash: 0,
          handover: false,
        })
      ).status,
    ).toBe(409);
    expect(await shiftState()).toMatchObject({ handover: { id: idOf(first) }, open: null });

    // The next cashier takes the handover on.
    const second = await ok('POST', '/pos/shifts', { counterId, openingCash: 550 });
    expect(second.takenOverFromId).toBe(idOf(first));
    expect((await shiftState()).handover).toBeNull();
    expect((await api('POST', '/pos/day-closes', { counterId })).status).toBe(409);
    await ok('PATCH', `/pos/shifts/${idOf(second)}/end`, { countedCash: 550, handover: false });

    const closed = await ok('POST', '/pos/day-closes', { counterId });
    const summary = await ok('GET', `/pos/summary?counterId=${counterId}`);
    expect(closed.businessDate).toBe(summary.date);
    expect(summary.dayClose).not.toBeNull();
    expect((summary.shifts as Body[]).map((shift) => shift.status)).toEqual([
      'HANDED_OVER',
      'CLOSED',
    ]);
    expect((await api('POST', '/pos/day-closes', { counterId })).status).toBe(409);
    expect((await shiftState()).dayClosed).toBe(true);

    // After the day is closed: its bills are final, and new ones go on the next day.
    const cancelClosed = await api('PATCH', `/pos/orders/${idOf(cashBill.data)}/cancel`, {
      reason: 'x',
    });
    expect(cancelClosed.status).toBe(409);
    const third = await ok('POST', '/pos/shifts', { counterId, openingCash: 0 });
    const nextDay = await bill('next');
    expect(String(nextDay.data.businessDate).slice(0, 10)).toBe(
      new Date(Date.parse(String(summary.date)) + 86_400_000).toISOString().slice(0, 10),
    );
    await ok('PATCH', `/pos/shifts/${idOf(third)}/end`, { countedCash: 59, handover: false });
  });

  it('online UPI: the server prices it, the bill must match it, and it pays one bill only', async () => {
    const counterId = idOf(
      await ok('POST', '/counters', {
        counterCode: `OP${run}`,
        counterName: `Online ${run}`,
        hospitalId: fx.hospitalId,
        posDeviceId: fx.deviceId,
        restaurantId: fx.restaurantId,
      }),
    );
    const menuId = idOf(
      firstOf(
        (
          (await ok('GET', `/pos/menu?counterId=${counterId}&channel=COUNTER`)).items as Body[]
        ).filter((entry) => entry.itemId === fx.mrpItemId),
      ),
    );
    const shelf = await stockCounter({ rawQuery }, counterId, fx.mrpItemId, `OP-${run}`, 50);
    const draft = { channel: 'COUNTER', counterId, lines: [{ ...shelf, menuId, quantity: 1 }] };
    const shift = await ok('POST', '/pos/shifts', { counterId, openingCash: 0 });
    const providers = (await ok(
      'GET',
      `/pos/online-payments/providers/${counterId}`,
    )) as unknown as string[];

    // A real sandbox round trip when Razorpay test keys are set: link made, still unpaid, let go.
    if (providers.includes('RAZORPAY')) {
      const started = await ok('POST', '/pos/online-payments', { ...draft, provider: 'RAZORPAY' });
      expect(started).toMatchObject({ amount: 59, provider: 'RAZORPAY', status: 'PENDING' });
      expect(String(started.paymentUrl)).toMatch(/^https:\/\//);
      expect((await ok('GET', `/pos/online-payments/${idOf(started)}`)).status).toBe('PENDING');
      expect((await ok('POST', `/pos/online-payments/${idOf(started)}/cancel`, {})).status).toBe(
        'CANCELLED',
      );
    }

    // A paid one, as the provider would report it.
    const [paid] = await rawQuery<{ id: string }>(
      `INSERT INTO online_payments (id, hospital_id, counter_id, provider, status, amount, provider_ref,
         payment_url, paid_reference, paid_at, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'RAZORPAY', 'PAID', 59, $3, 'https://rzp.io/x',
         'pay_test_1', now(), now()) RETURNING id`,
      fx.hospitalId,
      counterId,
      `plink_${run}`,
    );
    const billWith = (name: string, quantity: number) =>
      api('POST', '/pos/orders', {
        ...draft,
        clientOrderId: `online-${name}-${run}`,
        lines: [{ ...shelf, menuId, quantity }],
        onlinePaymentId: paid!.id,
        paymentMode: 'UPI',
        paymentReference: 'TXN-1',
      });

    const tooMuch = await billWith('two', 2);
    expect(tooMuch.status).toBe(409);
    expect(String(tooMuch.body.message)).toMatch(
      /^₹59.00 was paid, but the bill now comes to ₹117.00/,
    );
    const billed = await billWith('one', 1);
    expect(billed.status).toBe(201);
    expect(billed.data).toMatchObject({
      grandTotal: 59,
      paymentMode: 'UPI',
      paymentReference: 'pay_test_1',
    });
    expect((await billWith('again', 1)).status).toBe(409);
    await ok('PATCH', `/pos/shifts/${idOf(shift)}/end`, { countedCash: 0, handover: false });
  });

  // Dates are kept as UTC calendar days whatever the server's zone: these used to land a day early
  // east of UTC (Bugs found in notes/OPTIMIZE-PROGRESS.md).
  describe('on a server east of UTC', () => {
    async function inKolkata(check: () => Promise<void>) {
      process.env.TZ = 'Asia/Kolkata';
      try {
        await check();
      } finally {
        process.env.TZ = 'UTC';
      }
    }

    it('stock filters by expiry date find the batch received with that date', () =>
      inKolkata(async () => {
        const batch = await stockBatch('ISF', 2);
        const found = await ok(
          'GET',
          `/stock-balances?itemId=${fx.mrpItemId}&expiryDate=${day(60)}&locationType=STORE&limit=100`,
        );
        expect(items(found).map((b) => b.batchNumber)).toContain(batch.batchNumber);
        const summary = await ok(
          'GET',
          `/store-stock/summary?itemId=${fx.mrpItemId}&expiryDate=${day(60)}&locationType=STORE&limit=100`,
        );
        expect(items(summary)).toHaveLength(1);
      }));

    it('ready-made stock received at a restaurant keeps the transfer business date', () =>
      inKolkata(async () => {
        const production = await ok('POST', '/kitchen-productions', {
          businessDate: today,
          hospitalId: fx.hospitalId,
          items: [{ itemId: fx.readyItemId, producedQty: 5 }],
          kitchenId: fx.kitchenId,
          productionDate: new Date().toISOString(),
        });
        await ok('PATCH', `/kitchen-productions/${idOf(production)}/post`);
        const draft = await ok('POST', '/transfers', {
          businessDate: today,
          destinationId: fx.restaurantId,
          destinationType: 'RESTAURANT',
          hospitalId: fx.hospitalId,
          items: [{ itemId: fx.readyItemId, sentQty: 2 }],
          sourceId: fx.kitchenId,
          sourceType: 'KITCHEN',
          transferDate: new Date().toISOString(),
        });
        const transfer = await ok('PATCH', `/transfers/${idOf(draft)}/dispatch`);
        await acknowledge(transfer, { acceptedQty: 2, rejectedQty: 0 });
        const dates = (await balances(fx.readyItemId, 'RESTAURANT'))
          .filter((b) => b.locationId === fx.restaurantId)
          .map((b) => String(b.businessDate).slice(0, 10));
        expect(dates).toEqual([today]);
      }));

    it('an item price keeps the effective dates it was saved with', () =>
      inKolkata(async () => {
        const price = await ok('POST', '/item-prices', {
          effectiveFrom: day(5),
          effectiveTo: day(40),
          hospitalId: fx.hospitalId,
          isTaxInclusive: false,
          itemId: fx.mrpItemId,
          price: 25,
          rateType: 'STAFF',
        });
        expect(String(price.effectiveFrom).slice(0, 10)).toBe(day(5));
        expect(String(price.effectiveTo).slice(0, 10)).toBe(day(40));
      }));
  });
});
