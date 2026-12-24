import { strict as assert } from 'node:assert';
import { hospitalScopeStorage } from '@aahar/auth';
import { test, vi } from 'vitest';
import { DASHBOARD_RECORDS_CAP, DashboardService } from './dashboard.service';

type Query = Record<string, unknown>;

// Every list method records the query it got (a DTO instance, as from the HTTP pipe) and
// answers one page; `total` above the page size marks it truncated.
function serviceWith(pages: Record<string, { items: unknown[]; total?: number }> = {}) {
  const calls: Record<string, Query> = {};
  const hits: Record<string, number> = {};
  // Each kind's findMany records its arguments and answers one named row.
  const prisma = Object.fromEntries(
    ['counter', 'kitchen', 'restaurant', 'store'].map((model) => [
      model,
      {
        findMany: (args: Query) => {
          calls[model] = args;
          return Promise.resolve([{ id: `${model}-1` }]);
        },
      },
    ]),
  );
  const list = (name: string) => ({
    list: (query: Query) => {
      hits[name] = (hits[name] ?? 0) + 1;
      // A DTO instance also has its unset fields, as undefined; compare the ones that are set.
      calls[name] = Object.fromEntries(
        Object.entries(query).filter(([, value]) => value !== undefined),
      );
      const page = pages[name] ?? { items: [] };
      return Promise.resolve({ items: page.items, meta: { total: page.total ?? 7 } });
    },
  });
  const names = [
    'employees',
    'grns',
    'hospitals',
    'items',
    'kitchenItems',
    'kitchens',
    'menus',
    'productions',
    'restaurants',
    'storeItems',
    'stores',
    'transfers',
  ] as const;
  const [
    employees,
    grns,
    hospitals,
    items,
    kitchenItems,
    kitchens,
    menus,
    productions,
    restaurants,
    storeItems,
    stores,
    transfers,
  ] = names.map(list);
  const service = new DashboardService(
    ...([
      employees,
      grns,
      hospitals,
      items,
      kitchenItems,
      kitchens,
      menus,
      productions,
      restaurants,
      storeItems,
      stores,
      transfers,
      prisma,
    ] as unknown as ConstructorParameters<typeof DashboardService>),
  );

  return { calls, hits, service };
}

// Every admin's dashboard asks the same thing: up to 23 queries for setup, 3 lists of up to
// 5,000 records. Under load (scripts/loadtest) these were the slowest calls, so the same answer
// is shared for a short while per location scope, permission set and filters.
test('setup and records: the same scope and filters are answered from memory for a while', async () => {
  vi.useFakeTimers();
  try {
    const all = ['STORE_VIEW', 'TRANSFER_VIEW', 'GRN_VIEW', 'KITCHEN_PRODUCTION_VIEW'];
    const { hits, service } = serviceWith();
    const asAdmin = (ids: string[] | null, run: () => Promise<unknown>) =>
      hospitalScopeStorage.run({ allowedHospitalIds: ids }, run);

    await asAdmin(['h1'], () => service.setup({ hospitalId: 'h1' }, all));
    await asAdmin(['h1'], () => service.setup({ hospitalId: 'h1' }, all));
    assert.equal(hits.stores, 1, 'a second admin at the same location shares the answer');

    await asAdmin(['h2'], () => service.setup({ hospitalId: 'h1' }, all));
    assert.equal(hits.stores, 2, 'another location scope is never served the first one');
    await asAdmin(['h1'], () => service.setup({ hospitalId: 'h1' }, ['STORE_VIEW']));
    assert.equal(hits.stores, 3, 'another permission set is never served the first one');

    vi.advanceTimersByTime(61_000);
    await asAdmin(['h1'], () => service.setup({ hospitalId: 'h1' }, all));
    assert.equal(hits.stores, 4, 'fresh again after a minute');

    const period = { fromDate: '2026-09-01', hospitalId: 'h1' };
    const before = hits.transfers ?? 0; // setup reads transfers too (first acknowledged)
    await asAdmin(['h1'], () => service.records(period, all));
    await asAdmin(['h1'], () => service.records(period, all));
    assert.equal(hits.transfers, before + 1);
    await asAdmin(['h1'], () => service.records({ ...period, fromDate: '2026-08-01' }, all));
    assert.equal(hits.transfers, before + 2, 'another period is its own answer');
    vi.advanceTimersByTime(31_000);
    await asAdmin(['h1'], () => service.records(period, all));
    assert.equal(hits.transfers, before + 3, 'records are kept for 30 s');
  } finally {
    vi.useRealTimers();
  }
});

const transfer = {
  businessDate: '2026-10-01',
  createdAt: '2026-10-01T09:00:00.000Z',
  hospital: { hospitalCode: 'H1', hospitalName: 'Saket', id: 'h1', isActive: true },
  hospitalId: 'h1',
  id: 't1',
  lines: [
    {
      acceptedQty: 4,
      batchNumber: 'B1',
      item: { id: 'i1', itemCode: 'ITM001', itemName: 'Rice' },
      itemId: 'i1',
      rejectedQty: 1,
      rejectionReason: 'Torn bag',
      sentQty: 5,
    },
  ],
  remarks: 'not needed',
  status: 'ACKNOWLEDGED',
  transferDate: '2026-10-01T00:00:00.000Z',
  transferNumber: 'TRF-0001',
  updatedAt: '2026-10-01T09:30:00.000Z',
};

test('records: each source is asked like the portal asked the list, with the cap as the page size', async () => {
  const { calls, service } = serviceWith();
  const all = ['TRANSFER_VIEW', 'KITCHEN_PRODUCTION_VIEW', 'GRN_VIEW'];

  await service.records({ fromDate: '2026-09-01T00:00:00.000Z', hospitalId: 'h1' }, all);

  const period = {
    fromDate: '2026-09-01T00:00:00.000Z',
    hospitalId: 'h1',
    limit: DASHBOARD_RECORDS_CAP,
    page: 1,
    sortOrder: 'desc',
  };
  assert.deepEqual(calls.transfers, { ...period, sortBy: 'transferDate' });
  assert.deepEqual(calls.productions, { ...period, sortBy: 'productionDate', status: 'POSTED' });
  // ERP GRNs received in the period (Deliveries are gone), any status.
  assert.deepEqual(calls.grns, {
    hospitalId: 'h1',
    limit: DASHBOARD_RECORDS_CAP,
    page: 1,
    receivedFrom: '2026-09-01T00:00:00.000Z',
  });
});

test('records: only the fields the dashboard reads, and truncated when the total is larger', async () => {
  const { service } = serviceWith({ transfers: { items: [transfer], total: 1 } });

  const result = await service.records({ fromDate: '2026-09-01' }, ['KITCHEN_TRANSFER_VIEW']);

  assert.deepEqual(result.transfers, {
    items: [
      {
        createdAt: transfer.createdAt,
        hospital: transfer.hospital,
        hospitalId: 'h1',
        id: 't1',
        lines: [
          {
            acceptedQty: 4,
            item: { itemName: 'Rice' },
            itemId: 'i1',
            rejectedQty: 1,
            rejectionReason: 'Torn bag',
          },
        ],
        status: 'ACKNOWLEDGED',
        transferDate: transfer.transferDate,
        updatedAt: transfer.updatedAt,
      },
    ],
    truncated: false,
  });

  const big = serviceWith({ transfers: { items: [transfer], total: DASHBOARD_RECORDS_CAP + 1 } });
  assert.equal(
    (await big.service.records({ fromDate: '2026-09-01' }, ['TRANSFER_VIEW'])).transfers?.truncated,
    true,
  );
});

test('records: a source the user may not view is neither read nor returned', async () => {
  const { calls, service } = serviceWith();

  const result = await service.records({ fromDate: '2026-09-01' }, ['GRN_VIEW']);

  assert.deepEqual(Object.keys(calls), ['grns']);
  assert.equal(result.transfers, undefined);
  assert.equal(result.productions, undefined);
  assert.ok(result.grns);
});

test('setup: counts what each list totals, here or everywhere as the dashboard did', async () => {
  const firstErpGrn = {
    grn_No: 'GRN-1',
    received_at: '2026-09-02T04:30:00.000Z',
    rows: [{ accepted_qty: 3, rejected_qty: 0, supplier: 'CAGR0008' }],
    status: 'VERIFIED',
  };
  const { calls, service } = serviceWith({ grns: { items: [firstErpGrn] } });
  const all = [
    'EMPLOYEE_VIEW',
    'GRN_VIEW',
    'HOSPITAL_VIEW',
    'ITEM_VIEW',
    'KITCHEN_ITEM_VIEW',
    'KITCHEN_VIEW',
    'RESTAURANT_MENU_VIEW',
    'RESTAURANT_VIEW',
    'STORE_ITEM_VIEW',
    'STORE_VIEW',
    'TRANSFER_VIEW',
  ];

  const result = await service.setup({ hospitalId: 'h1' }, all);

  assert.deepEqual(result.counts, {
    employees: 7,
    hospitals: 7,
    items: 7,
    kitchenItems: 7,
    kitchens: 7,
    menus: 7,
    restaurants: 7,
    storeItems: 7,
    stores: 7,
  });
  // The first ERP GRN, in the shape the dashboard read delivery GRNs in.
  assert.deepEqual(result.firstGrn, {
    grnNumber: 'GRN-1',
    lines: [{ acceptedQty: 3, rejectedQty: 0 }],
    receivedDate: '2026-09-02T04:30:00.000Z',
    status: 'VERIFIED',
    vendorName: 'CAGR0008',
  });
  assert.equal(result.firstTransfer, null);
  // Totals are counts only (limit 0: no rows loaded); locations and items are not limited to the
  // location. The first GRN and transfer still read one row.
  assert.deepEqual(calls.stores, { hospitalId: 'h1', limit: 0, page: 1 });
  assert.deepEqual(calls.hospitals, { limit: 0, page: 1 });
  assert.deepEqual(calls.items, { limit: 0, page: 1 });
  assert.deepEqual(calls.grns, { hospitalId: 'h1', limit: 1, page: 1, sortOrder: 'asc' });
  assert.deepEqual(calls.transfers, {
    hospitalId: 'h1',
    limit: 1,
    page: 1,
    sortBy: 'createdAt',
    sortOrder: 'asc',
    status: 'ACKNOWLEDGED',
  });
});

test('setup: without a permission its count and first record are left out', async () => {
  const { calls, service } = serviceWith();

  const result = await service.setup({}, ['STORE_VIEW']);

  assert.deepEqual(Object.keys(calls), ['stores']);
  assert.equal(result.counts.stores, 7);
  assert.equal(result.counts.items, undefined);
  assert.equal(result.firstGrn, undefined);
  assert.equal(result.firstTransfer, undefined);
});

// Every signed-in tab asks for its badges each minute (10% of all requests with 2,000 users): one
// answer per location scope and permission set serves them all for 15 s.
test('navCounts: the badges are shared for 15 s per scope and permission set', async () => {
  vi.useFakeTimers();
  try {
    const { hits, service } = serviceWith();
    const at = (ids: string[], run: () => Promise<unknown>) =>
      hospitalScopeStorage.run({ allowedHospitalIds: ids }, run);

    await at(['h1'], () => service.navCounts({ hospitalId: 'h1' }, ['GRN_VIEW']));
    await at(['h1'], () => service.navCounts({ hospitalId: 'h1' }, ['GRN_VIEW']));
    assert.equal(hits.grns, 1);
    await at(['h2'], () => service.navCounts({ hospitalId: 'h1' }, ['GRN_VIEW']));
    assert.equal(hits.grns, 2, 'another location scope is never served the first one');
    vi.advanceTimersByTime(16_000);
    await at(['h1'], () => service.navCounts({ hospitalId: 'h1' }, ['GRN_VIEW']));
    assert.equal(hits.grns, 3, 'fresh again after 15 s');
  } finally {
    vi.useRealTimers();
  }
});

test('navCounts: each badge is its list asked for a count only, with the same filters', async () => {
  const { calls, service } = serviceWith();

  const counts = await service.navCounts({ hospitalId: 'h1' }, [
    'TRANSFER_VIEW',
    'GRN_VIEW',
    'KITCHEN_PRODUCTION_VIEW',
  ]);

  // Built as the list endpoints build their queries (sortOrder left to each list's default).
  const here = { hospitalId: 'h1', limit: 0, page: 1 };
  // The Transfers screen lists what the store sent, so its badge counts that alone.
  assert.deepEqual(calls.transfers, {
    ...here,
    destinationType: ['RESTAURANT', 'COUNTER'],
    sourceType: 'STORE',
    status: 'PENDING_ACKNOWLEDGEMENT',
  });
  // ERP GRNs with a return still waiting.
  assert.deepEqual(calls.grns, { ...here, status: 'PENDING' });
  assert.deepEqual(calls.productions, { ...here, status: 'DRAFT' });
  assert.deepEqual(counts, { grns: 7, productions: 7, transfers: 7 });
});

test('navCounts: a list the user may not view is not asked and has no count', async () => {
  const { calls, service } = serviceWith();

  const counts = await service.navCounts({}, ['KITCHEN_TRANSFER_VIEW']);

  assert.deepEqual(counts, { grns: undefined, productions: undefined, transfers: 7 });
  assert.equal(calls.grns, undefined);
  assert.equal(calls.productions, undefined);
});

test('locationNames: one light read per kind the user may list, active and not deleted', async () => {
  const { calls, service } = serviceWith();

  const names = await service.locationNames(['STORE_VIEW', 'COUNTER_VIEW']);

  assert.deepEqual(names, {
    counters: [{ id: 'counter-1' }],
    kitchens: undefined,
    restaurants: undefined,
    stores: [{ id: 'store-1' }],
  });
  assert.equal(calls.kitchen, undefined);
  assert.equal(calls.restaurant, undefined);
  const live = { deletedAt: null, hospital: { deletedAt: null }, isActive: true };
  assert.deepEqual(calls.store!.where, live);
  assert.deepEqual(calls.counter!.where, { ...live, restaurant: { deletedAt: null } });
  assert.deepEqual(calls.store!.select, {
    hospitalId: true,
    id: true,
    storeCode: true,
    storeName: true,
  });
});
