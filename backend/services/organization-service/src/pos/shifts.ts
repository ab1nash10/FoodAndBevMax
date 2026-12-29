import { hospitalScopeStorage } from '@aahar/auth';
import {
  CounterShiftStatus,
  ErpPostingStatus,
  InventoryLocationType,
  OrderStatus,
  ShiftReconciliationStatus,
  type CounterShift,
  type PaymentMode,
  type Prisma,
} from '@prisma/client';
import { siteInstant } from '../restaurant-orders/board-schedule';
import { lockRow } from '../common/row-lock';
import { toNumber } from '../common/values';
import { isInSchedule } from './pos-pricing';

type Client = Pick<
  Prisma.TransactionClient,
  'counterDayClose' | 'counterShift' | 'item' | 'stockBalance' | 'user'
>;

export interface ShiftTiming {
  endTime: string;
  name: string;
  startTime: string;
}

/**
 * Whether a counter's last day-end handover still waits for its review: kitchen items (Readymade
 * and Live) are then not sold there; MRP items are (the user, 2026-12-29).
 */
export async function isReviewWaiting(
  client: Pick<Prisma.TransactionClient, 'counterShift'>,
  counterId: string,
): Promise<boolean> {
  return Boolean(
    await client.counterShift.findFirst({
      select: { id: true },
      where: { counterId, reviewNeeded: true, reviewedAt: null },
    }),
  );
}

const cash = (value: Prisma.Decimal | null) => (value === null ? null : toNumber(value));

/** Money summed from bills, kept to paise. */
export const roundMoney = (value: number) => Math.round(value * 100) / 100;

/** The fixed shift `now` falls in by site time (one ending before it starts runs past midnight). */
export function fixedShiftAt(timings: readonly ShiftTiming[], now: Date): string | null {
  return (
    timings.find((timing) =>
      isInSchedule({ days: [], from: timing.startTime, to: timing.endTime }, now),
    )?.name ?? null
  );
}

/** Takings of counter bills: by payment mode, with complimentary and cancelled bills kept apart. */
export function tally(
  orders: Array<{
    grandTotal: Prisma.Decimal | null;
    isComplimentary: boolean;
    paymentMode: PaymentMode | null;
    status: OrderStatus;
  }>,
) {
  const byMode = new Map<string, { amount: number; count: number }>();
  const complimentary = { amount: 0, count: 0 };
  const cancelled = { amount: 0, count: 0 };
  let sales = 0;
  let bills = 0;

  for (const order of orders) {
    const amount = cash(order.grandTotal) ?? 0;
    const bucket =
      order.status === OrderStatus.CANCELLED
        ? cancelled
        : order.isComplimentary
          ? complimentary
          : undefined;

    if (bucket) {
      bucket.amount += amount;
      bucket.count += 1;
      continue;
    }

    const mode = order.paymentMode ?? 'OTHER';
    const entry = byMode.get(mode) ?? { amount: 0, count: 0 };
    entry.amount += amount;
    entry.count += 1;
    byMode.set(mode, entry);
    sales += amount;
    bills += 1;
  }

  return {
    bills,
    byPaymentMode: [...byMode].map(([mode, entry]) => ({ mode, ...entry })),
    cancelled,
    complimentary,
    sales,
  };
}

/**
 * A shift's figures from its bills as they are now: its sales by mode, the Pay later payments
 * collected in it, and the cash its drawer should hold. Worked out when it ends, and again for an
 * ended one whenever a bill of it changes afterwards (recountFrozen).
 */
export async function shiftFigures(
  tx: Prisma.TransactionClient,
  shift: { id: string; openingCash: Prisma.Decimal },
) {
  const summary = tally(
    await tx.restaurantOrder.findMany({
      select: { grandTotal: true, isComplimentary: true, paymentMode: true, status: true },
      where: { shiftId: shift.id },
    }),
  );
  // Pay later bills collected in this shift (billed here or earlier), in the mode paid by.
  const collected = tally(
    (
      await tx.restaurantOrder.findMany({
        select: { collectedMode: true, grandTotal: true, isComplimentary: true, status: true },
        where: { collectedShiftId: shift.id, status: { not: OrderStatus.CANCELLED } },
      })
    ).map(({ collectedMode, ...bill }) => ({ ...bill, paymentMode: collectedMode })),
  );
  const cashIn = (taken: typeof summary) =>
    taken.byPaymentMode.find((entry) => entry.mode === 'CASH')?.amount ?? 0;

  return {
    expectedCash: roundMoney(toNumber(shift.openingCash) + cashIn(summary) + cashIn(collected)),
    // Pay later payments taken in this shift, by mode: its money, not its sales.
    summary: { ...summary, collected: collected.byPaymentMode },
  };
}

/** A bill as cancel and amend find it: where its money is counted. */
export const countedSelect = {
  businessDate: true,
  collectedShiftId: true,
  counterId: true,
  hospitalId: true,
  id: true,
  restaurantId: true,
  shiftId: true,
  status: true,
} satisfies Prisma.RestaurantOrderSelect;

export type CountedBill = Prisma.RestaurantOrderGetPayload<{ select: typeof countedSelect }>;

/**
 * Takes the locks a bill's money is counted under, in the order everything else takes them (the
 * counter, as closing its day does; its shifts, as ending or approving one does; the bill), so a
 * day close, a shift's end or its approval racing a cancel or amend lands first or after it.
 * Returns the bill as it is under them.
 */
export async function lockBill(tx: Prisma.TransactionClient, bill: CountedBill) {
  if (bill.counterId) await lockRow(tx, 'counters', bill.counterId);

  for (const shiftId of [...new Set([bill.shiftId, bill.collectedShiftId])].sort()) {
    if (shiftId) await lockRow(tx, 'counter_shifts', shiftId);
  }

  await lockRow(tx, 'restaurant_orders', bill.id);
  const locked = await tx.restaurantOrder.findUniqueOrThrow({
    select: countedSelect,
    where: { id: bill.id },
  });

  // Collected meanwhile, in a shift not locked above: that one too, before it is counted.
  if (locked.collectedShiftId && locked.collectedShiftId !== bill.collectedShiftId) {
    await lockRow(tx, 'counter_shifts', locked.collectedShiftId);
  }

  return locked;
}

/**
 * How final a bill's money is: its counter's day closed, its restaurant's day sent to the ERP, a
 * Supervisor's approval of a shift it is counted in (billed in, or its Pay later payment collected
 * in). Cancel and amend both ask here, under lockBill, each with its own rule of what may still
 * change.
 */
export async function billFinality(tx: Prisma.TransactionClient, bill: CountedBill) {
  const shiftIds = [bill.shiftId, bill.collectedShiftId].filter((id): id is string => Boolean(id));
  const [dayClosed, erpSent, approved] = await Promise.all([
    bill.counterId && bill.businessDate
      ? tx.counterDayClose.findFirst({
          select: { id: true },
          where: { businessDate: bill.businessDate, counterId: bill.counterId },
        })
      : null,
    bill.businessDate
      ? tx.erpPosting.findFirst({
          select: { id: true },
          where: {
            businessDate: bill.businessDate,
            restaurantId: bill.restaurantId,
            status: ErpPostingStatus.SUCCESS,
          },
        })
      : null,
    shiftIds.length
      ? tx.shiftReconciliation.findFirst({
          select: { id: true },
          where: { shiftId: { in: shiftIds }, status: ShiftReconciliationStatus.APPROVED },
        })
      : null,
  ]);

  return {
    dayClosed: Boolean(dayClosed),
    erpSent: Boolean(erpSent),
    shiftApproved: Boolean(approved),
  };
}

/**
 * An ended shift keeps its figures, and a closed day its takings, as they were then. A bill of
 * either changed afterwards (a manager's cancel, an admin's payment-mode amendment) counts them
 * again in its own transaction, so what was kept never disagrees with the bills.
 */
export async function recountFrozen(tx: Prisma.TransactionClient, bill: CountedBill) {
  const ended = await tx.counterShift.findMany({
    select: { id: true, openingCash: true },
    where: {
      id: { in: [bill.shiftId, bill.collectedShiftId].filter((id): id is string => Boolean(id)) },
      status: { not: CounterShiftStatus.OPEN },
    },
  });

  for (const shift of ended) {
    await tx.counterShift.update({ data: await shiftFigures(tx, shift), where: { id: shift.id } });
  }

  if (!bill.counterId || !bill.businessDate) return;

  const where = { businessDate: bill.businessDate, counterId: bill.counterId };
  const close = await tx.counterDayClose.findFirst({ select: { id: true }, where });

  if (close) {
    const { bills, byPaymentMode, cancelled, complimentary, sales } = tally(
      await tx.restaurantOrder.findMany({
        select: { grandTotal: true, isComplimentary: true, paymentMode: true, status: true },
        where: { ...where, source: 'COUNTER' },
      }),
    );
    await tx.counterDayClose.update({
      data: { summary: { bills, byPaymentMode, cancelled, complimentary, sales } },
      where: { id: close.id },
    });
  }
}

export async function userNames(client: Client, ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const users = wanted.length
    ? await client.user.findMany({
        select: { id: true, name: true },
        where: { id: { in: wanted } },
      })
    : [];

  return new Map(users.map((user) => [user.id, user.name]));
}

export async function toShiftViews(client: Client, shifts: CounterShift[]) {
  const names = await userNames(
    client,
    shifts.flatMap((shift) => [shift.openedBy, shift.closedBy]),
  );

  return shifts.map((shift) => ({
    closedAt: shift.closedAt,
    closedByName: shift.closedBy ? (names.get(shift.closedBy) ?? null) : null,
    counterId: shift.counterId,
    countedCash: cash(shift.countedCash),
    expectedCash: cash(shift.expectedCash),
    handoverStock: shift.handoverStock,
    id: shift.id,
    name: shift.name,
    note: shift.note,
    openedAt: shift.openedAt,
    openedBy: shift.openedBy,
    openedByName: names.get(shift.openedBy) ?? null,
    openingCash: toNumber(shift.openingCash),
    status: shift.status,
    summary: shift.summary,
    takenOverFromId: shift.takenOverFromId,
  }));
}

/**
 * Per counter: its open shift, a handed-over shift still waiting for the next cashier (its cash
 * and stock are theirs to take on), and whether the business day `today` is closed there.
 */
export async function shiftStates(client: Client, counterIds: string[], today: Date) {
  const [shifts, closes] = await Promise.all([
    client.counterShift.findMany({
      orderBy: { openedAt: 'desc' },
      where: {
        counterId: { in: counterIds },
        OR: [
          { status: CounterShiftStatus.OPEN },
          { status: CounterShiftStatus.HANDED_OVER, takenOverBy: { is: null } },
        ],
      },
    }),
    client.counterDayClose.findMany({
      select: { counterId: true },
      where: { businessDate: today, counterId: { in: counterIds } },
    }),
  ]);
  const views = await toShiftViews(client, shifts);
  const closed = new Set(closes.map((close) => close.counterId));
  const latest = (counterId: string, status: CounterShiftStatus) =>
    views.find((view) => view.counterId === counterId && view.status === status) ?? null;

  return new Map(
    counterIds.map((id) => [
      id,
      {
        dayClosed: closed.has(id),
        handover: latest(id, CounterShiftStatus.HANDED_OVER),
        open: latest(id, CounterShiftStatus.OPEN),
      },
    ]),
  );
}

/** A counter's shifts that opened on the site day `date`, and any still open. */
export async function shiftsOn(client: Client, counterId: string, date: string) {
  const shifts = await client.counterShift.findMany({
    orderBy: { openedAt: 'asc' },
    where: {
      counterId,
      OR: [
        {
          openedAt: {
            gte: new Date(siteInstant(date, '00:00')),
            lt: new Date(siteInstant(date, '00:00', 1)),
          },
        },
        { status: CounterShiftStatus.OPEN },
      ],
    },
  });

  return toShiftViews(client, shifts);
}

/** What the counter holds now, per item: passed on to the next cashier at a handover. */
export async function counterStockNow(client: Client, counterId: string) {
  const balances = await client.stockBalance.groupBy({
    _sum: { availableQty: true },
    by: ['itemId'],
    where: {
      availableQty: { gt: 0 },
      deletedAt: null,
      locationId: counterId,
      locationType: InventoryLocationType.COUNTER,
    },
  });
  const items = await client.item.findMany({
    select: { id: true, itemName: true },
    where: { id: { in: balances.map((balance) => balance.itemId) } },
  });
  const names = new Map(items.map((item) => [item.id, item.itemName]));

  return balances
    .map((balance) => ({
      itemId: balance.itemId,
      itemName: names.get(balance.itemId) ?? '',
      quantity: toNumber(balance._sum.availableQty ?? 0),
    }))
    .sort((a, b) => a.itemName.localeCompare(b.itemName));
}

/**
 * Of these counters, the ids a till reaches: a POS device set up as a till (it has a key) reaches
 * its own named counters if any name it, else its restaurants', as requireTill decides. A shift
 * anywhere else can never be ended on a till. Read across locations, like a till itself.
 */
export async function countersWithTill(
  client: Pick<Prisma.TransactionClient, 'counter' | 'posDevice'>,
  counters: ReadonlyArray<{ id: string; posDeviceId: string | null; restaurantId: string }>,
): Promise<Set<string>> {
  if (!counters.length) return new Set();

  return await hospitalScopeStorage.run({ allowedHospitalIds: null }, async () => {
    const tills = await client.posDevice.findMany({
      select: {
        id: true,
        restaurants: { select: { restaurantId: true }, where: { deletedAt: null, isActive: true } },
      },
      where: { deletedAt: null, isActive: true, users: { some: { tillKeyHash: { not: null } } } },
    });
    const named = await client.counter.findMany({
      distinct: ['posDeviceId'],
      select: { posDeviceId: true },
      where: { deletedAt: null, posDeviceId: { in: tills.map((till) => till.id) } },
    });
    const naming = new Set(named.map((counter) => counter.posDeviceId));
    const reached = counters.filter((counter) =>
      tills.some((till) =>
        naming.has(till.id)
          ? counter.posDeviceId === till.id
          : till.restaurants.some((entry) => entry.restaurantId === counter.restaurantId),
      ),
    );

    return new Set(reached.map((counter) => counter.id));
  });
}
