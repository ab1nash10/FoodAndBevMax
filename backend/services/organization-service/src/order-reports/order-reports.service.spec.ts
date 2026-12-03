import assert from 'node:assert/strict';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { test, vi } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { PosService } from '../pos/pos.service';
import { OrderReportsService } from './order-reports.service';

/** One QR order in the given state; the read goes through the location scope (null = not theirs). */
function reports(order: { hospitalId: string; status: string } | null) {
  const record = vi.fn(() => Promise.resolve());
  const updateMany = vi.fn(({ where }: { where: { status: string } }) =>
    Promise.resolve({ count: order && order.status === where.status ? 1 : 0 }),
  );
  const prisma = {
    qrOrder: { findFirst: vi.fn(() => Promise.resolve(order)), updateMany },
  };
  const service = new OrderReportsService(
    { record } as unknown as AuditLogService,
    {} as PosService,
    prisma as unknown as PrismaService,
  );
  return { record, service, updateMany };
}

test('a QR order paid but not billed is marked refunded once, and leaves the refund list', async () => {
  const { record, service, updateMany } = reports({ hospitalId: 'h1', status: 'PAID_NOT_BILLED' });

  await service.markRefunded('qr-1', { actorId: 'admin-1', ipAddress: '10.0.0.1' });

  assert.deepEqual(updateMany.mock.calls[0]?.[0], {
    data: { status: 'REFUNDED' },
    where: { id: 'qr-1', status: 'PAID_NOT_BILLED' },
  });
  assert.equal(record.mock.calls.length, 1);
  assert.deepEqual(
    (record.mock.calls[0] as unknown as [{ actorId: string; newValue: unknown }])[0].newValue,
    { status: 'REFUNDED' },
  );
});

test('only an order waiting for its refund, at the user’s own location, can be marked', async () => {
  // Already refunded (two admins at once), or never paid: nothing changes, and it says so.
  await assert.rejects(
    reports({ hospitalId: 'h1', status: 'REFUNDED' }).service.markRefunded('qr-1', {}),
    (error: unknown) =>
      error instanceof ConflictException && /no longer waiting for a refund/.test(error.message),
  );
  // Another location's order reads as missing through the scope.
  const elsewhere = reports(null);
  await assert.rejects(elsewhere.service.markRefunded('qr-1', {}), NotFoundException);
  assert.equal(elsewhere.updateMany.mock.calls.length, 0);
});
