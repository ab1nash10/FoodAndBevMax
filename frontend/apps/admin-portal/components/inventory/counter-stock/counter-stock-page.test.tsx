import { screen, waitFor, within } from '@testing-library/react';
import type { StockBalance } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { CounterStockPageClient } from './counter-stock-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: { discardStock: vi.fn(), listCounters: vi.fn(), listCounterStock: vi.fn() },
}));

const api = mockedApi(organizationApi);

const stock = (patch: Partial<StockBalance>): StockBalance =>
  ({
    availableQty: 5,
    batchNumber: null,
    businessDate: '2026-12-17',
    createdAt: '2026-12-17T05:00:00.000Z',
    expiryDate: null,
    id: 'cs-1',
    item: { id: 'i-1', itemCode: 'SAM', itemName: 'Samosa', type: 'VEG' },
    location: { code: 'C1', id: 'c-1', name: 'SMART-POS-1', type: 'COUNTER' },
    status: 'AVAILABLE',
    updatedAt: '2026-12-17T06:00:00.000Z',
    ...patch,
  }) as StockBalance;

const samosa = stock({});
const water = stock({
  availableQty: 0,
  batchNumber: 'B12',
  expiryDate: '2027-01-31',
  id: 'cs-2',
  item: { id: 'i-2', itemCode: 'WAT', itemName: 'Water bottle' } as StockBalance['item'],
  status: 'OUT_OF_STOCK',
});

const listRequests = () =>
  api.listCounterStock.mock.calls.map(([query]) => query).filter((query) => query?.limit !== 0);

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/counter-stock');
  atLocation(ppg);
  signedIn(['COUNTER_STOCK_VIEW']);
  api.listCounters.mockReturnValue(
    page([
      { id: 'c-1', restaurant: { restaurantName: 'Smart Cafe' }, restaurantId: 'r-1' },
    ]) as never,
  );
  api.listCounterStock.mockReturnValue(page([samosa, water]));
});

describe('counter stock (Inventory)', () => {
  it("shows every counter's stock at the location, each counter by its restaurant", async () => {
    renderScreen(<CounterStockPageClient />);

    const row = (await screen.findByText('Samosa')).closest('tr')!;
    // A counter is never named on screen: its restaurant is.
    expect(await within(row).findByText('Smart Cafe')).toBeInTheDocument();
    expect(screen.queryByText('SMART-POS-1')).toBeNull();
    expect(within(row).getByText('5')).toBeInTheDocument();
    const waterRow = screen.getByText('Water bottle').closest('tr')!;
    expect(within(waterRow).getByText(/B12/)).toBeInTheDocument();
    expect(within(waterRow).getByText('Out of stock')).toBeInTheDocument();
    expect(listRequests()[0]).toMatchObject({ hospitalId: ppg.id });
  });

  it('filters by restaurant, item type and status, and searches', async () => {
    const { user } = renderScreen(<CounterStockPageClient />);
    await screen.findByText('Samosa');

    await user.type(screen.getByRole('searchbox', { name: 'Search counter stock' }), 'sam');
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Restaurant' }),
      await screen.findByRole('option', { name: 'Smart Cafe' }),
    );
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item type' }), 'MRP');
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'NEAR_EXPIRY');

    await waitFor(() =>
      expect(listRequests().at(-1)).toMatchObject({
        itemType: 'MRP',
        locationId: 'c-1',
        search: 'sam',
        status: 'NEAR_EXPIRY',
      }),
    );
  });

  it('offers Discard on lines with stock, to someone who may discard', async () => {
    signedIn(['COUNTER_STOCK_VIEW', 'STOCK_DISCARD']);
    const { user } = renderScreen(<CounterStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Discard from Samosa' }));
    expect(screen.queryByRole('button', { name: 'Discard from Water bottle' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Discard stock' })).toHaveTextContent('Samosa');
  });
});
