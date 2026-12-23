import assert from 'node:assert/strict';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { beforeEach, test, vi } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { PosService } from '../pos/pos.service';
import { OrderReportsService } from './order-reports.service';

// The bill's lock is the till's own (pos/shifts): here it just hands the bill back.
vi.mock('../pos/shifts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  lockBill: (_tx: unknown, bill: unknown) => Promise.resolve(bill),
}));

// The location's gateways: Razorpay's refund only (no call leaves the test).
const gatewayRefund = vi.hoisted(() => vi.fn());
vi.mock('../pos/online-payment-providers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  providersAt: () => Promise.resolve(new Map([['RAZORPAY', { refund: gatewayRefund }]])),
}));
beforeEach(() => {
  gatewayRefund.mockReset();
  gatewayRefund.mockResolvedValue('rfnd_1');
});

/**
 * One online payment: found through the location scope (null = not theirs), then read again under
 * its lock as still owed back (owed false: a bill took it, or it is already refunded).
 */
function reports(
  payment: {
    owed: boolean;
    provider?: 'PAYU' | 'PINELABS' | 'RAZORPAY';
    qrOrder: { id: string } | null;
  } | null,
) {
  const record = vi.fn(() => Promise.resolve());
  const locks: unknown[] = [];
  const update = vi.fn(() => Promise.resolve({}));
  const qrUpdate = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  let reads = 0;
  const tx = {
    $queryRaw: (...args: unknown[]) => {
      locks.push(args);
      return Promise.resolve([]);
    },
    onlinePayment: {
      findFirst: vi.fn(() => {
        reads += 1;
        if (!payment) return Promise.resolve(null);
        if (reads === 1) return Promise.resolve({ id: 'pay-1' });
        return Promise.resolve(
          payment.owed
            ? {
                amount: 53,
                hospitalId: 'h1',
                paidReference: 'pay_9',
                provider: payment.provider ?? 'RAZORPAY',
                qrOrder: payment.qrOrder,
              }
            : null,
        );
      }),
      update,
    },
    qrOrder: { updateMany: qrUpdate },
  };
  const prisma = { $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  const service = new OrderReportsService(
    { record } as unknown as AuditLogService,
    {} as PosService,
    prisma as unknown as PrismaService,
    {} as ConfigService,
  );
  return { locks, qrUpdate, record, service, tx, update };
}

test('a payment owed back is marked refunded once, under its lock; its QR order follows', async () => {
  const { locks, qrUpdate, record, service, tx, update } = reports({
    owed: true,
    qrOrder: { id: 'qr-1' },
  });

  await service.markRefunded('pay-1', { actorId: 'admin-1', ipAddress: '10.0.0.1' });

  // Locked before it is read as owed: a bill being made with it waits, or got there first.
  assert.equal(locks.length, 1);
  const owedRead = tx.onlinePayment.findFirst.mock.calls[1] as unknown as [
    { where: { refundedAt: null; status: string } },
  ];
  assert.deepEqual([owedRead[0].where.refundedAt, owedRead[0].where.status], [null, 'PAID']);
  const written = update.mock.calls[0] as unknown as [
    { data: { refundedAt: Date; refundedBy: string } },
  ];
  assert.equal(written[0].data.refundedBy, 'admin-1');
  assert.ok(written[0].data.refundedAt instanceof Date);
  assert.deepEqual(qrUpdate.mock.calls[0]?.[0], {
    data: { status: 'REFUNDED' },
    where: { id: 'qr-1', status: 'PAID_NOT_BILLED' },
  });
  assert.equal(record.mock.calls.length, 1);
});

test('only a payment still owed back, at the user’s own location, can be marked', async () => {
  // Already refunded (two admins at once), or billed meanwhile: nothing changes, and it says so.
  const settled = reports({ owed: false, qrOrder: null });
  await assert.rejects(
    settled.service.markRefunded('pay-1', {}),
    (error: unknown) =>
      error instanceof ConflictException && /no longer owed back/.test(error.message),
  );
  assert.equal(settled.update.mock.calls.length, 0);
  // Another location's payment reads as missing through the scope.
  const elsewhere = reports(null);
  await assert.rejects(elsewhere.service.markRefunded('pay-1', {}), NotFoundException);
  assert.equal(elsewhere.update.mock.calls.length, 0);
});

// The user, 2026-12-09: a Refund button sends it back through PayU or Razorpay, no webhook.
test('Refund sends it back through the gateway that took it, then marks it refunded', async () => {
  const { record, service, update } = reports({ owed: true, qrOrder: null });

  await service.markRefunded('pay-1', { actorId: 'admin-1' }, { send: true });

  // The whole payment, by the gateway's own payment id; ours keeps it to one refund.
  assert.deepEqual(gatewayRefund.mock.calls, [[{ amount: 53, key: 'pay-1', paymentId: 'pay_9' }]]);
  assert.equal(update.mock.calls.length, 1);
  const audit = record.mock.calls[0] as unknown as [{ newValue: { refundId: string } }];
  assert.equal(audit[0].newValue.refundId, 'rfnd_1');
});

test('a refund the gateway refuses stays owed; Pine Labs is refunded in cash', async () => {
  gatewayRefund.mockRejectedValue(new BadGatewayException('Razorpay refused it: no'));
  const refused = reports({ owed: true, qrOrder: null });
  await assert.rejects(
    refused.service.markRefunded('pay-1', {}, { send: true }),
    BadGatewayException,
  );
  assert.equal(refused.update.mock.calls.length, 0);

  const machine = reports({ owed: true, provider: 'PINELABS', qrOrder: null });
  await assert.rejects(
    machine.service.markRefunded('pay-1', {}, { send: true }),
    (error: unknown) =>
      error instanceof BadRequestException &&
      error.message ===
        'Pine Labs payments are refunded in cash. Give it back to the guest, then mark it refunded.',
  );
  assert.equal(machine.update.mock.calls.length, 0);
});

/**
 * Refunds are approved like complimentary meals (the user, 2026-12-21): whoever may approve them
 * (REFUND_APPROVE: whoever approves IHC) refunds at once; anyone else's Refund waits for them.
 */
function approvals(payment: Record<string, unknown> | null = {}) {
  const writes: Array<{ data: Record<string, unknown>; where: Record<string, unknown> }> = [];
  const audits: Array<Record<string, unknown>> = [];
  const row = payment && {
    amount: 53,
    hospitalId: 'h1',
    id: 'pay-1',
    paidReference: 'pay_9',
    provider: 'RAZORPAY',
    qrOrder: null,
    refundRequestSend: null,
    refundRequestedAt: null,
    ...payment,
  };
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    onlinePayment: {
      findFirst: () => Promise.resolve(row),
      update: (args: { data: Record<string, unknown>; where: Record<string, unknown> }) => {
        writes.push(args);
        return Promise.resolve({});
      },
      updateMany: (args: { data: Record<string, unknown>; where: Record<string, unknown> }) => {
        writes.push(args);
        return Promise.resolve({ count: row?.refundRequestedAt ? 1 : 0 });
      },
    },
    qrOrder: { updateMany: () => Promise.resolve({ count: 0 }) },
  };
  const prisma = {
    ...tx,
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  };
  const service = new OrderReportsService(
    {
      record: (entry: Record<string, unknown>) => Promise.resolve(void audits.push(entry)),
    } as unknown as AuditLogService,
    {} as PosService,
    prisma as unknown as PrismaService,
    {} as ConfigService,
  );
  return { audits, service, writes };
}

const approver = { actorId: 'admin-1', permissions: ['ORDER_AMEND', 'REFUND_APPROVE'] };
const supervisor = { actorId: 'sup-1', permissions: ['ORDER_AMEND'] };

test('an approver refunds at once; anyone else sends it for approval and nothing is refunded', async () => {
  const direct = approvals();
  assert.deepEqual(await direct.service.refundOrAsk('pay-1', approver, { send: true }), {
    refunded: true,
    requested: false,
  });
  assert.equal(gatewayRefund.mock.calls.length, 1);
  assert.ok(direct.writes[0]!.data.refundedAt instanceof Date);

  gatewayRefund.mockClear();
  const asked = approvals();
  assert.deepEqual(await asked.service.refundOrAsk('pay-1', supervisor, { send: true }), {
    refunded: false,
    requested: true,
  });
  assert.equal(gatewayRefund.mock.calls.length, 0);
  const request = asked.writes[0]!.data;
  assert.equal(request.refundRequestedBy, 'sup-1');
  assert.equal(request.refundRequestSend, true);
  assert.ok(request.refundRequestedAt instanceof Date);
  assert.equal(request.refundRejectReason, null);
  assert.equal(request.refundedAt, undefined);
  assert.equal(asked.audits.length, 1);

  // Asked already: asking again changes nothing.
  const twice = approvals({ refundRequestedAt: new Date() });
  await assert.rejects(
    twice.service.refundOrAsk('pay-1', supervisor, { send: true }),
    (error: unknown) =>
      error instanceof ConflictException && /waiting for approval/.test(error.message),
  );
});

test('approving does what was asked: sent through the gateway, or marked refunded by hand', async () => {
  const sent = approvals({ refundRequestSend: true, refundRequestedAt: new Date() });
  await sent.service.approveRefund('pay-1', approver);
  assert.equal(gatewayRefund.mock.calls.length, 1);
  assert.ok(sent.writes.at(-1)!.data.refundedAt instanceof Date);

  gatewayRefund.mockClear();
  const byHand = approvals({
    provider: 'PINELABS',
    refundRequestSend: false,
    refundRequestedAt: new Date(),
  });
  await byHand.service.approveRefund('pay-1', approver);
  assert.equal(gatewayRefund.mock.calls.length, 0);
  assert.ok(byHand.writes.at(-1)!.data.refundedAt instanceof Date);

  // Nothing waiting: nothing to approve.
  await assert.rejects(
    approvals().service.approveRefund('pay-1', approver),
    (error: unknown) =>
      error instanceof ConflictException && /nothing waiting/i.test(error.message),
  );
});

test('a rejected refund stays owed, with why, and can be asked for again', async () => {
  const { audits, service, writes } = approvals({ refundRequestedAt: new Date() });

  await service.rejectRefund('pay-1', 'Guest took the meal after all', approver);

  assert.deepEqual(writes[0]!.data, {
    refundRejectReason: 'Guest took the meal after all',
    refundRejectedBy: 'admin-1',
    refundRequestSend: null,
    refundRequestedAt: null,
    refundRequestedBy: null,
  });
  assert.equal(writes[0]!.where.refundedAt, null);
  assert.equal(audits.length, 1);
  await assert.rejects(
    approvals().service.rejectRefund('pay-1', 'x', approver),
    (error: unknown) => error instanceof ConflictException,
  );
});

/** A paid QR order at Placed, then what rejecting it cancels and sends back. */
function rejecting({ moved = false } = {}) {
  const cancelLocked = vi.fn(() => Promise.resolve());
  const found = { id: 'order-1', onlinePayment: { id: 'pay-1' } };
  const tx = {
    restaurantOrder: {
      findFirst: () => Promise.resolve(found),
      findUniqueOrThrow: () => Promise.resolve({ status: moved ? 'PREPARING' : 'PLACED' }),
    },
  };
  const service = new OrderReportsService(
    { record: vi.fn() } as unknown as AuditLogService,
    { cancelLocked } as unknown as PosService,
    { $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as unknown as PrismaService,
    {} as ConfigService,
  );
  const refund = vi.spyOn(service, 'markRefunded').mockResolvedValue(undefined);

  return { cancelLocked, refund, service };
}

const cashier = { actorId: 'cashier' };

test('rejecting a QR order cancels its bill and refunds the guest at once', async () => {
  const { cancelLocked, refund, service } = rejecting();

  assert.deepEqual(await service.rejectQrOrder('order-1', cashier), { refunded: true });
  assert.equal(cancelLocked.mock.calls.length, 1);
  assert.deepEqual(refund.mock.calls[0], ['pay-1', cashier, { send: true }]);
});

test('a refund the gateway refuses is left on Refunds owed, and said', async () => {
  const { refund, service } = rejecting();
  refund.mockRejectedValue(new BadGatewayException('Razorpay is not answering.'));

  assert.deepEqual(await service.rejectQrOrder('order-1', cashier), {
    reason: 'Razorpay is not answering.',
    refunded: false,
  });
});

test('an order the kitchen already has is not rejected, nor refunded', async () => {
  const { cancelLocked, refund, service } = rejecting({ moved: true });

  await assert.rejects(service.rejectQrOrder('order-1', cashier), ConflictException);
  assert.equal(cancelLocked.mock.calls.length + refund.mock.calls.length, 0);
});

test('cancel order & refund takes back one the kitchen already has', async () => {
  const { cancelLocked, refund, service } = rejecting({ moved: true });

  assert.deepEqual(await service.cancelAndRefund('order-1', cashier), { refunded: true });
  assert.equal(cancelLocked.mock.calls.length, 1);
  assert.equal(refund.mock.calls.length, 1);
});
