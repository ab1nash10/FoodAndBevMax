import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import type { CreateRoomDto, ListRoomsQueryDto, UpdateRoomDto } from './rooms.dto';

// Whether a table's restaurant takes table orders tells the portal if the QR works yet.
const tableRestaurant = {
  atTableDining: true,
  id: true,
  restaurantCode: true,
  restaurantName: true,
} satisfies Prisma.RestaurantSelect;

const roomSelect = {
  createdAt: true,
  hospital: {
    select: { displayName: true, hospitalCode: true, hospitalName: true, id: true, isActive: true },
  },
  hospitalId: true,
  bedId: true,
  id: true,
  isActive: true,
  // A table's main restaurant, and the others its QR orders from.
  moreRestaurants: {
    orderBy: { restaurantName: 'asc' },
    select: tableRestaurant,
    where: { deletedAt: null },
  },
  restaurant: { select: tableRestaurant },
  restaurantId: true,
  roomCode: true,
  roomName: true,
  updatedAt: true,
} satisfies Prisma.RoomSelect;

type Client = Prisma.TransactionClient | PrismaService;

/** The tables whose QR orders from any of these restaurants. */
const tablesOf = (restaurantIds: string[]): Prisma.RoomWhereInput => ({
  OR: [
    { restaurantId: { in: restaurantIds } },
    { moreRestaurants: { some: { id: { in: restaurantIds } } } },
  ],
});

/**
 * A room or bed at a location (its QR: GET /qr/rooms/:id), or a restaurant's dine-in table (its
 * QR: GET /qr/tables/:id). A table is a room with a restaurant.
 */
@Injectable()
export class RoomsService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  async list(query: ListRoomsQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.RoomWhereInput = {
      deletedAt: null,
      hospital: { deletedAt: null },
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.restaurantId
        ? { AND: tablesOf([query.restaurantId]) }
        : query.kind
          ? { restaurantId: query.kind === 'TABLE' ? { not: null } : null }
          : {}),
      ...(query.search
        ? {
            OR: [
              { roomCode: { contains: query.search, mode: 'insensitive' } },
              { roomName: { contains: query.search, mode: 'insensitive' } },
              { bedId: { contains: query.search, mode: 'insensitive' } },
              { hospital: { hospitalName: { contains: query.search, mode: 'insensitive' } } },
              {
                restaurant: { restaurantName: { contains: query.search, mode: 'insensitive' } },
              },
              {
                moreRestaurants: {
                  some: { restaurantName: { contains: query.search, mode: 'insensitive' } },
                },
              },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.room.findMany({
        orderBy: getOrderBy(query, 'createdAt'),
        select: roomSelect,
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.room.count({ where }),
    ]);

    return { items, meta: getPageMeta(page, limit, total) };
  }

  async getById(id: string) {
    return this.find(id, this.prisma);
  }

  async create(dto: CreateRoomDto, context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const hospital = await tx.hospital.findFirst({
        select: { isActive: true },
        where: { deletedAt: null, id: dto.hospitalId },
      });

      if (!hospital?.isActive) throw new BadRequestException('Location not found or inactive');

      const restaurantIds = dto.restaurantIds ?? (dto.restaurantId ? [dto.restaurantId] : []);
      const [restaurantId = null, ...more] = restaurantIds;

      await this.assertRestaurants(tx, dto.hospitalId, restaurantIds);

      // A table has no beds.
      const bedId = restaurantId ? null : (dto.bedId ?? null);

      await this.assertUniqueName(tx, dto.hospitalId, restaurantIds, dto.roomName, bedId);

      const [sequence] = restaurantId
        ? await tx.$queryRaw<Array<{ next: bigint }>>`
            SELECT nextval('table_code_sequence') AS "next"`
        : await tx.$queryRaw<Array<{ next: bigint }>>`
            SELECT nextval('room_code_sequence') AS "next"`;
      const room = await tx.room.create({
        data: {
          createdBy: context.actorId,
          hospitalId: dto.hospitalId,
          isActive: dto.isActive ?? true,
          moreRestaurants: { connect: more.map((id) => ({ id })) },
          restaurantId,
          roomCode: `${restaurantId ? 'T' : 'R'}-${String(sequence!.next).padStart(6, '0')}`,
          bedId,
          roomName: dto.roomName,
          updatedBy: context.actorId,
        },
        select: roomSelect,
      });

      await this.auditLog.record(
        {
          action: 'ROOM_CREATE',
          actorId: context.actorId,
          entityId: room.id,
          entityName: 'rooms',
          hospitalId: room.hospitalId,
          ipAddress: context.ipAddress,
          newValue: room,
        },
        tx,
      );

      return room;
    });
  }

  async update(id: string, dto: UpdateRoomDto, context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.find(id, tx);

      const bedId = existing.restaurantId
        ? null
        : dto.bedId === undefined
          ? existing.bedId
          : dto.bedId;

      const mapped = existing.restaurantId
        ? [existing.restaurantId, ...existing.moreRestaurants.map((restaurant) => restaurant.id)]
        : [];
      const restaurantIds = dto.restaurantIds ?? mapped;

      if (dto.restaurantIds) {
        if (!existing.restaurantId) {
          throw new BadRequestException('Only a table has restaurants.');
        }
        // One switched off since stays until it is taken off.
        await this.assertRestaurants(
          tx,
          existing.hospitalId,
          dto.restaurantIds.filter((restaurantId) => !mapped.includes(restaurantId)),
        );
      }

      if (dto.roomName !== undefined || dto.bedId !== undefined || dto.restaurantIds !== undefined)
        await this.assertUniqueName(
          tx,
          existing.hospitalId,
          restaurantIds,
          dto.roomName ?? existing.roomName,
          bedId,
          id,
        );
      if (dto.isActive && !existing.isActive && !existing.hospital.isActive) {
        throw new BadRequestException('Location is inactive. Room cannot be activated.');
      }

      const room = await tx.room.update({
        data: {
          bedId,
          isActive: dto.isActive,
          roomName: dto.roomName,
          updatedBy: context.actorId,
          ...(dto.restaurantIds
            ? {
                moreRestaurants: { set: restaurantIds.slice(1).map((id) => ({ id })) },
                restaurantId: restaurantIds[0],
              }
            : {}),
        },
        select: roomSelect,
        where: { id },
      });

      await this.auditLog.record(
        {
          action:
            dto.isActive !== undefined && dto.isActive !== existing.isActive
              ? 'ROOM_STATUS_CHANGE'
              : 'ROOM_UPDATE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'rooms',
          hospitalId: room.hospitalId,
          ipAddress: context.ipAddress,
          newValue: room,
          oldValue: existing,
        },
        tx,
      );

      return room;
    });
  }

  private async find(id: string, client: Client) {
    const room = await client.room.findFirst({
      select: roomSelect,
      where: { deletedAt: null, hospital: { deletedAt: null }, id },
    });

    if (!room) throw new NotFoundException('Room not found');

    return room;
  }

  /** Every one of them is at the location, and active. */
  private async assertRestaurants(tx: Client, hospitalId: string, restaurantIds: string[]) {
    const found = await tx.restaurant.count({
      where: { deletedAt: null, hospitalId, id: { in: restaurantIds }, isActive: true },
    });

    if (found < restaurantIds.length) {
      throw new BadRequestException('Restaurant not found at this location or inactive');
    }
  }

  /**
   * Two rooms at one location may not share a room no. and bed ID, nor two tables at one
   * restaurant a name: the QR, the steward and the waiter go by it. A table and a bed may (they are
   * never confused). Beds A and B of one room are two.
   */
  private async assertUniqueName(
    tx: Client,
    hospitalId: string,
    /** A table's restaurants; none: a room or bed. */
    restaurantIds: string[],
    roomName: string,
    bedId: string | null,
    excludeId?: string,
  ) {
    const clash = await tx.room.findFirst({
      select: { roomCode: true },
      where: {
        deletedAt: null,
        hospitalId,
        ...(restaurantIds.length ? tablesOf(restaurantIds) : { restaurantId: null }),
        roomName: { equals: roomName, mode: 'insensitive' },
        bedId: bedId ? { equals: bedId, mode: 'insensitive' } : null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });

    if (clash) {
      throw new ConflictException(
        `${roomName}${bedId ? ` · Bed ${bedId}` : ''} already exists at ${restaurantIds.length > 1 ? 'one of these restaurants' : restaurantIds.length ? 'this restaurant' : 'this location'} (${clash.roomCode}).`,
      );
    }
  }
}
