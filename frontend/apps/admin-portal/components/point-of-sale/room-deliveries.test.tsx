import type { RestaurantOrder, RoomDeliveries } from '@aahar/api-client';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { renderScreen, reply } from '@/test/harness';
import { RoomDeliveriesRail } from './room-deliveries';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: { getOrderHistory: vi.fn(), listRoomDeliveries: vi.fn() },
}));

const api = mockedApi(organizationApi);

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const order = (patch: Partial<RestaurantOrder>): RestaurantOrder => ({
  bedNumber: 'B',
  billNumber: null,
  channel: 'ROOM',
  id: 'o-1',
  instructions: null,
  items: [{ name: 'Veg thali', quantity: 2 }],
  orderNumber: '1042',
  placedAt: minutesAgo(20),
  readyAt: null,
  roomNumber: '304',
  source: 'POS',
  status: 'PREPARING',
  stewardId: null,
  stewardName: null,
  tableName: null,
  undeliveredReason: null,
  ...patch,
});

const deliveries = (patch: Partial<RoomDeliveries> = {}): RoomDeliveries => ({
  delivered: [],
  deliveredToday: 37,
  orders: [
    order({ id: 'o-1', orderNumber: '1042', status: 'READY', readyAt: minutesAgo(4) }),
    order({
      id: 'o-2',
      orderNumber: '1045',
      roomNumber: '210',
      undeliveredReason: 'Patient not in room',
    }),
    order({
      id: 'o-3',
      orderNumber: '1038',
      roomNumber: '512',
      status: 'READY',
      readyAt: minutesAgo(6),
      stewardId: 's-ravi',
      stewardName: 'Ravi Kumar',
    }),
    order({ id: 'o-4', orderNumber: '1040', stewardId: 's-sunil', stewardName: 'Sunil' }),
  ],
  ...patch,
});

const delivered = (patch: Partial<RestaurantOrder> = {}) => ({
  ...order({
    id: 'o-9',
    orderNumber: '1030',
    placedAt: '2026-12-02T08:00:00.000Z',
    roomNumber: '118',
    status: 'COLLECTED',
    stewardId: 's-ravi',
    stewardName: 'Ravi Kumar',
    ...patch,
  }),
  deliveredAt: '2026-12-02T08:25:00.000Z',
});

const part = (name: RegExp) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  api.listRoomDeliveries.mockImplementation(() => reply(deliveries()));
});

describe('room deliveries, beside the orders', () => {
  it("shows the restaurant's open room orders: waiting ones first, then each steward's", async () => {
    renderScreen(<RoomDeliveriesRail restaurantId="r1" />);

    expect(await screen.findByRole('region', { name: 'Room deliveries' })).toBeInTheDocument();
    expect(api.listRoomDeliveries).toHaveBeenCalledWith('r1');

    const waiting = within(await screen.findByRole('region', { name: /Waiting for a steward/ }));
    expect(waiting.getByText('1042')).toBeInTheDocument();
    expect(waiting.getByText('Room 304 · Bed B')).toBeInTheDocument();
    expect(waiting.getByText('Ready 4 min ago')).toBeInTheDocument();
    // A steward gave it back from the bed: why, until someone gives it again.
    expect(waiting.getByText('Couldn’t deliver: Patient not in room')).toBeInTheDocument();

    const ravi = within(part(/With a steward/).getByRole('group', { name: 'Ravi Kumar' }));
    expect(ravi.getByText('1038')).toBeInTheDocument();
    expect(ravi.getByText('Ready 6 min ago')).toBeInTheDocument();
    const sunil = within(part(/With a steward/).getByRole('group', { name: 'Sunil' }));
    expect(sunil.getByText('1040')).toBeInTheDocument();
    expect(sunil.getByText('In kitchen')).toBeInTheDocument();

    expect(screen.getByRole('region', { name: /Delivered today/ })).toHaveTextContent(
      'Delivered today37',
    );
    // Stewards are picked on the order cards beside it, not here.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('says when no room order is waiting or out with a steward', async () => {
    api.listRoomDeliveries.mockImplementation(() =>
      reply(deliveries({ deliveredToday: 0, orders: [] })),
    );
    renderScreen(<RoomDeliveriesRail restaurantId="r1" />);

    expect(await screen.findByText('None waiting.')).toBeInTheDocument();
    expect(screen.getByText('No steward has one.')).toBeInTheDocument();
    expect(screen.getByText('Nothing delivered yet today.')).toBeInTheDocument();
  });

  it('lists each order delivered today: its bed, who took it, and when', async () => {
    api.listRoomDeliveries.mockImplementation(() =>
      reply(deliveries({ delivered: [delivered()], deliveredToday: 1, orders: [] })),
    );
    renderScreen(<RoomDeliveriesRail restaurantId="r1" />);

    const done = await screen.findByRole('region', { name: /Delivered today/ });
    const [row] = within(done).getAllByRole('listitem');

    expect(row).toHaveTextContent('1030');
    expect(row).toHaveTextContent('Room 118 · Bed B');
    // 08:25 UTC is 1:55 PM in India, 25 minutes after it was ordered.
    expect(row).toHaveTextContent('Ravi Kumar · 1:55 PM · 25 min after ordering');
  });

  it('shows every step of a delivered order, from ordering to the bed, with who and when', async () => {
    api.listRoomDeliveries.mockImplementation(() =>
      reply(deliveries({ delivered: [delivered()], deliveredToday: 1, orders: [] })),
    );
    api.getOrderHistory.mockImplementation(() =>
      reply([
        { at: '2026-12-02T08:00:00.000Z', by: 'Meera', text: 'Ordered on the phone' },
        { at: '2026-12-02T08:00:30.000Z', by: 'Meera', text: 'Paid online' },
        { at: '2026-12-02T08:00:40.000Z', by: null, text: 'Billed, bill 0001' },
        { at: '2026-12-02T08:04:00.000Z', by: 'Ravi', text: 'Kitchen started preparing' },
        { at: '2026-12-02T08:25:00.000Z', by: 'Ravi Kumar', text: 'Delivered at the bed' },
      ]),
    );
    const { user } = renderScreen(<RoomDeliveriesRail restaurantId="r1" />);

    await user.click(await screen.findByRole('button', { name: 'History of order 1030' }));

    const panel = await screen.findByRole('dialog', { name: 'Order 1030' });
    expect(api.getOrderHistory).toHaveBeenCalledWith('o-9');
    const steps = await within(panel).findAllByRole('listitem');
    // In India time, each with who took it and how long after the step before.
    expect(steps.map((step) => step.textContent)).toEqual([
      '1:30 PMOrdered on the phoneMeera',
      '1:30 PMPaid onlineMeera',
      '1:30 PMBilled, bill 0001',
      '1:34 PMKitchen started preparingRavi · 3 min later',
      '1:55 PMDelivered at the bedRavi Kumar · 21 min later',
    ]);
  });
});
