import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

type Printed = { html: string; loading: number; modules: number };

// The user, 2026-12-29: the invoice printed an empty box where its QR belongs. Nothing reaches a
// printer here, and the print is not counted on the bill.
test('the invoice QR is on the slip at the moment it prints', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  await page.route('**/pos/orders/*/prints', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { data: { copy: 1, invoicePrints: 1, kotPrints: 0 } },
    }),
  );
  await page.addInitScript(() => {
    window.localStorage.setItem('aahar.location-context', 'all');
    window.print = () => {
      Object.assign(window.top!, {
        printed: {
          html: document.documentElement.outerHTML,
          loading: [...document.images].filter((image) => !image.complete).length,
          modules: document.querySelectorAll('.qr svg path').length,
        },
      });
    };
  });
  // Orders & reports prints as the till does, and needs no till.
  await page.goto('/fandb/masters/orders?from=2026-01-01');
  // A complimentary bill's slip has no QR.
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('img', { name: 'IHC: no' }) })
    .getByRole('button', { exact: true, name: 'Invoice' })
    .first()
    .click();

  const slip = await page.waitForFunction(
    () => (window as unknown as { printed?: Printed }).printed,
  );
  const { html, loading, modules } = (await slip.jsonValue())!;
  writeFileSync(test.info().outputPath('slip.html'), html);
  expect(html).toContain('TAX INVOICE');
  expect(loading).toBe(0);
  expect(modules).toBeGreaterThan(0);
});
