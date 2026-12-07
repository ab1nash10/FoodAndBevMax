import { OnlinePaymentStatus, Prisma, QrOrderStatus } from '@prisma/client';

/**
 * A waiting payment is given up (cancelled) this long after it started, on every screen and
 * gateway (the user, 2026-11-26); the screens check it every 5 s, then every 10 s, until then.
 */
export const PAYMENT_WINDOW_MS = 3 * 60_000;
/** A till payment paid but on no bill this long is the guest's to get back (Money owed back). */
export const UNBILLED_GRACE_MS = 15 * 60_000;
/**
 * A waiting payment keeps its stock this long past its window: one paid at the last moment is
 * seen by the next check (the QR sweep's, up to 90 s on), and is then held as paid.
 */
const HOLD_GRACE_MS = 2 * 60_000;

/** What an online payment sets aside of its counter's stock: each item, and how many. */
export interface StockHold {
  itemId: string;
  quantity: number;
}

/**
 * A payment holds its stock while it is open (the user, 2026-12-05): waiting, within its window;
 * then paid, until a bill takes it, a QR or kiosk order is given up as not billed, or a till's
 * payment is owed back. Worked out from the payment each time, so nothing has to let it go:
 * cancelled, expired, billed or refunded, it holds nothing.
 */
function openPayments(counterId: string, now: Date): Prisma.OnlinePaymentWhereInput {
  const paidUnbilled = { orderId: null, refundedAt: null, status: OnlinePaymentStatus.PAID };

  return {
    counterId,
    heldItems: { not: Prisma.AnyNull },
    OR: [
      {
        createdAt: { gte: new Date(now.valueOf() - PAYMENT_WINDOW_MS - HOLD_GRACE_MS) },
        status: OnlinePaymentStatus.PENDING,
      },
      { ...paidUnbilled, qrOrder: { is: { status: QrOrderStatus.AWAITING_PAYMENT } } },
      {
        ...paidUnbilled,
        paidAt: { gte: new Date(now.valueOf() - UNBILLED_GRACE_MS) },
        qrOrder: { is: null },
      },
    ],
  };
}

/**
 * How many of each item open payments hold at a counter. A bill made with a payment leaves that
 * payment out (`except`): the stock it held is its own.
 */
export async function heldStock(
  client: Pick<Prisma.TransactionClient, 'onlinePayment'>,
  counterId: string,
  now: Date,
  except?: string,
): Promise<Map<string, number>> {
  const payments = await client.onlinePayment.findMany({
    select: { heldItems: true },
    where: { ...openPayments(counterId, now), ...(except ? { id: { not: except } } : {}) },
  });
  const held = new Map<string, number>();

  for (const { heldItems } of payments) {
    for (const { itemId, quantity } of heldItems as unknown as StockHold[]) {
      held.set(itemId, (held.get(itemId) ?? 0) + quantity);
    }
  }

  return held;
}
