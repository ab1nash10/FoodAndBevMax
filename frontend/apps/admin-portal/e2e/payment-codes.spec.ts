import { expect, test } from '@playwright/test';
import signIn from './sign-in';

test.beforeAll(() => signIn());

/**
 * The user, 2026-12-23: Pine Labs can renumber a payment method (UPI 10 → 12, say); the code is
 * changed on Payment codes, no deploy. The UPI setting follows its method's new code, and a code
 * given to two methods is refused. Put back to 10 at the end.
 */
test('a payment method gets a new Pine Labs code and the UPI setting follows it', async ({
  page,
}) => {
  page.setDefaultTimeout(30_000);
  await page.goto('masters/pos?tab=codes');
  const code = page.getByLabel('Code for UPI Sale');
  const upi = page.getByLabel(/UPI code/);
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(upi).toHaveText(/10 · UPI Sale/);

  try {
    // 12 is Airtel Bank's in the document: refused until that one moves.
    await code.fill('12');
    await save.click();
    await expect(page.getByText(/Code 12 is given to UPI Sale and Airtel Bank/)).toBeVisible();

    await code.fill('99');
    await save.click();
    await expect(page.getByText('Payment codes saved')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/UPI code/).locator('option:checked')).toHaveText('99 · UPI Sale');
  } finally {
    await page.getByLabel('Code for UPI Sale').fill('10');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Payment codes saved').last()).toBeVisible();
  }
});
