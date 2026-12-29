import type { Prisma } from '@prisma/client';

/** What a bill names of its location and restaurant: the invoice's issuer, the KOT's code. */
export const billedHospital = {
  address: true,
  billPrefix: true,
  city: true,
  hospitalCode: true,
  hospitalName: true,
  state: true,
} satisfies Prisma.HospitalSelect;

export const billedRestaurant = {
  address: true,
  fssaiNumber: true,
  gstAddress: true,
  gstNumber: true,
  legalEntity: { select: { entityAddress: true, entityName: true, gstNumber: true } },
  legalName: true,
  restaurantName: true,
} satisfies Prisma.RestaurantSelect;

/**
 * Who issued a bill, for whom and by whom, saved on it as it is made: a later change to the
 * restaurant, its entity, the location or a person's name shows only on later bills (the user,
 * 2026-12-29). Not the UPI ID and bank account its QR pays into: those stay today's, so a reprint
 * never sends money to an account that has been closed.
 */
export interface BilledAs {
  cashier: { employeeCode: string; name: string } | null;
  /** The employee the bill names, for the IHC slip and the staff discount reports. */
  employee: { department: string | null; name: string } | null;
  hospital: Prisma.HospitalGetPayload<{ select: typeof billedHospital }>;
  restaurant: Prisma.RestaurantGetPayload<{ select: typeof billedRestaurant }>;
}

/** Null on an order another system sent, which is no bill of ours. */
export const billedAsOf = (order: { billedAs?: Prisma.JsonValue }) =>
  (order.billedAs ?? null) as BilledAs | null;

/** What an online payment was priced at when it was started: its bill keeps these prices. */
export interface QuotedPrices {
  channel: string;
  lines: Array<{
    gstPercent: number;
    isDiscountable: boolean;
    isGstInclusive: boolean;
    menuId: string;
    unitPrice: number;
  }>;
}
