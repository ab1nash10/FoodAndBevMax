import { BadRequestException } from '@nestjs/common';
import { ItemType, type Prisma } from '@prisma/client';
import { classifyItem, kitchenItemType } from '../common/item-classification';

export interface MenuSource {
  categoryId: string | null;
  hospitalId: string;
  itemId: string;
  kitchenId: string | null;
  storeId: string | null;
}

/**
 * The store or kitchen mapping a menu item sells from, made as the menu item is saved (the user,
 * 2026-12-23: no separate Item locations screen). The mapping's own rules hold: a store makes the
 * item MRP, a kitchen Readymade or Live. Returns the mapping it created, for the audit log, or
 * null when there was one already.
 */
export async function ensureMapping(
  tx: Prisma.TransactionClient,
  { categoryId, hospitalId, itemId, kitchenId, storeId }: MenuSource,
  asked: ItemType | undefined,
  actorId: string | undefined,
) {
  // The one under this category, else one with none yet (the ERP's, or an old one).
  const where = { deletedAt: null, itemId, OR: [{ categoryId }, { categoryId: null }] };
  const orderBy = { categoryId: { nulls: 'last' as const, sort: 'asc' as const } };
  const existing = kitchenId
    ? await tx.kitchenItem.findFirst({ orderBy, where: { ...where, kitchenId } })
    : await tx.storeItem.findFirst({ orderBy, where: { ...where, storeId: storeId! } });

  // Already there as asked: nothing to check or change, however old it is.
  if (!asked && existing?.isActive && existing.categoryId === categoryId) return null;

  const live = { deletedAt: null, hospitalId, isActive: true };

  if (kitchenId) {
    const kitchen = await tx.kitchen.findFirst({
      select: { kitchenName: true },
      where: { ...live, id: kitchenId },
    });
    if (!kitchen) {
      throw new BadRequestException('Pick a kitchen at this restaurant’s location.');
    }
    // The type asked for is this menu entry's; it only names an item no kitchen has typed yet.
    const item = await tx.item.findFirst({ select: { itemType: true }, where: { id: itemId } });
    const typed = item?.itemType === ItemType.LIVE || item?.itemType === ItemType.READYMADE;
    const type = await kitchenItemType(tx, itemId, typed ? undefined : asked);
    await classifyItem(tx, itemId, type, actorId);
  } else {
    const store = await tx.store.findFirst({
      select: { id: true },
      where: { ...live, id: storeId! },
    });
    if (!store) {
      throw new BadRequestException('Pick a store at this restaurant’s location.');
    }
    await classifyItem(tx, itemId, ItemType.MRP, actorId);
  }

  if (existing) {
    if (!existing.isActive || existing.categoryId !== categoryId) {
      const update = {
        data: { categoryId, isActive: true, updatedBy: actorId },
        where: { id: existing.id },
      };
      await (kitchenId ? tx.kitchenItem.update(update) : tx.storeItem.update(update));
    }
    return null;
  }

  const data = { categoryId, createdBy: actorId, itemId, updatedBy: actorId };
  const made = kitchenId
    ? await tx.kitchenItem.create({ data: { ...data, kitchenId } })
    : await tx.storeItem.create({ data: { ...data, storeId: storeId! } });

  return { entityName: kitchenId ? 'kitchen_items' : 'store_items', id: made.id, value: made };
}
