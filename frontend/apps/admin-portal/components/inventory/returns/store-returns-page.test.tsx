import { screen, waitFor, within } from '@testing-library/react';
import { ApiClientError, type Transfer } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { printStoreReturn } from '@/lib/inventory-prints';
import { StoreReturnsPageClient } from './store-returns-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    createTransferAcknowledgement: vi.fn(),
    getLocationNames: vi.fn(),
    getTransfer: vi.fn(),
    listTransfers: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

vi.mock('@/lib/inventory-prints', () => ({ printStoreReturn: vi.fn() }));

const line = (id: string, itemName: string, sentQty: number, patch = {}) => ({
  acceptedQty: 0,
  batchNumber: `B-${id}`,
  expiryDate: '2027-03-31',
  id,
  item: { itemName },
  sentQty,
  wastedQty: 0,
  ...patch,
});
const storeReturn = {
  acknowledgedAt: null,
  createdByName: 'Asha',
  destinationId: 'store-1',
  destinationType: 'STORE',
  id: 'tr-r1',
  lines: [line('l1', 'Cola', 4), line('l2', 'Chips', 2.5)],
  returnSheet: {
    restaurantName: 'Cafeteria',
    reviewedByName: null,
    rows: [
      { closing: 5, lineId: 'l1', onlineSale: 1, posSale: 6, received: 12 },
      { closing: 2.5, lineId: 'l2', onlineSale: 0, posSale: 0, received: 2.5 },
    ],
  },
  sourceId: 'counter-1',
  sourceType: 'COUNTER',
  status: 'PENDING_ACKNOWLEDGEMENT',
  transferDate: '2026-12-29T05:00:00.000Z',
  transferNumber: 'TR-101',
  updatedAt: '2026-12-29T05:00:00.000Z',
} as Transfer;
const reviewed = {
  ...storeReturn,
  acknowledgedAt: '2026-12-29T06:00:00.000Z',
  lines: [
    line('l1', 'Cola', 4, { acceptedQty: 4, wastedQty: 1 }),
    line('l2', 'Chips', 2.5, { acceptedQty: 2.5 }),
  ],
  returnSheet: { ...storeReturn.returnSheet!, reviewedByName: 'Ravi' },
  status: 'ACKNOWLEDGED',
} as Transfer;

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/returns');
  atLocation(ppg);
  signedIn(['GRN_POST', 'TRANSFER_VIEW', 'COUNTER_VIEW']);
  api.getLocationNames.mockReturnValue(
    reply({
      counters: [{ id: 'counter-1', restaurant: { restaurantName: 'Cafeteria' } }],
    }) as never,
  );
  api.getTransfer.mockReturnValue(reply(storeReturn));
  api.listTransfers.mockReturnValue(page([storeReturn]));
});

/** The text of an item's row on the sheet, cell by cell. */
const cellsOf = (dialog: HTMLElement, item: string) =>
  within(within(dialog).getByText(item).closest('tr')!)
    .getAllByRole('cell')
    .slice(1)
    .map((cell) => cell.querySelector('input')?.value ?? cell.textContent);

describe('Return from store (the user, 2026-12-29)', () => {
  it('lists the returns waiting for the store, and the reviewed ones', async () => {
    const { user } = renderScreen(<StoreReturnsPageClient />);

    const row = (await screen.findByRole('button', { name: 'Review return TR-101' })).closest(
      'tr',
    )!;
    expect(await within(row).findByText('Cafeteria counter')).toBeInTheDocument();
    expect(within(row).getByText('2 batches · 6.500')).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: 'Not reviewed' })).toBeInTheDocument();
    expect(api.listTransfers).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationType: 'STORE',
        hospitalId: ppg.id,
        status: 'PENDING_ACKNOWLEDGEMENT',
      }),
    );

    api.listTransfers.mockReturnValue(page([reviewed]));
    await user.click(screen.getByText('Reviewed', { selector: 'button, button *' }));
    expect(await screen.findByRole('button', { name: 'View return TR-101' })).toBeInTheDocument();
    expect(api.listTransfers).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'ACKNOWLEDGED' }),
    );
  });

  it('takes the wastage of each batch and sends the rest into the store', async () => {
    api.createTransferAcknowledgement.mockReturnValue(reply({}) as never);
    const { user } = renderScreen(<StoreReturnsPageClient />);
    await user.click(await screen.findByRole('button', { name: 'Review return TR-101' }));

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Cola');
    // Received, POS, online and total sale, closing, sent back, wastage, to store.
    expect(cellsOf(dialog, 'Cola')).toEqual(['12', '6', '1', '7', '5', '4', '0', '4']);

    const wastage = within(dialog).getByLabelText('Wastage of Cola, batch B-l1');
    await user.clear(wastage);
    await user.type(wastage, '5');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Wastage of Cola must be from 0 to 4.',
    );
    expect(within(dialog).getByRole('button', { name: 'Approve return' })).toBeDisabled();
    await user.clear(wastage);
    await user.type(wastage, '1');
    expect(cellsOf(dialog, 'Cola').at(-1)).toBe('3');

    api.getTransfer.mockReturnValue(reply(reviewed));
    await user.click(within(dialog).getByRole('button', { name: 'Approve return' }));
    expect(api.createTransferAcknowledgement).toHaveBeenCalledWith({
      items: [
        { acceptedQty: 4, rejectedQty: 0, transferLineId: 'l1', wastedQty: 1 },
        { acceptedQty: 2.5, rejectedQty: 0, transferLineId: 'l2', wastedQty: 0 },
      ],
      transferId: 'tr-r1',
    });
    // Reviewed, the button becomes the download.
    await user.click(await within(dialog).findByRole('button', { name: 'Download return' }));
    expect(printStoreReturn).toHaveBeenCalledWith(reviewed);
    expect(within(dialog).getByText('Ravi')).toBeInTheDocument();
    expect(cellsOf(dialog, 'Cola').slice(-2)).toEqual(['1', '3']);
  });

  it('says why a return was not approved, and shows it as it is now', async () => {
    at('/inventory/returns', 'id=tr-r1');
    api.createTransferAcknowledgement.mockRejectedValue(
      new ApiClientError(400, 'Only pending transfers can be acknowledged'),
    );
    const { user } = renderScreen(<StoreReturnsPageClient />);
    await user.click(await screen.findByRole('button', { name: 'Approve return' }));

    expect(await screen.findByText('Return was not approved')).toBeInTheDocument();
    await waitFor(() => expect(api.getTransfer).toHaveBeenCalledTimes(2));
  });

  it('says when nothing is waiting', async () => {
    api.listTransfers.mockReturnValue(page([]));
    renderScreen(<StoreReturnsPageClient />);

    expect(await screen.findByText('No returns to review at Patparganj')).toBeInTheDocument();
  });

  it('says why the list did not load', async () => {
    api.listTransfers.mockRejectedValue(new Error('You may not view transfers'));
    renderScreen(<StoreReturnsPageClient />);

    expect(await screen.findByRole('alert')).toHaveTextContent('You may not view transfers');
  });
});
