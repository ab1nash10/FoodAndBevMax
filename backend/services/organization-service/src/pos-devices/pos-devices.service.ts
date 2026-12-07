import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { assertPosEntitiesMatch } from '../common/pos-entity-guard';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import { handlePrismaError } from '../common/prisma-errors';
import { assertMayChangeLegalEntity, type ActorContext } from '../common/request-context';
import { CreatePosDeviceDto } from './dto/create-pos-device.dto';
import { ListPosDevicesQueryDto } from './dto/list-pos-devices-query.dto';
import { UpdatePosDeviceDto } from './dto/update-pos-device.dto';
import type { CounterChange } from './device-counters';
import { PosDevicesRepository, PosDeviceWithRelations } from './pos-devices.repository';
import { assertActiveLegalEntity } from '../legal-entities/legal-entity-guards';
import { computerName } from '../pos/computer-name';

type PosDeviceClient = Prisma.TransactionClient;
type DeviceCounters = Awaited<ReturnType<PosDevicesRepository['findCounters']>>;

function uniqueIds(ids: string[] | undefined): string[] {
  return [...new Set(ids ?? [])];
}

function toPosDeviceResponse(posDevice: PosDeviceWithRelations, counters: DeviceCounters = []) {
  return {
    code: posDevice.code,
    // Where its till bills: one counter per restaurant it serves, made or linked as it is saved.
    counters: counters
      .filter((counter) => counter.posDeviceId === posDevice.id)
      .map(({ posDeviceId: _posDeviceId, ...counter }) => counter),
    createdAt: posDevice.createdAt,
    deletedAt: posDevice.deletedAt,
    hostName: posDevice.hostName,
    legalEntityId: posDevice.legalEntityId,
    hospital: {
      hospitalCode: posDevice.hospital.hospitalCode,
      hospitalName: posDevice.hospital.hospitalName,
      id: posDevice.hospital.id,
      isActive: posDevice.hospital.isActive,
    },
    hospitalId: posDevice.hospitalId,
    id: posDevice.id,
    isActive: posDevice.isActive,
    isInvoicePrintEnabled: posDevice.isInvoicePrintEnabled,
    isKotPrintEnabled: posDevice.isKotPrintEnabled,
    name: posDevice.name,
    restaurantIds: posDevice.restaurants.map((mapping) => mapping.restaurantId),
    hasActiveTillKey: posDevice.users.some((entry) => entry.tillKeyHash),
    restaurants: posDevice.restaurants.map((mapping) => ({
      id: mapping.restaurant.id,
      isActive: mapping.restaurant.isActive,
      restaurantCode: mapping.restaurant.restaurantCode,
      restaurantName: mapping.restaurant.restaurantName,
    })),
    updatedAt: posDevice.updatedAt,
    // Who may open its till, each from their own computer; enrolled once they typed its name.
    users: posDevice.users.map((entry) => ({
      employeeCode: entry.user.employeeCode,
      enrolled: Boolean(entry.tillKeyHash),
      hostName: entry.hostName,
      name: entry.user.name,
      userId: entry.userId,
    })),
  };
}

function describeHostNameOwner(posDevice: PosDeviceWithRelations): string {
  const restaurantNames = posDevice.restaurants.map((mapping) => mapping.restaurant.restaurantName);

  if (restaurantNames.length > 0) {
    return `${restaurantNames.join(', ')} (POS device ${posDevice.name})`;
  }

  return `POS device ${posDevice.name}`;
}

@Injectable()
export class PosDevicesService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly posDevices: PosDevicesRepository,
  ) {}

  async list(query: ListPosDevicesQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.PosDeviceWhereInput = {
      deletedAt: null,
      hospital: {
        deletedAt: null,
      },
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.hostName
        ? { hostName: { equals: query.hostName, mode: 'insensitive' as const } }
        : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.restaurantId
        ? {
            restaurants: {
              some: {
                deletedAt: null,
                isActive: true,
                restaurantId: query.restaurantId,
              },
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { code: { contains: query.search, mode: 'insensitive' } },
              { hostName: { contains: query.search, mode: 'insensitive' } },
              { name: { contains: query.search, mode: 'insensitive' } },
              { hospital: { hospitalName: { contains: query.search, mode: 'insensitive' } } },
              {
                restaurants: {
                  some: {
                    restaurant: {
                      restaurantName: { contains: query.search, mode: 'insensitive' },
                    },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.posDevices.findMany({
        orderBy: getOrderBy(query, 'createdAt'),
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.posDevices.count({ where }),
    ]);

    const counters = await this.posDevices.findCounters(items.map((item) => item.id));

    return {
      items: items.map((item) => toPosDeviceResponse(item, counters)),
      meta: getPageMeta(page, limit, total),
    };
  }

  userOptions(hospitalId: string) {
    return this.posDevices.findUserOptions(hospitalId);
  }

  async getById(id: string) {
    return this.withCounters(await this.findActivePosDevice(id));
  }

  async create(dto: CreatePosDeviceDto, context: ActorContext) {
    try {
      const created = await this.posDevices.transaction(async (tx) => {
        const restaurantIds = uniqueIds(dto.restaurantIds);

        await this.assertActiveHospital(dto.hospitalId, tx);
        await this.assertRestaurantsBelongToHospital(restaurantIds, dto.hospitalId, tx);
        await this.assertUniqueCode(dto.hospitalId, dto.code, undefined, tx);
        await this.assertUniqueHostName(dto.hostName, undefined, tx);
        await this.assertUsers(dto.users, undefined, tx);

        if (dto.legalEntityId) {
          await assertActiveLegalEntity(tx, dto.legalEntityId);
        }

        const posDevice = await this.posDevices.create(
          {
            code: dto.code,
            createdBy: context.actorId,
            hospitalId: dto.hospitalId,
            hostName: dto.hostName,
            isActive: dto.isActive ?? true,
            isInvoicePrintEnabled: dto.isInvoicePrintEnabled ?? false,
            isKotPrintEnabled: dto.isKotPrintEnabled ?? false,
            legalEntityId: dto.legalEntityId ?? null,
            name: dto.name,
            updatedBy: context.actorId,
          },
          tx,
        );

        if (restaurantIds.length > 0) {
          await this.posDevices.syncRestaurants(posDevice.id, restaurantIds, context.actorId, tx);
        }
        if (dto.users?.length) {
          await this.posDevices.syncUsers(posDevice.id, dto.users, context.actorId, tx);
        }

        await assertPosEntitiesMatch(tx, { posDeviceId: posDevice.id });
        await this.recordCounterChanges(
          await this.posDevices.syncCounters(posDevice, context.actorId, false, tx),
          context,
          tx,
        );

        const mappedPosDevice = await this.findActivePosDevice(posDevice.id, tx);

        await this.auditLog.record(
          {
            action: 'POS_DEVICE_CREATE',
            actorId: context.actorId,
            entityId: mappedPosDevice.id,
            entityName: 'pos_devices',
            hospitalId: mappedPosDevice.hospitalId,
            ipAddress: context.ipAddress,
            newValue: toPosDeviceResponse(mappedPosDevice),
          },
          tx,
        );

        return mappedPosDevice;
      });

      return await this.withCounters(created);
    } catch (error) {
      handlePrismaError(error, 'POS device');
    }
  }

  async update(id: string, dto: UpdatePosDeviceDto, context: ActorContext) {
    try {
      const updated = await this.posDevices.transaction(async (tx) => {
        const existing = await this.findActivePosDevice(id, tx);
        const data: Prisma.PosDeviceUpdateInput = {};
        const hospitalId = dto.hospitalId ?? existing.hospitalId;
        const code = dto.code ?? existing.code;
        // Restaurant mappings are maintained from their own screen, so only touch them when the
        // caller sends a list, or when a location change invalidates the current mappings.
        const isHospitalChanging =
          dto.hospitalId !== undefined && dto.hospitalId !== existing.hospitalId;
        const shouldSyncRestaurants = dto.restaurantIds !== undefined || isHospitalChanging;
        const restaurantIds = dto.restaurantIds !== undefined ? uniqueIds(dto.restaurantIds) : [];

        if (dto.hospitalId !== undefined) {
          await this.assertActiveHospital(dto.hospitalId, tx);
          data.hospital = {
            connect: {
              id: dto.hospitalId,
            },
          };
        }

        if (dto.code !== undefined || dto.hospitalId !== undefined) {
          await this.assertUniqueCode(hospitalId, code, id, tx);
        }

        if (dto.hostName !== undefined) {
          await this.assertUniqueHostName(dto.hostName, id, tx);
        }

        if (shouldSyncRestaurants) {
          await this.assertRestaurantsBelongToHospital(restaurantIds, hospitalId, tx);
        }

        await this.assertUsers(dto.users, id, tx);

        if (dto.code !== undefined) {
          data.code = dto.code;
        }

        if (dto.legalEntityId !== undefined && dto.legalEntityId !== existing.legalEntityId) {
          // Resending the current entity, as the form does on every save, needs no Super Admin.
          assertMayChangeLegalEntity(context);

          if (dto.legalEntityId) {
            await assertActiveLegalEntity(tx, dto.legalEntityId);
          }

          data.legalEntity = dto.legalEntityId
            ? { connect: { id: dto.legalEntityId } }
            : { disconnect: true };
        }

        if (dto.hostName !== undefined) {
          data.hostName = dto.hostName;
        }

        if (dto.isActive !== undefined) {
          data.isActive = dto.isActive;
        }

        if (dto.isInvoicePrintEnabled !== undefined) {
          data.isInvoicePrintEnabled = dto.isInvoicePrintEnabled;
        }

        if (dto.isKotPrintEnabled !== undefined) {
          data.isKotPrintEnabled = dto.isKotPrintEnabled;
        }

        if (dto.name !== undefined) {
          data.name = dto.name;
        }

        if (Object.keys(data).length > 0) {
          data.updatedBy = context.actorId;
        }

        const posDevice = Object.keys(data).length
          ? await this.posDevices.update(id, data, tx)
          : existing;

        if (shouldSyncRestaurants) {
          await this.posDevices.syncRestaurants(id, restaurantIds, context.actorId, tx);
        }
        if (dto.users !== undefined) {
          await this.posDevices.syncUsers(id, dto.users, context.actorId, tx);
        }

        // Its restaurants, or its own entity or location, may have changed.
        await assertPosEntitiesMatch(tx, { posDeviceId: id });
        // Every save fills in a counter it lacks; only a new restaurant list lets any go.
        await this.recordCounterChanges(
          await this.posDevices.syncCounters(posDevice, context.actorId, shouldSyncRestaurants, tx),
          context,
          tx,
        );

        const mappedPosDevice = await this.findActivePosDevice(posDevice.id, tx);

        await this.auditLog.record(
          {
            action:
              dto.isActive !== undefined && dto.isActive !== existing.isActive
                ? 'POS_DEVICE_STATUS_CHANGE'
                : 'POS_DEVICE_UPDATE',
            actorId: context.actorId,
            entityId: id,
            entityName: 'pos_devices',
            hospitalId: mappedPosDevice.hospitalId,
            ipAddress: context.ipAddress,
            newValue: toPosDeviceResponse(mappedPosDevice),
            oldValue: toPosDeviceResponse(existing),
          },
          tx,
        );

        return mappedPosDevice;
      });

      return await this.withCounters(updated);
    } catch (error) {
      handlePrismaError(error, 'POS device');
    }
  }

  async remove(id: string, context: ActorContext) {
    const existing = await this.findActivePosDevice(id);

    await this.posDevices.transaction(async (tx) => {
      const deletedAt = new Date();

      await this.recordCounterChanges(
        await this.posDevices.releaseCounters(id, context.actorId, tx),
        context,
        tx,
      );
      await this.posDevices.softDeleteChildren(
        id,
        {
          deletedAt,
          updatedBy: context.actorId,
        },
        tx,
      );
      await this.posDevices.update(
        id,
        {
          deletedAt,
          isActive: false,
          updatedBy: context.actorId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          action: 'POS_DEVICE_DELETE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'pos_devices',
          hospitalId: existing.hospitalId,
          ipAddress: context.ipAddress,
          oldValue: toPosDeviceResponse(existing),
        },
        tx,
      );
    });

    return { id };
  }

  private async withCounters(posDevice: PosDeviceWithRelations) {
    return toPosDeviceResponse(posDevice, await this.posDevices.findCounters([posDevice.id]));
  }

  /** Each counter a save made, linked, switched on or let go of, in the audit log. */
  private async recordCounterChanges(
    changes: CounterChange[],
    context: ActorContext,
    tx: PosDeviceClient,
  ): Promise<void> {
    for (const { after, before } of changes) {
      await this.auditLog.record(
        {
          action: before ? 'COUNTER_UPDATE' : 'COUNTER_CREATE',
          actorId: context.actorId,
          entityId: after.id,
          entityName: 'counters',
          hospitalId: after.hospitalId,
          ipAddress: context.ipAddress,
          newValue: after,
          oldValue: before ?? undefined,
        },
        tx,
      );
    }
  }

  private async assertActiveHospital(id: string, client: PosDeviceClient): Promise<void> {
    const hospital = await this.posDevices.findActiveHospital(id, client);

    if (!hospital || !hospital.isActive) {
      throw new BadRequestException('Location not found or inactive');
    }
  }

  private async assertRestaurantsBelongToHospital(
    restaurantIds: string[],
    hospitalId: string,
    client: PosDeviceClient,
  ): Promise<void> {
    if (restaurantIds.length === 0) {
      return;
    }

    const restaurants = await this.posDevices.findActiveRestaurants(
      restaurantIds,
      hospitalId,
      client,
    );

    if (restaurants.length !== restaurantIds.length) {
      throw new BadRequestException('One or more restaurants do not belong to selected location');
    }
  }

  private async assertUniqueCode(
    hospitalId: string,
    code: string,
    excludeId: string | undefined,
    client: PosDeviceClient,
  ): Promise<void> {
    const posDevice = await this.posDevices.findByCodeWithinHospital(
      hospitalId,
      code,
      excludeId,
      client,
    );

    if (posDevice) {
      throw new ConflictException('POS device code already exists for this location');
    }
  }

  private async assertUniqueHostName(
    hostName: string | undefined,
    excludeId: string | undefined,
    client: PosDeviceClient,
  ): Promise<void> {
    const normalizedHostName = hostName?.trim();

    if (!normalizedHostName) {
      return;
    }

    const posDevice = await this.posDevices.findByHostName(normalizedHostName, excludeId, client);

    if (!posDevice) {
      return;
    }

    throw new ConflictException(
      `Host name ${normalizedHostName} is already tagged to ${describeHostNameOwner(posDevice)}`,
    );
  }

  /** The users a device may list: each once, active, and not on another device with the same computer. */
  private async assertUsers(
    users: Array<{ hostName: string; userId: string }> | undefined,
    posDeviceId: string | undefined,
    client: PosDeviceClient,
  ): Promise<void> {
    if (!users?.length) return;

    const ids = users.map((user) => user.userId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException(
        'A user is listed twice. List each user once, with their computer.',
      );
    }
    const found = await client.user.count({
      where: { deletedAt: null, id: { in: ids }, status: 'ACTIVE' },
    });
    if (found !== ids.length) {
      throw new BadRequestException('One or more users were not found or are inactive.');
    }

    // A user's computer opens one POS device: otherwise typing its name could not say which.
    const elsewhere = await client.posDeviceUser.findMany({
      select: {
        hostName: true,
        posDevice: { select: { name: true } },
        user: { select: { name: true } },
        userId: true,
      },
      where: {
        posDevice: { deletedAt: null },
        userId: { in: ids },
        ...(posDeviceId ? { posDeviceId: { not: posDeviceId } } : {}),
      },
    });
    for (const user of users) {
      const clash = elsewhere.find(
        (entry) =>
          entry.userId === user.userId &&
          computerName(entry.hostName) === computerName(user.hostName),
      );
      if (clash) {
        throw new ConflictException(
          `${clash.user.name} already opens POS device ${clash.posDevice.name} on computer ${clash.hostName}. Remove them there first, or use another computer.`,
        );
      }
    }
  }

  private async findActivePosDevice(
    id: string,
    client?: PosDeviceClient,
  ): Promise<PosDeviceWithRelations> {
    const posDevice = await this.posDevices.findActiveById(id, client);

    if (!posDevice) {
      throw new NotFoundException('POS device not found');
    }

    return posDevice;
  }
}
