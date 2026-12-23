import { expect, test } from '@playwright/test';
import { api, list } from './erp';
import signIn from './sign-in';

test.beforeAll(() => signIn());

type Menu = {
  categoryId: string;
  hospitalId: string;
  id: string;
  item: { itemName: string; itemType: string | null };
  itemId: string;
  itemType: string;
  kitchenId: string | null;
  restaurantId: string;
};

/**
 * The user, 2026-12-23: the same item may be Readymade on one menu (from a kitchen) and MRP on
 * another (from a store); MRP is never locked. Each entry keeps its own type. The MRP entry made
 * here is deleted at the end.
 */
test('one item is Readymade from a kitchen and MRP from a store, each entry its own type', async ({
  request,
}) => {
  const menus = await list<Menu>(request, '/restaurant-menus?limit=100&isActive=true');
  const ready = menus.find((menu) => menu.kitchenId && menu.itemType === 'READYMADE');
  test.skip(!ready, 'no Readymade menu entry to try');
  const stores = await list<{ hospitalId: string; id: string }>(
    request,
    '/stores?isActive=true&limit=100',
  );
  const store = stores.find((row) => row.hospitalId === ready!.hospitalId);
  test.skip(!store, 'no store at that location');
  const categories = await list<{ id: string }>(
    request,
    '/item-categories?isActive=true&limit=100',
  );
  // Another category, so the store entry is not a repeat of the kitchen one.
  const category = categories.find((row) => row.id !== ready!.categoryId)!;

  const mrp = await api<Menu>(request, 'POST', '/restaurant-menus', {
    categoryId: category.id,
    itemId: ready!.itemId,
    price: 10,
    restaurantId: ready!.restaurantId,
    roomPrice: 10,
    storeId: store!.id,
  });
  try {
    expect(mrp.itemType).toBe('MRP');
    // The kitchen entry stays Readymade.
    expect((await api<Menu>(request, 'GET', `/restaurant-menus/${ready!.id}`)).itemType).toBe(
      'READYMADE',
    );
  } finally {
    await api(request, 'DELETE', `/restaurant-menus/${mrp.id}`);
  }
});
