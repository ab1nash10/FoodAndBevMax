import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import { PaymentCodesService } from './payment-codes.service';

function codes() {
  let row: Record<string, unknown> | null = null;
  const audits: unknown[] = [];
  const prisma = {
    paymentCodeSetting: {
      findUnique: () => Promise.resolve(row),
      upsert: ({ create }: { create: Record<string, unknown> }) => {
        row = create;
        return Promise.resolve(row);
      },
    },
  } as unknown as PrismaService;
  const audit = {
    record: (entry: unknown) => Promise.resolve(void audits.push(entry)),
  } as unknown as AuditLogService;

  return { audits, service: new PaymentCodesService(audit, prisma) };
}

test("until codes are saved, Pine Labs' own; saved ones are returned and audited", async () => {
  const { audits, service } = codes();

  const start = await service.get();
  assert.equal(start.pinelabsCardCode, '1');
  assert.equal(start.pinelabsUpiCode, '10');

  await service.save(
    { pinelabsCardCode: '2', pinelabsModes: start.pinelabsModes, pinelabsUpiCode: '11' },
    { actorId: 'u1' },
  );

  const saved = await service.get();
  assert.equal(saved.pinelabsCardCode, '2');
  assert.equal(saved.pinelabsUpiCode, '11');
  assert.equal(audits.length, 1);
});

test('the payment method list starts as the Pine Labs document and is saved as edited', async () => {
  const { service } = codes();
  const start = await service.get();

  assert.ok(start.pinelabsModes.some((mode) => mode.code === '10' && mode.name === 'UPI Sale'));
  assert.equal(start.pinelabsModes.length, 31);

  // Pine Labs moves UPI Sale to 12: the list and the UPI code change together.
  const pinelabsModes = [
    { code: '1', name: 'Card' },
    { code: '12', name: 'UPI Sale' },
  ];
  await service.save({ pinelabsCardCode: '1', pinelabsModes, pinelabsUpiCode: '12' }, {});

  assert.deepEqual(await service.get(), {
    pinelabsCardCode: '1',
    pinelabsModes,
    pinelabsUpiCode: '12',
  });
});

test('refuses a code used twice, or a card/UPI code not in the list', async () => {
  const { service } = codes();
  const card = { code: '1', name: 'Card' };

  await assert.rejects(
    service.save(
      {
        pinelabsCardCode: '1',
        pinelabsModes: [card, { code: '1', name: 'UPI Sale' }],
        pinelabsUpiCode: '1',
      },
      {},
    ),
    /Code 1 is given to Card and UPI Sale/,
  );
  await assert.rejects(
    service.save({ pinelabsCardCode: '1', pinelabsModes: [card], pinelabsUpiCode: '12' }, {}),
    /UPI code 12 is not in the payment method list/,
  );
});
