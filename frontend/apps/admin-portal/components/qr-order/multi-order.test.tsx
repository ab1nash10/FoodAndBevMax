import type {
  MultiQrOrderView,
  QrGuest,
  QrMenu,
  QrMenuItem,
  QrMulti,
  QrOrderView,
} from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openRazorpayCheckout } from '@/lib/razorpay-checkout';
import { renderScreen, reply } from '@/test/harness';
import { MultiOrder } from './multi-order';
import type * as ApiModule from '@/lib/api';

type Client = typeof ApiModule.publicOrganizationApi;

const api = vi.hoisted(() => ({
  cancelMultiQrOrder: vi.fn<Client['cancelMultiQrOrder']>(),
  createMultiQrOrder: vi.fn<Client['createMultiQrOrder']>(),
  getMultiQrOrder: vi.fn<Client['getMultiQrOrder']>(),
  getQrGuestDiscount: vi.fn<Client['getQrGuestDiscount']>(),
  getQrMenu: vi.fn<Client['getQrMenu']>(),
  getQrMulti: vi.fn<Client['getQrMulti']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  publicOrganizationApi: api,
}));
vi.mock('@/lib/razorpay-checkout', () => ({
  loadRazorpay: vi.fn(() => Promise.resolve()),
  openRazorpayCheckout: vi.fn(() => Promise.resolve()),
}));

const dish = (id: string, itemName: string, price: number): QrMenuItem => ({
  available: true,
  category: { categoryName: 'Menu', id: 'c1', sortOrder: 1 },
  foodType: 'VEG',
  gstPercent: 0,
  id,
  isDiscountable: true,
  isGstInclusive: false,
  itemName,
  preparationTimeMinutes: 10,
  price,
  stock: null,
});

const menuOf = (restaurantName: string, items: QrMenuItem[]): QrMenu => ({
  address: null,
  items,
  locationName: 'Saket',
  open: true,
  pickupCounter: null,
  restaurantName,
  roomDelivery: false,
  staffDiscount: false,
});

const court: QrMulti = {
  locationName: 'Saket',
  name: 'Food court',
  restaurants: [
    {
      coverImageUrl: '/uploads/cafe.jpg',
      id: 'cafe',
      open: true,
      opensAt: null,
      restaurantName: 'Cafe Max',
      thumbnailUrl: null,
      token: 't-cafe',
    },
    {
      coverImageUrl: null,
      id: 'juice',
      open: true,
      opensAt: null,
      restaurantName: 'Juice Bar',
      thumbnailUrl: null,
      token: 't-juice',
    },
  ],
};

const guest: QrGuest = {
  expiresAt: '2099-01-01T00:00:00.000Z',
  guestToken: 'guest-token',
  mobile: '9876543210',
  name: 'Asha Rao',
};

const part = (patch: Partial<QrOrderView>): QrOrderView => ({
  billNumber: null,
  channel: 'COUNTER',
  checkout: null,
  deliveredAt: null,
  deliveryCode: null,
  grandTotal: 100,
  id: 'part-1',
  key: 'k-1',
  kitchenStatus: 'PLACED',
  lines: [],
  message: null,
  orderNumber: '12',
  paidAt: null,
  paymentUrl: null,
  provider: 'RAZORPAY',
  readyAt: null,
  readyBy: null,
  restaurantId: 'cafe',
  restaurantName: 'Cafe Max',
  roomNumber: null,
  settled: false,
  status: 'BILLED',
  tableName: null,
  ...patch,
});

const placed = (patch: Partial<MultiQrOrderView> = {}): MultiQrOrderView => ({
  checkout: {
    amount: 18000,
    currency: 'INR',
    keyId: 'rzp',
    name: 'Cafe Max, Juice Bar',
    orderId: 'order_1',
    prefill: {},
  },
  grandTotal: 180,
  id: 'group-1',
  key: 'group-key',
  parts: [],
  paymentUrl: null,
  provider: 'RAZORPAY',
  settled: false,
  status: 'AWAITING_PAYMENT',
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  api.getQrMulti.mockImplementation(() => reply(court));
  api.getQrMenu.mockImplementation((restaurantId) =>
    reply(
      restaurantId === 'cafe'
        ? menuOf('Cafe Max', [dish('m1', 'Paneer Tikka', 100)])
        : menuOf('Juice Bar', [dish('m2', 'Orange Juice', 80)]),
    ),
  );
  api.getQrGuestDiscount.mockImplementation(() => reply({ discountPercent: 0 }));
});

describe('the multi-restaurant QR', () => {
  it('orders from two restaurants and pays once for both', async () => {
    window.localStorage.setItem('aahar:qr-guest', JSON.stringify(guest));
    api.createMultiQrOrder.mockImplementation(() => reply(placed()));
    api.getMultiQrOrder.mockImplementation(() => reply(placed()));
    const { user } = renderScreen(<MultiOrder qrId="mq-1" />);

    expect(await screen.findByRole('heading', { name: 'Food court' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Cafe Max/ }));
    await user.click(await screen.findByRole('button', { name: 'Add Paneer Tikka' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: /Juice Bar/ }));
    await user.click(await screen.findByRole('button', { name: 'Add Orange Juice' }));
    await user.click(screen.getByRole('button', { name: /View order/ }));

    // Each restaurant's dishes apart, one total.
    expect(
      within(screen.getByRole('region', { name: 'Cafe Max' })).getByText('Paneer Tikka'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Juice Bar' })).getByText('Orange Juice'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Pay ₹180 by UPI/ }));

    await waitFor(() =>
      expect(api.createMultiQrOrder).toHaveBeenCalledWith(
        'mq-1',
        expect.objectContaining({
          guestToken: 'guest-token',
          parts: [
            { lines: [{ menuId: 'm1', quantity: 1 }], restaurantId: 'cafe' },
            { lines: [{ menuId: 'm2', quantity: 1 }], restaurantId: 'juice' },
          ],
        }),
      ),
    );
    // Razorpay opens for the total, once.
    expect(openRazorpayCheckout).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Waiting for your payment')).toBeInTheDocument();
  });

  it('once paid, shows each restaurant’s order number and a link to its own order page', async () => {
    api.getMultiQrOrder.mockImplementation(() =>
      reply(
        placed({
          checkout: null,
          parts: [
            part({}),
            part({
              id: 'part-2',
              key: 'k-2',
              orderNumber: '7',
              restaurantId: 'juice',
              restaurantName: 'Juice Bar',
            }),
          ],
          status: 'BILLED',
        }),
      ),
    );
    renderScreen(<MultiOrder orderId="group-1" orderKey="group-key" qrId="mq-1" />);

    const juice = await screen.findByRole('region', { name: 'Juice Bar' });
    expect(juice).toHaveTextContent('Order number 7');
    expect(within(juice).getByRole('link', { name: /Track/ })).toHaveAttribute(
      'href',
      '/fandb/order/juice?key=k-2&order=part-2&token=t-juice',
    );
    expect(screen.getByText(/Paid ₹180/)).toBeInTheDocument();
  });
});
