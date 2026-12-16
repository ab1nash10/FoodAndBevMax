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
