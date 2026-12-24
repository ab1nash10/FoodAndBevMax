import { expect, test, type Locator } from '@playwright/test';
import signIn from './sign-in';

test.beforeAll(() => signIn());

/** Space left of and right of the knob inside its track; negative = sticking out. */
const gaps = (toggle: Locator) =>
  toggle.evaluate((el) => {
    const track = el.getBoundingClientRect();
    const knob = el.firstElementChild!.getBoundingClientRect();
    return Math.min(knob.left - track.left, track.right - knob.right);
  });

test('switch knobs stay inside their tracks, at rest and while pressed', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('aahar.location-context', 'all'));
  await page.goto('masters/pos');
  const switches = page.getByRole('switch');
  await switches.first().waitFor({ timeout: 60_000 });

  for (const toggle of await switches.all()) {
    await expect.poll(() => gaps(toggle)).toBeGreaterThanOrEqual(1);
  }

  const first = switches.first();
  await first.hover();
  await page.mouse.down();
  await page.waitForTimeout(250);
  expect(await gaps(first)).toBeGreaterThanOrEqual(0.5);
  // Released elsewhere, so nothing is switched.
  await page.mouse.move(0, 0);
  await page.mouse.up();
});
