import { StockTransactionType as T } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { canDownload, shiftNumber, shiftStock, signInSessions } from './shift-stock';

describe('shiftStock (the shift handover sheet, as the old app)', () => {
  it('counts stock carried in as received, closes on what sales left, then says where it went', () => {
    const rows = shiftStock(
      new Map([
        ['samosa', 2],
        ['water', 5],
        ['gone', 0],
      ]),
      [
        { itemId: 'samosa', online: false, qtyIn: 48, qtyOut: 0, type: T.COUNTER_RECEIVE_IN },
        { itemId: 'samosa', online: false, qtyIn: 0, qtyOut: 2, type: T.SALE_OUT },
        { itemId: 'samosa', online: false, qtyIn: 1, qtyOut: 0, type: T.SALE_CANCEL_IN },
        { itemId: 'samosa', online: false, qtyIn: 0, qtyOut: 9, type: T.DISCARD_OUT },
        { itemId: 'samosa', online: false, qtyIn: 0, qtyOut: 40, type: T.RESTAURANT_RETURN_OUT },
        { itemId: 'water', online: true, qtyIn: 0, qtyOut: 2, type: T.SALE_OUT },
      ],
      new Map([
        ['samosa', 'Samosa'],
        ['water', 'Water bottle'],
      ]),
    );

    // The user's old sheet (2026-12-17): Received 50, POS sale 1, Closing 49, Wastage 9, Return 40.
    expect(rows).toEqual([
      {
        closing: 49,
        itemId: 'samosa',
        itemName: 'Samosa',
        left: 0,
        onlineSale: 0,
        posSale: 1,
        received: 50,
        returned: 40,
        totalSale: 1,
        wastage: 9,
      },
      {
        closing: 3,
        itemId: 'water',
        itemName: 'Water bottle',
        left: 3,
        onlineSale: 2,
        posSale: 0,
        received: 5,
        // Not written off: the next shift's.
        returned: 3,
        totalSale: 2,
        wastage: 0,
      },
    ]);
  });
});

describe('shiftStock once its review is approved', () => {
  it('counts only what really went back to the kitchen', () => {
    const [row] = shiftStock(
      new Map([['samosa', 50]]),
      [
        { itemId: 'samosa', online: false, qtyIn: 0, qtyOut: 9, type: T.DISCARD_OUT },
        { itemId: 'samosa', online: false, qtyIn: 0, qtyOut: 40, type: T.KITCHEN_RETURN_OUT },
      ],
      new Map([['samosa', 'Samosa']]),
      true,
    );
    // One was sold to a guest who had already paid, after the shift closed.
    expect(row).toMatchObject({ closing: 50, left: 0, returned: 40, wastage: 9 });
  });
});

describe('canDownload (only once the day is closed and reviewed)', () => {
  const at = (time: string) => new Date(`2026-12-29T${time}:00+05:30`);
  const now = at('21:00');
  const morning = { closedAt: at('14:00'), counterId: 'c-1' };
  const dayEnd = (reviewedAt: Date | null, counterId = 'c-1') => ({
    closedAt: at('20:00'),
    counterId,
    reviewedAt,
  });

  it('waits for the review of the shift that closed the day', () => {
    expect(canDownload({ closedAt: null, counterId: 'c-1' }, [], now)).toBe(false);
    expect(canDownload(morning, [], now)).toBe(false);
    expect(canDownload(morning, [dayEnd(null)], now)).toBe(false);
    expect(canDownload(morning, [dayEnd(at('20:30'), 'c-2')], now)).toBe(false);
    expect(canDownload(morning, [dayEnd(at('20:30'))], now)).toBe(true);
    expect(canDownload(dayEnd(null), [dayEnd(null)], now)).toBe(false);
  });

  it('a day nobody closed can be downloaded from the next day; one unreviewed still cannot', () => {
    const tomorrow = new Date('2026-12-30T00:05:00+05:30');
    expect(canDownload(morning, [], tomorrow)).toBe(true);
    expect(canDownload(morning, [dayEnd(null)], tomorrow)).toBe(false);
  });
});

describe('shiftNumber', () => {
  it('reads SHIFT-<day it opened, in India>-<running number>', () => {
    // 26 Oct 2026, 01:12 PM in India.
    expect(shiftNumber(new Date('2026-10-26T07:42:00Z'), 465)).toBe('SHIFT-261026-0465');
    // 00:10 in India is still the evening before in UTC.
    expect(shiftNumber(new Date('2026-11-02T18:40:00Z'), 12345)).toBe('SHIFT-031126-12345');
  });
});

describe('signInSessions', () => {
  const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);

  it('runs from the shift start to a sign-out, and from each sign-in to the next', () => {
    expect(
      signInSessions(
        [
          { at: at('06:00'), kind: 'in' }, // before the shift: it opened signed in
          { at: at('08:00'), kind: 'out' },
          { at: at('08:30'), kind: 'in' },
          { at: at('09:00'), kind: 'in' }, // a new sign-in ends the one before
          { at: at('12:00'), kind: 'out' }, // after the shift
        ],
        at('07:00'),
        at('10:00'),
      ),
    ).toEqual([
      { endsAt: at('08:00'), startsAt: at('07:00') },
      { endsAt: at('09:00'), startsAt: at('08:30') },
      { endsAt: at('10:00'), startsAt: at('09:00') },
    ]);
  });

  it('leaves an open shift’s last session open, and skips a sign-in at the very start', () => {
    expect(signInSessions([{ at: at('07:00'), kind: 'in' }], at('07:00'), null)).toEqual([
      { endsAt: null, startsAt: at('07:00') },
    ]);
  });
});
