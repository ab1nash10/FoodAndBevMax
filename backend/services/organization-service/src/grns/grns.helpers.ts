import { toDateOnly } from '../common/values';
import { siteToday } from '../pos/pos-pricing';

export function sum(values: number[]): number {
  return Number(values.reduce((total, value) => total + value, 0).toFixed(3));
}

export function isExpiredForAcceptance(expiryDate: Date): boolean {
  return toDateOnly(expiryDate) < siteToday();
}
