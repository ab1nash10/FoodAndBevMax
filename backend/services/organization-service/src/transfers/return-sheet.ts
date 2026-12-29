import {
  InventoryLocationType,
  ItemType,
  OrderSource,
  StockReferenceType,
  StockTransactionType,
  TransferStatus,
  type Prisma,
} from '@prisma/client';
import { toDateOnly, toNumber } from '../common/values';

interface ReturnedLine {
  batchNumber: string | null;
  expiryDate: Date | null;
  id: string;
  itemId: string;
}

interface ReturnedTransfer {
  createdAt: Date;
  destinationType: InventoryLocationType;
  id: string;
  lines: ReturnedLine[];
  sourceId: string;
  sourceType: InventoryLocationType;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const batchOf = (row: Omit<ReturnedLine, 'id'>) =>
  `${row.itemId}|${row.batchNumber ?? ''}|${row.expiryDate ? toDateOnly(row.expiryDate).getTime() : ''}`;

/**
 * The sheet the store reviews a return on (the user, 2026-12-29: as Counter shifts, for MRP
 * items). Per batch sent back: Closing, what the counter held as it sent it; the till's and the
 * guests' own (QR, kiosk) sales since its last return; Received = Closing + sales, so stock carried
 * over counts as received and what the counter wrote off itself is already out of it. Null for any
 * other transfer, and until the return is sent.
 */
export async function returnSheet(client: Prisma.TransactionClient, transfer: ReturnedTransfer) {
  if (transfer.destinationType !== InventoryLocationType.STORE) return null;

  const at = { deletedAt: null, locationId: transfer.sourceId, locationType: transfer.sourceType };
  const [sent, previous, acknowledgement, place] = await Promise.all([
    client.stockLedger.findMany({
      where: {
        ...at,
        referenceId: transfer.id,
        referenceType: StockReferenceType.TRANSFER,
        transactionType: StockTransactionType.RESTAURANT_RETURN_OUT,
      },
    }),
    client.transfer.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
      where: {
        createdAt: { lt: transfer.createdAt },
        deletedAt: null,
        destinationType: InventoryLocationType.STORE,
        sourceId: transfer.sourceId,
        status: { in: [TransferStatus.ACKNOWLEDGED, TransferStatus.PENDING_ACKNOWLEDGEMENT] },
      },
    }),
    client.transferAcknowledgement.findFirst({
      select: { createdBy: true },
      where: { deletedAt: null, transferId: transfer.id },
    }),
    transfer.sourceType === InventoryLocationType.COUNTER
      ? client.counter
          .findFirst({
            select: { restaurant: { select: { restaurantName: true } } },
            where: { id: transfer.sourceId },
          })
          .then((counter) => counter?.restaurant)
      : client.restaurant.findFirst({
          select: { restaurantName: true },
          where: { id: transfer.sourceId },
        }),
  ]);
  if (sent.length === 0) return null;

  const [sales, reviewer] = await Promise.all([
    client.stockLedger.findMany({
      select: {
        batchNumber: true,
        expiryDate: true,
        itemId: true,
        qtyIn: true,
        qtyOut: true,
        referenceId: true,
      },
      where: {
        ...at,
        itemId: { in: transfer.lines.map((line) => line.itemId) },
        itemType: ItemType.MRP,
        transactionDateTime: {
          ...(previous ? { gte: previous.createdAt } : {}),
          lt: new Date(Math.min(...sent.map((row) => row.transactionDateTime.getTime()))),
        },
        transactionType: {
          in: [StockTransactionType.SALE_OUT, StockTransactionType.SALE_CANCEL_IN],
        },
      },
    }),
    acknowledgement?.createdBy
      ? client.user.findFirst({
          select: { name: true },
          where: { id: acknowledgement.createdBy },
        })
      : null,
  ]);
  const orderIds = [...new Set(sales.flatMap((sale) => sale.referenceId ?? []))];
  // As the shift handover: a guest's QR or kiosk order may be billed as a counter bill.
  const guestOrders = orderIds.length
    ? await client.restaurantOrder.findMany({
        select: { id: true },
        where: {
          id: { in: orderIds },
          OR: [
            { qrOrder: { isNot: null } },
            { source: { in: [OrderSource.QR, OrderSource.KIOSK] } },
          ],
        },
      })
    : [];
  const online = new Set(guestOrders.map((order) => order.id));

  return {
    restaurantName: place?.restaurantName ?? null,
    reviewedByName: reviewer?.name ?? null,
    rows: transfer.lines.map((line) => {
      const batch = batchOf(line);
      const out = sent.find((row) => batchOf(row) === batch);
      const closing = out ? toNumber(out.balanceAfter) + toNumber(out.qtyOut) : 0;
      const sold = { online: 0, pos: 0 };

      for (const sale of sales) {
        if (batchOf(sale) !== batch) continue;
        const by = sale.referenceId && online.has(sale.referenceId) ? 'online' : 'pos';
        sold[by] += toNumber(sale.qtyOut) - toNumber(sale.qtyIn);
      }

      return {
        closing: round(closing),
        lineId: line.id,
        onlineSale: round(sold.online),
        posSale: round(sold.pos),
        received: round(closing + sold.online + sold.pos),
      };
    }),
  };
}
