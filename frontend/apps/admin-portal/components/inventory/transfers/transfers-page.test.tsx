import { screen, waitFor, within } from '@testing-library/react';
import type { Transfer } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at, router } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { downloadCsv } from '@/lib/csv';
import { printDistributionMemo } from '@/lib/inventory-prints';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { TransfersPageClient } from './transfers-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/csv', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  downloadCsv: vi.fn(),
}));
vi.mock('@/lib/inventory-prints', () => ({ printDistributionMemo: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    cancelTransfer: vi.fn(),
    dispatchTransfer: vi.fn(),
    getLocationNames: vi.fn(),
    getTransfer: vi.fn(),
    listCounters: vi.fn(),
    listKitchens: vi.fn(),
    listRestaurants: vi.fn(),
    listStockBalances: vi.fn(),
    listStores: vi.fn(),
    listTransferReceivers: vi.fn(),
    listTransfers: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

const line = (patch: Partial<Transfer['lines'][number]>) =>
  ({
    acceptedQty: 0,
    batchNumber: 'R-1',
    expiryDate: null,
    id: 'line-1',
    item: { id: 'item-1', itemName: 'Rice' },
    rejectedQty: 0,
    rejectionReason: null,
    sentQty: 10,
    ...patch,
  }) as Transfer['lines'][number];

const transfer = (patch: Partial<Transfer>): Transfer =>
  ({
    businessDate: '2026-11-18',
    createdAt: '2026-11-18T09:00:00.000Z',
    destinationId: 'rest-1',
    destinationType: 'RESTAURANT',
    hospital: ppg,
    hospitalId: ppg.id,
    id: 'tr-1',
    lines: [line({})],
    remarks: null,
    sourceId: 'store-1',
    sourceType: 'STORE',
    status: 'DRAFT',
    transferDate: '2026-11-18T09:00:00.000Z',
    transferNumber: 'TR-001',
    updatedAt: '2026-11-18T09:00:00.000Z',
    ...patch,
  }) as Transfer;

const draft = transfer({});
const pending = transfer({
  id: 'tr-2',
  status: 'PENDING_ACKNOWLEDGEMENT',
  transferNumber: 'TR-002',
});
const partial = transfer({
  id: 'tr-3',
  lines: [
    line({ acceptedQty: 10 }),
    line({ acceptedQty: 0, id: 'line-2', rejectedQty: 4, rejectionReason: 'Spoilt', sentQty: 4 }),
  ],
  status: 'ACKNOWLEDGED',
  transferNumber: 'TR-003',
});

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/transfers');
  atLocation(ppg);
  signedIn([
    'TRANSFER_VIEW',
    'TRANSFER_CREATE',
    'TRANSFER_ACKNOWLEDGE',
    'STORE_VIEW',
    'RESTAURANT_VIEW',
  ]);
  api.getLocationNames.mockReturnValue(
    reply({
      counters: [],
      kitchens: [],
      restaurants: [{ id: 'rest-1', restaurantCode: 'CAF', restaurantName: 'Cafeteria' }],
      stores: [{ id: 'store-1', storeCode: 'MS', storeName: 'Main Store' }],
    }) as never,
  );
  api.listStores.mockReturnValue(page([{ id: 'store-1', storeName: 'Main Store' }]) as never);
  api.listKitchens.mockReturnValue(page([]));
  api.listCounters.mockReturnValue(page([]));
  api.listStockBalances.mockReturnValue(page([]));
  api.listTransferReceivers.mockReturnValue(reply([]));
  api.listRestaurants.mockReturnValue(
    page([{ id: 'rest-1', restaurantName: 'Cafeteria' }]) as never,
  );
  api.listTransfers.mockImplementation(((query: { limit?: number }) =>
    query.limit === 0
      ? reply({
          items: [],
          meta: {
            limit: 0,
            page: 1,
            statusCounts: { ACKNOWLEDGED: 4, DRAFT: 2, PENDING_ACKNOWLEDGEMENT: 1 },
            total: 7,
            totalPages: 1,
          },
        })
      : page([draft, pending, partial])) as never);
});

const listRequests = () =>
  api.listTransfers.mock.calls.map(([query]) => query).filter((query) => query?.limit !== 0);
const table = () => within(screen.getByRole('table'));
const rowOf = (number: string) => table().getByRole('link', { name: number }).closest('tr')!;

describe('the transfer list', () => {
  it('shows each transfer’s route, operator and where it stands', async () => {
    api.listTransfers.mockImplementation(((query: { limit?: number }) =>
      query.limit === 0
        ? reply({ items: [], meta: { limit: 0, page: 1, total: 3, totalPages: 1 } })
        : page([
            { ...draft, createdByName: 'Asha', destinationType: 'COUNTER' },
            { ...pending, receiverId: 'user-ravi', receiverName: 'Ravi Kumar' },
            partial,
          ])) as never);
    renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });

    const draftRow = within(rowOf('TR-001'));
    expect(await draftRow.findByText('Main Store')).toBeInTheDocument();
    expect(draftRow.getByText('Anyone at the counter')).toBeInTheDocument();
    expect(draftRow.getByText('Asha')).toBeInTheDocument();
    expect(draftRow.getByText('Not dispatched')).toBeInTheDocument();
    expect(within(rowOf('TR-002')).getByText('Ravi Kumar')).toBeInTheDocument();
    expect(within(rowOf('TR-002')).getByText('Cafeteria')).toBeInTheDocument();
    expect(within(rowOf('TR-003')).getByText('Accepted partially')).toBeInTheDocument();
  });

  it('prints a memo, naming each batch sent', async () => {
    api.getTransfer.mockReturnValue(reply({ ...pending, createdByName: 'Asha' }));
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-002' });

    await user.click(screen.getByRole('button', { name: 'Print memo TR-002' }));

    await waitFor(() => expect(printDistributionMemo).toHaveBeenCalled());
    expect(vi.mocked(printDistributionMemo).mock.calls[0]![0]).toMatchObject({
      items: [{ itemName: 'Rice (batch R-1)', quantity: 10 }],
      receiverName: 'Anyone at the counter',
      restaurantName: 'Cafeteria',
      transferNumber: 'TR-002',
    });
  });

  it('opens New distribution over the list', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await user.click(await screen.findByRole('button', { name: 'New distribution' }));

    const panel = within(screen.getByRole('dialog', { name: 'New distribution' }));
    await user.click(panel.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('opens on New distribution from a link, and goes back to the list', async () => {
    at('/inventory/transfers/new');
    const { user } = renderScreen(<TransfersPageClient startNew />);

    const panel = within(await screen.findByRole('dialog', { name: 'New distribution' }));
    await user.click(panel.getByRole('button', { name: 'Cancel' }));
    expect(router.replace).toHaveBeenCalledWith('/inventory/transfers');
  });

  // The user, 2026-12-23: stock is acknowledged on the till only.
  it('never offers Acknowledge, on the list or in the transfer', async () => {
    at('/inventory/transfers', 'id=tr-2');
    renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-002' });
    expect(await screen.findByRole('button', { name: 'Recall' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Acknowledge/ })).toBeNull();
  });

  it('offers New distribution only to someone who may send', async () => {
    signedIn(['TRANSFER_VIEW']);
    renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-002' });
    expect(screen.queryByRole('button', { name: /new distribution/i })).toBeNull();
  });

  it('asks for the location in the header, then by status, source and date', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });
    // What the kitchen distributed is on its own screen.
    expect(listRequests()[0]).toMatchObject({
      hospitalId: ppg.id,
      page: 1,
      sortOrder: 'desc',
      sourceType: 'STORE',
    });

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Status' }),
      'PENDING_ACKNOWLEDGEMENT',
    );
    await waitFor(() =>
      expect(listRequests().at(-1)).toMatchObject({ status: 'PENDING_ACKNOWLEDGEMENT' }),
    );

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'From' }), 'store-1');
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Date' }), '7d');

    await waitFor(() =>
      expect(listRequests().at(-1)).toMatchObject({
        sourceId: 'store-1',
        sourceType: 'STORE',
        status: 'PENDING_ACKNOWLEDGEMENT',
      }),
    );
    // From the start of the day a week ago.
    expect(listRequests().at(-1)?.fromDate).toBeTruthy();
  });

  it('never shows cancelled transfers, nor offers them in Status (the user, 2026-12-28)', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });
    expect(listRequests().every((query) => query?.hideCancelled === true)).toBe(true);

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    expect(
      within(screen.getByRole('combobox', { name: 'Status' })).queryByRole('option', {
        name: /cancelled/i,
      }),
    ).not.toBeInTheDocument();
  });

  // Store stock goes to a restaurant's counter (2026-12-15): the list shows both,
  // and "To" a restaurant takes in its counters.
  it('lists what went to restaurants and their counters, by restaurant', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });
    expect(listRequests()[0]).toMatchObject({ destinationType: ['RESTAURANT', 'COUNTER'] });

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'To' }), 'rest-1');

    await waitFor(() =>
      expect(listRequests().at(-1)).toMatchObject({
        destinationType: ['RESTAURANT', 'COUNTER'],
        toRestaurantId: 'rest-1',
      }),
    );
    expect(listRequests().at(-1)).not.toHaveProperty('destinationId', 'rest-1');
  });

  it('searches by what is typed', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });

    await user.type(screen.getByRole('searchbox', { name: 'Search transfers' }), 'rice');

    await waitFor(() => expect(listRequests().at(-1)).toMatchObject({ search: 'rice' }));
  });

  it('exports the page as CSV', async () => {
    const { user } = renderScreen(<TransfersPageClient />);
    await table().findByRole('link', { name: 'TR-001' });

    await user.click(screen.getByRole('button', { name: 'Export' }));

    const [, rows] = vi.mocked(downloadCsv).mock.calls[0]!;
    expect(rows).toHaveLength(4);
    expect(rows[3]).toEqual(
      expect.arrayContaining(['TR-003', 'STORE', 'Main Store', 'Cafeteria', 2, 'Acknowledged']),
    );
  });

  it('says so when there are no transfers, and why a load failed', async () => {
    api.listTransfers.mockReturnValue(page([]));
    const { unmount } = renderScreen(<TransfersPageClient />);
    expect(await screen.findByText('No transfers at Patparganj')).toBeInTheDocument();
    unmount();

    api.listTransfers.mockRejectedValue(new Error('Transfers are down'));
    renderScreen(<TransfersPageClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Transfers are down');
  });
});

describe('an open transfer', () => {
  it('opens beside the list, the open one marked in it', async () => {
    at('/inventory/transfers', 'id=tr-1');
    renderScreen(<TransfersPageClient />);

    await screen.findByRole('heading', { name: 'TR-001', level: 1 });
    const list = within(screen.getByRole('region', { name: 'Transfer list' }));
    expect(await list.findAllByRole('link', { current: true, name: 'TR-001' })).not.toHaveLength(0);
  });

  it('shows its lines, and dispatches a draft', async () => {
    api.dispatchTransfer.mockReturnValue(reply(draft));
    at('/inventory/transfers', 'id=tr-1');
    const { user } = renderScreen(<TransfersPageClient />);

    expect(await screen.findByRole('heading', { name: 'TR-001', level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/Main Store → Cafeteria/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dispatch' }));

    await waitFor(() => expect(api.dispatchTransfer).toHaveBeenCalledWith('tr-1'));
    expect(await screen.findByText('Transfer dispatched')).toBeInTheDocument();
  });

  it('cancels a draft once confirmed', async () => {
    api.cancelTransfer.mockReturnValue(reply(draft));
    at('/inventory/transfers', 'id=tr-1');
    const { user } = renderScreen(<TransfersPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Cancel transfer' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Cancel TR-001?' })).getByRole('button', {
        name: 'Cancel transfer',
      }),
    );

    await waitFor(() => expect(api.cancelTransfer).toHaveBeenCalledWith('tr-1'));
  });

  it('recalls a sent transfer nobody has received yet, once confirmed', async () => {
    api.cancelTransfer.mockReturnValue(reply({ ...pending, status: 'CANCELLED' }));
    at('/inventory/transfers', 'id=tr-2');
    const { user } = renderScreen(<TransfersPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Recall' }));
    const prompt = await screen.findByRole('dialog', { name: 'Recall TR-002?' });
    expect(prompt).toHaveTextContent('its stock goes back to Main Store');
    await user.click(within(prompt).getByRole('button', { name: 'Recall transfer' }));

    await waitFor(() => expect(api.cancelTransfer).toHaveBeenCalledWith('tr-2'));
    expect(await screen.findByText('Transfer recalled')).toBeInTheDocument();
  });

  it('shows why dispatching failed', async () => {
    api.dispatchTransfer.mockRejectedValue(new Error('Not enough Rice in Main Store'));
    at('/inventory/transfers', 'id=tr-1');
    const { user } = renderScreen(<TransfersPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Dispatch' }));

    expect(await screen.findByText('Not enough Rice in Main Store')).toBeInTheDocument();
    expect(screen.getByText('Transfer was not dispatched')).toBeInTheDocument();
  });

  it('shows what was accepted and rejected, with the reason, once acknowledged', async () => {
    at('/inventory/transfers', 'id=tr-3');
    renderScreen(<TransfersPageClient />);

    await screen.findByRole('heading', { name: 'TR-003', level: 1 });
    const lines = within(screen.getByRole('region', { name: 'Lines · 2' }));
    expect(lines.getByText('Spoilt')).toBeInTheDocument();
    expect(screen.getByText('1 of 2 lines · 1 reason')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dispatch' })).toBeNull();
  });

  it('names the operator it was sent to', async () => {
    api.getTransfer.mockReturnValue(
      reply({ ...pending, id: 'tr-9', receiverId: 'user-ravi', receiverName: 'Ravi Kumar' }),
    );
    at('/inventory/transfers', 'id=tr-9');
    renderScreen(<TransfersPageClient />);

    const details = within(await screen.findByRole('region', { name: 'Transfer details' }));
    expect(details.getByText('Operator').nextElementSibling).toHaveTextContent('Ravi Kumar');
    expect(screen.getByText('Acknowledgement by Ravi Kumar')).toBeInTheDocument();
  });

  it('fetches a linked transfer that is not on this page, or says it was not found', async () => {
    api.getTransfer.mockRejectedValue(new Error('Not found'));
    at('/inventory/transfers', 'id=tr-9');
    renderScreen(<TransfersPageClient />);

    expect(await screen.findByText('Transfer not found')).toBeInTheDocument();
    expect(api.getTransfer).toHaveBeenCalledWith('tr-9');
  });
});
