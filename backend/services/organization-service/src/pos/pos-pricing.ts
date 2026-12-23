import type { Prisma } from '@prisma/client';
import { isWithin, siteClock } from '../restaurant-orders/board-schedule';

/** A menu entry whose item, and category if it has one, are switched on. */
export const sellableMenu = {
  item: { deletedAt: null, isActive: true },
  OR: [{ categoryId: null }, { category: { deletedAt: null, isActive: true } }],
} satisfies Prisma.RestaurantMenuWhereInput;

export interface PricedInput {
  /** Staff discount on this line, 0 when the item is not discountable. */
  discountPercent?: number;
  gstPercent: number;
  isGstInclusive: boolean;
  quantity: number;
  unitPrice: number;
}

export interface PricedLine {
  discountAmount: number;
  gstAmount: number;
  lineTotal: number;
  taxableAmount: number;
}

export interface BillTotals {
  discountTotal: number;
  grandTotal: number;
  gstTotal: number;
  lines: PricedLine[];
  roundOff: number;
  subtotal: number;
}

const toPaise = (rupees: number) => Math.round(rupees * 100);
const toRupees = (paise: number) => paise / 100;

/**
 * Prices a bill the way it is printed. Everything is worked in paise. GST is charged as CGST and
 * SGST, half each, and each half is rounded to the paisa, so the two printed halves always add
 * up to the GST total. An inclusive price keeps its total and the taxable value is what is left
 * after GST (₹209 at 5%: 199.04 + 4.98 + 4.98, as the previous POS printed it); an exclusive
 * price has GST added. A staff discount comes off the taxable value and GST is charged on what
 * is left. The grand total is rounded to the rupee, the difference shown as round-off.
 */
export function priceBill(inputs: readonly PricedInput[]): BillTotals {
  let subtotal = 0;
  let discountTotal = 0;
  let gstTotal = 0;
  const lines = inputs.map(
    ({ discountPercent = 0, gstPercent, isGstInclusive, quantity, unitPrice }) => {
      const gross = toPaise(unitPrice) * quantity;
      // GST rates have at most two decimals (2.5, 18), so basis points keep this in integers.
      const rate = Math.round(gstPercent * 100);
      const listGst =
        2 *
        Math.round(
          isGstInclusive ? (gross * rate) / (2 * (10_000 + rate)) : (gross * rate) / 20_000,
        );
      const listTaxable = isGstInclusive ? gross - listGst : gross;
      const discount = Math.round((listTaxable * Math.round(discountPercent * 100)) / 10_000);
      const taxable = listTaxable - discount;
      // An undiscounted line keeps the GST worked from its price, so an inclusive price still
      // totals exactly what the menu says.
      const gst = discount ? 2 * Math.round((taxable * rate) / 20_000) : listGst;

      subtotal += listTaxable;
      discountTotal += discount;
      gstTotal += gst;

      return {
        discountAmount: toRupees(discount),
        gstAmount: toRupees(gst),
        lineTotal: toRupees(taxable + gst),
        taxableAmount: toRupees(taxable),
      };
    },
  );
  const exact = subtotal - discountTotal + gstTotal;
  // Any paise round UP to the next rupee, never down (user, 2026-12-23).
  const grand = Math.ceil(exact / 100) * 100;

  return {
    discountTotal: toRupees(discountTotal),
    grandTotal: toRupees(grand),
    gstTotal: toRupees(gstTotal),
    lines,
    roundOff: toRupees(grand - exact),
    subtotal: toRupees(subtotal),
  };
}

const WEEKDAYS = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
] as const;

/** The site's business date (India) at `now`, as YYYY-MM-DD. */
export function siteBusinessDate(now: Date): string {
  return siteClock(now).date;
}

/**
 * The site's date as a DATE column holds it: what every expiry date is compared with. One clock
 * for the till, stock status, goods-in and transfers; the UTC date ran 5 h 30 min behind.
 */
export function siteToday(now = new Date()): Date {
  return new Date(`${siteBusinessDate(now)}T00:00:00.000Z`);
}

/** The Indian financial year (April to March) a date falls in, by its start: 2026 for 2026-27. */
export function financialYear(date: Date): number {
  return date.getUTCFullYear() - (date.getUTCMonth() < 3 ? 1 : 0);
}

/** A financial year as bill numbers show it: 2026 is "26-27". */
export function financialYearLabel(start: number): string {
  const yy = (year: number) => String(year % 100).padStart(2, '0');
  return `${yy(start)}-${yy(start + 1)}`;
}

/**
 * Whether a menu item is on sale at `now`: switched on, on one of its days (none = every day)
 * and inside one of its "HH:mm-HH:mm" windows (none = all day; one that ends before it starts
 * runs past midnight).
 */
export function isOnSale(
  menu: { availableTimes: readonly string[]; daysOfWeek: readonly string[]; isAvailable: boolean },
  now: Date,
): boolean {
  const days = menu.daysOfWeek;

  if (!menu.isAvailable) {
    return false;
  }

  if (menu.availableTimes.length === 0) {
    return isInSchedule({ days, from: null, to: null }, now);
  }

  return menu.availableTimes.some((window) => {
    const [from = null, to = null] = window.split('-');

    return isInSchedule({ days, from, to }, now);
  });
}

/**
 * Whether `now` (site time, India) falls on one of `days` (none = every day) and inside the HH:mm
 * window (none = all day; one that ends before it starts runs past midnight). Menus' on-sale hours
 * and employee discounts' serve days and special timings both use it.
 */
export function isInSchedule(
  schedule: { days: readonly string[]; from: string | null; to: string | null },
  now: Date,
): boolean {
  const { date, minute } = siteClock(now);
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];

  return (
    (schedule.days.length === 0 || schedule.days.includes(weekday as string)) &&
    (!schedule.from || !schedule.to || isWithin(schedule.from, schedule.to, minute))
  );
}

/**
 * A bill number within GST's 16 characters (the user, 2026-12-23): PPG/26-27/000042. A code
 * longer than three letters (SMART, IHC slips) shows the year's start only, SMART/26/000042, and
 * one longer than six loses its punctuation and is cut. `head` is the location's code, with IHC
 * in front for a complimentary slip.
 */
export function billNumber(head: string, year: number, sequence: number): string {
  const label = financialYearLabel(year);
  const short = head.length > 3;
  const code = head.length > 6 ? head.replace(/[^a-z0-9]/gi, '').slice(0, 6) : head;

  return `${code}/${short ? label.slice(0, 2) : label}/${String(sequence).padStart(6, '0')}`;
}
