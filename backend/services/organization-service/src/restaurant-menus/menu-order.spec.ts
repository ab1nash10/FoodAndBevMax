import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { inMenuOrder } from './menu-order';

const ranks = (rows: Array<{ categoryId: string; sortOrder: number }>) =>
  ({ restaurantCategoryOrder: { findMany: () => Promise.resolve(rows) } }) as unknown as Parameters<
    typeof inMenuOrder
  >[0];

// As the database returns them: Item Categories' order, then each item's place.
const fetched = [
  { categoryId: 'breakfast', id: 'idli' },
  { categoryId: 'breakfast', id: 'dosa' },
  { categoryId: 'drinks', id: 'tea' },
  { categoryId: 'lunch', id: 'thali' },
  { categoryId: null, id: 'water' },
];
const ids = (menus: Array<{ id: string }>) => menus.map((menu) => menu.id);

test("a restaurant's own category order comes first; each category keeps its items' order", async () => {
  const menus = await inMenuOrder(
    ranks([
      { categoryId: 'lunch', sortOrder: 1 },
      { categoryId: 'breakfast', sortOrder: 2 },
    ]),
    'r1',
    [...fetched],
  );

  // Drinks was not arranged: after the arranged ones, as fetched; no category stays last.
  assert.deepEqual(ids(menus), ['thali', 'idli', 'dosa', 'tea', 'water']);
});

test('a restaurant never arranged keeps the order on Item Categories', async () => {
  assert.deepEqual(ids(await inMenuOrder(ranks([]), 'r1', [...fetched])), ids(fetched));
});
