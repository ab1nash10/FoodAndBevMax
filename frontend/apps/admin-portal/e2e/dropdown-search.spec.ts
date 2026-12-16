import { expect, test, type Locator } from '@playwright/test';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

/**
 * The user, 2026-12-14: every dropdown can be searched. Opening any <select> shows its options
 * under a search box, in the browser's top layer (no panel clips it); a pick sets the select as
 * the browser's own list would. Read-only: nothing saved.
 */
async function searchFor(select: Locator, label: string) {
  const page = select.page();

  await select.click();
  const search = page.getByRole('combobox', { name: 'Search options' });
  await expect(search).toBeFocused();
  expect(
    await search.evaluate((input) => input.closest('[popover]')?.matches(':popover-open')),
  ).toBe(true);
  await search.fill(label);
  await expect(
    page.getByRole('listbox').getByRole('option', { exact: true, name: label }),
  ).toBeVisible();
  await search.press('Enter');
  await expect(page.getByRole('listbox')).toBeHidden();
}

test('a list’s Sort dropdown is searched, and the pick sorts the list', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/items');
  const sort = page.locator('label', { hasText: /^Sort/ }).locator('select').first();
  const target = await sort.evaluate(
    (select: HTMLSelectElement) =>
      [...select.options]
        .filter((option) => !option.selected)
        .map(({ label, value }) => ({ label, value }))[0],
  );

  await searchFor(sort, target!.label);

  await expect(sort).toHaveValue(target!.value);
  await expect(sort).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`sort=${target!.value.replace(':', '(%3A|:)')}`));
});

test('a dropdown inside the Filters panel is searched without closing the panel early', async ({
  page,
}) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/item-mapping?tab=kitchen');
  await page.getByRole('button', { name: /^Filters/ }).click();
  const filters = page.getByRole('dialog', { name: 'Filters' });

  // Clicking in the search list is inside the panel: it stays open until the pick.
  await filters.getByLabel('Type').click();
  await page.getByRole('combobox', { name: 'Search options' }).click();
  await expect(filters).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(filters).toBeVisible();

  await searchFor(filters.getByLabel('Type'), 'Live');

  // As with the browser's list: the pick applies the filter and closes the panel.
  await expect(filters).toBeHidden();
  await expect(page).toHaveURL(/[?&]type=LIVE/);
});

// A click in the list reached the label around the select, which clicked the select: the
// browser then opened its own list over the pick (the user's screenshots, 2026-12-15). Enter on
// the select opened the browser's list too. `:open` is true while the browser's list shows.
test('a mouse pick or Enter never opens the browser’s own list', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/items');
  const sort = page.locator('label', { hasText: /^Sort/ }).locator('select').first();
  const browserList = () => sort.evaluate((select) => select.matches(':open'));

  await sort.click();
  const options = page.getByRole('listbox').getByRole('option');
  await options
    .filter({ hasNot: page.locator('svg') })
    .first()
    .click();
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(sort).toBeFocused();
  expect(await browserList()).toBe(false);

  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Search options' })).toBeFocused();
  expect(await browserList()).toBe(false);
  await page.keyboard.press('Escape');
});
