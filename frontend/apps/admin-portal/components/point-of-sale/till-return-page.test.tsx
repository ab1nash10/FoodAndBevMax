import {
  ApiClientError,
  type PosCounter,
  type StockBalance,
  type Transfer,
} from '@aahar/api-client';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { at } from '@/test/next-navigation';
import type * as LocationModule from '@/components/location-context';
import type * as ApiModule from '@/lib/api';
import { TillReturnPageClient } from './till-return-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', async (importOriginal) => ({
  ...(await importOriginal<typeof LocationModule>()),
  ...(await import('@/test/location')),
}));
type Client = typeof ApiModule.organizationApi;
const api = vi.hoisted(() => ({
  cancelTransfer: vi.fn<Client['cancelTransfer']>(),
  createTransfer: vi.fn<Client['createTransfer']>(),
  dispatchTransfer: vi.fn<Client['dispatchTransfer']>(),
  listCounterStock: vi.fn<Client['listCounterStock']>(),
  listPosCounters: vi.fn<Client['listPosCounters']>(),
  listStores: vi.fn<Client['listStores']>(),
  listTransfers: vi.fn<Client['listTransfers']>(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const stock = (id: string, itemName: string, availableQty: number, status = 'AVAILABLE') =>
  ({
    availableQty,
    batchNumber: `B-${id}`,
    expiryDate: '2027-03-31T00:00:00.000Z',
    id,
    item: { itemCode: id.toUpperCase(), itemName },
    itemId: `item-${id}`,
    status,
  }) as StockBalance;
const sent = {
  acknowledgedAt: null,
  createdByName: 'Asha',
  id: 'tr-1',
  lines: [{ id: 'l1', sentQty: 3 }],
  status: 'PENDING_ACKNOWLEDGEMENT',
  transferDate: '2026-12-29T05:00:00.000Z',
  transferNumber: 'TRF0101',
} as Transfer;

beforeEach(() => {
  vi.clearAllMocks();
  at('/pos/return');
  signedIn(['RESTAURANT_TRANSFER_SEND', 'COUNTER_STOCK_VIEW']);
  api.listPosCounters.mockReturnValue(
    reply([
      {
        hospitalId: 'h1',
        id: 'counter-1',
        restaurant: { restaurantName: 'Cafe Max' },
        restaurantId: 'r1',
      } as PosCounter,
    ]),
  );
  api.listStores.mockReturnValue(
    page([
      { id: 'side', storeName: 'Side Store' },
      { id: 'main', storeName: 'Main Store' },
    ] as never[]),
  );
  api.listCounterStock.mockReturnValue(
    page([
      stock('cola', 'Cola', 5),
      stock('chips', 'Chips', 2, 'EXPIRED'),
      stock('gone', 'Gum', 0),
    ]),
  );
  api.listTransfers.mockReturnValue(page([sent]));
  api.createTransfer.mockReturnValue(reply({ ...sent, status: 'DRAFT' }) as never);
  api.dispatchTransfer.mockReturnValue(reply(sent));
  api.cancelTransfer.mockReturnValue(reply(sent));
});

const box = (item: string, batch: string) =>
  screen.findByLabelText(`Return quantity of ${item}, batch ${batch}`);

describe('POS → Return to store (the user, 2026-12-29)', () => {
  it('sends the batches entered to the Main Store, then shows them among the sent returns', async () => {
    const { user } = renderScreen(<TillReturnPageClient />);
    const cola = await box('Cola', 'B-cola');
    const send = screen.getByRole('button', { name: 'Send to store' });
    expect(screen.queryByText('Gum')).not.toBeInTheDocument();
    expect(send).toBeDisabled();

    await user.type(cola, '6');
    expect(screen.getByRole('alert')).toHaveTextContent('Only 5 of this batch here.');
    expect(send).toBeDisabled();
    await user.clear(cola);
    await user.type(cola, '3');
    await user.click(send);

    expect(await screen.findByText('Waiting for the store')).toBeInTheDocument();
    expect(api.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: 'main',
        destinationType: 'STORE',
        hospitalId: 'h1',
        items: [
          { batchNumber: 'B-cola', expiryDate: '2027-03-31', itemId: 'item-cola', sentQty: 3 },
        ],
        sourceId: 'counter-1',
        sourceType: 'COUNTER',
      }),
    );
    expect(api.dispatchTransfer).toHaveBeenCalledWith('tr-1');
    expect(api.listTransfers).toHaveBeenCalledWith(
      expect.objectContaining({ destinationType: 'STORE', sourceId: 'counter-1' }),
    );
  });

  it('Return all fills every batch; from the till’s expired list only the expired ones are', async () => {
    at('/pos/return', 'expired=1');
    const { user } = renderScreen(<TillReturnPageClient />);
    expect(await box('Chips', 'B-chips')).toHaveValue('2');
    expect(await box('Cola', 'B-cola')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Return all' }));
    expect(await box('Cola', 'B-cola')).toHaveValue('5');
    expect(screen.getByText('2 batches · 7 to return')).toBeInTheDocument();
  });

  it('leaves no half-sent return when the stock could not leave', async () => {
    api.dispatchTransfer.mockRejectedValue(new ApiClientError(400, 'Cola: not enough stock'));
    const { user } = renderScreen(<TillReturnPageClient />);
    await user.type(await box('Cola', 'B-cola'), '1');
    await user.click(screen.getByRole('button', { name: 'Send to store' }));

    expect(await screen.findByText('Return was not sent')).toBeInTheDocument();
    expect(screen.getByText('Cola: not enough stock')).toBeInTheDocument();
    expect(api.cancelTransfer).toHaveBeenCalledWith('tr-1');
    expect(await box('Cola', 'B-cola')).toHaveValue('1');
  });

  it('takes back a return the store has not reviewed, never a reviewed one', async () => {
    at('/pos/return', 'view=SENT');
    api.listTransfers.mockReturnValue(
      page([
        sent,
        {
          ...sent,
          acknowledgedAt: '2026-12-29T06:00:00.000Z',
          id: 'tr-2',
          status: 'ACKNOWLEDGED',
          transferNumber: 'TRF0102',
        },
      ]),
    );
    const { user } = renderScreen(<TillReturnPageClient />);
    const done = (await screen.findByText('TRF0102')).closest('tr')!;
    expect(within(done).queryByRole('button', { name: 'Take back' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Take back' }));
    const dialog = await screen.findByRole('dialog', { name: 'Take back TRF0101?' });
    expect(api.cancelTransfer).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Take back' }));
    expect(await screen.findByText('Return taken back')).toBeInTheDocument();
    expect(api.cancelTransfer).toHaveBeenCalledWith('tr-1');
  });
});
