import { expect, test } from '@playwright/test';
import { api, env, list, sendAsErp, type Hospital, type Store } from './erp';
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

/**
 * The user, 2026-12-23: an item a GRN brings in lands in the Main Store, and from there goes to
 * the restaurant wanted (its counter, where the till sells). Leaving the store waits for the
 * storeman's scan. The draft is cancelled at the end: no stock moves.
 */
test('a GRN item made new goes from the Main Store to a restaurant once scanned in', async ({
  request,
}) => {
  test.skip(!env('ERP_API_KEY') || !env('ERP_API_SECRET'), 'no ERP key in .env');
  const stores = await list<Store>(request, '/stores?isActive=true&limit=100');
  const hospitals = await list<Hospital>(request, '/hospitals?isActive=true&limit=100');
  const counters = await list<{ hospitalId: string; id: string }>(
    request,
    '/counters?isActive=true&limit=100',
  );
  const store = stores.find(
    (row) =>
      row.storeName === 'Main Store' && counters.some((c) => c.hospitalId === row.hospitalId),
  );
  test.skip(!store, 'no location with both a Main Store and a till');
  const hospital = hospitals.find((row) => row.id === store!.hospitalId)!;
  const counter = counters.find((row) => row.hospitalId === store!.hospitalId)!;
  const run = Date.now().toString(36).toUpperCase();
  const eamCode = `FNBT${run}`;
  const grn = `E2E-EAM-T-${run}`;
  const batch = `${grn}-1`;
  const sent = await sendAsErp(request, [
    {
      batch,
      date: '2026-12-23 10:00:00',
      expiry_date: '2030-12-23',
      flag: 0,
      grn_No: grn,
      item_name: `E2E TRANSFER JUICE ${run}`,
      location: hospital.hospitalCode,
      part_item_code: eamCode,
      transaction_qty: '2',
    },
  ]);
  expect(sent.status(), await sent.text()).toBe(200);
  const [mapping] = await list<{ itemId: string }>(
    request,
    `/grn-entries/item-codes?search=${eamCode}`,
  );
  const draft = {
    businessDate: new Date().toISOString().slice(0, 10),
    destinationId: counter.id,
    destinationType: 'COUNTER',
    hospitalId: store!.hospitalId,
    items: [{ batchNumber: batch, expiryDate: '2030-12-23', itemId: mapping!.itemId, sentQty: 1 }],
    sourceId: store!.id,
    sourceType: 'STORE',
    transferDate: new Date().toISOString(),
  };

  // Not scanned in yet: it stays in the store.
  await expect(api(request, 'POST', '/transfers', draft)).rejects.toThrow(
    /has not been scanned in at the store yet/,
  );
  // The storeman's gun reads the pack (GS1: product, expiry 301223, batch).
  await api(request, 'POST', `/grn-entries/${encodeURIComponent(grn)}/scan`, {
    code: `]C101089012345678901730122310${batch}`,
  });

  const transfer = await api<{ destinationType: string; id: string }>(
    request,
    'POST',
    '/transfers',
    draft,
  );
  try {
    expect(transfer.destinationType).toBe('COUNTER');
  } finally {
    await api(request, 'PATCH', `/transfers/${transfer.id}/cancel`);
  }
});
