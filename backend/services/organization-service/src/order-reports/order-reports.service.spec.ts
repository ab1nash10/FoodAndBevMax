import assert from 'node:assert/strict';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { test, vi } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { PosService } from '../pos/pos.service';
import { OrderReportsService } from './order-reports.service';

/**
 * One online payment: found through the location scope (null = not theirs), then read again under
 * its lock as still owed back (owed false: a bill took it, or it is already refunded).
 */
function reports(payment: { owed: boolean; qrOrder: { id: string } | null } | null) {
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
            ? { amount: 53, hospitalId: 'h1', provider: 'RAZORPAY', qrOrder: payment.qrOrder }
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
