import { expect, test } from '@playwright/test';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

// Every list's column headers sort it, through the same address setting as its Sort menu.
test('a column header sorts the list, and a second click reverses it', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/items');
  const header = page.getByRole('columnheader', { name: /^Item/ });
  await expect(header).toHaveAttribute('aria-sort', 'none');

  // True once the first names shown are in that order (the sorted page has arrived).
  const inOrder = async (order: 'asc' | 'desc') => {
    const names = (
      await page
        .locator('tbody tr[data-record-id] td:nth-child(2) span.font-semibold')
        .allTextContents()
    )
      .slice(0, 5)
      .map((name) => name.trim().toLowerCase());
    const sorted = [...names].sort((a, b) =>
      order === 'asc' ? a.localeCompare(b) : b.localeCompare(a),
    );

    return names.length > 1 && names.join('|') === sorted.join('|');
  };

  await header.getByRole('button').click();
  await expect(page).toHaveURL(/sort=itemName(%3A|:)asc/);
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  await expect.poll(() => inOrder('asc')).toBe(true);

  await header.getByRole('button').click();
  await expect(page).toHaveURL(/sort=itemName(%3A|:)desc/);
  await expect(header).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(() => inOrder('desc')).toBe(true);
});
