import { expect, test, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ organizationApi: {} }));

const holding =
  (...codes: string[]) =>
  (code: string | string[]) =>
    (Array.isArray(code) ? code : [code]).some((one) => codes.includes(one));

test('each POS tab needs its own permission, so ?tab= cannot open one the user lacks', async () => {
  const { posTabFor } = await import('./pos-master-page');

  expect(posTabFor('payments', holding('POS_DEVICE_VIEW'))).toBe('devices');
  expect(posTabFor('devices', holding('PAYMENT_MACHINE_VIEW'))).toBe('payments');
  expect(posTabFor('payments', holding('POS_DEVICE_VIEW', 'PAYMENT_MACHINE_VIEW'))).toBe(
    'payments',
  );
  // Importing the page pulls in its whole UI tree, which takes a few seconds in a full run.
}, 30_000);
