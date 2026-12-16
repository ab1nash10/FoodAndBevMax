import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import type { ArrangeMenuDto } from './dto/arrange-menu.dto';

type Client = Prisma.TransactionClient | PrismaService;

/** Item Categories' order, then each item's place on the restaurant's menu. */
export const menuOrderBy = [
  { category: { sortOrder: 'asc' } },
  { displayOrder: 'asc' },
  { item: { itemName: 'asc' } },
] satisfies Prisma.RestaurantMenuOrderByWithRelationInput[];

const unranked = 2 ** 31;

/**
 * A restaurant's menu in the order its guests see it (Menu order screen, 2026-12-09), from menus
 * fetched in `menuOrderBy`: the categories it arranged first, in that order, then the others as
 * fetched, entries with no category last. Stable, so each category keeps its items' order.
 */
export async function inMenuOrder<T extends { categoryId: string | null }>(
  client: Pick<Client, 'restaurantCategoryOrder'>,
  restaurantId: string,
  menus: T[],
): Promise<T[]> {
  const rows = await client.restaurantCategoryOrder.findMany({
    select: { categoryId: true, sortOrder: true },
    where: { restaurantId },
  });
  const rank = new Map(rows.map((row) => [row.categoryId, row.sortOrder]));
  const of = (menu: T) =>
    menu.categoryId === null ? unranked + 1 : (rank.get(menu.categoryId) ?? unranked);

  return menus.sort((a, b) => of(a) - of(b));
}

@Injectable()
export class MenuOrderService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  /** Every entry on the restaurant's menu (off ones too), by category, as guests see them. */
  async arrangement(restaurantId: string) {
    await this.restaurant(restaurantId, this.prisma);

    const categories = new Map<
      string | null,
      {
        categoryId: string | null;
        categoryName: string;
        items: Array<{ id: string; isActive: boolean; isAvailable: boolean; itemName: string }>;
      }
    >();

    for (const menu of await this.menus(restaurantId, this.prisma)) {
      const category = categories.get(menu.categoryId) ?? {
        categoryId: menu.categoryId,
        categoryName: menu.category?.categoryName ?? 'No category',
        items: [],
      };

      category.items.push({
        id: menu.id,
        isActive: menu.isActive,
        isAvailable: menu.isAvailable,
        itemName: menu.item.itemName,
      });
      categories.set(menu.categoryId, category);
    }

    return { categories: [...categories.values()], restaurantId };
  }

  /**
   * Saves the restaurant's category order and each entry's place. Ids no longer on its menu are
   * skipped, and entries added meanwhile keep their place after the ones sent, so a save racing
   * another admin's edit never fails.
   */
  async arrange(dto: ArrangeMenuDto, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      const restaurant = await this.restaurant(dto.restaurantId, tx);
      const menus = await this.menus(restaurant.id, tx);
      const onMenu = new Set(menus.map((menu) => menu.id));
      const used = new Set(menus.map((menu) => menu.categoryId));
      const categoryIds = [...new Set(dto.categoryIds)].filter((id) => used.has(id));
      const menuIds = [
        ...new Set([...dto.menuIds.filter((id) => onMenu.has(id)), ...menus.map((m) => m.id)]),
      ];

      await tx.restaurantCategoryOrder.deleteMany({ where: { restaurantId: restaurant.id } });
      await tx.restaurantCategoryOrder.createMany({
        data: categoryIds.map((categoryId, index) => ({
          categoryId,
          restaurantId: restaurant.id,
          sortOrder: index + 1,
          updatedBy: context.actorId ?? null,
        })),
      });
      // One statement for any size of menu; only entries whose place changed are written.
      await tx.$executeRaw`
        UPDATE restaurant_menus AS m
        SET display_order = v.ord::int, updated_at = now() AT TIME ZONE 'UTC',
          updated_by = ${context.actorId ?? null}::uuid
        FROM unnest(${menuIds}::uuid[]) WITH ORDINALITY AS v(id, ord)
        WHERE m.id = v.id AND m.restaurant_id = ${restaurant.id}::uuid
          AND m.deleted_at IS NULL AND m.display_order <> v.ord`;
      await this.auditLog.record(
        {
          action: 'RESTAURANT_MENU_ARRANGE',
          actorId: context.actorId,
          entityId: restaurant.id,
          entityName: 'restaurants',
          hospitalId: restaurant.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { categoryIds, menuIds },
          oldValue: {
            categoryIds: [...used].filter((id) => id !== null),
            menuIds: menus.map((menu) => menu.id),
          },
        },
        tx,
      );
    });

    return this.arrangement(dto.restaurantId);
  }

  private async menus(restaurantId: string, client: Client) {
    return inMenuOrder(
      client,
      restaurantId,
      await client.restaurantMenu.findMany({
        orderBy: menuOrderBy,
        select: {
          category: { select: { categoryName: true } },
          categoryId: true,
          id: true,
          isActive: true,
          isAvailable: true,
          item: { select: { itemName: true } },
        },
        where: { deletedAt: null, restaurantId },
      }),
    );
  }

  /** Read through the location scope: another location's restaurant is not found. */
  private async restaurant(id: string, client: Client) {
    const restaurant = await client.restaurant.findFirst({
      select: { hospitalId: true, id: true },
      where: { deletedAt: null, id },
    });

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }

    return restaurant;
  }
}
