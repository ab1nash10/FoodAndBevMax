import { expect, test } from '@playwright/test';

// The user, 2026-12-23: every search box has a × that empties it in one click.
test('a list search empties in one click on its ×', async ({ page }, testInfo) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/restaurants');
  const search = page.getByRole('searchbox', { name: 'Search restaurants' });

  await expect(page.getByRole('button', { name: 'Clear search' })).toHaveCount(0);
  await search.fill('coffee');
  await page.screenshot({
    path: process.env.E2E_SHOT ?? testInfo.outputPath('search-with-clear.png'),
  });
  await page.getByRole('button', { name: 'Clear search' }).click();

  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page).not.toHaveURL(/[?&]q=/);
});
