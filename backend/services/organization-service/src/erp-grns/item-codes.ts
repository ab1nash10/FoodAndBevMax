import { titleCase } from '@aahar/config';
import { FoodType, ItemType, type Prisma } from '@prisma/client';
import type { AuditLogService } from '../common/audit/audit-log.service';
import { classifyItem } from '../common/item-classification';
import { normalizeMasterName } from '../common/normalize-master-name';

/**
 * EAM sends its own item codes (FNB01720 for a Coke can); AAHAR's items have their own (ITM0001).
 * The user, 2026-12-22: each EAM code is mapped to an AAHAR item the first time a GRN brings it
 * (erp_item_codes), and a code AAHAR never had becomes a new item, set up in the Main Store.
 */

type Db = Prisma.TransactionClient;

export interface CodeItem {
  hsnCode: string | null;
  id: string;
  itemCode: string;
  itemName: string;
  itemType: ItemType | null;
}

/** What a GRN does to the code map: codes to record, items to make or set up in the store. */
export interface CodePlan {
  /** Codes not mapped yet that name an item AAHAR has (by its code or its name). */
  link: Map<string, CodeItem>;
  /** Codes AAHAR never had: the item to make for each. */
  make: Map<string, { hsnCode: string | null; name: string }>;
  /** Items the Main Store does not stock yet. */
  stock: Set<string>;
}

const itemSelect = {
  hsnCode: true,
  id: true,
  isActive: true,
  itemCode: true,
  itemName: true,
  itemType: true,
} satisfies Prisma.ItemSelect;

/**
 * The item behind each code: the one it is mapped to, else (codes sent before 2026-12-22 were
 * AAHAR's own) the item with that code. `known` holds what was found, with whether it is mapped
 * yet; `unknown` the rest. A mapped item that was switched off or deleted is `off`.
 */
export async function readCodes(db: Db, codes: string[]) {
  const [mapped, direct] = await Promise.all([
    db.erpItemCode.findMany({
      select: { erpCode: true, item: { select: { ...itemSelect, deletedAt: true } } },
      where: { erpCode: { in: codes } },
    }),
    db.item.findMany({
      select: itemSelect,
      where: { deletedAt: null, isActive: true, itemCode: { in: codes, mode: 'insensitive' } },
    }),
  ]);
  const known = new Map<string, CodeItem & { mapped: boolean }>();
  const off: Array<{ erpCode: string; itemCode: string }> = [];

  for (const { erpCode, item } of mapped) {
    if (item.deletedAt || !item.isActive) off.push({ erpCode, itemCode: item.itemCode });
    else known.set(erpCode, { ...item, mapped: true });
  }

  for (const item of direct) {
    const erpCode = item.itemCode.toUpperCase();
    if (!known.has(erpCode) && !off.some((entry) => entry.erpCode === erpCode)) {
      known.set(erpCode, { ...item, mapped: false });
    }
  }

  return {
    known,
    off,
    unknown: codes.filter(
      (erpCode) => !known.has(erpCode) && !off.some((entry) => entry.erpCode === erpCode),
    ),
  };
}

/** An item AAHAR has by this name (names are unique, ignoring case, spaces and punctuation). */
export function itemNamed(db: Db, name: string) {
  return db.item.findFirst({
    select: itemSelect,
    where: { deletedAt: null, isActive: true, normalizedName: normalizeMasterName(name) },
  });
}

/** EAM sends no food type: read from the name, else Veg (editable on Items). */
export function foodTypeOf(name: string): FoodType {
  if (/non[\s-]*veg|chicken|mutton|fish|prawn|keema|meat/i.test(name)) return FoodType.NON_VEG;
  if (/\beggs?\b/i.test(name)) return FoodType.EGGETARIAN;
  return FoodType.VEG;
}

/**
 * Carries the plan out, inside the GRN's transaction: makes the new items, records every code not
 * yet mapped and sets each item up in the Main Store. Gives back the items made, by code.
 * Each code is locked first, so two GRNs bringing the same new code make one item.
 */
export async function applyCodes(
  tx: Db,
  plan: CodePlan,
  {
    actorId,
    auditLog,
    grnNumber,
    storeId,
  }: { actorId?: string; auditLog: AuditLogService; grnNumber: string; storeId: string },
): Promise<Map<string, CodeItem>> {
  const made = new Map<string, CodeItem>();
  const codes = [...plan.link.keys(), ...plan.make.keys()].sort();

  for (const erpCode of codes) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`erp-item-code:${erpCode}`}))`;
  }

  for (const [erpCode, { hsnCode, name: sent }] of plan.make) {
    // EAM sends names as it keeps them (often capitals): same Title Case as a typed name.
    const name = titleCase(sent);
    // Made meanwhile by another GRN, or an item of that name since: use it.
    const mapped = await tx.erpItemCode.findUnique({
      select: { item: { select: itemSelect } },
      where: { erpCode },
    });
    const existing = mapped?.item ?? (await itemNamed(tx, name));

    if (existing) {
      made.set(erpCode, existing);
      if (!mapped) plan.link.set(erpCode, existing);
      plan.stock.add(existing.id);
      continue;
    }

    const item = await tx.item.create({
      data: {
        createdBy: actorId,
        hsnCode,
        itemCode: await nextItemCode(tx),
        itemName: name,
        normalizedName: normalizeMasterName(name),
        type: foodTypeOf(name),
        updatedBy: actorId,
      },
      select: itemSelect,
    });
    await tx.erpItemCode.create({
      data: { erpCode, grnNumber, itemCreated: true, itemId: item.id },
    });
    await auditLog.record(
      {
        action: 'ITEM_CREATE',
        actorId,
        entityId: item.id,
        entityName: 'items',
        newValue: { ...item, erpCode, grnNumber },
        summary: `Made for EAM item code ${erpCode}, first sent on GRN ${grnNumber}`,
      },
      tx,
    );
    made.set(erpCode, item);
    plan.stock.add(item.id);
  }

  if (plan.link.size > 0) {
    await tx.erpItemCode.createMany({
      data: [...plan.link].map(([erpCode, item]) => ({ erpCode, grnNumber, itemId: item.id })),
      skipDuplicates: true,
    });
  }

  for (const itemId of plan.stock) {
    const inStore = await tx.storeItem.findFirst({
      select: { id: true },
      where: { deletedAt: null, itemId, storeId },
    });
    if (inStore) continue;
    await classifyItem(tx, itemId, ItemType.MRP, actorId);
    await tx.storeItem.create({
      data: { createdBy: actorId, itemId, storeId, updatedBy: actorId },
    });
  }

  return made;
}

/** The next free ITM code, as the Item master gives them. */
async function nextItemCode(tx: Db): Promise<string> {
  for (;;) {
    const [row] = await tx.$queryRaw<Array<{ next: bigint }>>`
      SELECT nextval('item_code_sequence')::bigint AS "next"
    `;
    const itemCode = `ITM${String(Number(row!.next)).padStart(4, '0')}`;
    if (!(await tx.item.findFirst({ select: { id: true }, where: { itemCode } }))) return itemCode;
  }
}
