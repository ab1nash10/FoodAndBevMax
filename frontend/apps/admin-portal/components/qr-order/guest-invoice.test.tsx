import { ApiClientError, type PosBill } from '@aahar/api-client';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import { GuestInvoice } from './guest-invoice';
import type * as ApiModule from '@/lib/api';

const getQrOrderInvoice = vi.hoisted(() =>
  vi.fn<(typeof ApiModule.publicOrganizationApi)['getQrOrderInvoice']>(),
);

vi.mock('qrcode', () => ({
  default: { toString: () => Promise.resolve('<svg data-testid="invoice-qr"></svg>') },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  publicOrganizationApi: { getQrOrderInvoice },
}));

const bill = {
  bedNumber: null,
  billNumber: 'MAX/0017',
  cashierCode: null,
  channel: 'COUNTER',
  counter: { counterCode: 'C1', counterName: 'QR counter', id: 'c1' },
  discountPercent: null,
  discountTotal: 0,
  grandTotal: 210,
  gstTotal: 10,
  hospital: { address: null, city: null, hospitalName: 'Max Saket', id: 'h1', state: 'Delhi' },
  isComplimentary: false,
  kotNumber: null,
  lines: [
    {
      discountAmount: 0,
      gstAmount: 10,
      gstPercent: 5,
      hsnCode: '996331',
      isDiscountable: true,
      itemName: 'Paneer Tikka',
      note: null,
      quantity: 2,
      taxableAmount: 200,
    },
  ],
  onlineProvider: 'RAZORPAY',
  orderNumber: 'A-12',
  paymentMode: 'UPI',
  paymentReference: 'pay_1',
  placedAt: '2026-12-04T06:30:00Z',
  restaurant: {
    accountNumber: null,
    address: 'Ground floor',
    fssaiNumber: null,
    gstAddress: null,
    gstNumber: '07AAACM1234A1Z5',
    id: 'r1',
    ifscCode: null,
    legalEntity: null,
    legalName: null,
    restaurantName: 'Cafe Max',
    upiId: null,
  },
  roomNumber: null,
  roundOff: 0,
  status: 'PLACED',
  subtotal: 200,
  tableName: null,
} as unknown as PosBill;

beforeEach(() => {
  vi.clearAllMocks();
  getQrOrderInvoice.mockImplementation(() => reply(bill));
});

describe("a QR guest's invoice", () => {
  it('shows the tax invoice the till prints, opened by the order and its key', async () => {
    renderScreen(<GuestInvoice orderId="order-1" orderKey="key-1" />);

    expect(await screen.findByText('TAX INVOICE')).toBeInTheDocument();
    expect(screen.getByTestId('invoice-qr')).toBeInTheDocument();
    expect(getQrOrderInvoice).toHaveBeenCalledWith('order-1', 'key-1');
    expect(screen.getByText(/Invoice #MAX\/0017/)).toBeInTheDocument();
    expect(screen.getByText('Paneer Tikka')).toBeInTheDocument();
    expect(screen.getByText('GRAND TOTAL').parentElement).toHaveTextContent('₹210.00');
    // Saved as a PDF under its own number.
    expect(document.title).toBe('Invoice MAX/0017');
  });

  it('downloads it through the phone’s Save as PDF', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const { user } = renderScreen(<GuestInvoice orderId="order-1" orderKey="key-1" />);

    await user.click(await screen.findByRole('button', { name: 'Download PDF' }));

    expect(print).toHaveBeenCalledOnce();
  });

  it('says so when the order has no invoice for this key', async () => {
    getQrOrderInvoice.mockRejectedValue(new ApiClientError(404, 'Order not found.'));
    renderScreen(<GuestInvoice orderId="order-1" orderKey="wrong" />);

    expect(await screen.findByText('This invoice could not be found')).toBeInTheDocument();
    expect(screen.getByText('Order not found.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download PDF' })).not.toBeInTheDocument();
  });
});
