import { expect, test } from '@playwright/test';
import { getPermittedPages } from '../lib/navigation';
import signIn, { withoutLiveChanges } from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());
test.beforeEach(({ page }) => withoutLiveChanges(page));

/**
 * Nothing scrolls sideways (2026-12-21): on a phone-wide window no screen is wider than the
 * window. A wide table may scroll inside its own box; the page itself never does.
 */
const pages = getPermittedPages(() => true).map((page) => page.href.replace(/^\//, ''));

test.use({ viewport: { height: 844, width: 390 } });

test('no screen scrolls sideways on a phone', async ({ page }) => {
  test.setTimeout(30 * 60_000);
  page.setDefaultTimeout(90_000);

  for (const path of pages) {
    await test.step(path, async () => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState('networkidle');

      const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth - root.clientWidth;
      });
      expect
        .soft(overflow, `${path} is ${overflow}px wider than the window`)
        .toBeLessThanOrEqual(1);
    });
  }
});

// The top bar's module pills show from 1280px: a Super Admin's ten (Store, Kitchen and Restaurant
// since 2026-12-21) must all fit there, none cut off at the end.
test('every module pill fits in the top bar on a 1280px laptop', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { height: 800, width: 1280 } });
  await withoutLiveChanges(page);
  await page.goto('dashboard');
  const row = page.getByRole('navigation', { name: 'Modules' }).locator('ul');
  await expect(row.getByRole('link').first()).toBeVisible();

  const [needed, room] = await row.evaluate((list) => [
    list.scrollWidth,
    list.parentElement?.clientWidth ?? 0,
  ]);
  expect(needed, `the pills need ${needed}px, the bar has ${room}px`).toBeLessThanOrEqual(room);
  await page.close();
});
