import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { Prisma } from '@prisma/client';
import { ensureMapping } from './ensure-mapping';

const menu = { categoryId: 'c1', hospitalId: 'h1', itemId: 'i1', kitchenId: null, storeId: 's1' };
type Row = Record<string, unknown>;

/** A transaction holding one store, one kitchen and the item, recording what is written. */
function fake({
  itemType = null as string | null,
  kitchenName = 'Main Kitchen',
  mapping = null as Row | null,
} = {}) {
  const writes: Array<[string, Row]> = [];
  const table = (name: string) => ({
    create: ({ data }: { data: Row }) => {
      writes.push([`${name}.create`, data]);
      return Promise.resolve({ id: 'new', ...data });
    },
    findFirst: () => Promise.resolve(mapping),
    update: ({ data }: { data: Row }) => {
      writes.push([`${name}.update`, data]);
      return Promise.resolve({ ...mapping, ...data });
    },
  });
  const tx = {
    item: {
      findFirst: () => Promise.resolve({ id: 'i1', isActive: true, itemName: 'Coke', itemType }),
      update: ({ data }: { data: Row }) => {
        writes.push(['item.update', data]);
        return Promise.resolve({});
      },
    },
    kitchen: { findFirst: () => Promise.resolve({ kitchenName }) },
    kitchenItem: table('kitchenItem'),
    store: { findFirst: () => Promise.resolve({ id: 's1' }) },
    storeItem: table('storeItem'),
  } as unknown as Prisma.TransactionClient;

  return { tx, writes };
}

test('a store item not yet there is mapped as the menu is saved, and becomes MRP', async () => {
  const { tx, writes } = fake();

  assert.equal((await ensureMapping(tx, menu, undefined, 'u1'))?.entityName, 'store_items');

  assert.deepEqual(
    writes.map(([what, data]) => [what, data.itemType ?? data.storeId]),
    [
      ['item.update', 'MRP'],
      ['storeItem.create', 's1'],
    ],
  );
});

test('a mapping the ERP made with no category takes the menu’s', async () => {
  const { tx, writes } = fake({
    itemType: 'MRP',
    mapping: { categoryId: null, id: 'm1', isActive: true },
  });

  assert.equal(await ensureMapping(tx, menu, undefined, 'u1'), null);
  assert.deepEqual(writes, [
    ['storeItem.update', { categoryId: 'c1', isActive: true, updatedBy: 'u1' }],
  ]);
});

test('Readymade in any kitchen, and a store item may go to a kitchen too (2026-12-23)', async () => {
  const kitchen = { ...menu, kitchenId: 'k1', storeId: null };

  await assert.doesNotReject(
    ensureMapping(fake({ kitchenName: 'Counter Kitchen' }).tx, kitchen, 'READYMADE', 'u1'),
  );
  await assert.doesNotReject(ensureMapping(fake({ itemType: 'MRP' }).tx, kitchen, 'LIVE', 'u1'));
});
