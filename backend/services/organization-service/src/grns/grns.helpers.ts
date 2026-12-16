import { toDateOnly } from '../common/values';
import { siteToday } from '../pos/pos-pricing';

export function sum(values: number[]): number {
  return Number(values.reduce((total, value) => total + value, 0).toFixed(3));
}

/** A batch with no expiry (an ERP GRN that gave none) never has. */
export function isExpiredForAcceptance(expiryDate: Date | null): boolean {
  return expiryDate !== null && toDateOnly(expiryDate) < siteToday();
}
