import type { MachinePaymentState } from './types';

/**
 * Where a Pay later bill's Collect is: send it to the machine, waiting there for the guest,
 * left the machine unpaid (send it again, or the guest pays at the till), or paid and on the bill.
 */
export type CollectStep = 'paid' | 'retry' | 'send' | 'waiting';

export function collectStep(state: MachinePaymentState | null): CollectStep {
  if (state?.collected) return 'paid';

  switch (state?.payment?.status) {
    case 'PENDING':
      return 'waiting';
    case 'CANCELLED':
    case 'EXPIRED':
      return 'retry';
    default:
      return 'send';
  }
}

export const rupees = (amount: number) => `₹${amount.toFixed(2)}`;
