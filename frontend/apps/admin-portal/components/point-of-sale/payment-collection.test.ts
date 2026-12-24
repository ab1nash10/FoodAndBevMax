import { describe, expect, test } from 'vitest';
import { onlineProvider } from './payment-collection';

const bill = { cardMachine: true, isComplimentary: false, paymentMode: 'CARD' as const };

describe('who takes a bill’s payment before it is made', () => {
  test('UPI and card go to the counter’s Pine Labs machine, where it has one', () => {
    expect(onlineProvider(bill)).toBe('PINELABS');
    expect(onlineProvider({ ...bill, paymentMode: 'UPI' })).toBe('PINELABS');
    expect(onlineProvider({ ...bill, cardMachine: false })).toBeNull();
  });

  test('cash, Other and a complimentary bill go nowhere', () => {
    expect(onlineProvider({ ...bill, paymentMode: 'CASH' })).toBeNull();
    expect(onlineProvider({ ...bill, paymentMode: 'OTHER' })).toBeNull();
    expect(onlineProvider({ ...bill, isComplimentary: true })).toBeNull();
  });
});
