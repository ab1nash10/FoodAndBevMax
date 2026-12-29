import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  InventoryLocationType,
  ItemType,
  StockReferenceType,
  StockTransactionType,
  type CounterShift,
  type Prisma,
} from '@prisma/client';
import { addStock } from '../common/stock-balances';
import { toDateOnly, toNumber } from '../common/values';
import { siteBusinessDate } from './pos-pricing';
import { shiftHandover } from './shift-stock';
import { heldStock } from './stock-holds';

type Client = Prisma.TransactionClient;

const round = (value: number) => Math.round(value * 1000) / 1000;

/** The kitchen Distribute stock sends from: the location's Main Kitchen, else its first by name. */
async function poolKitchen(client: Client, hospitalId: string) {
  const kitchens = await client.kitchen.findMany({
    orderBy: { kitchenName: 'asc' },
    select: { id: true, kitchenName: true },
    where: { deletedAt: null, hospitalId, isActive: true },
  });
  return kitchens.find((kitchen) => /main kitchen/i.test(kitchen.kitchenName)) ?? kitchens[0];
}

/**
 * Settles a day-end handover's ready-made stock at its counter: the wastage entered (by item, the
 * shift's whole wastage) beyond what was already written off is discarded, and what is left goes
 * back to the kitchen as today's stock, so it can be distributed again. Never more than the counter
 * still has: a guest's paid order may have taken some since. Every ledger line names the shift.
 */
export async function settleHandover(
  tx: Client,
  shift: Pick<CounterShift, 'counterId' | 'hospitalId' | 'id'>,
  wastage: ReadonlyMap<string, number>,
  now: Date,
  actorId: string | undefined,
): Promise<Array<{ itemId: string; returned: number; wastage: number }>> {
  const sheet = await shiftHandover(tx, shift.id);
  const onSheet = new Set(sheet.rows.map((row) => row.itemId));

  if ([...wastage.keys()].some((itemId) => !onSheet.has(itemId))) {
    throw new BadRequestException('An item here is not on this shift’s handover. Open it again.');
  }

  const [balances, held, kitchen] = await Promise.all([
    tx.stockBalance.findMany({
      orderBy: [{ businessDate: { nulls: 'first', sort: 'asc' } }, { id: 'asc' }],
      where: {
        availableQty: { gt: 0 },
        deletedAt: null,
        itemId: { in: [...onSheet] },
        itemType: ItemType.READYMADE,
        locationId: shift.counterId,
        locationType: InventoryLocationType.COUNTER,
      },
    }),
    heldStock(tx, shift.counterId, now),
    poolKitchen(tx, shift.hospitalId),
  ]);
  const businessDate = toDateOnly(siteBusinessDate(now));
  const stock = balances.map((row) => ({ ...row, qty: toNumber(row.availableQty) }));
  const entry = (row: (typeof stock)[number]) => ({
    batchNumber: row.batchNumber,
    businessDate,
    createdBy: actorId,
    expiryDate: row.expiryDate,
    hospitalId: row.hospitalId,
    itemId: row.itemId,
    itemType: row.itemType,
    referenceId: shift.id,
    referenceType: StockReferenceType.SHIFT,
    remarks: `Handover review of ${sheet.shiftNumber}`,
    transactionDateTime: now,
    updatedBy: actorId,
  });

  /** Takes `quantity` of an item off the counter, oldest stock first; the kitchen gets a return. */
  const take = async (itemId: string, quantity: number, type: StockTransactionType) => {
    let rest = quantity;
    for (const row of stock) {
      if (rest <= 0) break;
      const qty = row.itemId === itemId ? Math.min(row.qty, rest) : 0;
      if (qty <= 0) continue;
      const taken = await tx.stockBalance.updateMany({
        data: { availableQty: { decrement: qty }, lastUpdatedOn: now, updatedBy: actorId },
        where: { availableQty: { gte: qty }, id: row.id },
      });
      if (taken.count !== 1) {
        throw new ConflictException('The stock has just changed. Open the handover again.');
      }
      row.qty = round(row.qty - qty);
      rest = round(rest - qty);
      await tx.stockLedger.create({
        data: {
          ...entry(row),
          balanceAfter: row.qty,
          locationId: row.locationId,
          locationType: row.locationType,
          qtyIn: 0,
          qtyOut: qty,
          transactionType: type,
        },
      });
      if (type !== StockTransactionType.KITCHEN_RETURN_OUT) continue;
      const to = { locationId: kitchen!.id, locationType: InventoryLocationType.KITCHEN };
      const { batchNumber, expiryDate, hospitalId, itemType } = row;
      const added = await addStock(
        tx,
        { ...to, batchNumber, businessDate, expiryDate, hospitalId, itemId, itemType },
        qty,
        actorId,
      );
      await tx.stockLedger.create({
        data: {
          ...entry(row),
          ...to,
          balanceAfter: added.availableQty,
          qtyIn: qty,
          qtyOut: 0,
          transactionType: StockTransactionType.KITCHEN_RETURN_IN,
        },
      });
    }
  };

  const settled: Array<{ itemId: string; returned: number; wastage: number }> = [];

  for (const row of sheet.rows) {
    const asked = wastage.get(row.itemId) ?? row.wastage;
    const extra = round(asked - row.wastage);

    if (extra < 0) {
      throw new BadRequestException(
        `${row.wastage} of ${row.itemName} was already written off in this shift: its wastage cannot be less.`,
      );
    }

    if (extra > row.left) {
      throw new BadRequestException(
        `${row.itemName}: wastage cannot be more than the ${round(row.wastage + row.left)} left.`,
      );
    }

    if (row.left <= 0) continue;

    if (held.get(row.itemId)) {
      throw new ConflictException(
        `A guest is paying for ${row.itemName} right now. Try again in a few minutes.`,
      );
    }

    const onShelf = round(
      stock.reduce((sum, entry) => sum + (entry.itemId === row.itemId ? entry.qty : 0), 0),
    );

    if (extra > onShelf) {
      throw new ConflictException(
        `Only ${onShelf} of ${row.itemName} is left at the counter: some was sold since the shift closed.`,
      );
    }

    const back = round(Math.min(row.left, onShelf) - extra);

    if (back > 0 && !kitchen) {
      throw new ConflictException('This location has no kitchen to return the leftovers to.');
    }

    await take(row.itemId, extra, StockTransactionType.DISCARD_OUT);
    await take(row.itemId, back, StockTransactionType.KITCHEN_RETURN_OUT);
    settled.push({ itemId: row.itemId, returned: back, wastage: asked });
  }

  return settled;
}
