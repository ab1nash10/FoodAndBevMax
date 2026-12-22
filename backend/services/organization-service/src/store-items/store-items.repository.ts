import { Injectable } from '@nestjs/common';
import { Item, Prisma, Store } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';

export const storeItemInclude = {
  // The mapping's own category (chosen on it; the item's other mappings are independent).
  category: {
    select: {
      categoryName: true,
      id: true,
      isActive: true,
    },
  },
  item: {
    select: {
      id: true,
      isActive: true,
      itemCode: true,
      itemName: true,
      itemType: true,
      type: true,
    },
  },
  store: {
    select: {
      hospital: {
        select: {
          hospitalCode: true,
          hospitalName: true,
          id: true,
          isActive: true,
        },
      },
      id: true,
      isActive: true,
      storeCode: true,
      storeName: true,
    },
  },
} satisfies Prisma.StoreItemInclude;

export type StoreItemWithRelations = Prisma.StoreItemGetPayload<{
  include: typeof storeItemInclude;
}>;

type StoreItemClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class StoreItemsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async transaction<T>(handler: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(handler);
  }

  async count(args: Prisma.StoreItemCountArgs): Promise<number> {
    return this.prisma.storeItem.count(args);
  }

  async create(
    data: Prisma.StoreItemUncheckedCreateInput,
    client: StoreItemClient,
  ): Promise<StoreItemWithRelations> {
    return client.storeItem.create({
      data,
      include: storeItemInclude,
    });
  }

  async findActiveById(
    id: string,
    client: StoreItemClient = this.prisma,
  ): Promise<StoreItemWithRelations | null> {
    return client.storeItem.findFirst({
      include: storeItemInclude,
      where: {
        deletedAt: null,
        id,
      },
    });
  }

  async findActiveItem(id: string, client: StoreItemClient): Promise<Item | null> {
    return client.item.findFirst({
      where: {
        deletedAt: null,
        id,
      },
    });
  }

  /** A live mapping of the item to the store under the same category. */
  async findActiveMapping(
    storeId: string,
    itemId: string,
    categoryId: string | null,
    excludeId?: string,
    client: StoreItemClient = this.prisma,
  ): Promise<StoreItemWithRelations | null> {
    return client.storeItem.findFirst({
      include: storeItemInclude,
      where: {
        categoryId,
        deletedAt: null,
        itemId,
        storeId,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
  }

  async findActiveStore(id: string, client: StoreItemClient): Promise<Store | null> {
    return client.store.findFirst({
      where: {
        deletedAt: null,
        hospital: {
          deletedAt: null,
          isActive: true,
        },
        id,
      },
    });
  }

  async findMany(args: Prisma.StoreItemFindManyArgs): Promise<StoreItemWithRelations[]> {
    return this.prisma.storeItem.findMany({
      ...args,
      include: storeItemInclude,
    });
  }

  /** The MRP each item's newest goods-in GRN row brought to each store, keyed "itemId|storeId". */
  async lastMrps(itemIds: string[], storeIds: string[]): Promise<Map<string, number>> {
    if (!itemIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      Array<{ item_id: string; mrp: number; store_id: string }>
    >`SELECT DISTINCT ON (item_id, store_id) item_id::text, store_id::text, mrp::float8 AS mrp
        FROM grn_entries
       WHERE flag = 0 AND mrp IS NOT NULL
         AND item_id = ANY(${itemIds}::uuid[]) AND store_id = ANY(${storeIds}::uuid[])
       ORDER BY item_id, store_id, created_at DESC`;
    return new Map(rows.map((row) => [`${row.item_id}|${row.store_id}`, row.mrp]));
  }

  async update(
    id: string,
    data: Prisma.StoreItemUpdateInput,
    client: StoreItemClient,
  ): Promise<StoreItemWithRelations> {
    return client.storeItem.update({
      data,
      include: storeItemInclude,
      where: {
        id,
      },
    });
  }
}
