import {
  ApiClientError,
  type AmendableBill,
  type OrderAmendment,
  type OrderReportRow,
  type RefundOwed,
  type PosBill,
} from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { todayInIndia } from '@/lib/today-in-india';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { ppg } from '@/test/location';
import { at } from '@/test/next-navigation';
import { OrdersReportsPageClient } from './orders-reports-page';
import type * as ApiModule from '@/lib/api';
import type * as LocationModule from '@/components/location-context';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
// The location stand-in, with the module's own helpers (the empty list names the location).
vi.mock('@/components/location-context', async (importOriginal) => ({
  ...(await importOriginal<typeof LocationModule>()),
  ...(await import('@/test/location')),
}));
type Client = typeof ApiModule.organizationApi;

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  amendBill: vi.fn<Client['amendBill']>(),
  cancelOrderReportBill: vi.fn<Client['cancelOrderReportBill']>(),
  findAmendableBills: vi.fn<Client['findAmendableBills']>(),
  getOrderReportBill: vi.fn<Client['getOrderReportBill']>(),
  listOrderAmendments: vi.fn<Client['listOrderAmendments']>(),
  listOrderReportOperators: vi.fn<Client['listOrderReportOperators']>(),
  listOrderReports: vi.fn<Client['listOrderReports']>(),
  listRefunds: vi.fn<Client['listRefunds']>(),
  markPaymentRefunded: vi.fn<Client['markPaymentRefunded']>(),
  refundPayment: vi.fn<Client['refundPayment']>(),
  approveRefund: vi.fn<Client['approveRefund']>(),
  rejectRefund: vi.fn<Client['rejectRefund']>(),
  listPosDevices: vi.fn<Client['listPosDevices']>(),
  listRestaurants: vi.fn<Client['listRestaurants']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const row = (patch: Partial<OrderReportRow> = {}): OrderReportRow => ({
  accepted: true,
  acceptedAt: '2026-11-19T05:02:00.000Z',
  bedNumber: 'B',
  billNumber: 'PPG/2026/0042',
  businessDate: '2026-11-19',
  cancelReason: null,
  cancelled: false,
  cancelledAt: null,
  channel: 'ROOM',
  complimentaryReason: null,
  counter: { counterCode: 'C1', counterName: 'Counter 1', posDeviceId: 'd1' },
  delivered: true,
  deliveredAt: '2026-11-19T05:30:00.000Z',
  deliveryMinutes: 10,
  discounted: true,
  discountTotal: 20,
  erpSent: false,
  finalStatus: 'Paid',
  grandTotal: 189,
  gstTotal: 9,
  id: 'o1',
  ihc: false,
  inRoom: true,
  isComplimentary: false,
  items: [
    { name: 'Veg Sandwich', quantity: 2 },
    { name: 'Masala Chai', quantity: 1 },
  ],
  kitchenMinutes: 15,
  online: true,
  onlineProvider: 'RAZORPAY',
  operatorName: 'Asha',
  orderMinutes: 3,
  orderNumber: '0042',
  paid: true,
  paidAt: '2026-11-19T05:01:00.000Z',
  paymentMode: 'UPI',
  paymentReference: 'pay_123',
  placedAt: '2026-11-19T05:00:00.000Z',
  posDevice: { code: 'POS-01', id: 'd1', name: 'Till 1' },
  posOrder: true,
  ready: true,
  readyAt: '2026-11-19T05:20:00.000Z',
  refundDue: false,
  refunded: false,
  restaurant: { id: 'r1', restaurantName: 'Cafe Max' },
  restaurantId: 'r1',
  roomNumber: '412',
  roundOff: 0,
  stewardAssigned: true,
  stewardName: 'Ravi',
  tableName: null,
  status: 'COLLECTED',
  subtotal: 200,
  totalMinutes: 30,
  ...patch,
});

const amendable = (patch: Partial<AmendableBill> = {}): AmendableBill => ({
  ...row({ online: false, paymentMode: 'CASH', paymentReference: null }),
  cancelRefusal: null,
  refusal: null,
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  at('/orders-reports');
  signedIn([]);
  api.listOrderReports.mockImplementation(() => page([row()]));
  api.listRefunds.mockImplementation(() => reply({ items: [] }));
  api.listRestaurants.mockImplementation(() =>
    page([{ id: 'r1', restaurantName: 'Cafe Max' }] as never),
  );
  api.listPosDevices.mockImplementation(() =>
    page([{ code: 'POS-01', id: 'd1', name: 'Till 1' }] as never),
  );
  api.listOrderReportOperators.mockImplementation(() =>
    reply({ items: [{ id: 'u1', name: 'Asha' }] }),
  );
  api.listOrderAmendments.mockImplementation(() => page([]));
});

const cellUnder = (header: string, tableRow: HTMLElement) => {
  const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
  return within(tableRow).getAllByRole('cell')[headers.indexOf(header)]!;
};

describe('Orders & reports', () => {
  it('lists each bill with its steps, money and payment', async () => {
    renderScreen(<OrdersReportsPageClient />);

    const bill = (await screen.findByText('PPG/2026/0042')).closest('tr')!;
    expect(cellUnder('Final status', bill)).toHaveTextContent('Paid');
    expect(cellUnder('Order', bill)).toHaveTextContent('2 x Veg Sandwich, 1 x Masala Chai');
    expect(cellUnder('POS Code', bill)).toHaveTextContent(/^POS-01$/);
    expect(cellUnder('Room', bill)).toHaveTextContent('412 / Bed B');
    expect(cellUnder('Table', bill)).toHaveTextContent('');
    expect(cellUnder('Order time taken', bill)).toHaveTextContent(
      'Order Taken : 3 MinKitchen Taken : 15 MinDelivery Taken : 10 MinTotal Order Time : 30 Min',
    );
    expect(cellUnder('History', bill)).toHaveTextContent('Ordered at : 19 Nov, 10:30 AM');
    expect(cellUnder('Subtotal', bill)).toHaveTextContent('₹200.00');
    expect(cellUnder('Discount', bill)).toHaveTextContent('₹20.00');
    expect(cellUnder('Total', bill)).toHaveTextContent('₹189.00');
    expect(cellUnder('Mode of Payment', bill)).toHaveTextContent('UPI (Online)');
    expect(cellUnder('Transaction ID', bill)).toHaveTextContent('pay_123');
    expect(cellUnder('Steward assigned', bill)).toHaveTextContent('Ravi');
    expect(within(bill).getByRole('checkbox', { name: 'Completed' })).toBeChecked();
    expect(within(bill).getByRole('img', { name: 'Paid: yes' })).toBeInTheDocument();
    expect(within(bill).getByRole('img', { name: 'Cancelled: no' })).toBeInTheDocument();
    expect(within(bill).getByRole('img', { name: 'Sent on ERP: no' })).toBeInTheDocument();
  });

  it('names the table of a dine-in bill in its own column', async () => {
    api.listOrderReports.mockImplementation(() =>
      page([row({ channel: 'TABLE', inRoom: false, roomNumber: null, tableName: 'Window 2' })]),
    );
    renderScreen(<OrdersReportsPageClient />);

    const bill = (await screen.findByText('PPG/2026/0042')).closest('tr')!;
    expect(cellUnder('Table', bill)).toHaveTextContent('Window 2');
    expect(cellUnder('Room', bill)).toHaveTextContent('');
  });

  it('asks for today’s bills at the location by default', async () => {
    renderScreen(<OrdersReportsPageClient />);

    await screen.findByText('PPG/2026/0042');
    expect(api.listOrderReports).toHaveBeenCalledWith({
      discounted: undefined,
      from: todayInIndia(),
      hospitalId: ppg.id,
      isComplimentary: undefined,
      limit: 50,
      operatorId: undefined,
      page: 1,
      posDeviceId: undefined,
      restaurantId: undefined,
      search: '',
      to: undefined,
    });
  });

  it('filters by restaurant, device, operator and order type from the link', async () => {
    at(
      '/orders-reports',
      'from=2026-11-01&to=2026-11-18&restaurant=r1&device=d1&operator=u1&type=non-discounted',
    );
    renderScreen(<OrdersReportsPageClient />);

    await screen.findByText('PPG/2026/0042');
    expect(api.listOrderReports).toHaveBeenCalledWith(
      expect.objectContaining({
        discounted: false,
        from: '2026-11-01',
        operatorId: 'u1',
        posDeviceId: 'd1',
        restaurantId: 'r1',
        to: '2026-11-18',
      }),
    );
    expect(await screen.findByRole('option', { name: 'Till 1 (POS-01)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Restaurant')).toHaveValue('r1');
    expect(screen.getByLabelText('Order type')).toHaveValue('non-discounted');
  });

  it('shows a cancelled bill as not completed, with why', async () => {
    api.listOrderReports.mockImplementation(() =>
      page([
        row({
          cancelReason: 'Wrong item',
          cancelled: true,
          finalStatus: 'Cancelled',
          refundDue: true,
          status: 'CANCELLED',
        }),
      ]),
    );
    renderScreen(<OrdersReportsPageClient />);

    const bill = (await screen.findByText('PPG/2026/0042')).closest('tr')!;
    expect(within(bill).getByRole('checkbox', { name: 'Not completed' })).not.toBeChecked();
    expect(cellUnder('Cancelled remarks', bill)).toHaveTextContent('Wrong item');
    // Paid online and not yet given back: owed, not "not refunded".
    expect(cellUnder('Refunded', bill)).toHaveTextContent('Refund due');
  });

  it('lists only complimentary bills on their tab, without the order type filter', async () => {
    at('/orders-reports', 'tab=complimentary');
    api.listOrderReports.mockImplementation(() =>
      page([row({ finalStatus: 'Complimentary', isComplimentary: true, paymentMode: null })]),
    );
    renderScreen(<OrdersReportsPageClient />);

    const bill = (await screen.findByText('PPG/2026/0042')).closest('tr')!;
    expect(cellUnder('Mode of Payment', bill)).toHaveTextContent('Complimentary');
    expect(api.listOrderReports).toHaveBeenCalledWith(
      expect.objectContaining({ discounted: undefined, isComplimentary: true }),
    );
    expect(screen.queryByLabelText('Order type')).not.toBeInTheDocument();
  });

  it('prints a bill’s invoice again, with no duplicate tag', async () => {
    api.getOrderReportBill.mockImplementation(() =>
      reply({
        billNumber: 'PPG/2026/0042',
        channel: 'ROOM',
        counter: { counterName: 'Counter 1' },
        discountTotal: 0,
        grandTotal: 189,
        gstTotal: 9,
        hospital: { state: 'Delhi' },
        isComplimentary: false,
        lines: [],
        orderNumber: '0042',
        placedAt: '2026-11-19T05:00:00.000Z',
        restaurant: { restaurantName: 'Cafe Max', upiId: null },
        roundOff: 0,
        status: 'COLLECTED',
        subtotal: 200,
      } as unknown as PosBill),
    );
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Invoice' }));

    expect(api.getOrderReportBill).toHaveBeenCalledWith('o1');
    await vi.waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    const slip = document.querySelector('iframe')!.contentDocument!.body;
    expect(slip).not.toHaveTextContent('Duplicate');
    expect(slip).toHaveTextContent('Invoice #PPG/2026/0042');
  });

  it('says why an invoice was not printed', async () => {
    api.getOrderReportBill.mockRejectedValue(new ApiClientError(404, 'Bill not found.'));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Invoice' }));

    expect(await screen.findByText('Invoice not printed')).toBeInTheDocument();
    expect(screen.getByText('Bill not found.')).toBeInTheDocument();
  });

  it('says when no bill matches', async () => {
    api.listOrderReports.mockImplementation(() => page([]));
    renderScreen(<OrdersReportsPageClient />);

    expect(await screen.findByText('No orders at Patparganj')).toBeInTheDocument();
  });

  it('shows why the bills could not be read', async () => {
    api.listOrderReports.mockRejectedValue(new ApiClientError(500, 'Reports are unavailable.'));
    renderScreen(<OrdersReportsPageClient />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Reports are unavailable.');
  });

  it('puts online payments owed back on top, to refund', async () => {
    api.listRefunds.mockImplementation(() =>
      reply({
        items: [
          {
            amount: 210,
            billNumber: null,
            channel: 'ROOM',
            createdAt: '2026-11-19T05:00:00.000Z',
            id: 'q1',
            paidAt: '2026-11-19T05:01:00.000Z',
            paymentReference: 'pay_9',
            provider: 'RAZORPAY',
            reason: 'Paneer sold out',
            restaurantName: 'Cafe Max',
            roomNumber: '412',
          },
          {
            amount: 58,
            billNumber: 'PPG/2026/0042',
            channel: 'COUNTER',
            createdAt: '2026-11-19T06:00:00.000Z',
            id: 'p2',
            paidAt: '2026-11-19T06:01:00.000Z',
            paymentReference: 'pay_10',
            provider: 'RAZORPAY',
            reason: 'Bill PPG/2026/0042 was cancelled: Wrong order',
            restaurantName: 'Cafe Max',
            roomNumber: null,
          },
        ],
      }),
    );
    renderScreen(<OrdersReportsPageClient />);

    expect(
      await screen.findByRole('heading', { name: 'Owed back: 2 online payments to refund' }),
    ).toBeInTheDocument();
    const refund = screen.getByText('Paneer sold out').closest('tr')!;
    expect(refund).toHaveTextContent('412');
    // A cancelled bill's payment says which bill it was.
    expect(
      screen.getByText('Bill PPG/2026/0042 was cancelled: Wrong order').closest('tr')!,
    ).toHaveTextContent('PPG/2026/0042');
    expect(refund).toHaveTextContent('₹210.00');
    expect(refund).toHaveTextContent('Razorpay · pay_9');
    expect(api.listRefunds).toHaveBeenCalledWith(ppg.id);
    // Seeing the list is not marking refunds: that is for those who amend bills.
    expect(within(refund).queryByRole('button', { name: 'Mark refunded' })).toBeNull();
  });

  it('marks a refunded payment, once confirmed, and it leaves the list', async () => {
    signedIn(['ORDER_AMEND', 'REFUND_APPROVE']);
    let items: RefundOwed[] = [
      {
        amount: 210,
        billNumber: null,
        channel: 'ROOM',
        createdAt: '2026-11-19T05:00:00.000Z',
        id: 'q1',
        paidAt: '2026-11-19T05:01:00.000Z',
        paymentReference: 'pay_9',
        provider: 'RAZORPAY',
        reason: 'Paneer sold out',
        restaurantName: 'Cafe Max',
        roomNumber: '412',
      },
    ];
    api.listRefunds.mockImplementation(() => reply({ items }));
    api.markPaymentRefunded.mockImplementation(() => {
      items = [];
      return reply({ refunded: true, requested: false });
    });
    const { user } = renderScreen(<OrdersReportsPageClient />);

    const refund = (await screen.findByText('Paneer sold out')).closest('tr')!;
    await user.click(within(refund).getByRole('button', { name: 'Mark refunded' }));
    const prompt = await screen.findByRole('dialog', { name: 'Mark ₹210.00 refunded?' });
    await user.click(within(prompt).getByRole('button', { name: 'Mark refunded' }));

    expect(api.markPaymentRefunded).toHaveBeenCalledWith('q1');
    await screen.findByText('Marked refunded.');
    expect(screen.queryByText('Paneer sold out')).toBeNull();
  });

  // The user, 2026-12-09: Refund sends it back through PayU or Razorpay itself.
  it('refunds a PayU or Razorpay payment through its gateway, once confirmed', async () => {
    signedIn(['ORDER_AMEND', 'REFUND_APPROVE']);
    const owed = (id: string, provider: RefundOwed['provider'], reason: string): RefundOwed => ({
      amount: 210,
      billNumber: null,
      channel: 'ROOM',
      createdAt: '2026-11-19T05:00:00.000Z',
      id,
      paidAt: '2026-11-19T05:01:00.000Z',
      paymentReference: `ref-${id}`,
      provider,
      reason,
      restaurantName: 'Cafe Max',
      roomNumber: '412',
    });
    let items = [owed('q1', 'RAZORPAY', 'Paneer sold out'), owed('m1', 'PINELABS', 'Wrong bed')];
    api.listRefunds.mockImplementation(() => reply({ items }));
    api.refundPayment.mockImplementation(() => {
      items = items.filter((item) => item.id !== 'q1');
      return reply({ refunded: true, requested: false });
    });
    const { user } = renderScreen(<OrdersReportsPageClient />);

    const row = (await screen.findByText('Paneer sold out')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Refund' }));
    const prompt = await screen.findByRole('dialog', { name: 'Refund ₹210.00 to the guest?' });
    expect(prompt).toHaveTextContent('Razorpay sends ₹210.00 back to how the guest paid');
    await user.click(within(prompt).getByRole('button', { name: 'Refund' }));

    expect(api.refundPayment).toHaveBeenCalledWith('q1');
    await screen.findByText('Refunded through Razorpay.');
    expect(screen.queryByText('Paneer sold out')).toBeNull();
    // The user, 2026-12-10: a Pine Labs payment is given back in cash, then marked by hand.
    const machine = screen.getByText('Wrong bed').closest('tr')!;
    expect(within(machine).queryByRole('button', { name: 'Refund' })).toBeNull();
    await user.click(within(machine).getByRole('button', { name: 'Mark refunded' }));
    expect(
      within(await screen.findByRole('dialog', { name: 'Mark ₹210.00 refunded?' })).getByText(
        'Only once ₹210.00 is given back to the guest in cash. It leaves this list.',
      ),
    ).toBeInTheDocument();
  });

  // The user, 2026-12-21: refunds are approved like IHC meals. Whoever approves them refunds at
  // once; anyone else asks, and an approver approves (which sends it) or rejects it with why.
  describe('refund approval', () => {
    const owed = (patch: Partial<RefundOwed> = {}): RefundOwed => ({
      amount: 210,
      billNumber: 'MAX/0035',
      channel: 'ROOM',
      createdAt: '2026-12-21T06:06:00.000Z',
      id: 'q1',
      paidAt: '2026-12-21T06:06:00.000Z',
      paymentReference: 'pay_9',
      provider: 'PAYU',
      reason: 'Bill MAX/0035 was cancelled: guest cancelled',
      restaurantName: 'Room Service',
      roomNumber: 'LKW-GW-2546-A',
      ...patch,
    });

    it('sends the refund for approval when the user may not approve refunds', async () => {
      signedIn(['ORDER_AMEND']);
      let items = [owed()];
      api.listRefunds.mockImplementation(() => reply({ items }));
      api.refundPayment.mockImplementation(() => {
        items = [owed({ approval: { at: '2026-12-21T06:10:00.000Z', by: 'Vaibhav', send: true } })];
        return reply({ refunded: false, requested: true });
      });
      const { user } = renderScreen(<OrdersReportsPageClient />);

      const row = () => screen.getByText(/guest cancelled/).closest('tr')!;
      await screen.findByText(/guest cancelled/);
      expect(within(row()).queryByRole('button', { name: 'Refund' })).toBeNull();
      await user.click(within(row()).getByRole('button', { name: 'Ask to refund' }));
      const prompt = await screen.findByRole('dialog', {
        name: 'Send ₹210.00 refund for approval?',
      });
      await user.click(within(prompt).getByRole('button', { name: 'Send for approval' }));

      expect(api.refundPayment).toHaveBeenCalledWith('q1');
      await screen.findByText('Sent for approval.');
      await waitFor(() =>
        expect(row()).toHaveTextContent('Waiting for approval · asked by Vaibhav'),
      );
      // Asked: nothing more to press until an approver decides.
      expect(within(row()).queryByRole('button')).toBeNull();
    });

    it('lets an approver approve a refund asked for, which sends it', async () => {
      signedIn(['ORDER_AMEND', 'REFUND_APPROVE']);
      let items = [
        owed({ approval: { at: '2026-12-21T06:10:00.000Z', by: 'Vaibhav', send: true } }),
      ];
      api.listRefunds.mockImplementation(() => reply({ items }));
      api.approveRefund.mockImplementation(() => {
        items = [];
        return reply({ refunded: true, requested: false });
      });
      const { user } = renderScreen(<OrdersReportsPageClient />);

      const row = (await screen.findByText(/guest cancelled/)).closest('tr')!;
      await user.click(within(row).getByRole('button', { name: 'Approve refund' }));
      const prompt = await screen.findByRole('dialog', { name: 'Approve ₹210.00 refund?' });
      expect(prompt).toHaveTextContent('PayU sends ₹210.00 back to how the guest paid');
      await user.click(within(prompt).getByRole('button', { name: 'Approve and refund' }));

      expect(api.approveRefund).toHaveBeenCalledWith('q1');
      await screen.findByText('Refund approved and sent.');
    });

    it('lets an approver reject it with why; it stays owed and says so', async () => {
      signedIn(['ORDER_AMEND', 'REFUND_APPROVE']);
      let items = [
        owed({ approval: { at: '2026-12-21T06:10:00.000Z', by: 'Vaibhav', send: true } }),
      ];
      api.listRefunds.mockImplementation(() => reply({ items }));
      api.rejectRefund.mockImplementation(() => {
        items = [owed({ rejected: { by: 'Admin', reason: 'Guest ate it' } })];
        return reply({ rejected: true });
      });
      const { user } = renderScreen(<OrdersReportsPageClient />);

      const row = () => screen.getByText(/guest cancelled/).closest('tr')!;
      await screen.findByText(/guest cancelled/);
      await user.click(within(row()).getByRole('button', { name: 'Reject' }));
      const dialog = await screen.findByRole('dialog', { name: 'Reject ₹210.00 refund?' });
      // A reason is needed.
      await user.click(within(dialog).getByRole('button', { name: 'Reject refund' }));
      expect(api.rejectRefund).not.toHaveBeenCalled();
      await user.type(within(dialog).getByLabelText(/Why it is rejected/), 'Guest ate it');
      await user.click(within(dialog).getByRole('button', { name: 'Reject refund' }));

      expect(api.rejectRefund).toHaveBeenCalledWith('q1', 'Guest ate it');
      await waitFor(() => expect(row()).toHaveTextContent('Rejected by Admin: Guest ate it'));
    });
  });

  it('says why a gateway refused the refund, and keeps the payment on the list', async () => {
    signedIn(['ORDER_AMEND', 'REFUND_APPROVE']);
    api.listRefunds.mockImplementation(() =>
      reply({
        items: [
          {
            amount: 58,
            billNumber: 'PPG/2026/0042',
            channel: 'COUNTER',
            createdAt: '2026-11-19T06:00:00.000Z',
            id: 'p2',
            paidAt: '2026-11-19T06:01:00.000Z',
            paymentReference: '403993715',
            provider: 'PAYU',
            reason: 'Bill PPG/2026/0042 was cancelled: Wrong order',
            restaurantName: 'Cafe Max',
            roomNumber: null,
          },
        ],
      }),
    );
    api.refundPayment.mockRejectedValue(
      new Error('PayU refused it: token already used or request pending'),
    );
    const { user } = renderScreen(<OrdersReportsPageClient />);

    const row = (await screen.findByText(/Wrong order/)).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Refund' }));
    const prompt = await screen.findByRole('dialog', { name: 'Refund ₹58.00 to the guest?' });
    await user.click(within(prompt).getByRole('button', { name: 'Refund' }));

    await screen.findByText('PayU refused it: token already used or request pending');
    expect(screen.getByText('Not refunded')).toBeInTheDocument();
    expect(screen.getByText(/Wrong order/)).toBeInTheDocument();
  });
});

describe('order amendments', () => {
  const amendment: OrderAmendment = {
    amendedAt: '2026-11-19T06:00:00.000Z',
    amendedByName: 'Admin',
    billNumber: 'PPG/2026/0042',
    fromPaymentMode: 'CASH',
    fromPaymentReference: null,
    id: 'a1',
    orderId: 'o1',
    orderNumber: '0042',
    remarks: 'Guest paid by UPI',
    toPaymentMode: 'UPI',
    toPaymentReference: 'UTR9',
    type: 'PAYMENT_MODE',
  };

  beforeEach(() => {
    at('/orders-reports', 'tab=amendments');
  });

  it('lists each amendment: the bill, what changed and who changed it', async () => {
    api.listOrderAmendments.mockImplementation(() => page([amendment]));
    renderScreen(<OrdersReportsPageClient />);

    const line = (await screen.findByText('Guest paid by UPI')).closest('tr')!;
    expect(line).toHaveTextContent('0042PPG/2026/0042Payment mode');
    expect(line).toHaveTextContent('Cash → UPI · UTR9');
    expect(line).toHaveTextContent('Admin');
    expect(screen.queryByRole('button', { name: 'New amendment' })).not.toBeInTheDocument();
  });

  it('finds a bill of the last 48 hours and changes how it was paid', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() => reply({ items: [amendable()] }));
    api.amendBill.mockImplementation(() => reply({ id: 'a2' }));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    const panel = screen.getByRole('dialog', { name: 'New amendment' });
    await user.type(within(panel).getByLabelText('Order Number / Bill Number'), ' 0042 ');
    await user.click(within(panel).getByRole('button', { name: 'Find Order' }));
    const found = within(await within(panel).findByRole('list', { name: 'Bills found' }));
    expect(found.getByText('PPG/2026/0042 · Order 0042')).toBeInTheDocument();
    expect(api.findAmendableBills).toHaveBeenCalledWith('0042', ppg.id);
    await user.click(found.getByRole('button', { name: 'Change payment' }));

    // A cash bill is most likely being moved to UPI.
    expect(within(panel).getByLabelText(/New payment mode/)).toHaveValue('UPI');
    await user.click(within(panel).getByRole('button', { name: 'Save amendment' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent(
      'Enter the transaction ID for a UPI or card payment.',
    );
    await user.type(within(panel).getByLabelText(/Transaction ID/), 'UTR9');
    await user.click(within(panel).getByRole('button', { name: 'Save amendment' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent(
      'Enter remarks: why the bill is amended.',
    );
    await user.type(within(panel).getByLabelText(/Remarks/), 'Guest paid by UPI');
    await user.click(within(panel).getByRole('button', { name: 'Save amendment' }));

    expect(api.amendBill).toHaveBeenCalledWith('o1', {
      paymentMode: 'UPI',
      paymentReference: 'UTR9',
      remarks: 'Guest paid by UPI',
    });
    expect(await screen.findByText('Bill amended')).toBeInTheDocument();
    expect(screen.getByText('PPG/2026/0042 is now paid by UPI.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New amendment' })).not.toBeInTheDocument();
  });

  it('sends no reference for a move to cash', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() =>
      reply({ items: [amendable({ paymentMode: 'UPI', paymentReference: 'UTR1' })] }),
    );
    api.amendBill.mockImplementation(() => reply({ id: 'a2' }));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '0042{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Change payment' }));
    expect(screen.getByLabelText(/New payment mode/)).toHaveValue('CASH');
    expect(screen.queryByLabelText(/Transaction ID/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Remarks/), 'Paid in cash after all');
    await user.click(screen.getByRole('button', { name: 'Save amendment' }));

    expect(api.amendBill).toHaveBeenCalledWith('o1', {
      paymentMode: 'CASH',
      paymentReference: undefined,
      remarks: 'Paid in cash after all',
    });
  });

  it('says why a bill cannot be amended or cancelled, with nothing to press', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() =>
      reply({
        items: [
          amendable({
            cancelRefusal: 'This bill’s shift is approved, so it can no longer be cancelled.',
            refusal: 'This bill’s shift is approved, so its payment mode can no longer be changed.',
          }),
        ],
      }),
    );
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '0042{Enter}');

    expect(
      await screen.findByText('This bill’s shift is approved, so it can no longer be cancelled.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change payment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel bill' })).not.toBeInTheDocument();
  });

  it('cancels a bill paid by hand, with a reason', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() => reply({ items: [amendable()] }));
    api.cancelOrderReportBill.mockImplementation(() => reply({} as never));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '0042{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Cancel bill' }));
    const panel = screen.getByRole('dialog', { name: 'New amendment' });
    expect(within(panel).getByText('PPG/2026/0042 · Order 0042')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Cancel bill' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent(
      'Enter a reason: why the bill is cancelled.',
    );
    await user.type(within(panel).getByLabelText(/Reason/), ' Wrong bill ');
    await user.click(within(panel).getByRole('button', { name: 'Cancel bill' }));

    expect(api.cancelOrderReportBill).toHaveBeenCalledWith('o1', 'Wrong bill');
    expect(await screen.findByText('Bill cancelled')).toBeInTheDocument();
    expect(screen.getByText('PPG/2026/0042 is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New amendment' })).not.toBeInTheDocument();
  });

  it('a bill paid online can only be cancelled; its money is then owed back, under Refunds', async () => {
    signedIn(['ORDER_AMEND']);
    const paidOnline =
      'This bill was paid through the payment gateway or card machine, so its payment mode cannot be changed.';
    api.findAmendableBills.mockImplementation(() =>
      reply({ items: [amendable({ online: true, paymentMode: 'UPI', refusal: paidOnline })] }),
    );
    api.cancelOrderReportBill.mockImplementation(() => reply({} as never));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '0042{Enter}');
    expect(await screen.findByText(paidOnline)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change payment' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel bill' }));
    expect(
      screen.getByText('Paid online: once cancelled, its money shows under Refunds to send back.'),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Reason/), 'Guest left');
    await user.click(screen.getByRole('button', { name: 'Cancel bill' }));

    expect(api.cancelOrderReportBill).toHaveBeenCalledWith('o1', 'Guest left');
    expect(
      await screen.findByText('PPG/2026/0042 is cancelled. Refund its payment under Refunds.'),
    ).toBeInTheDocument();
  });

  it('lists a cancel among the amendments', async () => {
    api.listOrderAmendments.mockImplementation(() =>
      page([
        {
          ...amendment,
          remarks: 'Wrong bill',
          toPaymentMode: null,
          toPaymentReference: null,
          type: 'CANCEL',
        },
      ]),
    );
    renderScreen(<OrdersReportsPageClient />);

    const line = (await screen.findByText('Wrong bill')).closest('tr')!;
    expect(line).toHaveTextContent('0042PPG/2026/0042Cancelled');
    expect(line).not.toHaveTextContent('→');
  });

  it('says when no recent bill has that number', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() => reply({ items: [] }));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '9999{Enter}');

    expect(await screen.findByRole('status')).toHaveTextContent(
      'No bill of the last 48 hours has order or bill number “9999”.',
    );
  });

  it('shows why the amendment was refused', async () => {
    signedIn(['ORDER_AMEND']);
    api.findAmendableBills.mockImplementation(() => reply({ items: [amendable()] }));
    api.amendBill.mockRejectedValue(new ApiClientError(409, 'The day is posted to the ERP.'));
    const { user } = renderScreen(<OrdersReportsPageClient />);

    await user.click(await screen.findByRole('button', { name: 'New amendment' }));
    await user.type(screen.getByLabelText('Order Number / Bill Number'), '0042{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Change payment' }));
    await user.type(screen.getByLabelText(/Transaction ID/), 'UTR9');
    await user.type(screen.getByLabelText(/Remarks/), 'Guest paid by UPI');
    await user.click(screen.getByRole('button', { name: 'Save amendment' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The day is posted to the ERP.');
    expect(screen.getByRole('dialog', { name: 'New amendment' })).toBeInTheDocument();
  });
});
