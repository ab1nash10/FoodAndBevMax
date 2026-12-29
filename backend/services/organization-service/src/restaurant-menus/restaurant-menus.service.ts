import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ItemType, MenuServeAt, Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { assertUsableCategory, kitchenItemType, menuItemType } from '../common/item-classification';
import { formatMasterCode, getNextSequenceNumber } from '../common/master-code-generator';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import { handlePrismaError } from '../common/prisma-errors';
import type { ActorContext } from '../common/request-context';
import {
  CreateRestaurantMenuDto,
  RestaurantMenuPositionType,
} from './dto/create-restaurant-menu.dto';
import { ListRestaurantMenusQueryDto } from './dto/list-restaurant-menus-query.dto';
import { UpdateRestaurantMenuDto } from './dto/update-restaurant-menu.dto';
import {
  RestaurantMenusRepository,
  RestaurantMenuWithRelations,
  type MenuSource,
} from './restaurant-menus.repository';
import { ensureMapping } from './ensure-mapping';
import { toNumber } from '../common/values';

type RestaurantMenuClient = Prisma.TransactionClient;

function uniqueValues(values: string[] | undefined): string[] {
  return [...new Set(values ?? [])];
}

const detailFields = [
  'accompaniments',
  'addOn',
  'gstPercent',
  'isDiscountable',
  'isFeatured',
  'isGstInclusive',
  'preparationTimeMinutes',
  'price',
  'roomPrice',
  'serveAt',
  'serves',
  'subCode',
] as const;

type MenuDetails = Pick<Prisma.RestaurantMenuUncheckedCreateInput, (typeof detailFields)[number]>;

/** The serving and pricing fields a request sets; blank text is stored as null. */
export function menuDetails(dto: UpdateRestaurantMenuDto): MenuDetails {
  return Object.fromEntries(
    detailFields
      .filter((field) => dto[field] !== undefined)
      .map((field) => {
        const value = dto[field];

        return [field, typeof value === 'string' ? value.trim() || null : value];
      }),
  );
}

/**
 * The on-sale windows to store ("HH:mm-HH:mm", the DTO checks the form): each once, earliest
 * first. None means all day. A window must end at another time than it starts.
 */
export function saleWindows(times: readonly string[]): string[] {
  times.forEach((time, index) => {
    const [from, to] = time.split('-');

    if (from === to) {
      throw new BadRequestException(
        `Time ${index + 1} starts and ends at ${from}; pick a different "to" time`,
      );
    }
  });

  return [...new Set(times)].sort();
}

/** Counter sales need a price and in-room dining a room price, depending on where it is served. */
export function assertPricesFor(menu: {
  price?: number | null;
  roomPrice?: number | null;
  serveAt: MenuServeAt;
}): void {
  if (menu.serveAt !== MenuServeAt.ROOM && (menu.price === null || menu.price === undefined)) {
    throw new BadRequestException('Price is required for an item served at the counter');
  }

  if (
    menu.serveAt !== MenuServeAt.COUNTER &&
    (menu.roomPrice === null || menu.roomPrice === undefined)
  ) {
    throw new BadRequestException('In-room price is required for an item served in rooms');
  }
}

@Injectable()
export class RestaurantMenusService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly restaurantMenus: RestaurantMenusRepository,
  ) {}

  async list(query: ListRestaurantMenusQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.RestaurantMenuWhereInput = {
      deletedAt: null,
      // No days set means every day.
      ...(query.dayOfWeek
        ? {
            AND: [
              { OR: [{ daysOfWeek: { has: query.dayOfWeek } }, { daysOfWeek: { isEmpty: true } }] },
            ],
          }
        : {}),
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.isAvailable !== undefined ? { isAvailable: query.isAvailable } : {}),
      ...(query.itemId ? { itemId: query.itemId } : {}),
      // By the entry's own type: a store's are MRP, a kitchen's the item's kitchen type.
      ...(query.itemType === ItemType.MRP
        ? { storeId: { not: null } }
        : query.itemType
          ? { itemType: query.itemType, kitchenId: { not: null } }
          : {}),
      ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}),
      ...(query.search
        ? {
            OR: [
              { menuItemCode: { contains: query.search, mode: 'insensitive' } },
              { category: { categoryName: { contains: query.search, mode: 'insensitive' } } },
              { item: { itemCode: { contains: query.search, mode: 'insensitive' } } },
              { item: { itemName: { contains: query.search, mode: 'insensitive' } } },
              { restaurant: { restaurantCode: { contains: query.search, mode: 'insensitive' } } },
              { restaurant: { restaurantName: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.restaurantMenus.findMany({
        orderBy: getOrderBy(query, 'displayOrder', 'asc'),
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.restaurantMenus.count({ where }),
    ]);

    return {
      items: this.toRestaurantMenuResponses(items),
      meta: getPageMeta(page, limit, total),
    };
  }

  async getById(id: string) {
    return this.toRestaurantMenuResponse(await this.findActiveRestaurantMenu(id));
  }

  async create(dto: CreateRestaurantMenuDto, context: ActorContext) {
    try {
      return await this.restaurantMenus.transaction(async (tx) => {
        const restaurant = await this.assertValidRestaurant(dto.restaurantId, tx);
        const daysOfWeek = uniqueValues(dto.daysOfWeek);

        await this.assertValidItem(dto.itemId, tx);
        await assertUsableCategory(tx, dto.categoryId);
        await this.assertFromMapping(
          {
            categoryId: dto.categoryId ?? null,
            hospitalId: restaurant.hospitalId,
            itemId: dto.itemId,
            kitchenId: dto.kitchenId ?? null,
            storeId: dto.storeId ?? null,
          },
          dto.itemType,
          context,
          tx,
        );
        await this.assertUniqueMapping(
          dto.restaurantId,
          dto.itemId,
          dto.categoryId ?? null,
          undefined,
          tx,
        );
        assertPricesFor({
          price: dto.price,
          roomPrice: dto.roomPrice,
          serveAt: dto.serveAt ?? MenuServeAt.BOTH,
        });

        const displayOrder = await this.resolveDisplayOrder(
          {
            positionType: dto.positionType ?? RestaurantMenuPositionType.LAST,
            referenceMenuId: dto.referenceMenuId,
            restaurantId: dto.restaurantId,
          },
          tx,
        );

        // Only after every check: a number taken from the sequence is never given back.
        const menuItemCode = formatMasterCode(
          'RMI',
          await getNextSequenceNumber(tx, 'restaurant_menu_code_sequence'),
        );

        const mapping = await this.restaurantMenus.create(
          {
            ...menuDetails(dto),
            availableTimes: saleWindows(dto.availableTimes ?? []),
            categoryId: dto.categoryId,
            menuItemCode,
            createdBy: context.actorId,
            daysOfWeek,
            displayOrder,
            hospitalId: restaurant.hospitalId,
            isActive: dto.isActive ?? true,
            isAvailable: dto.isAvailable ?? true,
            itemId: dto.itemId,
            itemType: dto.storeId
              ? ItemType.MRP
              : await kitchenItemType(tx, dto.itemId, dto.itemType),
            kitchenId: dto.kitchenId ?? null,
            restaurantId: dto.restaurantId,
            storeId: dto.storeId ?? null,
            updatedBy: context.actorId,
          },
          tx,
        );
        const newValue = this.toRestaurantMenuResponse(mapping);

        await this.auditLog.record(
          {
            action: 'RESTAURANT_MENU_CREATE',
            actorId: context.actorId,
            entityId: mapping.id,
            entityName: 'restaurant_menus',
            hospitalId: mapping.hospitalId,
            ipAddress: context.ipAddress,
            newValue,
          },
          tx,
        );

        return newValue;
      });
    } catch (error) {
      handlePrismaError(error, 'Restaurant menu mapping');
    }
  }

  async update(id: string, dto: UpdateRestaurantMenuDto, context: ActorContext) {
    try {
      return await this.restaurantMenus.transaction(async (tx) => {
        const existing = await this.findActiveRestaurantMenu(id, tx);
        const nextRestaurantId = dto.restaurantId ?? existing.restaurantId;
        const nextItemId = dto.itemId ?? existing.itemId;
        const data: Prisma.RestaurantMenuUpdateInput = menuDetails(dto);
        const oldValue = this.toRestaurantMenuResponse(existing);

        if (dto.referenceMenuId && dto.positionType === undefined) {
          throw new BadRequestException(
            'Position type is required when reference menu is selected',
          );
        }

        // Only this menu item's category: the item's other menus and mappings keep theirs.
        if (dto.categoryId !== undefined) {
          await assertUsableCategory(tx, dto.categoryId);
          data.category = { connect: { id: dto.categoryId } };
        }

        if (dto.restaurantId !== undefined) {
          const restaurant = await this.assertValidRestaurant(dto.restaurantId, tx);

          data.hospital = { connect: { id: restaurant.hospitalId } };
          data.restaurant = { connect: { id: dto.restaurantId } };
        }

        const nextKitchenId = dto.kitchenId === undefined ? existing.kitchenId : dto.kitchenId;
        const nextStoreId = dto.storeId === undefined ? existing.storeId : dto.storeId;

        const nextCategoryId =
          dto.categoryId === undefined ? existing.categoryId : (dto.categoryId ?? null);

        // Item, kitchen and category come from one mapping; checked whenever any of them, or
        // the restaurant, changes. An older entry saved unchanged still works.
        if (
          nextItemId !== existing.itemId ||
          nextKitchenId !== existing.kitchenId ||
          nextStoreId !== existing.storeId ||
          nextCategoryId !== existing.categoryId ||
          nextRestaurantId !== existing.restaurantId
        ) {
          await this.assertFromMapping(
            {
              categoryId: nextCategoryId,
              hospitalId:
                nextRestaurantId === existing.restaurantId
                  ? existing.hospitalId
                  : (await this.assertValidRestaurant(nextRestaurantId, tx)).hospitalId,
              itemId: nextItemId,
              kitchenId: nextKitchenId,
              storeId: nextStoreId,
            },
            dto.itemType,
            context,
            tx,
          );
        }

        // This entry's type alone: the item's other menus keep theirs (the user, 2026-12-29).
        const nextType = nextStoreId
          ? ItemType.MRP
          : (dto.itemType ??
            (existing.kitchenId && nextItemId === existing.itemId
              ? existing.itemType
              : await kitchenItemType(tx, nextItemId, undefined)));

        if (nextType !== existing.itemType) data.itemType = nextType;

        if (dto.kitchenId !== undefined) {
          data.kitchen = dto.kitchenId ? { connect: { id: dto.kitchenId } } : { disconnect: true };
        }

        if (dto.storeId !== undefined) {
          data.store = dto.storeId ? { connect: { id: dto.storeId } } : { disconnect: true };
        }

        if (dto.serveAt !== undefined || dto.price !== undefined || dto.roomPrice !== undefined) {
          assertPricesFor({
            price:
              dto.price === undefined
                ? existing.price === null
                  ? null
                  : toNumber(existing.price)
                : dto.price,
            roomPrice:
              dto.roomPrice === undefined
                ? existing.roomPrice === null
                  ? null
                  : toNumber(existing.roomPrice)
                : dto.roomPrice,
            serveAt: dto.serveAt ?? existing.serveAt,
          });
        }

        if (dto.itemId !== undefined) {
          await this.assertValidItem(dto.itemId, tx);
          data.item = { connect: { id: dto.itemId } };
        }

        // The same item may be on the menu under several categories; only an exact repeat is refused.
        if (
          dto.restaurantId !== undefined ||
          dto.itemId !== undefined ||
          dto.categoryId !== undefined
        ) {
          await this.assertUniqueMapping(
            nextRestaurantId,
            nextItemId,
            dto.categoryId ?? existing.categoryId,
            id,
            tx,
          );
        }

        if (dto.availableTimes !== undefined) {
          data.availableTimes = { set: saleWindows(dto.availableTimes) };
        }

        if (dto.daysOfWeek !== undefined) {
          data.daysOfWeek = { set: uniqueValues(dto.daysOfWeek) };
        }

        // Moved only when asked, or to the end of another restaurant's menu; the portal sends the
        // restaurant with every edit, and that alone keeps the item where it is.
        if (dto.positionType !== undefined || nextRestaurantId !== existing.restaurantId) {
          data.displayOrder = await this.resolveDisplayOrder(
            {
              positionType: dto.positionType ?? RestaurantMenuPositionType.LAST,
              referenceMenuId: dto.referenceMenuId,
              restaurantId: nextRestaurantId,
            },
            tx,
            id,
          );
        }

        if (dto.isAvailable !== undefined) {
          data.isAvailable = dto.isAvailable;
        }

        if (dto.isActive !== undefined) {
          data.isActive = dto.isActive;
        }

        if (Object.keys(data).length > 0) {
          data.updatedBy = context.actorId;
        }

        const mapping = Object.keys(data).length
          ? await this.restaurantMenus.update(id, data, tx)
          : existing;
        const newValue = this.toRestaurantMenuResponse(mapping);

        await this.auditLog.record(
          {
            action:
              dto.isActive !== undefined && dto.isActive !== existing.isActive
                ? 'RESTAURANT_MENU_STATUS_CHANGE'
                : dto.isAvailable !== undefined && dto.isAvailable !== existing.isAvailable
                  ? 'RESTAURANT_MENU_AVAILABILITY_CHANGE'
                  : 'RESTAURANT_MENU_UPDATE',
            actorId: context.actorId,
            entityId: id,
            entityName: 'restaurant_menus',
            hospitalId: mapping.hospitalId,
            ipAddress: context.ipAddress,
            newValue,
            oldValue,
          },
          tx,
        );

        return newValue;
      });
    } catch (error) {
      handlePrismaError(error, 'Restaurant menu mapping');
    }
  }

  async remove(id: string, context: ActorContext) {
    const existing = await this.findActiveRestaurantMenu(id);
    const oldValue = this.toRestaurantMenuResponse(existing);

    await this.restaurantMenus.transaction(async (tx) => {
      await this.restaurantMenus.update(
        id,
        {
          deletedAt: new Date(),
          isActive: false,
          isAvailable: false,
          updatedBy: context.actorId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          action: 'RESTAURANT_MENU_DELETE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'restaurant_menus',
          hospitalId: existing.hospitalId,
          ipAddress: context.ipAddress,
          oldValue,
        },
        tx,
      );
    });

    return { id };
  }

  private async assertUniqueMapping(
    restaurantId: string,
    itemId: string,
    categoryId: string | null,
    excludeId: string | undefined,
    client: RestaurantMenuClient,
  ): Promise<void> {
    const mapping = await this.restaurantMenus.findActiveMapping(
      restaurantId,
      itemId,
      categoryId,
      excludeId,
      client,
    );

    if (mapping) {
      throw new ConflictException('This item is already on the menu under this category');
    }
  }

  /**
   * A menu item sells the item from the kitchen that makes it or the store that stocks it
   * (exactly one of the two); the mapping behind it is made here if it is not there yet.
   */
  private async assertFromMapping(
    menu: MenuSource,
    itemType: ItemType | undefined,
    context: ActorContext,
    client: RestaurantMenuClient,
  ): Promise<void> {
    if (Boolean(menu.kitchenId) === Boolean(menu.storeId)) {
      throw new BadRequestException(
        'Choose where it comes from: the kitchen that makes it or the store that stocks it.',
      );
    }

    if (await this.restaurantMenus.matchesMapping(menu, client)) {
      return;
    }

    const made = await ensureMapping(
      client,
      menu,
      menu.kitchenId ? itemType : undefined,
      context.actorId,
    );

    if (made) {
      await this.auditLog.record(
        {
          action: made.entityName === 'kitchen_items' ? 'KITCHEN_ITEM_CREATE' : 'STORE_ITEM_CREATE',
          actorId: context.actorId,
          entityId: made.id,
          entityName: made.entityName,
          hospitalId: menu.hospitalId,
          ipAddress: context.ipAddress,
          newValue: made.value,
        },
        client,
      );
    }
  }

  private async assertValidItem(itemId: string, client: RestaurantMenuClient): Promise<void> {
    const item = await this.restaurantMenus.findActiveItem(itemId, client);

    if (!item) {
      throw new BadRequestException('Item not found');
    }

    if (!item.isActive) {
      throw new BadRequestException('This item is inactive and cannot be used.');
    }
  }

  private async assertValidRestaurant(restaurantId: string, client: RestaurantMenuClient) {
    const restaurant = await this.restaurantMenus.findActiveRestaurant(restaurantId, client);

    if (!restaurant || !restaurant.isActive) {
      throw new BadRequestException('Restaurant not found or inactive');
    }

    return restaurant;
  }

  private async resolveDisplayOrder(
    {
      positionType,
      referenceMenuId,
      restaurantId,
    }: {
      positionType: RestaurantMenuPositionType;
      referenceMenuId?: string;
      restaurantId: string;
    },
    client: RestaurantMenuClient,
    excludeId?: string,
  ): Promise<number> {
    if (positionType === RestaurantMenuPositionType.LAST) {
      return (await this.restaurantMenus.getMaxDisplayOrder(restaurantId, client)) + 1;
    }

    if (positionType === RestaurantMenuPositionType.FIRST) {
      await this.restaurantMenus.incrementDisplayOrders(restaurantId, 1, excludeId, client);
      return 1;
    }

    if (!referenceMenuId) {
      throw new BadRequestException('Reference menu item is required for before or after position');
    }

    if (referenceMenuId === excludeId) {
      throw new BadRequestException('Reference menu item cannot be the same menu item');
    }

    const referenceMenu = await this.restaurantMenus.findActiveReferenceMenu(
      referenceMenuId,
      restaurantId,
      client,
    );

    if (!referenceMenu) {
      throw new BadRequestException('Reference menu item not found for selected restaurant');
    }

    const displayOrder =
      positionType === RestaurantMenuPositionType.BEFORE_ITEM
        ? Math.max(referenceMenu.displayOrder, 1)
        : Math.max(referenceMenu.displayOrder + 1, 1);

    await this.restaurantMenus.incrementDisplayOrders(
      restaurantId,
      displayOrder,
      excludeId,
      client,
    );

    return displayOrder;
  }

  private async findActiveRestaurantMenu(
    id: string,
    client?: RestaurantMenuClient,
  ): Promise<RestaurantMenuWithRelations> {
    const mapping = await this.restaurantMenus.findActiveById(id, client);

    if (!mapping) {
      throw new NotFoundException('Restaurant menu mapping not found');
    }

    return mapping;
  }

  private toRestaurantMenuResponse(mapping: RestaurantMenuWithRelations) {
    return this.toRestaurantMenuResponses([mapping])[0];
  }

  private toRestaurantMenuResponses(mappings: RestaurantMenuWithRelations[]) {
    return mappings.map((mapping) => ({
      accompaniments: mapping.accompaniments,
      addOn: mapping.addOn,
      availableTimes: mapping.availableTimes,
      createdAt: mapping.createdAt,
      daysOfWeek: mapping.daysOfWeek,
      deletedAt: mapping.deletedAt,
      displayOrder: mapping.displayOrder,
      gstPercent: toNumber(mapping.gstPercent),
      hospitalId: mapping.hospitalId,
      id: mapping.id,
      isActive: mapping.isActive,
      isAvailable: mapping.isAvailable,
      isDiscountable: mapping.isDiscountable,
      isFeatured: mapping.isFeatured,
      isGstInclusive: mapping.isGstInclusive,
      subCode: mapping.subCode,
      category: mapping.category,
      categoryId: mapping.categoryId,
      menuItemCode: mapping.menuItemCode,
      // This entry's type, not the item's: MRP here, Readymade or Live elsewhere.
      item: { ...mapping.item, itemType: menuItemType(mapping) },
      itemType: menuItemType(mapping),
      itemId: mapping.itemId,
      kitchen: mapping.kitchen,
      kitchenId: mapping.kitchenId,
      store: mapping.store,
      storeId: mapping.storeId,
      preparationTimeMinutes: mapping.preparationTimeMinutes,
      price: mapping.price === null ? null : toNumber(mapping.price),
      restaurant: mapping.restaurant,
      restaurantId: mapping.restaurantId,
      roomPrice: mapping.roomPrice === null ? null : toNumber(mapping.roomPrice),
      serveAt: mapping.serveAt,
      serves: mapping.serves,
      updatedAt: mapping.updatedAt,
    }));
  }
}
