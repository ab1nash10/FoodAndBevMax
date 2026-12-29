import { expect, test, type APIRequestContext } from '@playwright/test';
import { api, env, list, mainStoreItem, sendAsErp } from './erp';
import signIn from './sign-in';

// The saved session may have been ended by another spec signing in (one browser at a time).
test.beforeAll(() => signIn());

type Transfer = {
  id: string;
  lines: { batchNumber: string | null; id: string }[];
  transferNumber: string;
};

async function held(request: APIRequestContext, type: string, id: string, batch: string) {
  const rows = await list<{ availableQty: number | string }>(
    request,
    `/stock-balances?locationType=${type}&locationId=${id}&batchNumber=${batch}&limit=10`,
  );
  return rows.reduce((total, row) => total + Number(row.availableQty), 0);
}

// A batch is sent back to the store (POS → Return to store does it on a till); the store reviews it on Return from store:
// one of the 3 is wastage, so the other 2 go into its stock.
test('a restaurant returns stock to the store and the store reviews it', async ({
  page,
  request,
}) => {
  page.setDefaultTimeout(30_000);
  test.skip(!env('ERP_API_KEY') || !env('ERP_API_SECRET'), 'no ERP key in .env');
  const found = await mainStoreItem(request);
  test.skip(!found, 'no item set up in a Main Store');
  const { hospital, mapped, store } = found!;
  const restaurant = (
    await list<{ id: string }>(
      request,
      `/restaurants?hospitalId=${hospital.id}&isActive=true&limit=1`,
    )
  )[0]!;
  test.skip(!restaurant, 'no restaurant at that location');
  const batch = `E2E-RTN-${Date.now().toString(36)}`;
  const expiryDate = '2030-10-26';

  // The ERP brings 3 of a fresh batch into the store, and the store issues them to the restaurant.
  const grn = await sendAsErp(request, [
    {
      batch,
      date: '2026-10-26 15:50:00',
      expiry_date: expiryDate,
      flag: 0,
      grn_No: batch,
      item_name: mapped.item.itemName,
      location: hospital.hospitalCode,
      part_item_code: mapped.item.itemCode,
      transaction_qty: '3',
    },
  ]);
  expect(grn.status(), await grn.text()).toBe(200);
  // The storeman scans the batch in (here its number, typed): only then can it leave the store.
  await api(request, 'POST', `/grn-entries/${batch}/scan`, { code: batch });
  const [receiver] = await api<{ id: string }[]>(
    request,
    'GET',
    `/transfers/receivers?hospitalId=${hospital.id}`,
  );
  const issue = await api<Transfer>(request, 'POST', '/transfers', {
    destinationId: restaurant.id,
    destinationType: 'RESTAURANT',
    hospitalId: hospital.id,
    items: [{ batchNumber: batch, expiryDate, itemId: mapped.itemId, sentQty: 3 }],
    receiverId: receiver?.id,
    sourceId: store.id,
    sourceType: 'STORE',
    transferDate: new Date().toISOString(),
  });
  const issued = await api<Transfer>(request, 'PATCH', `/transfers/${issue.id}/dispatch`);
  await api(request, 'POST', '/transfer-acknowledgements', {
    items: [{ acceptedQty: 3, rejectedQty: 0, transferLineId: issued.lines[0]!.id }],
    transferId: issue.id,
  });
  expect(await held(request, 'RESTAURANT', restaurant.id, batch)).toBe(3);

  // All 3 go back to the store.
  await page.addInitScript(
    (id) => window.localStorage.setItem('aahar.location-context', id),
    hospital.id,
  );
  const back = await api<Transfer>(request, 'POST', '/transfers', {
    destinationId: store.id,
    destinationType: 'STORE',
    hospitalId: hospital.id,
    items: [{ batchNumber: batch, expiryDate, itemId: mapped.itemId, sentQty: 3 }],
    sourceId: restaurant.id,
    sourceType: 'RESTAURANT',
    transferDate: new Date().toISOString(),
  });
  await api(request, 'PATCH', `/transfers/${back.id}/dispatch`);
  expect(await held(request, 'RESTAURANT', restaurant.id, batch)).toBe(0);

  // Return from store: 1 of the 3 is written off.
  const returns = await list<Transfer>(
    request,
    `/transfers?destinationType=STORE&status=PENDING_ACKNOWLEDGEMENT&hospitalId=${hospital.id}&limit=100`,
  );
  const sentBack = returns.find((transfer) =>
    transfer.lines.some((line) => line.batchNumber === batch),
  )!;
  await page.goto('inventory/returns');
  await page.getByRole('button', { name: `Review return ${sentBack.transferNumber}` }).click();
  await page.getByLabel(`Wastage of ${mapped.item.itemName}, batch ${batch}`).fill('1');
  await page.getByRole('button', { name: 'Approve return' }).click();
  await expect(page.getByRole('button', { name: 'Download return' })).toBeEnabled();

  expect(await held(request, 'STORE', store.id, batch)).toBe(2);
  expect(await held(request, 'RESTAURANT', restaurant.id, batch)).toBe(0);
});
