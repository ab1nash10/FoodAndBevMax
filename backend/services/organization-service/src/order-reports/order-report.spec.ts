import { describe, expect, it } from 'vitest';
import {
  amendRefusal,
  cancelRefusal,
  reportFacts,
  type AmendableBill,
  type ReportSource,
} from './order-report';

const at = (time: string) => new Date(`2026-11-05T${time}+05:30`);

const paidCash: ReportSource = {
  acceptedAt: at('13:59:40'),
  cancelledAt: null,
  channel: 'COUNTER',
  deliveredAt: at('14:00:50'),
  discountTotal: 0,
  isComplimentary: false,
  onlinePaidAt: null,
  paymentMode: 'CASH',
  placedAt: at('13:59:30'),
  readyAt: at('14:00:10'),
  status: 'COLLECTED',
};

describe('reportFacts', () => {
  it('a delivered cash bill: paid when billed, each step done, minutes per step', () => {
    expect(reportFacts(paidCash)).toEqual({
      accepted: true,
      cancelled: false,
      delivered: true,
      deliveryMinutes: 1,
      discounted: false,
      finalStatus: 'Paid',
      ihc: false,
      inRoom: false,
      kitchenMinutes: 1,
      online: false,
      orderMinutes: 0,
      paid: true,
      paidAt: at('13:59:30'),
      ready: true,
      refundDue: false,
      refunded: false,
      totalMinutes: 1,
    });
  });

  it('a bill not yet taken by the kitchen: no step after billing, no minutes', () => {
    expect(
      reportFacts({
        ...paidCash,
        acceptedAt: null,
        deliveredAt: null,
        readyAt: null,
        status: 'PLACED',
      }),
    ).toMatchObject({
      accepted: false,
      delivered: false,
      deliveryMinutes: null,
      kitchenMinutes: null,
      orderMinutes: null,
      ready: false,
      totalMinutes: null,
    });
  });

  it('an older bill past a step without its time still counts the step done', () => {
    expect(
      reportFacts({ ...paidCash, acceptedAt: null, deliveredAt: null, readyAt: null }),
    ).toMatchObject({ accepted: true, delivered: true, ready: true, totalMinutes: null });
  });

  it('a paid bill later cancelled is refunded; a complimentary one cancelled is not', () => {
    const cancelled = { ...paidCash, cancelledAt: at('15:00:00'), status: 'CANCELLED' as const };
    expect(reportFacts(cancelled)).toMatchObject({
      cancelled: true,
      finalStatus: 'Cancelled',
      paid: true,
      refunded: true,
    });
    expect(reportFacts({ ...cancelled, isComplimentary: true, paymentMode: null })).toMatchObject({
      ihc: true,
      paid: false,
      refunded: false,
    });
  });

  it('a bill paid online and cancelled is owed back until an admin marks it refunded', () => {
    const cancelled = {
      ...paidCash,
      cancelledAt: at('15:00:00'),
      onlinePaidAt: at('13:59:30'),
      paymentMode: 'UPI' as const,
      status: 'CANCELLED' as const,
    };
    // The till hands cash back when it cancels; online money goes back through the provider.
    expect(reportFacts(cancelled)).toMatchObject({ refundDue: true, refunded: false });
    expect(reportFacts({ ...cancelled, onlineRefundedAt: at('16:00:00') })).toMatchObject({
      refundDue: false,
      refunded: true,
    });
    // Not cancelled, nothing is owed.
    expect(reportFacts({ ...cancelled, cancelledAt: null, status: 'COLLECTED' })).toMatchObject({
      refundDue: false,
      refunded: false,
    });
  });

  it('complimentary (IHC), discounted, in-room and paid online', () => {
    expect(reportFacts({ ...paidCash, isComplimentary: true, paymentMode: null })).toMatchObject({
      finalStatus: 'Complimentary',
      ihc: true,
      paid: false,
      paidAt: null,
    });
    expect(
      reportFacts({
        ...paidCash,
        channel: 'ROOM',
        discountTotal: 4.5,
        onlinePaidAt: at('13:59:55'),
        paymentMode: 'UPI',
      }),
    ).toMatchObject({ discounted: true, inRoom: true, online: true, paidAt: at('13:59:55') });
  });
});

describe('amendRefusal', () => {
  const now = at('20:00:00');
  const bill: AmendableBill = {
    erpSent: false,
    isComplimentary: false,
    onlinePaid: false,
    paymentMode: 'CASH',
    paymentReference: null,
    placedAt: at('13:59:30'),
    status: 'COLLECTED',
  };

  it('allows changing a manual payment mode within 48 hours', () => {
    expect(amendRefusal(bill, { paymentMode: 'UPI', paymentReference: '2611-9398837' }, now)).toBe(
      null,
    );
    expect(amendRefusal({ ...bill, paymentMode: 'UPI' }, { paymentMode: 'CASH' }, now)).toBe(null);
    expect(
      amendRefusal(
        bill,
        { paymentMode: 'UPI', paymentReference: 'x' },
        at('13:59:29').valueOf() + 1728e5,
      ),
    ).toBe(null);
  });

  it('refuses after 48 hours, a cancelled or complimentary bill, and a gateway-paid one', () => {
    const change = { paymentMode: 'UPI' as const, paymentReference: 'r1' };
    expect(amendRefusal(bill, change, at('13:59:31').valueOf() + 1728e5)).toBe(
      'A bill can be amended only within 48 hours of billing.',
    );
    expect(amendRefusal({ ...bill, status: 'CANCELLED' }, change, now)).toBe(
      'A cancelled bill cannot be amended.',
    );
    expect(amendRefusal({ ...bill, isComplimentary: true }, change, now)).toBe(
      'An IHC (complimentary) bill cannot be amended or cancelled.',
    );
    expect(amendRefusal({ ...bill, onlinePaid: true }, change, now)).toBe(
      'This bill was paid through the payment gateway or card machine, so its payment mode cannot be changed.',
    );
    expect(amendRefusal({ ...bill, erpSent: true }, change, now)).toBe(
      'This bill’s day has been sent to the ERP, so it can no longer be amended.',
    );
  });

  it('refuses a bill whose shift a Super Admin approved: its money is final', () => {
    expect(
      amendRefusal(
        { ...bill, shiftApproved: true },
        { paymentMode: 'UPI', paymentReference: 'r1' },
        now,
      ),
    ).toBe('This bill’s shift is approved, so its payment mode can no longer be changed.');
  });

  it('needs a transaction ID for UPI and card, and a change', () => {
    expect(amendRefusal(bill, { paymentMode: 'CARD', paymentReference: '  ' }, now)).toBe(
      'Enter the transaction ID for a UPI or card payment.',
    );
    expect(amendRefusal(bill, { paymentMode: 'CASH' }, now)).toBe(
      'The bill is already paid by Cash. Choose another payment mode or transaction ID.',
    );
  });
});

describe('cancelRefusal', () => {
  const now = at('20:00:00');
  const bill: AmendableBill = {
    erpSent: false,
    isComplimentary: false,
    onlinePaid: false,
    paymentMode: 'CASH',
    paymentReference: null,
    placedAt: at('13:59:30'),
    status: 'COLLECTED',
  };

  it('cancels a bill paid by hand or online, or Pay later, within 48 hours', () => {
    const bills: AmendableBill[] = [
      bill,
      { ...bill, onlinePaid: true, paymentMode: 'UPI' },
      { ...bill, paymentMode: 'PAY_LATER' },
    ];
    expect(bills.map((each) => cancelRefusal(each, now))).toEqual([null, null, null]);
  });

  it('never touches an IHC (complimentary) bill (the user, 2026-12-27)', () => {
    expect(cancelRefusal({ ...bill, isComplimentary: true }, now)).toBe(
      'An IHC (complimentary) bill cannot be amended or cancelled.',
    );
  });

  it('refuses a cancelled bill, after 48 hours, a day sent to the ERP and an approved shift', () => {
    expect(cancelRefusal({ ...bill, status: 'CANCELLED' }, now)).toBe(
      'This bill is already cancelled.',
    );
    expect(cancelRefusal(bill, at('13:59:31').valueOf() + 1728e5)).toBe(
      'A bill can be cancelled here only within 48 hours of billing.',
    );
    expect(cancelRefusal({ ...bill, erpSent: true }, now)).toBe(
      'This bill’s day has been sent to the ERP, so it can no longer be cancelled.',
    );
    expect(cancelRefusal({ ...bill, shiftApproved: true }, now)).toBe(
      'This bill’s shift is approved, so it can no longer be cancelled.',
    );
  });

  it('a gateway-paid bill past its ERP send says so, not that only its mode is fixed', () => {
    expect(
      amendRefusal({ ...bill, erpSent: true, onlinePaid: true }, { paymentMode: 'CASH' }, now),
    ).toBe('This bill’s day has been sent to the ERP, so it can no longer be amended.');
  });
});

describe('Pay later room bills', () => {
  const later = { ...paidCash, channel: 'ROOM' as const, paymentMode: 'PAY_LATER' as const };

  it('are unpaid until collected, then paid when collected', () => {
    expect(reportFacts(later)).toMatchObject({
      finalStatus: 'Payment due',
      paid: false,
      paidAt: null,
    });
    expect(reportFacts({ ...later, collectedAt: at('18:30:00') })).toMatchObject({
      finalStatus: 'Paid',
      paid: true,
      paidAt: at('18:30:00'),
    });
    // Cancelled before anything was collected: nothing to refund.
    expect(reportFacts({ ...later, status: 'CANCELLED' }).refunded).toBe(false);
  });

  it('are collected at the till, never amended; nor is a bill amended to Pay later', () => {
    const bill: AmendableBill = {
      erpSent: false,
      isComplimentary: false,
      onlinePaid: false,
      paymentMode: 'PAY_LATER',
      paymentReference: null,
      placedAt: at('13:59:30'),
      status: 'COLLECTED',
    };
    const now = at('20:00:00');

    expect(amendRefusal(bill, { paymentMode: 'CASH' }, now)).toBe(
      'A Pay later bill’s payment is collected at the till (Bill history), not amended.',
    );
    expect(amendRefusal({ ...bill, paymentMode: 'CASH' }, { paymentMode: 'PAY_LATER' }, now)).toBe(
      'Pay later is chosen when a room order is billed, not afterwards.',
    );
  });
});
