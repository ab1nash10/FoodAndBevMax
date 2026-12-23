import { describe, expect, it } from 'vitest';
import type { LocationStockLevel } from '@aahar/api-client';
import {
  readTransferPrefill,
  sendFromStoreHref,
  suggestedTransferQty,
  transferPrefillHref,
} from './transfer-prefill';

describe('transfer prefill', () => {
  it('round-trips through the URL and drops bad or repeated lines', () => {
    const href = transferPrefillHref({
      hospitalId: 'h1',
      items: [
        { itemId: 'a', qty: 4 },
        { itemId: 'b', qty: 0.5 },
      ],
      storeId: 's1',
    });

    expect(readTransferPrefill(new URL(href, 'http://x').searchParams)).toEqual({
      hospitalId: 'h1',
      items: [
        { itemId: 'a', qty: 4 },
        { itemId: 'b', qty: 0.5 },
      ],
      storeId: 's1',
    });
    expect(
      readTransferPrefill(new URLSearchParams('source=s1&items=a:2,a:3,b:x,c:-1,:4,d')),
    ).toEqual({ hospitalId: '', items: [{ itemId: 'a', qty: 2 }], storeId: 's1' });
    expect(readTransferPrefill(new URLSearchParams('items=a:2'))).toBeNull();
    expect(readTransferPrefill(new URLSearchParams('destination=KITCHEN:k1&items=a:2'))).toBeNull();
  });

  it('carries a destination without a source store, for the person to pick the store', () => {
    const href = sendFromStoreHref(
      'COUNTER',
      [
        { averageDailyIssue: 2, hospitalId: 'h1', itemId: 'a', locationId: 'c1', onHand: 1 },
        { averageDailyIssue: 0.1, hospitalId: 'h1', itemId: 'b', locationId: 'c1', onHand: 0 },
      ] as LocationStockLevel[],
      3,
    );

    expect(readTransferPrefill(new URL(href, 'http://x').searchParams)).toEqual({
      destination: { id: 'c1', type: 'COUNTER' },
      hospitalId: 'h1',
      items: [
        { itemId: 'a', qty: 5 },
        { itemId: 'b', qty: 1 },
      ],
    });
  });

  it('suggests enough for the cover days less what is on hand, at least one', () => {
    expect(suggestedTransferQty({ averageDailyIssue: 2.2, onHand: 1 }, 3)).toBe(6);
    expect(suggestedTransferQty({ averageDailyIssue: 1, onHand: 2.9 }, 3)).toBe(1);
    expect(suggestedTransferQty({ averageDailyIssue: 0, onHand: 0 }, 3)).toBe(1);
  });
});
