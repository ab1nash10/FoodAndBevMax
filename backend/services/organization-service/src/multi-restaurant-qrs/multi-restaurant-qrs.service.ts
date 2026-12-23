import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { getPageMeta, getPagination } from '../common/pagination';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import type {
  CreateMultiRestaurantQrDto,
  ListMultiRestaurantQrsQueryDto,
  UpdateMultiRestaurantQrDto,
} from './multi-restaurant-qrs.dto';

const select = {
  createdAt: true,
  hospital: {
    select: { displayName: true, hospitalCode: true, hospitalName: true, id: true, isActive: true },
  },
  hospitalId: true,
  id: true,
  isActive: true,
  name: true,
  restaurantIds: true,
  updatedAt: true,
} satisfies Prisma.MultiRestaurantQrSelect;

type Row = Prisma.MultiRestaurantQrGetPayload<{ select: typeof select }>;

/**
 * One QR for several restaurants at a location (the user, 2026-12-23): the guest orders from any
 * of them in one go and pays once (GET /qr/multi/:id). Each restaurant gets its own order.
 */
@Injectable()
export class MultiRestaurantQrsService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  async list(query: ListMultiRestaurantQrsQueryDto) {
    const { limit, page } = getPagination(query);
    const search = query.search?.trim();
    const where: Prisma.MultiRestaurantQrWhereInput = {
      deletedAt: null,
      hospital: { deletedAt: null },
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.multiRestaurantQr.findMany({
        orderBy: { name: 'asc' },
        select,
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.multiRestaurantQr.count({ where }),
    ]);

    return { items: await this.withRestaurants(rows), meta: getPageMeta(page, limit, total) };
  }

  async create(dto: CreateMultiRestaurantQrDto, context: ActorContext) {
    await this.assertRestaurants(dto.hospitalId, dto.restaurantIds);

    const row = await this.prisma.multiRestaurantQr.create({
      data: {
        createdBy: context.actorId,
        hospitalId: dto.hospitalId,
        isActive: dto.isActive ?? true,
        name: dto.name,
        restaurantIds: dto.restaurantIds,
        updatedBy: context.actorId,
      },
      select,
    });

    await this.audit('MULTI_RESTAURANT_QR_CREATE', row, context);
    return (await this.withRestaurants([row]))[0]!;
  }

  async update(id: string, dto: UpdateMultiRestaurantQrDto, context: ActorContext) {
    const existing = await this.prisma.multiRestaurantQr.findFirst({
      select,
      where: { deletedAt: null, id },
    });

    if (!existing) throw new NotFoundException('Multi-restaurant QR not found');
    if (dto.restaurantIds) await this.assertRestaurants(existing.hospitalId, dto.restaurantIds);

    const row = await this.prisma.multiRestaurantQr.update({
      data: {
        isActive: dto.isActive,
        name: dto.name,
        restaurantIds: dto.restaurantIds,
        updatedBy: context.actorId,
      },
      select,
      where: { id },
    });

    await this.audit('MULTI_RESTAURANT_QR_UPDATE', row, context, existing);
    return (await this.withRestaurants([row]))[0]!;
  }

  /** Every restaurant picked is one of this location's, and still there. */
  private async assertRestaurants(hospitalId: string, restaurantIds: string[]) {
    const found = await this.prisma.restaurant.count({
      where: { deletedAt: null, hospitalId, id: { in: restaurantIds } },
    });

    if (found !== new Set(restaurantIds).size) {
      throw new BadRequestException('Pick restaurants of this location only.');
    }
  }

  /** Each with its restaurants' names, in the order picked; a deleted one is left off. */
  private async withRestaurants(rows: Row[]) {
    const restaurants = await this.prisma.restaurant.findMany({
      select: { id: true, isActive: true, restaurantName: true },
      where: { deletedAt: null, id: { in: rows.flatMap((row) => row.restaurantIds) } },
    });
    const byId = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));

    return rows.map((row) => ({
      ...row,
      restaurants: row.restaurantIds.flatMap((id) => byId.get(id) ?? []),
    }));
  }

  private audit(action: string, row: Row, context: ActorContext, oldValue?: Row) {
    return this.auditLog.record({
      action,
      actorId: context.actorId,
      entityId: row.id,
      entityName: 'multi_restaurant_qrs',
      hospitalId: row.hospitalId,
      ipAddress: context.ipAddress,
      newValue: row,
      oldValue,
    });
  }
}
