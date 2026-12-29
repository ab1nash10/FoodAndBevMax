import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { test, vi } from 'vitest';
import type { RedisService, SmsService } from '@aahar/auth';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { OnlinePaymentsService } from './online-payments.service';
import type { PosService } from './pos.service';
import { QrOrdersService } from './qr-orders.service';

// The location has Razorpay: the guest pays in its checkout on the page.
vi.mock('./online-payment-providers', () => ({
  providersAt: () => Promise.resolve(new Map([['RAZORPAY', { publicKey: 'rzp_test_pub' }]])),
}));

const restaurants: Record<string, { name: string; open: boolean }> = {
  cafe: { name: 'Cafe', open: true },
  juice: { name: 'Juice Bar', open: true },
  pizza: { name: 'Pizza Place', open: false },
  bakery: { name: 'Bakery', open: true },
};

/** A bed at a location with Cafe, Juice Bar, Pizza Place (closed) and Bakery (no room dining). */
function setUp() {
  const created: Array<Record<string, unknown>> = [];
  const groups: unknown[][] = [];
  const prisma = {
    $transaction: (calls: Array<Promise<unknown>>) => Promise.all(calls),
    counter: {
      findFirst: ({ where }: { where: { restaurantId: string } }) =>
        Promise.resolve(
          restaurants[where.restaurantId]!.open ? { id: `till-${where.restaurantId}` } : null,
        ),
    },
    employee: { findFirst: () => Promise.resolve(null) },
    room: {
      findFirst: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === 'bed-1'
            ? { bedId: 'B2', hospitalId: 'hospital-1', roomName: '204' }
            : where.id === 'table-1'
              ? {
                  hospitalId: 'hospital-1',
                  moreRestaurants: [{ id: 'juice' }, { id: 'bakery' }],
                  restaurantId: 'cafe',
                  roomName: 'T5',
                }
              : null,
        ),
    },
    qrOrder: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        created.push({
          id: `order-${created.length}`,
          ...data,
          createdAt: new Date(),
          status: 'AWAITING_PAYMENT',
        });
        return Promise.resolve(data);
      },
      findMany: ({ where }: { where: { groupId: string } }) =>
        Promise.resolve(created.filter((order) => order.groupId === where.groupId)),
      findUnique: () => Promise.resolve(null),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const order = created.find((row) => row.id === where.id)!;
        return Promise.resolve({
          ...order,
          billedOrder: null,
          onlinePayment: {
            paymentUrl: '',
            provider: 'RAZORPAY',
            providerRef: 'order_1',
            status: 'PENDING',
            updatedAt: new Date(),
          },
          restaurant: {
            mobile: null,
            restaurantName: restaurants[order.restaurantId as string]!.name,
          },
        });
      },
    },
    restaurant: {
      findFirst: ({ where }: { where: { id: string } }) =>
        Promise.resolve({
          counters: [{ id: `till-${where.id}`, shifts: [] }],
          hospital: { address: null, city: 'New Delhi', hospitalName: 'Saket', state: 'Delhi' },
          hospitalId: 'hospital-1',
          id: where.id,
          kioskCounterId: null,
          location: null,
          restaurantName: restaurants[where.id]!.name,
        }),
      // Bakery has neither In Room Dining nor At Table Dining.
      findMany: ({
        where,
      }: {
        where: { atTableDining?: boolean; id: { in: string[] }; inRoomDiningEnabled?: boolean };
      }) =>
        Promise.resolve(
          Object.keys(restaurants)
            .filter(
              (id) =>
                where.id.in.includes(id) &&
                (!(where.inRoomDiningEnabled || where.atTableDining) || id !== 'bakery'),
            )
            .map((id) => ({ boardToken: `t-${id}`, id })),
        ),
    },
  };
  // Each restaurant's part is priced at its own counter: Cafe ₹120, Juice Bar ₹80.
  const onlinePayments = {
    check: () => Promise.resolve({ status: 'PENDING' }),
    startGroup: (parts: Array<{ counterId: string }>) => {
      groups.push(parts);
      return Promise.resolve(
        parts.map((part, index) => ({
          amount: part.counterId === 'till-cafe' ? 120 : 80,
          id: `payment-${index}`,
        })),
      );
    },
  };
  const pos = {
    findCounter: (id: string) => Promise.resolve({ hospitalId: 'hospital-1', id }),
  };
  const service = new QrOrdersService(
    { get: () => undefined, getOrThrow: () => 'secret' } as unknown as ConfigService,
    onlinePayments as unknown as OnlinePaymentsService,
    pos as unknown as PosService,
    prisma as unknown as PrismaService,
    {} as SmsService,
    {} as RedisService,
  );

  return { created, groups, service };
}

function signedGuest(guest: { e: number; m: string; n: string }) {
  const body = Buffer.from(JSON.stringify(guest)).toString('base64url');
  return `${body}.${createHmac('sha256', 'secret').update(`qr-guest:${body}`).digest('base64url')}`;
}

const guestToken = signedGuest({ e: Date.now() + 3_600_000, m: '9123456789', n: 'Asha Rao' });
const line = [{ menuId: 'menu-1', quantity: 1 }];

test('dishes from two restaurants: one payment for the total, an order per restaurant', async () => {
  const { created, groups, service } = setUp();

  const placed = await service.createRoomOrder('bed-1', {
    clientOrderId: 'phone-1',
    guestToken,
    parts: [
      { lines: line, restaurantId: 'cafe' },
      { lines: line, restaurantId: 'juice' },
    ],
  });

  // One payment, a part at each restaurant's own QR counter.
  assert.deepEqual(
    groups[0]!.map((part) => (part as { counterId: string }).counterId),
    ['till-cafe', 'till-juice'],
  );
  // Each restaurant's order: to the bed, its own part of the payment, all in one group.
  assert.deepEqual(
    created.map((order) => [
      order.restaurantId,
      order.channel,
      order.onlinePaymentId,
      order.grandTotal,
    ]),
    [
      ['cafe', 'ROOM', 'payment-0', 120],
      ['juice', 'ROOM', 'payment-1', 80],
    ],
  );
  assert.equal(new Set(created.map((order) => order.groupId)).size, 1);
  assert.equal(placed.grandTotal, 200);
  assert.deepEqual(
    placed.parts.map((part) => part.restaurantName),
    ['Cafe', 'Juice Bar'],
  );
  // Razorpay's checkout takes the total once.
  assert.equal(placed.checkout?.amount, 20000);

  // Its key opens it; another does not.
  assert.equal((await service.groupStatus(placed.id, placed.key)).grandTotal, 200);
  await assert.rejects(
    service.groupStatus(placed.id, 'x'.repeat(placed.key.length)),
    NotFoundException,
  );
});

test('each restaurant once, and only those taking orders', async () => {
  const { service } = setUp();
  const order = (restaurantIds: string[]) =>
    service.createRoomOrder('bed-1', {
      clientOrderId: 'phone-2',
      guestToken,
      parts: restaurantIds.map((restaurantId) => ({ lines: line, restaurantId })),
    });

  await assert.rejects(order(['cafe', 'cafe']), BadRequestException);
  await assert.rejects(
    order(['cafe', 'pizza']),
    (error: unknown) =>
      error instanceof ConflictException &&
      error.message ===
        'Pizza Place is not taking orders right now. Remove its dishes to order the rest.',
  );
});

test('from a bed: one payment, each restaurant’s order delivered to that bed', async () => {
  const { created, service } = setUp();

  const placed = await service.createRoomOrder('bed-1', {
    clientOrderId: 'phone-3',
    guestToken,
    parts: [{ lines: line, restaurantId: 'cafe' }],
  });

  assert.deepEqual(
    created.map((order) => [order.channel, order.roomNumber, order.bedNumber]),
    [['ROOM', '204', 'B2']],
  );
  assert.equal(placed.grandTotal, 120);
});

test('from a bed: only restaurants with In Room Dining, and only a bed that exists', async () => {
  const { service } = setUp();
  const order = (roomId: string, restaurantId: string) =>
    service.createRoomOrder(roomId, {
      clientOrderId: 'phone-4',
      guestToken,
      parts: [{ lines: line, restaurantId }],
    });

  await assert.rejects(order('bed-1', 'bakery'), BadRequestException);
  await assert.rejects(order('no-such-bed', 'cafe'), NotFoundException);
});

test('from a table: one payment, each of its restaurants’ orders served at that table', async () => {
  const { created, groups, service } = setUp();

  const placed = await service.createTableOrder('table-1', {
    clientOrderId: 'phone-5',
    guestToken,
    parts: [
      { lines: line, restaurantId: 'cafe' },
      { lines: line, restaurantId: 'juice' },
    ],
  });

  assert.deepEqual(
    created.map((order) => [order.channel, order.tableName, order.roomNumber, order.bedNumber]),
    [
      ['TABLE', 'T5', null, null],
      ['TABLE', 'T5', null, null],
    ],
  );
  // Priced as a table order too.
  assert.deepEqual(
    groups[0]!.map((part) => (part as { channel: string }).channel),
    ['TABLE', 'TABLE'],
  );
  assert.equal(placed.grandTotal, 200);
});

test('from a table: only its own restaurants, only with At Table Dining, only a table that exists', async () => {
  const { created, service } = setUp();
  const refusal = (tableId: string, restaurantId: string) =>
    service
      .createTableOrder(tableId, {
        clientOrderId: 'phone-6',
        guestToken,
        parts: [{ lines: line, restaurantId }],
      })
      .then(
        () => 'placed',
        (error: unknown) => (error as Error).message,
      );

  assert.equal(
    await refusal('table-1', 'pizza'),
    'This table does not order from that restaurant.',
  );
  assert.equal(
    await refusal('table-1', 'bakery'),
    'One of these restaurants does not take orders at the table.',
  );
  assert.equal(await refusal('no-such-table', 'cafe'), 'This QR code is no longer valid.');
  assert.equal(created.length, 0);
});
