import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext } from '@playwright/test';
import signIn from './sign-in';

// What a test browser's canvas does that jsdom cannot: the restaurant photo placed in its frame
// and saved as a JPEG; the ticked rooms' QR codes as JPEGs in a .zip; a multi-restaurant QR
// opening its restaurants on a guest's phone (2026-12-23).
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
): Promise<T> {
  const response = await request.fetch(`${organizationApi}${path}`, {
    data,
    headers: { authorization: `Bearer ${token()}` },
    method,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return ((await response.json()) as { data: T }).data;
}

async function patparganj(request: APIRequestContext) {
  const { items } = await call<{ items: Array<{ hospitalName: string; id: string }> }>(
    request,
    'GET',
    '/hospitals?isActive=true&limit=100',
  );
  return items.find((location) => /patparganj/i.test(location.hospitalName)) ?? items[0];
}

test('a new restaurant photo is placed in its frame and kept as a JPEG', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/restaurants/new');
  // A real 600×200 picture, drawn by the browser.
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#1d4ed8';
    context.fillRect(0, 0, 600, 200);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });

  await page.getByLabel('Cover upload', { exact: true }).setInputFiles({
    buffer: Buffer.from(png, 'base64'),
    mimeType: 'image/png',
    name: 'front.png',
  });
  const frame = page.getByRole('dialog', { name: 'Place the cover photo' });
  await expect(frame.getByRole('button', { name: 'Use photo' })).toBeEnabled();
  await frame.getByRole('slider', { name: 'Zoom' }).fill('2');
  await frame.getByRole('button', { name: 'Use photo' }).click();

  await expect(frame).toBeHidden();
  await expect(page.getByRole('img', { name: 'Cover upload preview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Adjust cover' })).toBeVisible();
});

test('the rooms ticked download as a zip of QR JPEGs', async ({ page, request }) => {
  page.setDefaultTimeout(30_000);
  const location = await patparganj(request);
  test.skip(!location, 'no active location');
  await page.addInitScript(
    (id) => localStorage.setItem('aahar.location-context', id),
    location!.id,
  );

  await page.goto('masters/rooms');
  const firstTick = page.getByRole('checkbox', { name: /^Select (?!all )/ }).first();
  const hasRooms = await firstTick
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  test.skip(!hasRooms, 'no rooms at this location');
  await firstTick.check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 1 QR code' }).click();

  const file = await download;
  expect(file.suggestedFilename()).toBe('room-qr-codes.zip');
  const zip = readFileSync(await file.path());
  // A zip (PK) holding a JPEG (FF D8 FF).
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  expect(zip.includes(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
});

test('with nothing ticked, every restaurant’s QR downloads from the top', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const location = await patparganj(request);
  test.skip(!location, 'no active location');
  await page.addInitScript(
    (id) => localStorage.setItem('aahar.location-context', id),
    location!.id,
  );

  await page.goto('masters/restaurants');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all QR codes' }).click();

  const file = await download;
  expect(file.suggestedFilename()).toBe('restaurant-qr-codes.zip');
  // One JPEG per restaurant: a zip names each file once in its central directory.
  const zip = readFileSync(await file.path());
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  expect(zip.toString('latin1').match(/\.jpg/g)!.length).toBeGreaterThan(2);
});

test('a multi-restaurant QR opens its restaurants on a guest’s phone', async ({
  browser,
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const location = await patparganj(request);
  test.skip(!location, 'no active location');
  const { items: restaurants } = await call<{ items: Array<{ id: string }> }>(
    request,
    'GET',
    `/restaurants?hospitalId=${location!.id}&isActive=true&limit=100`,
  );
  test.skip(restaurants.length < 2, 'fewer than two restaurants here');

  // A fixed name: a second run updates it, so nothing piles up.
  const name = 'E2E Food court';
  const restaurantIds = restaurants.slice(0, 2).map((restaurant) => restaurant.id);
  const { items: existing } = await call<{ items: Array<{ id: string; name: string }> }>(
    request,
    'GET',
    `/multi-restaurant-qrs?hospitalId=${location!.id}&limit=100`,
  );
  const found = existing.find((qr) => qr.name === name);
  const qr = found
    ? await call<{ id: string }>(request, 'PUT', `/multi-restaurant-qrs/${found.id}`, {
        isActive: true,
        restaurantIds,
      })
    : await call<{ id: string }>(request, 'POST', '/multi-restaurant-qrs', {
        hospitalId: location!.id,
        name,
        restaurantIds,
      });

  await page.addInitScript(
    (id) => localStorage.setItem('aahar.location-context', id),
    location!.id,
  );
  await page.goto('masters/multi-restaurant-qr');
  await expect(page.getByRole('heading', { name: 'Multi-restaurant QR' })).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  // The guest: not signed in, on a phone.
  const guest = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { height: 800, width: 390 },
  });
  const phone = await guest.newPage();
  await phone.goto(`order/multi/${qr.id}`);
  await expect(phone.getByRole('heading', { name })).toBeVisible();
  await expect(phone.getByRole('heading', { name: 'Choose a restaurant' })).toBeVisible();
  await guest.close();
});
