import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { renderScreen, reply } from '@/test/harness';
import { KitchenBoard } from './kitchen-board';

type Client = typeof ApiModule.organizationApi;
const api = vi.hoisted(() => ({ getKitchenBoard: vi.fn<Client['getKitchenBoard']>() }));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const NOW = Date.parse('2026-12-23T06:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const order = (orderNumber: string, readyIn: number, status: 'PLACED' | 'READY', name = 'Tea') => ({
  id: orderNumber,
  instructions: null,
  items: [{ name, quantity: 2 }],
  orderNumber,
  placedAt: at(readyIn - 10),
  readyBy: at(readyIn),
  restaurantName: 'Cafe',
  status,
});

const column = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Kitchen board', () => {
  // The user, 2026-12-23: what was typed when ordering reaches the kitchen.
  it('shows the order instructions and each dish’s note on its card', async () => {
    api.getKitchenBoard.mockImplementation(() =>
      reply({
        kitchenName: 'Main Kitchen',
        orders: [
          {
            ...order('0001', 5, 'PLACED'),
            instructions: 'Less spicy',
            items: [
              { name: 'Tea', note: 'No sugar', quantity: 2 },
              { name: 'Samosa', quantity: 1 },
            ],
          },
        ],
        serverTime: at(0),
      }),
    );
    renderScreen(<KitchenBoard kitchenId="k1" />);

    const card = within((await screen.findByText('Order #0001')).closest('li') as HTMLElement);
    expect(card.getByText('2 × Tea')).toBeTruthy();
    expect(card.getByText('No sugar')).toBeTruthy();
    expect(card.getByText('1 × Samosa')).toBeTruthy();
    expect(card.getByText('Less spicy')).toBeTruthy();
  });

  it('sorts orders into Active, Delayed and Overdue, and totals what is still to be delivered', async () => {
    api.getKitchenBoard.mockImplementation(() =>
      reply({
        kitchenName: 'Main Kitchen',
        orders: [
          order('0001', 5, 'PLACED'),
          order('0002', -5, 'PLACED'),
          order('0003', -21, 'PLACED', 'Samosa'),
          order('0004', 5, 'READY'),
          order('0005', -21, 'READY', 'Samosa'),
        ],
        serverTime: at(0),
      }),
    );
    renderScreen(<KitchenBoard kitchenId="k1" />);

    expect(await screen.findByRole('heading', { name: 'Main Kitchen' })).toBeTruthy();
    expect(column('Active orders').getByText('Order #0001')).toBeTruthy();
    expect(column('Delayed').getByText('Order #0002')).toBeTruthy();
    expect(column('Overdue').getByText('Order #0003')).toBeTruthy();
    // Ready but never delivered still runs overdue; ready in time waits only to be delivered.
    expect(column('Overdue').getByText('Order #0005')).toBeTruthy();
    expect(screen.queryByText('Order #0004')).toBeNull();

    const rows = column('To be delivered')
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows).toEqual(['6 × Tea2 ready', '4 × Samosa2 ready']);
  });
});
