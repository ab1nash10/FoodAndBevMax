import { expect, test } from '@playwright/test';
import { env, list, sendAsErp, type Hospital, type Store } from './erp';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

/**
 * The user, 2026-12-22: EAM sends its own item codes. A code F&B never had becomes a new item,
 * mapped to the code and set up in the Main Store; EAM item codes (under Store) lists it. The
 * next GRN with that code lands on the same item.
 */
test('a GRN with an item code F&B never had makes the item and lists the mapping', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  test.skip(!env('ERP_API_KEY') || !env('ERP_API_SECRET'), 'no ERP key in .env');
  const stores = await list<Store>(request, '/stores?isActive=true&limit=100');
  const hospitals = await list<Hospital>(request, '/hospitals?isActive=true&limit=100');
  const store = stores.find((row) => row.storeName === 'Main Store');
  test.skip(!store, 'no Main Store');
  const hospital = hospitals.find((row) => row.id === store!.hospitalId)!;
  const run = Date.now().toString(36).toUpperCase();
  const eamCode = `FNBE2E${run}`;
  // EAM keeps names in capitals; F&B saves them in Title Case like a typed name.
  const name = `E2E COCONUT WATER ${run}`;
  const shown = /E2E Coconut Water /;
  const row = (grn: string) => ({
    batch: `${grn}-1`,
    date: '2026-12-22 10:00:00',
    expiry_date: '2030-12-22',
    flag: 0,
    grn_No: grn,
    item_name: name,
    location: hospital.hospitalCode,
    part_item_code: eamCode,
    transaction_qty: '1',
  });

  const first = await sendAsErp(request, [row(`E2E-EAM-${run}-A`)]);
  expect(first.status(), await first.text()).toBe(200);
  const second = await sendAsErp(request, [row(`E2E-EAM-${run}-B`)]);
  expect(second.status(), await second.text()).toBe(200);

  const mapped = await list<{ itemCode: string; itemCreated: boolean; itemName: string }>(
    request,
    `/grn-entries/item-codes?search=${eamCode}`,
  );
  expect(mapped).toEqual([
    expect.objectContaining({ itemCreated: true, itemName: expect.stringMatching(shown) }),
  ]);

  await page.goto(`inventory/eam-item-codes?q=${eamCode}`);
  const line = page.getByRole('row', { name: new RegExp(eamCode) });
  await expect(line).toContainText(mapped[0]!.itemCode);
  await expect(line).toContainText(shown);
  await expect(line).toContainText('New item');
  await expect(line).toContainText(`E2E-EAM-${run}-A`);
});
