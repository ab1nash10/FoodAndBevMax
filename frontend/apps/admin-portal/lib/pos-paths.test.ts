import { expect, test } from 'vitest';
import { isTillScreen } from './pos-paths';

test('the till screens are the POS pages', () => {
  expect(isTillScreen('/pos')).toBe(true);
  expect(isTillScreen('/pos/billing')).toBe(true);
  expect(isTillScreen('/pos/history')).toBe(true);
  expect(isTillScreen('/dashboard')).toBe(false);
  expect(isTillScreen('/position')).toBe(false);
});
