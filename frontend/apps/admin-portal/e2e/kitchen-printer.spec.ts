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
  method: 'GET' | 'POST',
  path: string,
  data?: unknown,
) {
  const response = await request.fetch(`${organizationApi}${path}`, {
    data,
    headers: { authorization: `Bearer ${token()}` },
    method,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return ((await response.json()) as { data: T }).data;
}

// A fixed name: a second run finds the restaurant again, so nothing piles up.
const restaurantName = 'E2E Kitchen Printer';

// The user, 2026-12-04: KOTs print by themselves on the kitchen's own printer. The page (open in
// a browser whose printer is the kitchen's) prints each order placed after it opened, once; the
// ones already there wait for a tap.
test('the kitchen printer prints each new order by itself and lists the earlier ones', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const [location] = (
    await call<{ items: Array<{ id: string }> }>(request, 'GET', '/hospitals?isActive=true&limit=1')
  ).items;
  test.skip(!location, 'no active location');
  const found = (
    await call<{ items: Array<{ id: string; restaurantName: string }> }>(
      request,
      'GET',
      `/restaurants?search=${encodeURIComponent(restaurantName)}&limit=10`,
    )
  ).items.find(
    (restaurant) => restaurant.restaurantName.toLowerCase() === restaurantName.toLowerCase(),
  );
  const restaurantId =
    found?.id ??
    (
      await call<{ id: string }>(request, 'POST', '/restaurants', {
        hospitalId: location!.id,
        open24x7: true,
        restaurantName,
      })
    ).id;
  const orderKey = (
    await call<{ apiKey: string }>(request, 'POST', `/restaurants/${restaurantId}/order-key`)
  ).apiKey;
  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  const push = async (orderNumber: string) => {
    const response = await request.post(`${organizationApi}/orders`, {
      data: {
        items: [{ name: 'Masala dosa', note: 'Extra chutney', quantity: 2 }],
        orderId: `E2E-KP-${orderNumber}`,
        orderNumber,
        source: 'KIOSK',
      },
      headers: { 'x-order-key': orderKey },
    });
    expect(response.ok(), `POST /orders: ${response.status()}`).toBe(true);
  };

  await push(`A${stamp}`);

  // The restaurant's Orders screen opens the kitchen printer in its own window (Screens & links).
  await page.goto(`masters/restaurants/${restaurantId}/orders`);
  await page.getByRole('button', { name: 'Screens & links' }).click();
  const opened = page.waitForEvent('popup');
  await page
    .getByRole('region', { name: 'Kitchen printer' })
    .getByRole('button', { name: 'Open' })
    .click();
  const printer = await opened;
  await expect(printer.getByRole('heading', { name: /E2E Kitchen Printer/i })).toBeVisible();

  const earlier = printer.getByRole('listitem', { name: `Order A${stamp}` });
  await expect(earlier.getByText('Not printed')).toBeVisible();

  await push(`B${stamp}`);

  const placed = printer.getByRole('listitem', { name: `Order B${stamp}` });
  await expect(placed.getByText('Printed', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(earlier.getByText('Not printed')).toBeVisible();
});
