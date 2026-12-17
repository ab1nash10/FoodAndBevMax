import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { StockBalance } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { InventoryStockPageClient } from './inventory-stock-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    createKitchenProduction: vi.fn(),
    discardStock: vi.fn(),
    listKitchenItems: vi.fn(),
    listKitchens: vi.fn(),
    listKitchenStock: vi.fn(),
    postKitchenProduction: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

const stock = (patch: Partial<StockBalance>): StockBalance =>
  ({
    availableQty: 12.5,
    batchNumber: null,
    businessDate: '2026-11-18',
    createdAt: '2026-11-18T05:00:00.000Z',
    expiryDate: null,
    id: 'ks-1',
    item: { id: 'i-1', itemCode: 'DAL', itemName: 'Dal', type: 'VEG' },
    location: { code: 'MK', id: 'k-1', name: 'Main Kitchen', type: 'KITCHEN' },
    status: 'AVAILABLE',
    updatedAt: '2026-11-18T06:00:00.000Z',
    ...patch,
  }) as StockBalance;

const dal = stock({});
const rice = stock({
  availableQty: 0,
  id: 'ks-2',
  item: { id: 'i-2', itemCode: 'RICE', itemName: 'Rice' } as StockBalance['item'],
  status: 'OUT_OF_STOCK',
});

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/stock');
  atLocation(ppg);
  signedIn(['KITCHEN_STOCK_VIEW']);
  api.listKitchens.mockReturnValue(page([{ id: 'k-1', kitchenName: 'Main Kitchen' }]) as never);
  api.listKitchenStock.mockImplementation(((query: { limit?: number }) =>
    query.limit === 0
      ? reply({
          items: [],
          meta: {
            limit: 0,
            page: 1,
            statusCounts: { AVAILABLE: 3, LOW_STOCK: 2, OUT_OF_STOCK: 1 },
            total: 6,
            totalPages: 1,
          },
        })
      : page([dal, rice])) as never);
});

const listRequests = () =>
  api.listKitchenStock.mock.calls.map(([query]) => query).filter((query) => query?.limit !== 0);

describe('inventory stock', () => {
  it('shows each ready-made line with its kitchen, quantities and status', async () => {
    renderScreen(<InventoryStockPageClient />);

    const dalRow = (await screen.findByText('Dal')).closest('tr')!;
    expect(within(dalRow).getAllByText('Main Kitchen')[0]).toBeInTheDocument();
    expect(within(dalRow).getByText('12.500')).toBeInTheDocument();
    // Nothing reserves stock, so there is no Reserved column (it only ever showed 0).
    expect(screen.queryByText(/Reserved/)).toBeNull();
    expect(within(dalRow).getByText('Available')).toBeInTheDocument();
    expect(
      within(screen.getByText('Rice').closest('tr')!).getByText('Out of stock'),
    ).toBeInTheDocument();
    expect(listRequests()[0]).toMatchObject({ hospitalId: ppg.id, itemType: 'READYMADE' });
  });

  it('searches, and filters by status, kitchen and business date', async () => {
    const { user } = renderScreen(<InventoryStockPageClient />);
    await screen.findByText('Dal');

    await user.type(screen.getByRole('searchbox', { name: 'Search inventory stock' }), 'dal');
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'LOW_STOCK');
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Kitchen' }),
      await screen.findByRole('option', { name: 'Main Kitchen' }),
    );
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    fireEvent.change(screen.getByLabelText('Business date'), { target: { value: '2026-11-17' } });

    await waitFor(() =>
      expect(listRequests().at(-1)).toMatchObject({
        businessDate: '2026-11-17',
        locationId: 'k-1',
        search: 'dal',
        status: 'LOW_STOCK',
      }),
    );
  });

  it('offers Discard only on lines with stock, to someone who may discard', async () => {
    const { unmount } = renderScreen(<InventoryStockPageClient />);
    await screen.findByText('Dal');
    expect(screen.queryByRole('button', { name: /^Discard from/ })).toBeNull();
    unmount();

    signedIn(['KITCHEN_STOCK_VIEW', 'STOCK_DISCARD']);
    const { user } = renderScreen(<InventoryStockPageClient />);
    await user.click(await screen.findByRole('button', { name: 'Discard from Dal' }));

    expect(screen.queryByRole('button', { name: 'Discard from Rice' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Discard stock' })).toHaveTextContent(
      'Dal · Main Kitchen',
    );
  });

  it('says so when the kitchen holds nothing, and why a load failed', async () => {
    api.listKitchenStock.mockReturnValue(page([]));
    const { unmount } = renderScreen(<InventoryStockPageClient />);
    expect(await screen.findByText('No inventory stock at Patparganj')).toBeInTheDocument();
    unmount();

    api.listKitchenStock.mockRejectedValue(new Error('Kitchen stock is down'));
    renderScreen(<InventoryStockPageClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Kitchen stock is down');
  });
});

// The user, 2026-12-17: Add stock as in their old app, every ready-made item with - / + and one
// Add stock button. It is a production posted at once, so the stock is in the pool to distribute.
describe('Add stock', () => {
  const samosa = {
    item: { id: 'i-1', itemName: 'Samosa', itemType: 'READYMADE', type: 'VEG' },
    itemId: 'i-1',
  };

  beforeEach(() => {
    signedIn(['KITCHEN_STOCK_VIEW', 'KITCHEN_PRODUCTION_CREATE', 'KITCHEN_PRODUCTION_POST']);
  });

  it('is offered only to those who may add and post stock', async () => {
    signedIn(['KITCHEN_STOCK_VIEW']);
    renderScreen(<InventoryStockPageClient />);
    await screen.findByText('Dal');
    expect(screen.queryByRole('button', { name: 'Add stock' })).toBeNull();
  });

  it('adds the counts set against each item to the stock in one go', async () => {
    api.listKitchenItems.mockReturnValue(
      page([
        samosa,
        {
          item: { id: 'i-2', itemName: 'Veg Sandwich', itemType: 'READYMADE', type: 'VEG' },
          itemId: 'i-2',
        },
        {
          item: { id: 'i-3', itemName: 'Masala Dosa', itemType: 'LIVE', type: 'VEG' },
          itemId: 'i-3',
        },
      ]) as never,
    );
    api.createKitchenProduction.mockReturnValue(reply({ id: 'kp-9' }) as never);
    api.postKitchenProduction.mockReturnValue(reply({ id: 'kp-9', status: 'POSTED' }) as never);
    const { user } = renderScreen(<InventoryStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Add stock' }));
    const panel = screen.getByRole('dialog', { name: 'Add stock' });
    // Live items are made to order: not stocked.
    await within(panel).findByText('Samosa');
    expect(within(panel).queryByText('Masala Dosa')).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'One more Samosa' }));
    await user.click(within(panel).getByRole('button', { name: 'One more Samosa' }));
    await user.click(within(panel).getByRole('button', { name: 'One less Samosa' }));
    const sandwich = within(panel).getByRole('spinbutton', { name: 'Veg Sandwich quantity' });
    await user.clear(sandwich);
    await user.type(sandwich, '10');
    await user.click(within(panel).getByRole('button', { name: 'Add stock' }));

    await waitFor(() => expect(api.postKitchenProduction).toHaveBeenCalledWith('kp-9'));
    expect(api.createKitchenProduction).toHaveBeenCalledWith(
      expect.objectContaining({
        hospitalId: ppg.id,
        items: [
          { acceptedQty: 1, itemId: 'i-1', producedQty: 1, wastageQty: 0 },
          { acceptedQty: 10, itemId: 'i-2', producedQty: 10, wastageQty: 0 },
        ],
        kitchenId: 'k-1',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add stock' })).toBeNull());
  });

  it('asks for at least one count', async () => {
    api.listKitchenItems.mockReturnValue(page([samosa]) as never);
    const { user } = renderScreen(<InventoryStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Add stock' }));
    const panel = screen.getByRole('dialog', { name: 'Add stock' });
    await within(panel).findByText('Samosa');
    await user.click(within(panel).getByRole('button', { name: 'Add stock' }));

    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Set a quantity for at least one item.',
    );
    expect(api.createKitchenProduction).not.toHaveBeenCalled();
  });
});
