import { expect, test } from '@playwright/test';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

const lists = [
  'masters/restaurants',
  'masters/hospitals',
  'masters/stores',
  'masters/kitchens',
  'masters/entities',
  'masters/rooms',
  'masters/employees',
  'masters/employee-discounts',
  'masters/item-categories',
  'masters/items',
  'masters/items?view=list',
  'masters/restaurant-menus',
  'users',
];

// The user, 2026-12-29: on a list with tick boxes the "Saved" tag sat in the box's narrow cell and
// was cut off at the table's left edge. It belongs in the cell that names the record.
test('the Saved tag fits in its row, on lists with tick boxes too', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => window.localStorage.setItem('aahar.location-context', 'all'));
  let ticked = 0;

  for (const list of lists) {
    await page.goto(list);
    const row = page.locator('tr[data-record-id]').first();
    if (
      !(await row.waitFor({ timeout: 15_000 }).then(
        () => true,
        () => false,
      ))
    )
      continue;
    const tags = await row.evaluate((tr) => {
      tr.setAttribute('data-flash', '');
      const found = [...tr.children]
        .map((cell) => ({ cell, style: getComputedStyle(cell, '::after') }))
        .filter(({ style }) => style.content.includes('Saved'))
        .map(({ cell, style }) => ({
          // Room between the cell's left edge and the tag's.
          left:
            cell.getBoundingClientRect().width - parseFloat(style.right) - parseFloat(style.width),
          tickBox: Boolean(cell.querySelector('input[type="checkbox"]')),
        }));
      tr.removeAttribute('data-flash');
      return { found, ticks: Boolean(tr.querySelector('td:first-child input[type="checkbox"]')) };
    });
    if (tags.ticks) ticked += 1;
    expect.soft(tags.found, list).toHaveLength(1);
    expect.soft(tags.found[0]?.tickBox, list).toBe(false);
    expect.soft(tags.found[0]?.left, list).toBeGreaterThan(0);
  }
  expect(ticked).toBeGreaterThan(0);
});
