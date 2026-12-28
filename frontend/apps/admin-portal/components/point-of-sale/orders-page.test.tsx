import { ApiClientError, type PosCounter, type RestaurantOrder } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { at } from '@/test/next-navigation';
import { PosOrdersPageClient } from './orders-page';
import type * as ApiModule from '@/lib/api';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/test/location'));
type Client = typeof ApiModule.organizationApi;

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  getOrderPacks: vi.fn<Client['getOrderPacks']>(),
  setOrderPacks: vi.fn<Client['setOrderPacks']>(),
  listPosCounters: vi.fn<Client['listPosCounters']>(),
  listRestaurantOrders: vi.fn<Client['listRestaurantOrders']>(),
  listRoomDeliveries: vi.fn<Client['listRoomDeliveries']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const counter = {
  counterName: 'Counter 1',
  id: 'counter-1',
  restaurant: { restaurantName: 'Cafe Max' },
  restaurantId: 'r1',
} as PosCounter;

const order = (orderNumber: string, patch: Partial<RestaurantOrder> = {}) =>
  ({
    bedNumber: null,
    billNumber: `PPG/${orderNumber}`,
    channel: 'COUNTER',
    id: orderNumber,
    instructions: null,
    items: [{ name: 'Veg Sandwich', quantity: 1 }],
    orderNumber,
    placedAt: new Date().toISOString(),
    readyAt: null,
    roomNumber: null,
    source: 'COUNTER',
    status: 'PLACED',
    tableName: null,
    ...patch,
  }) satisfies RestaurantOrder;

beforeEach(() => {
  vi.clearAllMocks();
  at('/pos/orders');
  // Every kind of order ticked (Operators screen, 2026-12-07).
  signedIn(['POS_COUNTER_ORDER', 'POS_ROOM_ORDER', 'POS_TABLE_ORDER', 'POS_ONLINE_ORDER']);
  api.listPosCounters.mockImplementation(() => reply([counter]));
  api.listRestaurantOrders.mockImplementation(() =>
    reply([
      order('A-1'),
      order('A-2', { channel: 'ROOM', roomNumber: '412' }),
      order('A-3', { billNumber: null, channel: null, source: 'KIOSK' }),
    ]),
  );
});

describe('the till’s open orders', () => {
  it('narrows the orders by one switch at a time', async () => {
    const { user } = renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('A-1')).toBeInTheDocument();
    expect(api.listRestaurantOrders).toHaveBeenCalledWith('r1');
    const kinds = within(screen.getByRole('group', { name: 'Order source' }));
    expect(kinds.getByRole('switch', { name: 'All orders' })).toBeChecked();

    await user.click(kinds.getByRole('switch', { name: 'Room orders' }));
    expect(kinds.getByRole('switch', { name: 'All orders' })).not.toBeChecked();
    expect(screen.queryByText('A-1')).not.toBeInTheDocument();
    expect(screen.getByText('A-2')).toBeInTheDocument();

    // Turned off again, everything is back.
    await user.click(kinds.getByRole('switch', { name: 'Room orders' }));
    expect(screen.getByText('A-1')).toBeInTheDocument();
  });

  it('shows only room orders from the link that asks for them', async () => {
    at('/pos/orders', 'view=room');
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('A-2')).toBeInTheDocument();
    expect(screen.queryByText('A-1')).not.toBeInTheDocument();
    expect(screen.queryByText('A-3')).not.toBeInTheDocument();
  });

  it('finds an order by its room', async () => {
    const { user } = renderScreen(<PosOrdersPageClient />);
    await screen.findByText('A-1');

    await user.type(screen.getByRole('searchbox', { name: 'Search orders' }), '412');

    await waitFor(() => expect(screen.queryByText('A-1')).not.toBeInTheDocument());
    expect(screen.getByText('A-2')).toBeInTheDocument();
  });

  it('keeps dine-in table orders under Table, found by the table', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([order('A-1'), order('A-4', { channel: 'TABLE', tableName: 'Window 2' })]),
    );
    const { user } = renderScreen(<PosOrdersPageClient />);

    await screen.findByText('A-4');
    expect(screen.getByText('Table Window 2')).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search orders' }), 'window');
    await waitFor(() => expect(screen.queryByText('A-1')).not.toBeInTheDocument());
    expect(screen.getByText('A-4')).toBeInTheDocument();
  });

  it('keeps the restaurant’s room deliveries under Delivery when it delivers to rooms', async () => {
    at('/pos/orders', 'stage=delivery');
    api.listPosCounters.mockImplementation(() =>
      reply([{ ...counter, restaurant: { ...counter.restaurant, inRoomDiningEnabled: true } }]),
    );
    api.listRoomDeliveries.mockImplementation(() =>
      reply({ delivered: [], deliveredToday: 2, orders: [] }),
    );
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByRole('region', { name: /Delivered today/ })).toHaveTextContent(
      'Delivered today2',
    );
    expect(api.listRoomDeliveries).toHaveBeenCalledWith('r1');
  });

  it('shows no room deliveries, and asks for none, where the restaurant takes no room orders', async () => {
    renderScreen(<PosOrdersPageClient />);

    await screen.findByText('A-1');
    expect(screen.queryByRole('region', { name: 'Room deliveries' })).not.toBeInTheDocument();
    expect(api.listRoomDeliveries).not.toHaveBeenCalled();
  });

  it('says when there are no open orders', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([]));
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('No orders found')).toBeInTheDocument();
  });

  it('shows why the orders could not be read', async () => {
    api.listRestaurantOrders.mockRejectedValue(new ApiClientError(500, 'Orders are unavailable.'));
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('Orders are unavailable.')).toBeInTheDocument();
  });
});

describe('the kinds of order ticked on the operator', () => {
  it('shows only those: a counter-only operator sees counter orders, and no room deliveries', async () => {
    signedIn(['POS_COUNTER_ORDER']);
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('A-1')).toBeInTheDocument();
    expect(screen.queryByText('A-2')).not.toBeInTheDocument();
    expect(screen.queryByText('A-3')).not.toBeInTheDocument();
    const kinds = within(screen.getByRole('group', { name: 'Order source' }));
    expect(kinds.queryByRole('switch', { name: 'Room orders' })).not.toBeInTheDocument();
    expect(kinds.queryByRole('switch', { name: 'Online orders' })).not.toBeInTheDocument();
  });
});

describe('the order board’s stages (the user, 2026-12-23)', () => {
  const stages = () => within(screen.getByRole('group', { name: 'Order stage' }));

  it('splits Active, In kitchen and Delivery, and Delivery into to be picked and delivered', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([
        order('A-1'),
        order('A-2', { status: 'PREPARING' }),
        order('A-3', { status: 'READY' }),
        order('A-4', {
          channel: 'ROOM',
          roomNumber: '412',
          status: 'READY',
          stewardId: 's1',
          pickedUpAt: new Date().toISOString(),
        }),
      ]),
    );
    const { user } = renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByText('A-1')).toBeInTheDocument();
    expect(screen.queryByText('A-2')).not.toBeInTheDocument();
    expect(stages().getByRole('button', { name: /Active/ })).toHaveTextContent('1');
    expect(stages().getByRole('button', { name: /In kitchen/ })).toHaveTextContent('1');
    expect(stages().getByRole('button', { name: /Delivery/ })).toHaveTextContent('2');

    await user.click(stages().getByRole('button', { name: /In kitchen/ }));
    expect(screen.getByText('A-2')).toBeInTheDocument();
    expect(screen.queryByText('A-1')).not.toBeInTheDocument();

    await user.click(stages().getByRole('button', { name: /Delivery/ }));
    const steps = within(screen.getByRole('group', { name: 'Delivery step' }));
    expect(steps.getByRole('button', { name: /To be picked/ })).toHaveTextContent('1');
    expect(steps.getByRole('button', { name: /To be delivered/ })).toHaveTextContent('1');
    expect(screen.getByText('A-3')).toBeInTheDocument();
    expect(screen.queryByText('A-4')).not.toBeInTheDocument();

    await user.click(steps.getByRole('button', { name: /To be delivered/ }));
    expect(screen.getByText('A-4')).toBeInTheDocument();
    expect(screen.queryByText('A-3')).not.toBeInTheDocument();
  });

  it('offers History and the POS to those who may open them', async () => {
    signedIn(['POS_COUNTER_ORDER', 'POS_ORDER_HISTORY', 'POS_ORDER_CREATE']);
    renderScreen(<PosOrdersPageClient />);

    expect(await screen.findByRole('link', { name: 'History' })).toHaveAttribute(
      'href',
      '/pos/history',
    );
    expect(screen.getByRole('link', { name: 'POS' })).toHaveAttribute('href', '/pos/billing');
  });
});

describe('the packs of a guest’s order (the user, 2026-12-28)', () => {
  const batch = (batchNumber: string, patch = {}) => ({
    batchNumber,
    expired: false,
    expiryDate: '2027-03-31',
    held: false,
    qty: 1,
    ...patch,
  });

  async function openPacks() {
    signedIn(['POS_ONLINE_ORDER', 'ORDER_UPDATE']);
    api.listRestaurantOrders.mockImplementation(() =>
      reply([order('Q-1', { hasPacks: true, source: 'QR' })]),
    );
    api.getOrderPacks.mockImplementation(() =>
      reply([
        {
          batches: [batch('W-1'), batch('W-2'), batch('W-OLD', { expired: true })],
          itemId: 'i1',
          itemName: 'Mineral Water',
          quantity: 2,
        },
      ]),
    );
    const { user } = renderScreen(<PosOrdersPageClient />);
    await user.click(await screen.findByRole('button', { name: 'Scan packs' }));
    const box = await screen.findByLabelText('Pack handed over');
    return { box, user };
  }

  it('scans them all, then saves their batches by itself', async () => {
    api.setOrderPacks.mockImplementation(() => reply([]));
    const { box, user } = await openPacks();

    await user.type(box, 'W-OLD{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('is expired: do not give it.');
    await user.type(box, 'W-1{Enter}');
    expect(screen.getByRole('dialog')).toHaveTextContent('1 of 2 scanned');
    expect(api.setOrderPacks).not.toHaveBeenCalled();
    await user.type(box, 'W-2{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const pack = { expiryDate: '2027-03-31', itemId: 'i1', quantity: 1 };
    expect(api.setOrderPacks).toHaveBeenCalledWith('Q-1', [
      { ...pack, batchNumber: 'W-1' },
      { ...pack, batchNumber: 'W-2' },
    ]);
  });

  it('a save that fails keeps the scans to save again', async () => {
    api.setOrderPacks.mockRejectedValueOnce(new ApiClientError(400, 'Only 0 left'));
    const { box, user } = await openPacks();
    await user.type(box, 'W-1{Enter}');
    await user.type(box, 'W-2{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Only 0 left');
    api.setOrderPacks.mockImplementation(() => reply([]));
    await user.click(screen.getByRole('button', { name: 'Save again' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
