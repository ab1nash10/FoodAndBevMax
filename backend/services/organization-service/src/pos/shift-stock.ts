import { NotFoundException } from '@nestjs/common';
import {
  InventoryLocationType,
  ItemType,
  OrderSource,
  StockReferenceType,
  StockTransactionType as T,
  type Prisma,
} from '@prisma/client';
import { siteInstant } from '../restaurant-orders/board-schedule';
import { toNumber } from '../common/values';
import { siteBusinessDate } from './pos-pricing';
import { userNames } from './shifts';

export interface ShiftStockMove {
  itemId: string;
  /** A sale on a QR or kiosk order, not at the till. */
  online: boolean;
  qtyIn: number;
  qtyOut: number;
  type: T;
}

export interface ShiftStockRow {
  closing: number;
  itemId: string;
  itemName: string;
  /** Still on the shelf: what the next shift takes on, or the review sends back to the kitchen. */
  left: number;
  onlineSale: number;
  posSale: number;
  received: number;
  /** The sheet's last column (Transfer or Return): the closing stock less its wastage. */
  returned: number;
  totalSale: number;
  wastage: number;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The shift handover sheet per item at the counter, as the user's old app (2026-12-17): Received
 * (stock carried in from before the shift counts as received), what the till and QR/kiosk sold
 * (cancelled bills taken off), Closing = what the sales left, then where it went: thrown away
 * (Wastage), the rest passed on (Transfer to the next shift, or Return to the kitchen). Old sheet:
 * 50 in, 1 sold, 49 closing = 9 + 40. `settled` (its review approved): only what really went back.
 */
export function shiftStock(
  opening: ReadonlyMap<string, number>,
  moves: readonly ShiftStockMove[],
  names: ReadonlyMap<string, string>,
  settled = false,
): ShiftStockRow[] {
  const rows = new Map<string, ShiftStockRow>();
  const row = (itemId: string) => {
    let found = rows.get(itemId);
    if (!found) {
      found = {
        closing: 0,
        itemId,
        itemName: names.get(itemId) ?? '',
        left: 0,
        onlineSale: 0,
        posSale: 0,
        received: Math.max(opening.get(itemId) ?? 0, 0),
        returned: 0,
        totalSale: 0,
        wastage: 0,
      };
      rows.set(itemId, found);
    }
    return found;
  };

  for (const [itemId, qty] of opening) if (qty > 0) row(itemId);

  for (const move of moves) {
    const entry = row(move.itemId);
    if (move.type === T.COUNTER_RECEIVE_IN) entry.received += move.qtyIn;
    else if (move.type === T.SALE_OUT || move.type === T.SALE_CANCEL_IN) {
      const sold = move.qtyOut - move.qtyIn;
      if (move.online) entry.onlineSale += sold;
      else entry.posSale += sold;
    } else if (move.type === T.DISCARD_OUT) entry.wastage += move.qtyOut;
    else if (move.type === T.RESTAURANT_RETURN_OUT || move.type === T.KITCHEN_RETURN_OUT) {
      entry.returned += move.qtyOut;
    }
  }

  return [...rows.values()]
    .map((entry) => {
      const totalSale = entry.posSale + entry.onlineSale;
      const closing = entry.received - totalSale;
      const left = settled ? 0 : Math.max(round(closing - entry.wastage - entry.returned), 0);
      return {
        ...entry,
        closing: round(closing),
        left,
        onlineSale: round(entry.onlineSale),
        posSale: round(entry.posSale),
        received: round(entry.received),
        returned: round(entry.returned + left),
        totalSale: round(totalSale),
        wastage: round(entry.wastage),
      };
    })
    .sort((a, b) => a.itemName.localeCompare(b.itemName));
}

const dayMonthYear = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Asia/Kolkata',
  year: '2-digit',
});

/** The old app's shift number: SHIFT-<DDMMYY it opened, in India>-<running number, 4 digits>. */
export const shiftNumber = (openedAt: Date, sequence: number) =>
  `SHIFT-${dayMonthYear.format(openedAt).replaceAll('/', '')}-${String(sequence).padStart(4, '0')}`;

export interface SignInEvent {
  at: Date;
  kind: 'in' | 'out';
}

/**
 * The operator's sessions in a shift, from their sign-ins and sign-outs: the first runs from the
 * shift's start (they opened it signed in); a sign-out ends one, a sign-in ends one (one browser per
 * user) and starts the next; the last runs to the shift's end (open while the shift is).
 */
export function signInSessions(events: readonly SignInEvent[], start: Date, end: Date | null) {
  const sessions: Array<{ endsAt: Date | null; startsAt: Date }> = [];
  let open: Date | null = start;

  for (const event of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (event.at < start || (end && event.at >= end)) continue;
    if (open && open.getTime() !== event.at.getTime()) {
      sessions.push({ endsAt: event.at, startsAt: open });
    }
    open = event.kind === 'in' ? event.at : null;
  }
  if (open) sessions.push({ endsAt: end, startsAt: open });

  return sessions;
}

interface ReviewedShift {
  closedAt: Date | null;
  counterId: string;
  reviewedAt: Date | null;
}

/**
 * Whether a shift's sheet can be downloaded (the user, 2026-12-29): only once the shift that
 * closed its counter for that day is reviewed. `dayEnds` are the shifts closed for the day,
 * earliest first. A day nobody closed is downloadable from the next day.
 */
export function canDownload(
  shift: { closedAt: Date | null; counterId: string },
  dayEnds: readonly ReviewedShift[],
  now: Date,
): boolean {
  if (!shift.closedAt) return false;
  const { closedAt, counterId } = shift;
  const day = siteBusinessDate(closedAt);
  const dayEnd = dayEnds.find(
    (end) =>
      end.counterId === counterId &&
      end.closedAt !== null &&
      end.closedAt >= closedAt &&
      siteBusinessDate(end.closedAt) === day,
  );

  return dayEnd ? dayEnd.reviewedAt !== null : day < siteBusinessDate(now);
}

type Client = Prisma.TransactionClient;

const shiftSelect = {
  closedAt: true,
  closedBy: true,
  counter: { select: { restaurant: { select: { restaurantName: true } } } },
  counterId: true,
  id: true,
  openedAt: true,
  openedBy: true,
  reviewNeeded: true,
  reviewedAt: true,
  reviewedBy: true,
} satisfies Prisma.CounterShiftSelect;
type ShiftHead = Prisma.CounterShiftGetPayload<{ select: typeof shiftSelect }>;

/** Each shift's running number: its place among every shift ever opened, oldest first. */
async function sequences(client: Client, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>();
  // ponytail: numbered on read (shifts are never deleted); store a shift_no column if this gets slow.
  const rows = await client.$queryRaw<Array<{ id: string; seq: bigint }>>`
    SELECT id, seq FROM (
      SELECT id, row_number() OVER (ORDER BY opened_at, id) AS seq FROM counter_shifts
    ) numbered WHERE id = ANY(${ids}::uuid[])`;
  return new Map(rows.map((row) => [row.id, Number(row.seq)]));
}

/** The shifts that closed these shifts' counters for the day, from the earliest of them on. */
async function dayEndsOf(client: Client, shifts: ShiftHead[]) {
  const ended = shifts.flatMap((shift) => (shift.closedAt ? [shift.closedAt.getTime()] : []));
  if (ended.length === 0) return [];
  return client.counterShift.findMany({
    orderBy: { closedAt: 'asc' },
    select: { closedAt: true, counterId: true, reviewedAt: true },
    where: {
      closedAt: {
        gte: new Date(Math.min(...ended)),
        lt: new Date(Math.max(...ended) + 86_400_000),
      },
      counterId: { in: [...new Set(shifts.map((shift) => shift.counterId))] },
      reviewNeeded: true,
    },
  });
}

async function heads(client: Client, shifts: ShiftHead[]) {
  const now = new Date();
  const [names, dayEnds, seqs] = await Promise.all([
    userNames(
      client,
      shifts.flatMap((shift) => [shift.openedBy, shift.closedBy, shift.reviewedBy]),
    ),
    dayEndsOf(client, shifts),
    sequences(
      client,
      shifts.map((shift) => shift.id),
    ),
  ]);

  return shifts.map((shift) => ({
    canDownload: canDownload(shift, dayEnds, now),
    closedAt: shift.closedAt,
    counterId: shift.counterId,
    id: shift.id,
    openedAt: shift.openedAt,
    operatorId: shift.openedBy,
    operatorName: names.get(shift.openedBy) ?? null,
    restaurantName: shift.counter.restaurant.restaurantName,
    // Closed for the day: reviewed by a supervisor (2026-12-29). Handed over to the next shift:
    // by its operator, as they end it.
    reviewNeeded: shift.reviewNeeded,
    ...(shift.reviewNeeded
      ? {
          reviewedAt: shift.reviewedAt,
          reviewedByName: shift.reviewedBy ? (names.get(shift.reviewedBy) ?? null) : null,
        }
      : {
          reviewedAt: shift.closedAt,
          reviewedByName: shift.closedAt
            ? (names.get(shift.closedBy ?? shift.openedBy) ?? null)
            : null,
        }),
    shiftNumber: shiftNumber(shift.openedAt, seqs.get(shift.id) ?? 0),
  }));
}

/** Counter shifts at a location that opened between the site days `from` and `to`, newest first. */
export async function listShifts(
  client: Client,
  query: { counterId?: string; from: string; hospitalId: string; to: string },
) {
  const shifts = await client.counterShift.findMany({
    orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
    select: shiftSelect,
    where: {
      ...(query.counterId ? { counterId: query.counterId } : {}),
      hospitalId: query.hospitalId,
      openedAt: {
        gte: new Date(siteInstant(query.from, '00:00')),
        lt: new Date(siteInstant(query.to, '00:00', 1)),
      },
    },
  });

  return heads(client, shifts);
}

/**
 * One shift's handover sheet and its operator's sign-in sessions. Ready-made items only, for now
 * (the user, 2026-12-29): drop `itemType` below to bring MRP items back.
 */
export async function shiftHandover(client: Client, id: string) {
  const shift = await client.counterShift.findFirst({ select: shiftSelect, where: { id } });
  if (!shift) throw new NotFoundException('Shift not found');

  const end = shift.closedAt ?? new Date();
  const where = {
    deletedAt: null,
    itemType: ItemType.READYMADE,
    locationId: shift.counterId,
    locationType: InventoryLocationType.COUNTER,
  };
  const moveSelect = {
    itemId: true,
    qtyIn: true,
    qtyOut: true,
    referenceId: true,
    referenceType: true,
    transactionType: true,
  } satisfies Prisma.StockLedgerSelect;
  // A review settles its shift's leftovers when it is approved, which may be after the next shift
  // opened: those moves are the reviewed shift's own, and never in the next one's stock.
  const reviewedLate = await client.counterShift.findMany({
    select: { id: true },
    where: {
      closedAt: { lte: shift.openedAt },
      counterId: shift.counterId,
      reviewedAt: { gte: shift.openedAt },
    },
  });
  const [[head], before, moved, settling, signIns] = await Promise.all([
    heads(client, [shift]),
    client.stockLedger.groupBy({
      _sum: { qtyIn: true, qtyOut: true },
      by: ['itemId'],
      where: { ...where, transactionDateTime: { lt: shift.openedAt } },
    }),
    client.stockLedger.findMany({
      select: moveSelect,
      where: { ...where, transactionDateTime: { gte: shift.openedAt, lt: end } },
    }),
    client.stockLedger.findMany({
      select: moveSelect,
      where: {
        ...where,
        referenceId: { in: [shift.id, ...reviewedLate.map((late) => late.id)] },
        referenceType: StockReferenceType.SHIFT,
        transactionDateTime: { gte: shift.openedAt },
      },
    }),
    client.auditLog.findMany({
      select: { action: true, createdAt: true, newValue: true },
      where: {
        action: { in: ['LOGIN_SUCCESS', 'LOGOUT', 'SESSION_REVOKED'] },
        createdAt: { gte: shift.openedAt, lt: end },
        userId: shift.openedBy,
      },
    }),
  ]);
  const during = [
    ...moved.filter((move) => move.referenceType !== StockReferenceType.SHIFT),
    ...settling.filter((move) => move.referenceId === shift.id),
  ];
  const opening = new Map(
    before.map((row) => [
      row.itemId,
      toNumber(row._sum.qtyIn ?? 0) - toNumber(row._sum.qtyOut ?? 0),
    ]),
  );
  for (const move of settling) {
    if (move.referenceId === shift.id) continue;
    opening.set(
      move.itemId,
      (opening.get(move.itemId) ?? 0) + toNumber(move.qtyIn) - toNumber(move.qtyOut),
    );
  }
  const orderIds = during
    .filter((move) => move.referenceType === StockReferenceType.ORDER && move.referenceId)
    .map((move) => move.referenceId as string);
  const [orders, items] = await Promise.all([
    orderIds.length
      ? client.restaurantOrder.findMany({
          select: { id: true, qrOrder: { select: { id: true } }, source: true },
          where: { id: { in: [...new Set(orderIds)] } },
        })
      : [],
    client.item.findMany({
      select: { id: true, itemName: true },
      where: { id: { in: [...new Set([...before, ...during].map((row) => row.itemId))] } },
    }),
  ]);
  const online = new Set(
    orders
      // A guest's QR or kiosk order is billed as a counter bill that keeps its guest order.
      .filter(
        (order) =>
          order.qrOrder !== null ||
          order.source === OrderSource.QR ||
          order.source === OrderSource.KIOSK,
      )
      .map((order) => order.id),
  );

  return {
    ...head!,
    rows: shiftStock(
      new Map([...opening].map(([itemId, qty]) => [itemId, round(qty)])),
      during.map((move) => ({
        itemId: move.itemId,
        online: Boolean(move.referenceId && online.has(move.referenceId)),
        qtyIn: toNumber(move.qtyIn),
        qtyOut: toNumber(move.qtyOut),
        type: move.transactionType,
      })),
      new Map(items.map((item) => [item.id, item.itemName])),
      shift.reviewedAt !== null,
    ),
    sessions: signInSessions(
      signIns
        // A revoke for "signed in elsewhere" is the old browser's, after the new sign-in: not an end.
        .filter(
          (event) =>
            event.action !== 'SESSION_REVOKED' ||
            (event.newValue as { reason?: string } | null)?.reason === 'refresh_token_reused',
        )
        .map((event) => ({
          at: event.createdAt,
          kind: event.action === 'LOGIN_SUCCESS' ? ('in' as const) : ('out' as const),
        })),
      shift.openedAt,
      shift.closedAt,
    ).map((session) => ({ ...session, operatorName: head!.operatorName })),
  };
}
