import { BadRequestException } from '@nestjs/common';
import { ItemType, type Prisma } from '@prisma/client';

/**
 * An item's type comes from where it is mapped: to a store it becomes MRP, to a kitchen
 * READYMADE (made ahead) or LIVE (made to order), as its kitchen mapping says; until its first
 * mapping it has none. Since 2026-12-23 an item may be both (a store's MRP and a kitchen's
 * Readymade): it then keeps its kitchen type. What it sells as is each restaurant menu entry's own
 * type (menuItemType); the item's is only the one offered first. Categories are not the item's: each store
 * mapping, kitchen mapping and restaurant menu item has its own (assertUsableCategory).
 */

/** The types a kitchen item can have: made ahead, or made to order. */
const kitchenTypes: readonly ItemType[] = [ItemType.READYMADE, ItemType.LIVE];

/**
 * The type a kitchen mapping gives its item: the one asked for (Readymade or Live), else the one
 * the item already has in kitchens, else READYMADE.
 */
export async function kitchenItemType(
  tx: Prisma.TransactionClient,
  itemId: string,
  asked: ItemType | undefined,
): Promise<ItemType> {
  if (asked) {
    if (!kitchenTypes.includes(asked)) {
      throw new BadRequestException('A kitchen item is Readymade or Live.');
    }
    return asked;
  }

  const item = await tx.item.findFirst({ select: { itemType: true }, where: { id: itemId } });

  return item?.itemType === ItemType.LIVE ? ItemType.LIVE : ItemType.READYMADE;
}

/**
 * An item's type for stock: stock only exists for classified items (a GRN brings MRP items in,
 * production makes READYMADE ones), so an unclassified item here is a broken invariant.
 */
export function stockItemType(item: { itemName?: string; itemType: ItemType | null }): ItemType {
  if (!item.itemType) {
    throw new BadRequestException(
      `${item.itemName ?? 'This item'} has no type yet: map it to a store or kitchen first.`,
    );
  }

  return item.itemType;
}

/**
 * Called when an item is mapped (to a store as MRP, to a kitchen as READYMADE): gives an
 * unclassified item that type, and refuses an item already classified the other way.
 */
export async function classifyItem(
  tx: Prisma.TransactionClient,
  itemId: string,
  as: ItemType,
  actorId: string | undefined,
): Promise<void> {
  const item = await tx.item.findFirst({
    select: { id: true, isActive: true, itemName: true, itemType: true },
    where: { deletedAt: null, id: itemId },
  });

  if (!item) {
    throw new BadRequestException('Item not found');
  }

  if (!item.isActive) {
    throw new BadRequestException('This item is inactive and cannot be used.');
  }

  // One item may be a store's MRP and a kitchen's Readymade or Live at once (the user,
  // 2026-12-23): each menu entry and stock row keeps its own type. The item keeps its kitchen
  // type (what production and kitchens go by); a store mapping only types an untyped item.
  const keep = as === ItemType.MRP && item.itemType !== null;

  if (!keep && item.itemType !== as) {
    await tx.item.update({ data: { itemType: as, updatedBy: actorId }, where: { id: item.id } });
  }
}

/** A category a mapping or menu item may use: it exists and is active. */
export async function assertUsableCategory(
  tx: Prisma.TransactionClient,
  categoryId: string,
): Promise<void> {
  const category = await tx.itemCategory.findFirst({
    select: { isActive: true },
    where: { deletedAt: null, id: categoryId },
  });

  if (!category) {
    throw new BadRequestException('Item category not found');
  }

  if (!category.isActive) {
    throw new BadRequestException('This category is inactive and cannot be used.');
  }
}

/**
 * After an item's mapping is removed: if it has no other mapping of that kind and has never
 * been received, produced or stocked, its type is cleared so it can be mapped the other way
 * (a mistaken mapping is fully undone).
 */
export async function releaseItemTypeIfUnused(
  tx: Prisma.TransactionClient,
  itemId: string,
  type: ItemType,
): Promise<void> {
  // Received means either GRN kind: the old in-app GRNs (history) or the ERP GRNs that bring
  // goods in today, including one still waiting for the storeman's scan (no ledger row yet).
  const [mappings, documents, erpGrns, ledgers] = await Promise.all([
    type === ItemType.MRP
      ? tx.storeItem.count({ where: { deletedAt: null, itemId } })
      : tx.kitchenItem.count({ where: { deletedAt: null, itemId } }),
    type === ItemType.MRP
      ? tx.grnLine.count({ where: { itemId } })
      : tx.kitchenProductionLine.count({ where: { itemId } }),
    type === ItemType.MRP ? tx.grnEntry.count({ where: { itemId } }) : 0,
    tx.stockLedger.count({ where: { itemId } }),
  ]);

  if (mappings + documents + erpGrns + ledgers === 0) {
    await tx.item.updateMany({
      data: { itemType: null },
      where: {
        id: itemId,
        itemType: type === ItemType.MRP ? type : { in: [...kitchenTypes] },
      },
    });
  }
}

/**
 * A restaurant menu entry's type, its own (the user, 2026-12-29: Live at one restaurant must not
 * make it Live at the others): from a store it is MRP; from a kitchen, Readymade or Live.
 */
export function menuItemType(menu: { itemType: ItemType; storeId: string | null }): ItemType {
  if (menu.storeId) return ItemType.MRP;
  return menu.itemType === ItemType.LIVE ? ItemType.LIVE : ItemType.READYMADE;
}
