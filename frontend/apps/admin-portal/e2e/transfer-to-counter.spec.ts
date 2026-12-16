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
 * till sells from; there is no Counter choice. Saved as a draft and then cancelled: no stock moves.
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
  // A draft kept from an earlier visit would carry its own route.
  const startOver = page.getByRole('button', { name: 'Start over' });
  if (await startOver.isVisible()) await startOver.click();

  const route = page.getByRole('region', { name: 'Where from and to' });
  await expect(route.getByRole('group', { name: 'Destination type' })).toHaveCount(0);
  await expect(route.getByRole('combobox', { name: /^Operator/ })).toHaveCount(0);
  await route.getByRole('combobox', { name: /^Store/ }).selectOption(store.id);
  const to = route.getByRole('combobox', { name: /^Restaurant/ });
  await to.selectOption(counter.id);
  await expect(to.locator('option:checked')).toHaveText(
    new RegExp(`^${counter.restaurant.restaurantName}`),
  );
  await page.getByRole('button', { name: 'Next: items' }).click();

  await page.getByRole('combobox', { name: 'Add an item' }).fill(stock.item.itemName);
  await page
    .getByRole('option', { name: new RegExp(stock.item.itemName) })
    .first()
    .click();
  await page
    .getByRole('spinbutton', { name: `Send quantity for ${stock.item.itemName}` })
    .fill('1');
  await page.getByRole('button', { name: 'Next: check and send' }).click();
  await page.getByRole('button', { name: 'Save draft' }).click();

  await page.waitForURL(/inventory\/transfers\?id=/);
  const id = new URL(page.url()).searchParams.get('id')!;
  try {
    const saved = await api<Transfer>(request, 'GET', `/transfers/${id}`);
    expect([saved.destinationType, saved.destinationId]).toEqual(['COUNTER', counter.id]);
    // The Transfers list shows what went to a counter.
    await expect(
      page.getByRole('table').getByRole('link', { name: saved.transferNumber }),
    ).toBeVisible();
  } finally {
    await api(request, 'PATCH', `/transfers/${id}/cancel`);
  }
});
