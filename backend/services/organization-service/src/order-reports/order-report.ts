import type { OrderChannel, OrderStatus, PaymentMode } from '@prisma/client';

/** What a bill's row in Orders & Reports is worked out from. */
export interface ReportSource {
  acceptedAt: Date | null;
  cancelledAt: Date | null;
  channel: OrderChannel | null;
  /** When a Pay later bill's payment was taken at a till; null while it is due. */
  collectedAt?: Date | null;
  deliveredAt: Date | null;
  discountTotal: number;
  isComplimentary: boolean;
  /** When the payment gateway or card machine confirmed it; null when the cashier recorded it. */
  onlinePaidAt: Date | null;
  /** When that money was refunded through the provider (Orders & reports, Refunds). */
  onlineRefundedAt?: Date | null;
  paymentMode: PaymentMode | null;
  placedAt: Date;
  readyAt: Date | null;
  status: OrderStatus;
}

const minutesBetween = (from: Date | null, to: Date | null) =>
  from && to ? Math.max(0, Math.round((to.valueOf() - from.valueOf()) / 60_000)) : null;

const reached = (status: OrderStatus, steps: OrderStatus[]) => steps.includes(status);

/**
 * The yes/no columns, the final status and the minutes each step took. A counter bill is paid
 * when it is billed (complimentary ones are never paid); a paid bill cancelled later is a
 * refund: handed back at the counter when it is cancelled, or, paid online, owed until an admin
 * marks it refunded through the provider. A bill from before step times were kept still shows the steps its status has passed.
 */
export function reportFacts(order: ReportSource) {
  const cancelled = order.status === 'CANCELLED';
  // A Pay later room bill is paid once a till collects it.
  const due = order.paymentMode === 'PAY_LATER' && !order.collectedAt;
  const paid = !order.isComplimentary && order.paymentMode !== null && !due;
  const refundDue = cancelled && paid && order.onlinePaidAt !== null && !order.onlineRefundedAt;

  return {
    accepted:
      order.acceptedAt !== null || reached(order.status, ['PREPARING', 'READY', 'COLLECTED']),
    cancelled,
    delivered: order.deliveredAt !== null || order.status === 'COLLECTED',
    deliveryMinutes: minutesBetween(order.readyAt, order.deliveredAt),
    discounted: order.discountTotal > 0,
    finalStatus: cancelled
      ? 'Cancelled'
      : order.isComplimentary
        ? 'Complimentary'
        : due
          ? 'Payment due'
          : 'Paid',
    ihc: order.isComplimentary,
    inRoom: order.channel === 'ROOM',
    kitchenMinutes: minutesBetween(order.acceptedAt, order.readyAt),
    online: order.onlinePaidAt !== null,
    orderMinutes: minutesBetween(order.placedAt, order.acceptedAt),
    paid,
    paidAt: paid ? (order.onlinePaidAt ?? order.collectedAt ?? order.placedAt) : null,
    ready: order.readyAt !== null || reached(order.status, ['READY', 'COLLECTED']),
    refundDue,
    refunded: cancelled && paid && !refundDue,
    totalMinutes: minutesBetween(order.placedAt, order.deliveredAt),
  };
}

/** A bill as an amendment checks it. */
export interface AmendableBill {
  /** Its restaurant's day has been posted to the ERP. */
  erpSent: boolean;
  isComplimentary: boolean;
  /** The gateway or card machine confirmed the payment. */
  onlinePaid: boolean;
  paymentMode: PaymentMode | null;
  paymentReference: string | null;
  placedAt: Date;
  /** A Supervisor approved its shift's money check (pos/shift-reconciliation.ts). */
  shiftApproved?: boolean;
  status: OrderStatus;
}

export const AMEND_WINDOW_MS = 48 * 60 * 60 * 1000;

export const modeLabels: Record<PaymentMode, string> = {
  CARD: 'Card',
  CASH: 'Cash',
  OTHER: 'Other',
  PAY_LATER: 'Pay later',
  UPI: 'UPI',
};

/** The reference a payment mode keeps: none for cash, the trimmed ID otherwise ('' → none). */
export function referenceFor(paymentMode: PaymentMode, reference?: string | null) {
  return paymentMode === 'CASH' ? null : reference?.trim() || null;
}

// No amendment of any kind on an IHC bill: not its mode, not a cancel (the user, 2026-12-27).
const IHC_REFUSAL = 'An IHC (complimentary) bill cannot be amended or cancelled.';

/** Why a bill cannot be amended at all, or null when it can. */
export function billRefusal(bill: AmendableBill, now: Date | number): string | null {
  if (bill.status === 'CANCELLED') return 'A cancelled bill cannot be amended.';
  if (bill.isComplimentary) return IHC_REFUSAL;
  if (bill.paymentMode === 'PAY_LATER') {
    return 'A Pay later bill’s payment is collected at the till (Bill history), not amended.';
  }
  if (now.valueOf() - bill.placedAt.valueOf() > AMEND_WINDOW_MS) {
    return 'A bill can be amended only within 48 hours of billing.';
  }
  if (bill.erpSent)
    return 'This bill’s day has been sent to the ERP, so it can no longer be amended.';
  if (bill.shiftApproved) {
    return 'This bill’s shift is approved, so its payment mode can no longer be changed.';
  }
  // Last: such a bill can still be cancelled (cancelRefusal), so this is all that stops it.
  if (bill.onlinePaid) {
    return 'This bill was paid through the payment gateway or card machine, so its payment mode cannot be changed.';
  }

  return null;
}

/**
 * Why a bill cannot be cancelled from Order amendments, or null when it can: never an IHC bill;
 * paid by hand or
 * through a gateway or card machine alike (the user, 2026-12-12; money taken online is then owed
 * back, under Refunds). Unlike the till, a closed day does not stop it: as an amendment, its
 * takings are counted again.
 */
export function cancelRefusal(
  bill: Pick<
    AmendableBill,
    'erpSent' | 'isComplimentary' | 'placedAt' | 'shiftApproved' | 'status'
  >,
  now: Date | number,
): string | null {
  if (bill.status === 'CANCELLED') return 'This bill is already cancelled.';
  if (bill.isComplimentary) return IHC_REFUSAL;
  if (now.valueOf() - bill.placedAt.valueOf() > AMEND_WINDOW_MS) {
    return 'A bill can be cancelled here only within 48 hours of billing.';
  }
  if (bill.erpSent) {
    return 'This bill’s day has been sent to the ERP, so it can no longer be cancelled.';
  }
  if (bill.shiftApproved) return 'This bill’s shift is approved, so it can no longer be cancelled.';

  return null;
}

/** Why a bill's payment mode cannot be changed to `change`, or null when it can. */
export function amendRefusal(
  bill: AmendableBill,
  change: { paymentMode: PaymentMode; paymentReference?: string | null },
  now: Date | number,
): string | null {
  const refused = billRefusal(bill, now);

  if (refused) return refused;
  if (change.paymentMode === 'PAY_LATER') {
    return 'Pay later is chosen when a room order is billed, not afterwards.';
  }

  const reference = referenceFor(change.paymentMode, change.paymentReference);

  if ((change.paymentMode === 'UPI' || change.paymentMode === 'CARD') && !reference) {
    return 'Enter the transaction ID for a UPI or card payment.';
  }
  if (change.paymentMode === bill.paymentMode && reference === bill.paymentReference) {
    return `The bill is already paid by ${modeLabels[change.paymentMode]}. Choose another payment mode or transaction ID.`;
  }

  return null;
}
