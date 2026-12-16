import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext } from '@playwright/test';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

const organizationApi = process.env.E2E_ORGANIZATION_URL ?? 'http://localhost:4003/api/v1';

function token(): string {
  const session = JSON.parse(readFileSync('e2e/.auth.json', 'utf8')) as {
    origins: { localStorage: { value: string }[] }[];
  };
  return (JSON.parse(session.origins[0]?.localStorage[0]?.value ?? '{}') as { accessToken: string })
    .accessToken;
}

async function call<T>(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  data?: unknown,
  allow: number[] = [],
) {
  const response = await request.fetch(`${organizationApi}${path}`, {
    data,
    headers: { authorization: `Bearer ${token()}` },
    method,
  });
  expect(
    response.ok() || allow.includes(response.status()),
    `${method} ${path}: ${response.status()} ${await response.text()}`,
  ).toBe(true);
  return ((await response.json()) as { data: T }).data;
}

type Named = { id: string } & Record<string, unknown>;
type Arrangement = {
  categories: Array<{ categoryId: string; categoryName: string; items: Named[] }>;
};
const same = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase();

/** The record named `name` (any case), made once: a second run finds it again. */
async function findOrMake(
  request: APIRequestContext,
  path: string,
  field: string,
  name: string,
  body: Record<string, unknown>,
) {
  const { items } = await call<{ items: Named[] }>(
    request,
    'GET',
    `${path}?search=${encodeURIComponent(name)}&limit=20`,
  );
  return (
    items.find((entry) => same(entry[field], name))?.id ??
    (await call<Named>(request, 'POST', path, { [field]: name, ...body })).id
  );
}

// The user, 2026-12-09: a screen to set the order guests see a restaurant's menu in, its
// categories and the items in each, per restaurant; each move is saved at once.
test("menu order: arrows reorder a restaurant's categories and items, and the kiosk follows", async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const [location] = (
    await call<{ items: Named[] }>(request, 'GET', '/hospitals?isActive=true&limit=1')
  ).items;
  test.skip(!location, 'no active location');
  const [kitchen] = (
    await call<{ items: Named[] }>(
      request,
      'GET',
      `/kitchens?hospitalId=${location!.id}&isActive=true&limit=1`,
    )
  ).items;
  test.skip(!kitchen, 'no kitchen at the first location');

  const restaurantId = await findOrMake(
    request,
    '/restaurants',
    'restaurantName',
    'E2E Menu Order',
    { hospitalId: location!.id, open24x7: true },
  );
  const starters = await findOrMake(
    request,
    '/item-categories',
    'categoryName',
    'Menu Order Starters',
    {},
  );
  const mains = await findOrMake(
    request,
    '/item-categories',
    'categoryName',
    'Menu Order Mains',
    {},
  );
  const dishes = [
    { categoryId: starters, name: 'Menu Order Soup' },
    { categoryId: starters, name: 'Menu Order Salad' },
    { categoryId: mains, name: 'Menu Order Curry' },
  ];
  for (const dish of dishes) {
    const itemId = await findOrMake(request, '/items', 'itemName', dish.name, { type: 'VEG' });
    const mapping = { categoryId: dish.categoryId, itemId, kitchenId: kitchen!.id };
    // Already mapped or on the menu from an earlier run: 409, kept as it is.
    // Live: made to order at any kitchen (Readymade is the Main Kitchen's only).
    await call(request, 'POST', '/kitchen-items', { ...mapping, itemType: 'LIVE' }, [409]);
    await call(
      request,
      'POST',
      '/restaurant-menus',
      { ...mapping, price: 100, restaurantId, roomPrice: 120 },
      [409],
    );
  }

  const arrangement = () =>
    call<Arrangement>(request, 'GET', `/restaurant-menus/arrangement?restaurantId=${restaurantId}`);
  const names = (data: Arrangement) =>
    data.categories.map((category) => [
      category.categoryName.toLowerCase(),
      category.items.map((item) => String(item.itemName).toLowerCase()),
    ]);
  const itemIds = (data: Arrangement, category: string, order: string[]) =>
    order.map(
      (name) =>
        data.categories
          .find((entry) => entry.categoryId === category)!
          .items.find((item) => same(item.itemName, name))!.id,
    );
  // Each run starts from the same order: Starters (Soup, Salad), then Mains.
  const start = await arrangement();
  await call(request, 'PUT', '/restaurant-menus/arrangement', {
    categoryIds: [starters, mains],
    menuIds: [
      ...itemIds(start, starters, ['Menu Order Soup', 'Menu Order Salad']),
      ...itemIds(start, mains, ['Menu Order Curry']),
    ],
    restaurantId,
  });

  // The top bar at the restaurant's location (the screen lists that location's restaurants).
  await page.addInitScript(
    (id) => localStorage.setItem('aahar.location-context', id),
    location!.id,
  );
  await page.goto('masters/menu-order');
  await page.getByRole('combobox', { name: 'Restaurant' }).selectOption(restaurantId);
  const order = page.getByRole('list', { name: 'Category order' });
  await expect(
    order.getByRole('button', { expanded: false, name: /Menu Order Mains/i }),
  ).toBeVisible();

  await order.getByRole('button', { name: /Move Menu Order Mains up/i }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect.poll(async () => names(await arrangement())[0]?.[0]).toBe('menu order mains');

  await order.getByRole('button', { expanded: false, name: /Menu Order Starters/i }).click();
  await order.getByRole('button', { name: /Move Menu Order Salad up/i }).click();
  await expect
    .poll(async () => names(await arrangement()))
    .toEqual([
      ['menu order mains', ['menu order curry']],
      ['menu order starters', ['menu order salad', 'menu order soup']],
    ]);

  // Guests see it: the kiosk lists the menu in that order.
  const { boardToken } = await call<{ boardToken: string }>(
    request,
    'POST',
    `/restaurants/${restaurantId}/board-link`,
    { regenerate: false },
  );
  const kiosk = await call<{ items: Array<{ itemName: string }> }>(
    request,
    'GET',
    `/kiosk/${restaurantId}/menu?token=${encodeURIComponent(boardToken)}`,
  );
  expect(kiosk.items.map((item) => item.itemName.toLowerCase())).toEqual([
    'menu order curry',
    'menu order salad',
    'menu order soup',
  ]);

  // Or dragged into place with the mouse (2026-12-10): Starters back on top, then Soup above Salad.
  const row = (name: RegExp) => order.locator('[draggable="true"]', { hasText: name });
  await row(/Menu Order Starters/i).dragTo(row(/Menu Order Mains/i));
  await expect
    .poll(async () => names(await arrangement()))
    .toEqual([
      ['menu order starters', ['menu order salad', 'menu order soup']],
      ['menu order mains', ['menu order curry']],
    ]);
  await row(/Menu Order Soup/i).dragTo(row(/Menu Order Salad/i));
  await expect
    .poll(async () => names(await arrangement()))
    .toEqual([
      ['menu order starters', ['menu order soup', 'menu order salad']],
      ['menu order mains', ['menu order curry']],
    ]);
});
