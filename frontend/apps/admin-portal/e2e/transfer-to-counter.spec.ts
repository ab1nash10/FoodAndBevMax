import { expect, test } from '@playwright/test';
import { api, list } from './erp';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

type Counter = { hospitalId: string; id: string; restaurant: { restaurantName: string } };
type Stock = {
  availableQty: number | string;
  awaitingScan?: boolean;
  item: { itemName: string };
  locationId: string;
};
type Transfer = {
  destinationId: string;
  destinationType: string;
  id: string;
  transferNumber: string;
};

/**
 * The user, 2026-12-15: "To: Restaurant" sends store stock to the restaurant's counter, which its
 * till sells from; there is no Counter choice. One panel, like Distribute stock (2026-12-23).
 * The dispatch is held here and the draft cancelled: no stock moves.
 */
test('a store transfer to a restaurant goes to its counter and shows in the list', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const stores = await list<{ hospitalId: string; id: string; storeName: string }>(
    request,
    '/stores?isActive=true&limit=100',
  );
  const counters = await list<Counter>(request, '/counters?isActive=true&limit=100');
  let found: { counter: Counter; stock: Stock; store: (typeof stores)[number] } | undefined;

  for (const store of stores) {
    const counter = counters.find((row) => row.hospitalId === store.hospitalId);
    if (!counter) continue;
    const stock = (
      await list<Stock>(
        request,
        `/stock-balances?locationType=STORE&locationId=${store.id}&limit=100`,
      )
    ).find((row) => Number(row.availableQty) >= 1 && !row.awaitingScan);
    if (stock) {
      found = { counter, stock, store };
      break;
    }
  }
  test.skip(!found, 'no store with scanned stock at a location with a till');
  const { counter, stock, store } = found!;

  await page.addInitScript(
    (id) => window.localStorage.setItem('aahar.location-context', id),
    store.hospitalId,
  );
  await page.goto('inventory/transfers/new');
  const panel = page.getByRole('dialog', { name: 'New distribution' });
  await panel.getByRole('combobox', { name: /^From/ }).selectOption(`STORE:${store.id}`);
  const to = panel.getByRole('combobox', { name: /^To/ });
  await to.selectOption(counter.id);
  await expect(to.locator('option:checked')).toHaveText(
    new RegExp(`^${counter.restaurant.restaurantName}`),
  );
  await panel
    .getByRole('spinbutton', { exact: true, name: `${stock.item.itemName} quantity` })
    .fill('1');
  // Held at the dispatch, so no stock leaves the store.
  await page.route('**/transfers/*/dispatch', (route) =>
    route.fulfill({ json: { message: 'Held by the test', success: false }, status: 400 }),
  );
  await panel.getByRole('button', { name: 'Send transfer' }).click();

  // Saved but not sent: the draft opens beside the list.
  await page.waitForURL(/inventory\/transfers\?id=/);
  const id = new URL(page.url()).searchParams.get('id')!;
  try {
    const saved = await api<Transfer>(request, 'GET', `/transfers/${id}`);
    expect([saved.destinationType, saved.destinationId]).toEqual(['COUNTER', counter.id]);
    // The Stock distribute list shows what went to a counter.
    await expect(
      page.getByRole('table').getByRole('link', { name: saved.transferNumber }),
    ).toBeVisible();
  } finally {
    await api(request, 'PATCH', `/transfers/${id}/cancel`);
  }
});
