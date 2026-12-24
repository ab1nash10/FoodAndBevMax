import type { PaymentMode } from '@aahar/api-client';

/**
 * Who takes a bill's payment before the bill is made, or null when the cashier records it: UPI
 * and card go to the counter's Pine Labs machine (the user, 2026-12-24). Cash, and "Other" (paid
 * elsewhere, its transaction ID typed in), need none.
 */
export function onlineProvider(bill: {
  cardMachine: boolean;
  isComplimentary: boolean;
  paymentMode: PaymentMode;
}): 'PINELABS' | null {
  const onMachine = bill.paymentMode === 'CARD' || bill.paymentMode === 'UPI';

  return !bill.isComplimentary && onMachine && bill.cardMachine ? 'PINELABS' : null;
}
