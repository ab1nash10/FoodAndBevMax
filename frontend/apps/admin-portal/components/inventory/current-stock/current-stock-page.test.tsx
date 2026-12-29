import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { CurrentStockPageClient } from './current-stock-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: { listRestaurantReadymadeStock: vi.fn() },
}));

const api = mockedApi(organizationApi);

const line = (
  itemName: string,
  restaurantId: string,
  restaurantName: string,
  quantity: number,
) => ({
  itemCode: itemName.toUpperCase(),
  itemId: itemName,
  itemName,
  lastUpdatedOn: quantity ? '2026-12-29T06:00:00.000Z' : null,
  quantity,
  restaurantId,
  restaurantName,
  type: 'VEG',
});

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/current-stock');
  atLocation(ppg);
  signedIn(['KITCHEN_STOCK_VIEW']);
  api.listRestaurantReadymadeStock.mockReturnValue(
    reply({
      items: [
        line('Pakora', 'r-1', 'Smart Cafe', 7),
        line('Pakora', 'r-2', 'First Floor', 4),
        line('Samosa', 'r-1', 'Smart Cafe', 0),
      ],
      restaurants: [
        { id: 'r-2', name: 'First Floor' },
        { id: 'r-1', name: 'Smart Cafe' },
        { id: 'r-3', name: 'Tea Stall' },
      ],
    }) as never,
  );
});

const rows = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .slice(0, 4)
        .map((cell) => cell.textContent),
    );

// The user, 2026-12-29: every ready-made item's stock at every restaurant, or at the one chosen.
describe('current stock (Kitchen)', () => {
  it('shows each ready-made item at every restaurant, none left included', async () => {
    renderScreen(<CurrentStockPageClient />);

    const samosa = (await screen.findByText('Samosa')).closest('tr')!;
    expect(within(samosa).getByText('Smart Cafe')).toBeInTheDocument();
    expect(within(samosa).getByText('0')).toBeInTheDocument();
    expect(within(samosa).getByText('Out of stock')).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    expect(api.listRestaurantReadymadeStock).toHaveBeenCalledWith({ hospitalId: ppg.id });
  });

  it('shows one restaurant, what is out of stock, or a searched item', async () => {
    const { user } = renderScreen(<CurrentStockPageClient />);
    await screen.findByText('Samosa');
    const restaurant = screen.getByRole('combobox', { name: 'Restaurant' });

    await user.selectOptions(restaurant, 'Smart Cafe');
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText('4')).toBeNull();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Stock' }), 'Out of stock');
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText('Pakora')).toBeNull();

    await user.click(screen.getByRole('button', { name: /^Clear/ }));
    await user.type(screen.getByRole('searchbox', { name: 'Search current stock' }), 'pak');
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByText('Samosa')).toBeNull();
    // It was all loaded once: choosing asks for nothing more.
    expect(api.listRestaurantReadymadeStock).toHaveBeenCalledTimes(1);
  });

  it('says so when a restaurant has none, and why a load failed', async () => {
    const { unmount, user } = renderScreen(<CurrentStockPageClient />);
    await screen.findByText('Samosa');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Restaurant' }), 'Tea Stall');
    expect(await screen.findByText(/No current stock/)).toBeInTheDocument();
    // Why an item of its menu may be missing (the user, 2026-12-29).
    expect(screen.getByText(/Live items are made to order/)).toBeInTheDocument();
    unmount();

    at('/inventory/current-stock');
    api.listRestaurantReadymadeStock.mockRejectedValue(new Error('Stock is down'));
    renderScreen(<CurrentStockPageClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Stock is down');
  });
});
