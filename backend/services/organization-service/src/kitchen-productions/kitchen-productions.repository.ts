import { Injectable } from '@nestjs/common';
import {
  Hospital,
  InventoryLocationType,
  Item,
  ItemType,
  Kitchen,
  Prisma,
  User,
  UserStatus,
} from '@prisma/client';
import { worksAt } from '../common/permission-holders';
import { PrismaService } from '../common/prisma/prisma.service';
import { addStock } from '../common/stock-balances';

export const kitchenProductionInclude = {
  chef: {
    select: {
      email: true,
      employeeCode: true,
      id: true,
      mobile: true,
      name: true,
      status: true,
    },
  },
  hospital: {
    select: {
      hospitalCode: true,
      hospitalName: true,
      id: true,
      isActive: true,
    },
  },
  kitchen: {
    select: {
      hospitalId: true,
      id: true,
      isActive: true,
      kitchenCode: true,
      kitchenName: true,
    },
  },
  lines: {
    include: {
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
    },
    orderBy: {
      createdAt: 'asc',
    },
    where: {
      deletedAt: null,
    },
  },
} satisfies Prisma.KitchenProductionInclude;

export type KitchenProductionWithRelations = Prisma.KitchenProductionGetPayload<{
  include: typeof kitchenProductionInclude;
}>;

type KitchenProductionClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class KitchenProductionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async transaction<T>(handler: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(handler);
  }

  async count(args: Prisma.KitchenProductionCountArgs): Promise<number> {
    return this.prisma.kitchenProduction.count(args);
  }

  async countByStatus(where: Prisma.KitchenProductionWhereInput) {
    return this.prisma.kitchenProduction.groupBy({ _count: { _all: true }, by: ['status'], where });
  }

  async create(
    data: Prisma.KitchenProductionUncheckedCreateInput,
    client: KitchenProductionClient,
  ): Promise<{ hospitalId: string; id: string }> {
    // Callers only need the new row's keys and read the record back once its lines exist, so
    // loading every relation here was wasted queries.
    return client.kitchenProduction.create({
      data,
      select: { hospitalId: true, id: true },
    });
  }

  async createLine(
    data: Prisma.KitchenProductionLineUncheckedCreateInput,
    client: KitchenProductionClient,
  ): Promise<void> {
    await client.kitchenProductionLine.create({ data });
  }

  async createStockLedger(
    data: Prisma.StockLedgerUncheckedCreateInput,
    client: KitchenProductionClient,
  ): Promise<void> {
    await client.stockLedger.create({ data });
  }

  async findActiveById(
    id: string,
    client: KitchenProductionClient = this.prisma,
  ): Promise<KitchenProductionWithRelations | null> {
    return client.kitchenProduction.findFirst({
      include: kitchenProductionInclude,
      where: {
        deletedAt: null,
        id,
      },
    });
  }

  /** A chef who works at the production's location: users are not narrowed by location scope,
   * and the record returns the chef's email and mobile, so another location's user is refused. */
  async findActiveChef(
    id: string,
    hospitalId: string,
    client: KitchenProductionClient,
  ): Promise<User | null> {
    return client.user.findFirst({
      where: {
        ...worksAt(hospitalId),
        deletedAt: null,
        id,
        status: UserStatus.ACTIVE,
      },
    });
  }

  async findActiveHospital(id: string, client: KitchenProductionClient): Promise<Hospital | null> {
    return client.hospital.findFirst({
      where: {
        deletedAt: null,
        id,
      },
    });
  }

  async findActiveKitchen(id: string, client: KitchenProductionClient): Promise<Kitchen | null> {
    return client.kitchen.findFirst({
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

  async findActiveKitchenMappings(
    kitchenId: string,
    itemIds: string[],
    client: KitchenProductionClient,
  ): Promise<Array<{ item: Item; itemId: string; kitchenId: string }>> {
    return client.kitchenItem.findMany({
      include: {
        item: true,
      },
      where: {
        deletedAt: null,
        isActive: true,
        itemId: {
          in: itemIds,
        },
        item: {
          deletedAt: null,
          isActive: true,
          // Readymade by itself, or on the menu of a restaurant there (each menu has its own type).
          OR: [
            { itemType: ItemType.READYMADE },
            {
              restaurantMenus: {
                some: {
                  deletedAt: null,
                  itemType: ItemType.READYMADE,
                  kitchenId: { not: null },
                  restaurant: { hospital: { kitchens: { some: { id: kitchenId } } } },
                },
              },
            },
          ],
        },
        kitchenId,
      },
    });
  }

  async findMany(
    args: Prisma.KitchenProductionFindManyArgs,
  ): Promise<KitchenProductionWithRelations[]> {
    return this.prisma.kitchenProduction.findMany({
      ...args,
      include: kitchenProductionInclude,
    });
  }

  async softDeleteLines(
    productionId: string,
    actorId: string | undefined,
    client: KitchenProductionClient,
  ): Promise<void> {
    await client.kitchenProductionLine.updateMany({
      data: {
        deletedAt: new Date(),
        updatedBy: actorId,
      },
      where: {
        deletedAt: null,
        productionId,
      },
    });
  }

  async update(
    id: string,
    data: Prisma.KitchenProductionUncheckedUpdateInput,
    client: KitchenProductionClient,
  ): Promise<KitchenProductionWithRelations> {
    return client.kitchenProduction.update({
      data,
      include: kitchenProductionInclude,
      where: {
        id,
      },
    });
  }

  async upsertStockBalance(
    {
      actorId,
      businessDate,
      hospitalId,
      itemId,
      locationId,
      quantity,
    }: {
      actorId?: string;
      businessDate: Date;
      hospitalId: string;
      itemId: string;
      locationId: string;
      quantity: number;
    },
    client: KitchenProductionClient,
  ) {
    return addStock(
      client,
      {
        batchNumber: null,
        businessDate,
        expiryDate: null,
        hospitalId,
        itemId,
        itemType: ItemType.READYMADE,
        locationId,
        locationType: InventoryLocationType.KITCHEN,
      },
      quantity,
      actorId,
    );
  }
}
