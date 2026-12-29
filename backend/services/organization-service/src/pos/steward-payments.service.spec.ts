import { strict as assert } from 'node:assert';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { test } from 'vitest';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { OnlinePaymentsService } from './online-payments.service';
import type { PosService } from './pos.service';
import { StewardPaymentsService } from './steward-payments.service';

const steward = { actorId: 'steward-1' };

/** A steward's Pay later room bill, given to them with the Pine Labs machine machine-1. */
const owing = {
  collectedAt: null as Date | null,
  counterId: 'counter-1',
  machinePaymentId: null as string | null,
  paymentMode: 'PAY_LATER',
  restaurant: { restaurantName: 'Ppg Main Restaurant' },
  stewardId: 'steward-1',
  stewardMachineId: 'machine-1',
};

/**
 * The bill as stored, the provider's word on its payment (status), and whether the bill's till
 * has a shift open. Records what was sent to the machine and collected onto the bill.
 */
function setUp(bill: Partial<typeof owing> = {}, { openShift = true, matches = 1 } = {}) {
  const row = { ...owing, ...bill };
  const state = { status: 'PENDING' };
  const started: unknown[][] = [];
  const cancelled: string[] = [];
  const collected: unknown[][] = [];
  const saved: Array<{ data: unknown; where: unknown }> = [];
  const payments = {
    cancel: (id: string) => {
      cancelled.push(id);
      return Promise.resolve({ id, status: state.status === 'PAID' ? 'PAID' : 'CANCELLED' });
    },
    check: (id: string) => Promise.resolve({ id, status: state.status }),
    start: (...args: unknown[]) => {
      started.push(args);
      return Promise.resolve({ id: 'pay-2', status: 'PENDING' });
    },
  };
  const pos = {
    collect: (...args: unknown[]) => {
      collected.push(args);
      return Promise.resolve({});
    },
  };
  const prisma = {
    counterShift: { findFirst: () => Promise.resolve(openShift ? { id: 'shift-1' } : null) },
    restaurantOrder: {
      findFirst: () => Promise.resolve(row),
      updateMany: (args: { data: unknown; where: unknown }) => {
        saved.push(args);
        return Promise.resolve({ count: matches });
      },
    },
  };
  const service = new StewardPaymentsService(
    payments as unknown as OnlinePaymentsService,
    pos as unknown as PosService,
    prisma as unknown as PrismaService,
  );

  return { cancelled, collected, saved, service, started, state };
}

test('only the steward given the bill collects it, on a machine only if given one', async () => {
  await assert.rejects(
    setUp().service.start('order-1', 'CARD', { actorId: 'steward-2' }),
    NotFoundException,
  );
  await assert.rejects(setUp().service.check('order-1', {}), NotFoundException);
  // Paid when billed.
  await assert.rejects(
    setUp({ paymentMode: 'CASH' }).service.start('order-1', 'CARD', steward),
    (error) => error instanceof ConflictException && /nothing to collect/.test(error.message),
  );
  await assert.rejects(
    setUp({ stewardMachineId: null as never }).service.start('order-1', 'CARD', steward),
    (error) => error instanceof ConflictException && /No Pine Labs machine/.test(error.message),
  );
});

test('the bill’s total goes to the steward’s machine, booked at the till that made the bill', async () => {
  const { saved, service, started } = setUp();

  const result = await service.start('order-1', 'UPI', steward);

  assert.deepEqual(result, { collected: false, payment: { id: 'pay-2', status: 'PENDING' } });
  assert.deepEqual(started[0], [
    { counterId: 'counter-1', orderId: 'order-1', paymentMode: 'UPI', provider: 'PINELABS' },
    steward,
    undefined,
    false,
    'machine-1',
  ]);
  // Kept on the bill, only onto the payment just read.
  assert.deepEqual(saved[0], {
    data: { machinePaymentId: 'pay-2' },
    where: { id: 'order-1', machinePaymentId: null },
  });
});

// The user, 2026-12-29: the till no longer takes a room order's payment, so the delivery person does.
test('cash, or a payment made elsewhere with its transaction ID, is collected with or without a machine', async () => {
  const cash = setUp({ stewardMachineId: null as never });
  assert.deepEqual(await cash.service.take('order-1', { paymentMode: 'CASH' }, steward), {
    collected: true,
    payment: null,
  });
  assert.deepEqual(cash.collected[0], [
    'order-1',
    { counterId: 'counter-1', paymentMode: 'CASH' },
    steward,
  ]);

  const other = setUp();
  await other.service.take('order-1', { paymentMode: 'UPI', paymentReference: 'TXN-9' }, steward);
  assert.deepEqual(other.collected[0], [
    'order-1',
    { counterId: 'counter-1', paymentMode: 'UPI', paymentReference: 'TXN-9' },
    steward,
  ]);

  // Someone else's order, or no shift to count it in: nothing taken.
  await assert.rejects(
    setUp().service.take('order-1', { paymentMode: 'CASH' }, { actorId: 'steward-2' }),
    NotFoundException,
  );
  const shut = setUp({}, { openShift: false });
  await assert.rejects(
    shut.service.take('order-1', { paymentMode: 'CASH' }, steward),
    (error) => error instanceof ConflictException && /No shift is open/.test(error.message),
  );
  assert.equal(shut.collected.length, 0);
});

test('cash taken while the machine waits: it leaves the machine first; paid there, that one counts', async () => {
  const waiting = setUp({ machinePaymentId: 'pay-1' });
  await waiting.service.take('order-1', { paymentMode: 'CASH' }, steward);
  assert.deepEqual(waiting.cancelled, ['pay-1']);
  assert.deepEqual(waiting.collected[0]?.[1], { counterId: 'counter-1', paymentMode: 'CASH' });

  // Paid on the machine a moment ago: collected as that, and the cash is refused.
  const paid = setUp({ machinePaymentId: 'pay-1' });
  paid.state.status = 'PAID';
  await assert.rejects(
    paid.service.take('order-1', { paymentMode: 'CASH' }, steward),
    (error) => error instanceof ConflictException && /already paid on the/.test(error.message),
  );
  assert.deepEqual(paid.collected[0]?.[1], { counterId: 'counter-1', onlinePaymentId: 'pay-1' });
});

test('no shift open at the bill’s till: nothing is sent, and the steward is told who opens one', async () => {
  const { service, started } = setUp({}, { openShift: false });

  await assert.rejects(
    service.start('order-1', 'CARD', steward),
    (error) =>
      error instanceof ConflictException &&
      error.message ===
        'No shift is open at the Ppg Main Restaurant till where this bill was made, so the payment cannot be counted. Ask the till to open one, then collect.',
  );
  assert.equal(started.length, 0);
});

test('tapped again, the last payment leaves the machine first; one paid meanwhile is collected', async () => {
  const again = setUp({ machinePaymentId: 'pay-1' });
  await again.service.start('order-1', 'CARD', steward);
  assert.deepEqual(again.cancelled, ['pay-1']);
  assert.equal(again.started.length, 1);

  const paid = setUp({ machinePaymentId: 'pay-1' });
  paid.state.status = 'PAID';
  assert.equal((await paid.service.start('order-1', 'CARD', steward)).collected, true);
  assert.equal(paid.started.length, 0);
  assert.deepEqual(paid.collected[0], [
    'order-1',
    { counterId: 'counter-1', onlinePaymentId: 'pay-1' },
    steward,
  ]);

  // Two taps at once: the one that lost leaves the machine, and is told to look again.
  const raced = setUp({}, { matches: 0 });
  await assert.rejects(
    raced.service.start('order-1', 'CARD', steward),
    (error) =>
      error instanceof ConflictException && /Someone else just updated/.test(error.message),
  );
  assert.deepEqual(raced.cancelled, ['pay-2']);
});

test('checked until paid on the machine, then collected onto the bill as the till would', async () => {
  const { collected, service, state } = setUp({ machinePaymentId: 'pay-1' });

  assert.deepEqual(await service.check('order-1', steward), {
    collected: false,
    payment: { id: 'pay-1', status: 'PENDING' },
  });
  assert.equal(collected.length, 0);

  state.status = 'PAID';
  assert.equal((await service.check('order-1', steward)).collected, true);
  assert.deepEqual(collected[0], [
    'order-1',
    { counterId: 'counter-1', onlinePaymentId: 'pay-1' },
    steward,
  ]);

  // Collected already (at the till, or on another check): nothing more is asked or done.
  const done = setUp({ collectedAt: new Date(), machinePaymentId: 'pay-1' });
  assert.deepEqual(await done.service.check('order-1', steward), {
    collected: true,
    payment: null,
  });
  assert.equal(done.collected.length, 0);
});

test('let go by the steward, it leaves the machine; paid meanwhile, it is collected', async () => {
  const waiting = setUp({ machinePaymentId: 'pay-1' });
  assert.deepEqual(await waiting.service.cancel('order-1', steward), {
    collected: false,
    payment: { id: 'pay-1', status: 'CANCELLED' },
  });

  const paid = setUp({ machinePaymentId: 'pay-1' });
  paid.state.status = 'PAID';
  assert.equal((await paid.service.cancel('order-1', steward)).collected, true);
  assert.equal(paid.collected.length, 1);
});
