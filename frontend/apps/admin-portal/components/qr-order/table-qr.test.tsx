import {
  ApiClientError,
  type MultiQrOrderView,
  type QrMenu,
  type QrTable,
} from '@aahar/api-client';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import { router } from '@/test/next-navigation';
import { TableQr } from './table-qr';
import type * as ApiModule from '@/lib/api';

type Client = typeof ApiModule.publicOrganizationApi;

vi.mock('next/navigation', () => import('@/test/next-navigation'));

const api = vi.hoisted(() => ({
  createTableQrOrder: vi.fn<Client['createTableQrOrder']>(),
  getMultiQrOrder: vi.fn<Client['getMultiQrOrder']>(),
  getQrGuestDiscount: vi.fn<Client['getQrGuestDiscount']>(),
  getQrMenu: vi.fn<Client['getQrMenu']>(),
  getQrTable: vi.fn<Client['getQrTable']>(),
}));

vi.mock('@/lib/razorpay-checkout', () => ({
  loadRazorpay: vi.fn(() => Promise.resolve()),
  openRazorpayCheckout: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  publicOrganizationApi: api,
}));

const serving = (id: string, restaurantName: string) => ({
  id,
  open: true,
  opensAt: null,
  readyMinutes: null,
  restaurantName,
  token: `secret-${id.slice(1)}`,
});

const table: QrTable = {
  locationName: 'Patparganj',
  restaurantId: 'r1',
  restaurantName: 'Cafe Max',
  restaurants: [serving('r1', 'Cafe Max')],
  tableName: 'Window 2',
  token: 'secret-1',
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("a table's QR page", () => {
  it("opens its restaurant's menu with the table filled in", async () => {
    api.getQrTable.mockImplementation(() => reply(table));
    renderScreen(<TableQr tableId="t1" />);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/order/r1?table=Window+2&tableId=t1&token=secret-1',
      ),
    );
    expect(api.getQrTable).toHaveBeenCalledWith('t1');
  });

  it("says why when the restaurant doesn't take orders at the table", async () => {
    api.getQrTable.mockRejectedValue(
      new ApiClientError(
        400,
        'Cafe Max does not take orders at the table. Please order at the counter.',
      ),
    );
    renderScreen(<TableQr tableId="t1" />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This QR code is not working' +
        'Cafe Max does not take orders at the table. Please order at the counter.',
    );
    expect(screen.getByRole('img', { name: 'Max Healthcare' })).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('of several restaurants: dishes from any of them, paid once, served at the table', async () => {
    api.getQrTable.mockImplementation(() =>
      reply({ ...table, restaurants: [serving('r1', 'Cafe Max'), serving('r2', 'Juice Bar')] }),
    );
    api.getQrGuestDiscount.mockImplementation(() => reply({ discountPercent: 0 }));
    api.getQrMenu.mockImplementation((restaurantId) =>
      reply({
        address: null,
        items: [
          {
            available: true,
            category: { categoryName: 'Menu', id: 'c1', sortOrder: 1 },
            foodType: 'VEG',
            gstPercent: 0,
            id: `m-${restaurantId}`,
            isDiscountable: true,
            isGstInclusive: false,
            itemName: restaurantId === 'r1' ? 'Idli' : 'Lime Soda',
            preparationTimeMinutes: 10,
            price: restaurantId === 'r1' ? 90 : 60,
            stock: null,
          },
        ],
        locationName: 'Patparganj',
        open: true,
        pickupCounter: null,
        restaurantName: restaurantId === 'r1' ? 'Cafe Max' : 'Juice Bar',
        roomDelivery: false,
      } satisfies QrMenu),
    );
    const placed = {
      checkout: null,
      grandTotal: 150,
      id: 'group-1',
      key: 'gk',
      parts: [],
      paymentUrl: '',
      provider: 'RAZORPAY',
      settled: false,
      status: 'AWAITING_PAYMENT',
    } as MultiQrOrderView;
    api.createTableQrOrder.mockImplementation(() => reply(placed));
    api.getMultiQrOrder.mockImplementation(() =>
      reply({ ...placed, settled: true, status: 'BILLED' }),
    );
    window.localStorage.setItem(
      'aahar:qr-guest',
      JSON.stringify({
        expiresAt: '2099-01-01T00:00:00.000Z',
        guestToken: 'guest-token',
        mobile: '9876543210',
        name: 'Asha Rao',
      }),
    );
    const { user } = renderScreen(<TableQr tableId="t1" />);

    expect(await screen.findByRole('region', { name: 'Where your food goes' })).toHaveTextContent(
      'Served at your tableWindow 2Patparganj',
    );
    expect(router.replace).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Cafe Max/ }));
    await user.click(await screen.findByRole('button', { name: 'Add Idli' }));
    expect(screen.getByText('At table Window 2')).toBeInTheDocument();
    // A table is charged the counter's prices.
    expect(api.getQrMenu).toHaveBeenCalledWith('r1', 'secret-1', 'COUNTER');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: /Juice Bar/ }));
    await user.click(await screen.findByRole('button', { name: 'Add Lime Soda' }));
    await user.click(screen.getByRole('button', { name: /View order/ }));
    expect(screen.getByRole('region', { name: 'Juice Bar' })).toHaveTextContent(
      'Served at table Window 2',
    );
    // Straight to paying, as at any table: only a bed is checked once more.
    await user.click(screen.getByRole('button', { name: /Pay ₹150 by UPI/ }));

    await waitFor(() => expect(api.createTableQrOrder).toHaveBeenCalled());
    const [tableId, body] = api.createTableQrOrder.mock.calls[0]!;
    expect(tableId).toBe('t1');
    expect(body.parts).toEqual([
      { lines: [{ menuId: 'm-r1', quantity: 1 }], restaurantId: 'r1' },
      { lines: [{ menuId: 'm-r2', quantity: 1 }], restaurantId: 'r2' },
    ]);
    expect(await screen.findByText(/Each order is brought to your table/)).toBeInTheDocument();
  });

  it('back from the payment page, it shows that order, not the menu', async () => {
    api.getQrTable.mockImplementation(() => reply(table));
    api.getMultiQrOrder.mockImplementation(() =>
      reply({
        checkout: null,
        grandTotal: 150,
        id: 'group-1',
        key: 'gk',
        parts: [],
        paymentUrl: '',
        provider: 'PAYU',
        settled: true,
        status: 'BILLED',
      }),
    );
    renderScreen(<TableQr orderId="group-1" orderKey="gk" tableId="t1" />);

    expect(await screen.findByText(/Each order is brought to your table/)).toBeInTheDocument();
    expect(api.getMultiQrOrder).toHaveBeenCalledWith('group-1', 'gk');
    expect(router.replace).not.toHaveBeenCalled();
  });
});
