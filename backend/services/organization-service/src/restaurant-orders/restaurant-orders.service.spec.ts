import { strict as assert } from 'node:assert';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { test } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import { RestaurantOrdersService } from './restaurant-orders.service';

interface OrderRow {
  channel: 'COUNTER' | 'ROOM' | null;
  /** A Pay later bill's: when its payment was collected (null while due). */
  collectedAt?: Date | null;
  counterId?: string | null;
  /** The steward's latest payment on their Pine Labs machine. */
  machinePaymentId?: string | null;
  paymentMode?: 'CASH' | 'PAY_LATER' | null;
  /** The Pine Labs machine a Pay later bill's steward collects it on. */
  stewardMachineId?: string | null;
  /** Set on a room order the guest placed on their phone: their page shows it as a QR. */
  deliveryCode?: string | null;
  status: 'CANCELLED' | 'COLLECTED' | 'PLACED' | 'PREPARING' | 'READY';
  stewardId: string | null;
}

/** Pine Labs' Plutus is set up: stewards may be given a location's card machines. */
const plutus = new ConfigService({ PINELABS_BASE_URL: 'https://plutus.example.test/V1' });

/**
 * One order, and one steward (a Delivery Operator, steward-1) at its location. matches: rows a
 * conditional write finds (0: someone else changed the order since it was read).
 */
function setUp(
  row: Partial<OrderRow> = {},
  matches = 1,
  /** The location's card machines, as POS & payment machines keeps them. */
  machines: Array<Record<string, unknown>> = [],
) {
  const order: OrderRow = { channel: 'ROOM', status: 'PLACED', stewardId: null, ...row };
  const updates: Array<Record<string, unknown>> = [];
  const conditions: Array<Record<string, unknown>> = [];
  const queries: Array<Record<string, unknown>> = [];
  /** What a findMany returns (the steward's list). */
  const listed: unknown[] = [];
  /** Each count's where. */
  const counted: Array<Record<string, unknown>> = [];
  const prisma = {
    paymentMachine: { findMany: () => Promise.resolve(machines) },
    // Orders pushed with a restaurant's own order key.
    posDevice: { findFirst: () => Promise.resolve(null) },
    restaurant: {
      findFirst: () =>
        Promise.resolve({
          closingTime: null,
          counters: [],
          hospital: { hospitalName: 'Patparganj' },
          hospitalId: 'hospital-1',
          id: 'restaurant-1',
          isActive: true,
          location: null,
          offline: false,
          open24x7: true,
          openingTime: null,
          restaurantName: 'Ppg Main Restaurant',
        }),
    },
    restaurantOrder: {
      findFirst: () =>
        Promise.resolve({
          acceptedAt: null,
          grandTotal: 150,
          hospitalId: 'hospital-1',
          source: 'QR',
          ...order,
        }),
      // Read back after saving, as saved.
      findFirstOrThrow: () => Promise.resolve({ id: 'order-1', ...order, ...updates.at(-1) }),
      findMany: ({ where }: { where: Record<string, unknown> }) => {
        queries.push(where);
        return Promise.resolve(listed);
      },
      count: ({ where }: { where: Record<string, unknown> }) => {
        counted.push(where);
        return Promise.resolve(37);
      },
      findUnique: () => Promise.resolve({ status: order.status }),
      findUniqueOrThrow: () => Promise.resolve({ id: 'order-1', ...order, ...updates.at(-1) }),
      update: ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return Promise.resolve(data);
      },
      updateMany: ({
        data,
        where,
      }: {
        data: Record<string, unknown>;
        where: Record<string, unknown>;
      }) => {
        updates.push(data);
        conditions.push(where);
        return Promise.resolve({ count: matches });
      },
      upsert: ({ update }: { update: Record<string, unknown> }) => {
        updates.push(update);
        return Promise.resolve({ id: 'order-1', ...order, ...update });
      },
    },
    timeSlot: { findMany: () => Promise.resolve([]) },
    user: {
      findFirst: () => Promise.resolve({ id: 'steward-1' }),
      // A Delivery Operator at the order's location, also given a second one.
      findMany: () =>
        Promise.resolve([
          {
            assignedHospitals: [{ hospitalId: 'hospital-2' }],
            employeeCode: 'EMP221',
            hospitalId: 'hospital-1',
            id: 'steward-1',
            name: 'Kunal',
          },
        ]),
    },
  };
  const service = new RestaurantOrdersService(
    { record: () => Promise.resolve() } as unknown as AuditLogService,
    prisma as unknown as PrismaService,
    plutus,
  );

  return { conditions, counted, listed, queries, service, updates };
}

const admin = { actorId: 'admin' };

test('a steward takes room orders to the room; a counter order is picked up and gets none', async () => {
  const room = setUp({ channel: 'ROOM' });
  await room.service.setSteward('order-1', 'steward-1', admin);
  assert.equal(room.updates[0]?.stewardId, 'steward-1');

  const counter = setUp({ channel: 'COUNTER' });
  await assert.rejects(
    counter.service.setSteward('order-1', 'steward-1', admin),
    (error) => error instanceof ConflictException && /picked up at the counter/.test(error.message),
  );
  assert.equal(counter.updates.length, 0);

  // Taking one off is always allowed: a steward given to a counter order before this rule.
  await counter.service.setSteward('order-1', null, admin);
  assert.equal(counter.updates[0]?.stewardId, null);
});

test('a room order is marked delivered only once a steward has it; a counter order needs none', async () => {
  const unassigned = setUp({ channel: 'ROOM', status: 'READY' });
  await assert.rejects(
    unassigned.service.setStatus('order-1', 'COLLECTED', admin),
    (error) => error instanceof ConflictException && /steward/.test(error.message),
  );
  assert.equal(unassigned.updates.length, 0);

  const assigned = setUp({ channel: 'ROOM', status: 'READY', stewardId: 'steward-1' });
  await assigned.service.setStatus('order-1', 'COLLECTED', admin);
  assert.equal(assigned.updates[0]?.status, 'COLLECTED');

  const counter = setUp({ channel: 'COUNTER', status: 'READY' });
  await counter.service.setStatus('order-1', 'COLLECTED', admin);
  assert.equal(counter.updates[0]?.status, 'COLLECTED');
});

test('a steward sees the room orders given to them, and marks only their own delivered', async () => {
  const { queries, service, updates } = setUp({ status: 'READY', stewardId: 'steward-1' });

  await service.myDeliveries('steward-1');
  assert.equal(queries[0]?.channel, 'ROOM');
  // Theirs still to take, theirs delivered today, and those they gave back today.
  const asked = JSON.stringify(queries[0]?.OR);
  assert.match(asked, /"stewardId":"steward-1","status":\{"in":\["PLACED","PREPARING","READY"\]\}/);
  assert.match(asked, /"stewardId":"steward-1","status":"COLLECTED","deliveredAt"/);
  assert.match(asked, /"undeliveredBy":"steward-1","undeliveredAt"/);

  // Someone else's order is not theirs to hand over: it is not even found.
  await assert.rejects(
    service.markDelivered('order-1', undefined, { actorId: 'steward-2' }),
    NotFoundException,
  );
  assert.equal(updates.length, 0);

  await service.markDelivered('order-1', undefined, { actorId: 'steward-1' });
  assert.equal(updates[0]?.status, 'COLLECTED');

  // Still in the kitchen: nothing to hand over yet.
  const cooking = setUp({ status: 'PREPARING', stewardId: 'steward-1' });
  await assert.rejects(
    cooking.service.markDelivered('order-1', undefined, { actorId: 'steward-1' }),
    (error) => error instanceof ConflictException && /not ready/.test(error.message),
  );
});

test("a phone order is delivered only with the guest's code, scanned from their QR or typed", async () => {
  const steward = { actorId: 'steward-1' };
  const phone = setUp({ deliveryCode: '482913', status: 'READY', stewardId: 'steward-1' });

  await assert.rejects(
    phone.service.markDelivered('order-1', undefined, steward),
    (error) => error instanceof ConflictException && /Scan the guest’s QR/.test(error.message),
  );
  await assert.rejects(
    phone.service.markDelivered('order-1', '000000', steward),
    (error) => error instanceof ConflictException && /doesn’t match/.test(error.message),
  );
  assert.equal(phone.updates.length, 0);

  await phone.service.markDelivered('order-1', '482913', steward);
  assert.equal(phone.updates[0]?.status, 'COLLECTED');

  // A room order rung up at the till has no code: Delivered as before.
  const till = setUp({ status: 'READY', stewardId: 'steward-1' });
  await till.service.markDelivered('order-1', undefined, steward);
  assert.equal(till.updates[0]?.status, 'COLLECTED');
});

test("the steward's list says which orders need the guest's code, never the code itself", async () => {
  const { listed, service } = setUp();
  listed.push(
    { deliveryCode: '482913', id: 'order-1', restaurant: { restaurantName: 'Cafe' } },
    { deliveryCode: null, id: 'order-2', restaurant: { restaurantName: 'Cafe' } },
  );

  const [phone, till] = await service.myDeliveries('steward-1');
  assert.equal(phone?.needsCode, true);
  assert.equal(till?.needsCode, false);
  assert.equal(JSON.stringify([phone, till]).includes('482913'), false);
});

test('a steward who could not deliver gives the order back with why, for someone to give it again', async () => {
  const { conditions, service, updates } = setUp({ status: 'READY', stewardId: 'steward-1' });

  // Someone else's order is not theirs to give back.
  await assert.rejects(
    service.notDelivered('order-1', 'Patient discharged', { actorId: 'steward-2' }),
    NotFoundException,
  );
  assert.equal(updates.length, 0);

  await service.notDelivered('order-1', 'Patient discharged', { actorId: 'steward-1' });
  assert.equal(updates[0]?.stewardId, null);
  assert.equal(updates[0]?.stewardAssignedAt, null);
  assert.equal(updates[0]?.undeliveredReason, 'Patient discharged');
  assert.equal(updates[0]?.undeliveredBy, 'steward-1');
  assert.ok(updates[0]?.undeliveredAt instanceof Date);
  // Only while it is still theirs and not handed over or cancelled.
  assert.equal(conditions[0]?.stewardId, 'steward-1');

  const delivered = setUp({ status: 'COLLECTED', stewardId: 'steward-1' });
  await assert.rejects(
    delivered.service.notDelivered('order-1', 'Patient refused it', { actorId: 'steward-1' }),
    (error) => error instanceof ConflictException && /already delivered/.test(error.message),
  );

  // Changed meanwhile (taken off them, or delivered on another screen): nothing is undone.
  const raced = setUp({ status: 'READY', stewardId: 'steward-1' }, 0);
  await assert.rejects(
    raced.service.notDelivered('order-1', 'Patient not in room', { actorId: 'steward-1' }),
    ConflictException,
  );
});

test('giving an order to a steward again clears why the last one could not deliver it', async () => {
  const { service, updates } = setUp({ status: 'READY' });

  await service.setSteward('order-1', 'steward-1', admin);
  assert.equal(updates[0]?.undeliveredReason, null);
  assert.equal(updates[0]?.undeliveredAt, null);
  assert.equal(updates[0]?.undeliveredBy, null);
});

test('the pickup TV board leaves room and table orders off: nobody collects them at the counter', async () => {
  const { queries, service } = setUp();

  await service.board('restaurant-1', 'board-token');

  // Orders with no channel (sent by other apps) stay on the board.
  assert.deepEqual(queries[0]?.OR, [{ channel: null }, { channel: { notIn: ['ROOM', 'TABLE'] } }]);
});

test('the kitchen printer gets each order of the last hour as its KOT: what to cook and where, never who paid', async () => {
  const { listed, queries, service } = setUp();
  listed.push({
    bedNumber: 'B2',
    billNumber: 'PPG/26-27/000008',
    businessDate: new Date('2026-12-04T00:00:00Z'),
    counter: { counterName: 'Till 1' },
    createdBy: 'steward-1',
    hospital: { billPrefix: 'MAXPPG', hospitalCode: 'MAX-04' },
    id: 'order-1',
    instructions: 'Less oil',
    items: [
      { name: 'Veg thali', note: 'No onion', quantity: 2 },
      { name: 'Chai', quantity: 1 },
    ],
    orderNumber: '0007',
    placedAt: new Date('2026-12-04T06:30:00Z'),
    roomNumber: '204',
    tableName: null,
  });

  const feed = await service.kitchenTickets('restaurant-1', 'printer-token');

  assert.equal(feed.restaurantName, 'Ppg Main Restaurant');
  assert.deepEqual(feed.tickets, [
    {
      bedNumber: 'B2',
      billNumber: 'PPG/26-27/000008',
      cashierCode: 'EMP221',
      // The restaurant's name, never the counter's.
      counter: { counterName: 'Ppg Main Restaurant' },
      id: 'order-1',
      instructions: 'Less oil',
      kotNumber: 'PPG/261204/0007',
      lines: [
        { itemName: 'Veg thali', note: 'No onion', quantity: 2 },
        { itemName: 'Chai', note: null, quantity: 1 },
      ],
      orderNumber: '0007',
      placedAt: '2026-12-04T06:30:00.000Z',
      roomNumber: '204',
      tableName: null,
    },
  ]);
  // Every channel is cooked (till, kiosk, QR, room, table), but not a cancelled order.
  assert.equal(queries[0]?.restaurantId, 'restaurant-1');
  assert.deepEqual(queries[0]?.status, { not: 'CANCELLED' });
});

test('the kitchen printer needs its secret: no link, no tickets', async () => {
  const { service } = setUp();

  await assert.rejects(
    service.kitchenTickets('restaurant-1', undefined),
    (error: unknown) =>
      error instanceof NotFoundException && /kitchen printer link/.test(error.message),
  );
});

test('every cancel says when it happened; an order sent back from ready is no longer ready', async () => {
  const kitchen = setUp({ channel: 'COUNTER', status: 'PREPARING' });
  await kitchen.service.setStatus('order-1', 'CANCELLED', admin);
  assert.ok(kitchen.updates[0]?.cancelledAt instanceof Date);

  const cancel = { orderId: 'ext-1', orderNumber: 'A-1', status: 'CANCELLED' as const };
  const external = setUp({ status: 'PLACED' });
  await external.service.pushOrder('order-key', cancel);
  assert.ok(external.updates[0]?.cancelledAt instanceof Date);

  // A retried cancel keeps the time of the first.
  const retried = setUp({ status: 'CANCELLED' });
  await retried.service.pushOrder('order-key', cancel);
  assert.equal(retried.updates[0]?.cancelledAt, undefined);

  const sentBack = setUp({ status: 'READY' });
  await sentBack.service.setStatus('order-1', 'PREPARING', admin);
  assert.equal(sentBack.updates[0]?.readyAt, null);
});

test('a channel’s cancel moves the order only from the status it was checked at', async () => {
  const cancel = { orderId: 'ext-1', orderNumber: 'A-1', status: 'CANCELLED' as const };
  const pushed = setUp({ status: 'PLACED' });
  await pushed.service.pushOrder('order-key', cancel);
  assert.equal(pushed.conditions[0]?.status, 'PLACED');

  // The kitchen marked it ready in between: the cancel is refused, not written over it.
  const raced = setUp({ status: 'PLACED' }, 0);
  await assert.rejects(
    raced.service.pushOrder('order-key', cancel),
    (error) => error instanceof ConflictException && /kitchen just updated/.test(error.message),
  );
});

test('a steward marks an order delivered only while it is still theirs', async () => {
  // Taken off them a moment ago: not theirs to deliver.
  const moved = setUp({ channel: 'ROOM', status: 'READY', stewardId: 'steward-2' });
  await assert.rejects(
    moved.service.setStatus('order-1', 'COLLECTED', { actorId: 'steward-1' }, 'steward-1'),
    NotFoundException,
  );
  // Theirs: the write holds on to the steward read, so a change landing in between is refused.
  const theirs = setUp({ channel: 'ROOM', status: 'READY', stewardId: 'steward-1' });
  await theirs.service.setStatus('order-1', 'COLLECTED', { actorId: 'steward-1' }, 'steward-1');
  assert.deepEqual(theirs.conditions[0], {
    id: 'order-1',
    status: 'READY',
    stewardId: 'steward-1',
  });
});

test('a kitchen cancel takes the order off its steward', async () => {
  const { updates, service } = setUp({ channel: 'ROOM', stewardId: 'steward-1' });
  await service.setStatus('order-1', 'CANCELLED', admin);
  assert.deepEqual([updates[0]?.stewardId, updates[0]?.stewardMachineId], [null, null]);
});

test('taken off its steward, a Pay later bill’s machine payment is ended on their machine', async () => {
  const ended: unknown[] = [];
  const { service } = setUp({
    channel: 'ROOM',
    collectedAt: null,
    counterId: 'counter-1',
    machinePaymentId: 'pay-1',
    paymentMode: 'PAY_LATER',
    status: 'READY',
    stewardId: 'steward-1',
  });

  await service.setSteward('order-1', null, admin, undefined, (paymentId, counterId) => {
    ended.push([paymentId, counterId]);
    return Promise.resolve();
  });

  assert.deepEqual(ended, [['pay-1', 'counter-1']]);
});

test('a steward is given only on the order as it was read: a change in between is refused', async () => {
  const { conditions, service } = setUp({ channel: 'ROOM', status: 'READY' });
  await service.setSteward('order-1', 'steward-1', admin);
  assert.deepEqual(conditions[0], {
    id: 'order-1',
    status: { notIn: ['COLLECTED', 'CANCELLED'] },
    stewardId: null,
  });

  const raced = setUp({ channel: 'ROOM', status: 'READY' }, 0);
  await assert.rejects(
    raced.service.setSteward('order-1', 'steward-1', admin),
    (error) =>
      error instanceof ConflictException && /Someone else just updated/.test(error.message),
  );
});

test("room deliveries: a restaurant's open room orders and who has them, and today's delivered", async () => {
  const { counted, listed, queries, service } = setUp();
  listed.push(
    { id: 'order-1', orderNumber: '1042', stewardId: null },
    { id: 'order-2', orderNumber: '1043', stewardId: 'steward-1' },
  );

  const result = await service.roomDeliveries('restaurant-1');

  // Open room orders of that restaurant only.
  assert.equal(queries[0]?.channel, 'ROOM');
  assert.equal(queries[0]?.restaurantId, 'restaurant-1');
  assert.deepEqual(queries[0]?.status, { in: ['PLACED', 'PREPARING', 'READY'] });
  assert.deepEqual(
    result.orders.map((order) => [order.orderNumber, order.stewardName]),
    [
      ['1042', null],
      ['1043', 'Kunal'],
    ],
  );
  // Today's room orders handed over at the bed, from the same restaurant.
  assert.equal(result.deliveredToday, 37);
  assert.equal(counted[0]?.channel, 'ROOM');
  assert.equal(counted[0]?.restaurantId, 'restaurant-1');
  assert.equal(counted[0]?.status, 'COLLECTED');
  assert.ok(counted[0]?.deliveredAt);
  // And each of them, to see what went to which bed and who took it.
  assert.equal(queries[1]?.restaurantId, 'restaurant-1');
  assert.equal(queries[1]?.status, 'COLLECTED');
  assert.deepEqual(
    result.delivered.map((order) => [order.orderNumber, order.stewardName]),
    [
      ['1042', null],
      ['1043', 'Kunal'],
    ],
  );
  // Stewards are picked on the order cards (their own list): not sent again here.
  assert.equal('stewards' in result, false);
});

test("an order's history: every step from ordering to the bed, oldest first, with who", async () => {
  const at = (time: string) => new Date(`2026-12-04T${time}:00+05:30`);
  const log = (
    time: string,
    userId: string | null,
    action: string,
    newValue: Record<string, unknown>,
    oldValue: Record<string, unknown> = {},
  ) => ({ action, createdAt: at(time), newValue, oldValue, userId });
  const names: Record<string, string> = { admin: 'Asha', cook: 'Ravi', steward: 'Kunal' };
  const historyOf = (order: Record<string, unknown>) =>
    new RestaurantOrdersService(
      { record: () => Promise.resolve() } as unknown as AuditLogService,
      {
        auditLog: {
          findMany: () =>
            Promise.resolve([
              // The bill itself is the "Billed" step already.
              log('18:34', null, 'CREATE', { billNumber: '0001' }),
              log('18:36', 'cook', 'STATUS_CHANGE', { status: 'PREPARING' }, { status: 'PLACED' }),
              log('18:40', 'cook', 'STATUS_CHANGE', { status: 'READY' }, { status: 'PREPARING' }),
              log(
                '18:41',
                'admin',
                'STEWARD_ASSIGN',
                { stewardId: 'steward' },
                { stewardId: null },
              ),
              // Given to the steward who already had it: the log keeps only changes, so nothing.
              log('18:42', 'admin', 'STEWARD_ASSIGN', {}, {}),
              log(
                '18:43',
                'steward',
                'ORDER_NOT_DELIVERED',
                { stewardId: null, undeliveredReason: 'Patient not in room' },
                { stewardId: 'steward' },
              ),
              log(
                '18:44',
                'admin',
                'STEWARD_ASSIGN',
                { stewardId: 'steward' },
                { stewardId: null },
              ),
              log(
                '18:45',
                'steward',
                'STATUS_CHANGE',
                { status: 'COLLECTED' },
                { status: 'READY' },
              ),
            ]),
        },
        restaurantOrder: { findFirst: () => Promise.resolve(order) },
        user: {
          findMany: ({ where }: { where: { id: { in: string[] } } }) =>
            Promise.resolve(where.id.in.map((id) => ({ id, name: names[id] }))),
        },
      } as unknown as PrismaService,
    ).history('order-1');
  const steps = (list: Awaited<ReturnType<typeof historyOf>>) =>
    list.map((step) => [step.at.toISOString().slice(11, 16), step.text, step.by]);

  // A bed QR order: the guest orders and pays on their phone, then it is billed.
  assert.deepEqual(
    steps(
      await historyOf({
        billNumber: '0001',
        channel: 'ROOM',
        createdBy: null,
        customerName: 'Meera',
        onlinePayment: { paidAt: at('18:34') },
        paymentMode: 'UPI',
        placedAt: at('18:34'),
        qrOrder: { createdAt: at('18:33'), source: 'QR' },
      }),
    ),
    [
      ['13:03', 'Ordered on the phone', 'Meera'],
      ['13:04', 'Paid online', 'Meera'],
      ['13:04', 'Billed, bill 0001', null],
      ['13:06', 'Kitchen started preparing', 'Ravi'],
      ['13:10', 'Ready for delivery', 'Ravi'],
      ['13:11', 'Given to Kunal', 'Asha'],
      ['13:13', 'Couldn’t deliver: Patient not in room', 'Kunal'],
      ['13:14', 'Given to Kunal', 'Asha'],
      ['13:15', 'Delivered at the bed', 'Kunal'],
    ],
  );

  // Billed at the till: the cashier's bill and how it was paid start it.
  const [till] = await historyOf({
    billNumber: '0002',
    channel: 'ROOM',
    createdBy: 'admin',
    customerName: null,
    onlinePayment: null,
    paymentMode: 'PAY_LATER',
    placedAt: at('18:30'),
    qrOrder: null,
  });
  assert.deepEqual([till?.text, till?.by], ['Billed at the till, bill 0002 · Pay later', 'Asha']);

  await assert.rejects(
    historyOf(null as unknown as Record<string, unknown>),
    (error) => error instanceof NotFoundException,
  );
});

/** A ward's card machine with its four Pine Labs details: one a steward may carry. */
const wardMachine = {
  id: 'machine-1',
  name: 'Ward EDC 1',
  pinelabImei: 'IMEI-W',
  pinelabMerchantId: '29610',
  pinelabMerchantStorePosCode: '1221258437',
  pinelabSecurityToken: 'token-w',
};

test('a Pay later room bill goes to its steward with the Pine Labs machine they collect it on', async () => {
  const due = setUp({ paymentMode: 'PAY_LATER', status: 'READY' }, 1, [wardMachine]);
  await assert.rejects(
    due.service.setSteward('order-1', 'steward-1', admin),
    (error) => error instanceof ConflictException && /Pine Labs machine/.test(error.message),
  );
  await assert.rejects(
    due.service.setSteward('order-1', 'steward-1', admin, 'machine-elsewhere'),
    (error) => error instanceof ConflictException && /Pine Labs machine/.test(error.message),
  );
  assert.equal(due.updates.length, 0);
  await due.service.setSteward('order-1', 'steward-1', admin, 'machine-1');
  assert.equal(due.updates[0]?.stewardMachineId, 'machine-1');

  // Paid when billed, or collected at the till already: nothing to collect, so no machine.
  const paid = setUp({ paymentMode: 'CASH' }, 1, [wardMachine]);
  await paid.service.setSteward('order-1', 'steward-1', admin, 'machine-1');
  assert.equal(paid.updates[0]?.stewardMachineId, null);
  const collected = setUp({ collectedAt: new Date(), paymentMode: 'PAY_LATER' }, 1, [wardMachine]);
  await collected.service.setSteward('order-1', 'steward-1', admin);
  assert.equal(collected.updates[0]?.stewardMachineId, null);

  // A location with no Pine Labs machine set up keeps collecting at the till, as before.
  const none = setUp({ paymentMode: 'PAY_LATER' }, 1, []);
  await none.service.setSteward('order-1', 'steward-1', admin);
  assert.equal(none.updates[0]?.stewardMachineId, null);

  // Taken off the steward, the machine goes with them.
  const off = setUp({ paymentMode: 'PAY_LATER', stewardId: 'steward-1' }, 1, [wardMachine]);
  await off.service.setSteward('order-1', null, admin);
  assert.equal(off.updates[0]?.stewardMachineId, null);
});

test('a bill due on the steward’s machine is delivered only once its payment is collected', async () => {
  const steward = { actorId: 'steward-1' };
  const owing = {
    paymentMode: 'PAY_LATER' as const,
    status: 'READY' as const,
    stewardId: 'steward-1',
    stewardMachineId: 'machine-1',
  };
  const due = setUp(owing);
  await assert.rejects(
    due.service.markDelivered('order-1', undefined, steward),
    (error) => error instanceof ConflictException && /Collect ₹150/.test(error.message),
  );
  // Not from the order board either: the till collects it there, if not on the machine.
  await assert.rejects(
    due.service.setStatus('order-1', 'COLLECTED', admin),
    (error) => error instanceof ConflictException && /Collect ₹150/.test(error.message),
  );
  assert.equal(due.updates.length, 0);

  // With no machine the steward still takes it first (cash, say); the board may let it go unpaid.
  const cashOnly = setUp({ ...owing, stewardMachineId: null });
  await assert.rejects(
    cashOnly.service.markDelivered('order-1', undefined, steward),
    (error) => error instanceof ConflictException && /Collect ₹150/.test(error.message),
  );
  await cashOnly.service.setStatus('order-1', 'COLLECTED', admin);
  assert.equal(cashOnly.updates[0]?.status, 'COLLECTED');

  const collected = setUp({ ...owing, collectedAt: new Date() });
  await collected.service.markDelivered('order-1', undefined, steward);
  assert.equal(collected.updates[0]?.status, 'COLLECTED');
});

test('the steward’s list says what to collect on which machine, until it is collected', async () => {
  const { listed, service } = setUp({}, 1, [wardMachine]);
  const room = { deliveryCode: null, grandTotal: 150, restaurant: { restaurantName: 'Cafe' } };
  listed.push(
    { ...room, id: 'due', paymentMode: 'PAY_LATER', stewardMachineId: 'machine-1' },
    { ...room, collectedAt: new Date(), id: 'collected', paymentMode: 'PAY_LATER' },
    { ...room, id: 'paid', paymentMode: 'CASH' },
    // Pay later where no machine is set up: taken in cash, or with a transaction ID.
    { ...room, id: 'cash', paymentMode: 'PAY_LATER', stewardMachineId: null },
  );

  const orders = await service.myDeliveries('steward-1');

  assert.deepEqual(
    orders.map((order) => [order.id, order.collect]),
    [
      ['due', { amount: 150, machineName: 'Ward EDC 1' }],
      ['collected', null],
      ['paid', null],
      ['cash', { amount: 150, machineName: null }],
    ],
  );
  assert.equal(JSON.stringify(orders).includes('machine-1'), false);
});

test('the kitchen screen says when each order should be ready: its slowest dish after it was placed', async () => {
  const { listed, service } = setUp();
  listed.push(
    {
      id: 'order-1',
      lines: [
        { restaurantMenu: { preparationTimeMinutes: 10 } },
        { restaurantMenu: { preparationTimeMinutes: 25 } },
      ],
      placedAt: new Date('2026-12-21T06:00:00Z'),
      stewardId: null,
    },
    // Sent by another system, with no dish times: no time to be late against.
    { id: 'order-2', lines: [], placedAt: new Date('2026-12-21T06:00:00Z'), stewardId: null },
  );

  const [timed, untimed] = (await service.listActive('restaurant-1')) as Array<
    Record<string, unknown>
  >;

  assert.equal(timed!.readyBy, '2026-12-21T06:25:00.000Z');
  assert.equal(untimed!.readyBy, null);
  // The dishes' times stay on the server.
  assert.equal('lines' in timed!, false);
});

test('the kitchen cancels a ready order too (the user, 2026-12-21); the channel that sent it cannot', async () => {
  const ready = setUp({ channel: 'ROOM', status: 'READY', stewardId: 'steward-1' });
  await ready.service.setStatus('order-1', 'CANCELLED', admin);
  assert.equal(ready.updates[0]?.status, 'CANCELLED');
  assert.equal(ready.conditions[0]?.status, 'READY');
  assert.equal(ready.updates[0]?.stewardId, null);

  const pushed = setUp({ status: 'READY' });
  await assert.rejects(
    pushed.service.pushOrder('order-key', {
      orderId: 'ext-1',
      orderNumber: 'A-1',
      status: 'CANCELLED',
    }),
    ConflictException,
  );
  // Handed over is still final.
  await assert.rejects(
    setUp({ status: 'COLLECTED' }).service.setStatus('order-1', 'CANCELLED', admin),
    ConflictException,
  );
});

test('picked up: a ready room order with its steward, once', async () => {
  const ready = setUp({ status: 'READY', stewardId: 'steward-1' });
  await ready.service.pickedUp('order-1', admin);
  assert.ok(ready.updates.at(-1)?.pickedUpAt instanceof Date);

  for (const row of [
    { status: 'PREPARING', stewardId: 'steward-1' },
    { status: 'READY', stewardId: null },
    { channel: 'COUNTER', status: 'READY', stewardId: null },
  ] as const) {
    await assert.rejects(setUp(row).service.pickedUp('order-1', admin), ConflictException);
  }
  // Someone else moved it meanwhile.
  await assert.rejects(
    setUp({ status: 'READY', stewardId: 'steward-1' }, 0).service.pickedUp('order-1', admin),
    ConflictException,
  );
});

test('sent back to the kitchen, it has not been picked up', async () => {
  const sentBack = setUp({ status: 'READY', stewardId: 'steward-1' });
  await sentBack.service.setStatus('order-1', 'PREPARING', admin);
  assert.equal(sentBack.updates.at(-1)?.pickedUpAt, null);
});

test('delayed: the expected-ready time is pushed back, only while still being made', async () => {
  const cooking = setUp({ status: 'PREPARING' });
  await cooking.service.delay('order-1', 10, admin);
  assert.deepEqual(cooking.updates.at(-1)?.delayMinutes, { increment: 10 });

  await assert.rejects(
    setUp({ status: 'READY' }, 0).service.delay('order-1', 5, admin),
    ConflictException,
  );
});

test("live orders: a guest's QR or kiosk bill is said as one, so the till can accept it", async () => {
  const { listed, service } = setUp();
  listed.push(
    { id: 'o1', lines: [], qrOrder: { source: 'QR' }, source: 'COUNTER', stewardId: null },
    { id: 'o2', lines: [], qrOrder: { source: 'KIOSK' }, source: 'COUNTER', stewardId: null },
    { id: 'o3', lines: [], qrOrder: null, source: 'COUNTER', stewardId: null },
  );

  const orders = await service.listActive('restaurant-1');

  assert.deepEqual(
    orders.map((order) => [order.id, order.source, 'qrOrder' in order]),
    [
      ['o1', 'QR', false],
      ['o2', 'KIOSK', false],
      ['o3', 'COUNTER', false],
    ],
  );
});
