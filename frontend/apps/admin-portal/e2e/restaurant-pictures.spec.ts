import path from 'node:path';
import { expect, test } from '@playwright/test';
import { list } from './erp';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

// The user, 2026-12-29: uploaded pictures showed as empty boxes on AWS. On a test restaurant only.
test('a picture chosen for a restaurant shows on the list and in its edit panel', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  const restaurant = (
    await list<{ id: string; restaurantName: string }>(request, '/restaurants?search=E2E&limit=1')
  )[0]!;
  test.skip(!restaurant, 'no test restaurant');
  const name = restaurant.restaurantName;

  await page.addInitScript(() => window.localStorage.setItem('aahar.location-context', 'all'));
  await page.goto(`/fandb/masters/restaurants?q=${encodeURIComponent(name)}`);
  await page
    .getByRole('button', { name: `Edit ${name}` })
    .first()
    .click();
  const panel = page.getByRole('dialog', { name: `Edit ${name}` });
  await panel
    .getByLabel('Thumbnail upload', { exact: true })
    .setInputFiles(path.join(__dirname, '../public/brand/pos-app-192.png'));
  await page.getByRole('button', { name: 'Use photo' }).click();
  const loaded = page.waitForResponse((response) =>
    response.url().includes('/fandb/api/v1/restaurants/images/'),
  );
  await panel.getByRole('button', { name: 'Save changes' }).click();

  const image = await loaded;
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toMatch(/^image\//);
  const picture =
    /url\("?\/fandb\/api\/v1\/restaurants\/images\/|url\("http.*\/restaurants\/images\//;
  await expect(page.getByRole('img', { name: `${name} thumbnail` })).toHaveCSS(
    'background-image',
    picture,
  );
  await page.screenshot({ path: test.info().outputPath('list.png') });

  await page
    .getByRole('button', { name: `Edit ${name}` })
    .first()
    .click();
  await expect(panel.getByRole('img', { name: 'Thumbnail upload preview' })).toHaveCSS(
    'background-image',
    picture,
  );
});
