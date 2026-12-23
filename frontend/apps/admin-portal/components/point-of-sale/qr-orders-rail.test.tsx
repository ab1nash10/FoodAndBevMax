import type { RestaurantOrder } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { QrOrdersRail } from './qr-orders-rail';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
type Client = typeof ApiModule.organizationApi;

const api = vi.hoisted(() => ({
  listRestaurantOrders: vi.fn<Client['listRestaurantOrders']>(),
  rejectQrOrder: vi.fn<Client['rejectQrOrder']>(),
  setRestaurantOrderStatus: vi.fn<Client['setRestaurantOrderStatus']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const order = (orderNumber: string, patch: Partial<RestaurantOrder> = {}) =>
  ({
    channel: 'ROOM',
    id: orderNumber,
    items: [{ name: 'Water Bottle', quantity: 1 }],
    orderNumber,
    roomNumber: '2546',
    source: 'QR',
    status: 'PLACED',
    tableName: null,
    ...patch,
  }) as RestaurantOrder;

beforeEach(() => {
  vi.clearAllMocks();
  signedIn(['ORDER_VIEW', 'ORDER_UPDATE']);
  api.listRestaurantOrders.mockImplementation(() =>
    reply([
      order('0035'),
      order('0036', { source: 'COUNTER' }),
      order('0037', { status: 'PREPARING' }),
    ]),
  );
});

describe('new QR orders beside the till', () => {
  it('lists only the QR orders not yet accepted, and accepts one into the kitchen', async () => {
    api.setRestaurantOrderStatus.mockImplementation(() => reply(order('0035')));
    const { user } = renderScreen(<QrOrdersRail restaurantId="r1" />);

    const rail = within(await screen.findByRole('complementary', { name: 'Active orders' }));
    expect(rail.getByText('#0035')).toBeInTheDocument();
    expect(rail.queryByText('#0036')).not.toBeInTheDocument();
    expect(rail.queryByText('#0037')).not.toBeInTheDocument();
    await user.click(rail.getByRole('button', { name: 'Accept order 0035' }));

    await waitFor(() =>
      expect(api.setRestaurantOrderStatus).toHaveBeenCalledWith('0035', 'PREPARING'),
    );
  });

  it('rejects one once confirmed, and says the money went back', async () => {
    api.rejectQrOrder.mockImplementation(() => reply({ refunded: true }));
    const { user } = renderScreen(<QrOrdersRail restaurantId="r1" />);

    await user.click(await screen.findByRole('button', { name: 'Reject order 0035' }));
    expect(api.rejectQrOrder).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Reject and refund' }));

    await waitFor(() => expect(api.rejectQrOrder).toHaveBeenCalledWith('0035'));
    expect(await screen.findByText('Order 0035 rejected and refunded')).toBeInTheDocument();
  });

  it('says so when the refund could not be sent', async () => {
    api.rejectQrOrder.mockImplementation(() =>
      reply({ reason: 'Razorpay is not answering.', refunded: false }),
    );
    const { user } = renderScreen(<QrOrdersRail restaurantId="r1" />);

    await user.click(await screen.findByRole('button', { name: 'Reject order 0035' }));
    await user.click(screen.getByRole('button', { name: 'Reject and refund' }));

    expect(
      await screen.findByText('Razorpay is not answering. It is waiting on Refunds owed.'),
    ).toBeInTheDocument();
  });
});
