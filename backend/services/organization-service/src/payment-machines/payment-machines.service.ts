import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import { handlePrismaError } from '../common/prisma-errors';
import type { ActorContext } from '../common/request-context';
import { openField, sealField } from '../common/field-crypto';
import { maskSecret } from '../common/values';
import { CreatePaymentMachineDto } from './dto/create-payment-machine.dto';
import { ListPaymentMachinesQueryDto } from './dto/list-payment-machines-query.dto';
import { UpdatePaymentMachineDto } from './dto/update-payment-machine.dto';
import {
  PaymentMachinesRepository,
  PaymentMachineWithRelations,
} from './payment-machines.repository';

type PaymentMachineClient = Prisma.TransactionClient;

const LOG_LIMIT = 50;

function toPaymentMachineResponse(paymentMachine: PaymentMachineWithRelations) {
  return {
    createdAt: paymentMachine.createdAt,
    deletedAt: paymentMachine.deletedAt,
    hasPinelabSecurityToken: Boolean(paymentMachine.pinelabSecurityToken),
    hospital: {
      hospitalCode: paymentMachine.hospital.hospitalCode,
      hospitalName: paymentMachine.hospital.hospitalName,
      id: paymentMachine.hospital.id,
      isActive: paymentMachine.hospital.isActive,
    },
    hospitalId: paymentMachine.hospitalId,
    id: paymentMachine.id,
    isActive: paymentMachine.isActive,
    isDefault: paymentMachine.isDefault,
    name: paymentMachine.name,
    pinelabClientId: paymentMachine.pinelabClientId,
    pinelabImei: paymentMachine.pinelabImei,
    pinelabMerchantId: paymentMachine.pinelabMerchantId,
    pinelabMerchantStorePosCode: paymentMachine.pinelabMerchantStorePosCode,
    pinelabSecurityToken: maskSecret(openField(paymentMachine.pinelabSecurityToken)),
    pinelabStoreId: paymentMachine.pinelabStoreId,
    posDevice: {
      code: paymentMachine.posDevice.code,
      id: paymentMachine.posDevice.id,
      isActive: paymentMachine.posDevice.isActive,
      name: paymentMachine.posDevice.name,
    },
    posDeviceId: paymentMachine.posDeviceId,
    primaryUpi: paymentMachine.primaryUpi,
    serialNumber: paymentMachine.serialNumber,
    updatedAt: paymentMachine.updatedAt,
  };
}

@Injectable()
export class PaymentMachinesService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly paymentMachines: PaymentMachinesRepository,
  ) {}

  async list(query: ListPaymentMachinesQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.PaymentMachineWhereInput = {
      deletedAt: null,
      hospital: {
        deletedAt: null,
      },
      posDevice: {
        deletedAt: null,
      },
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.isDefault !== undefined ? { isDefault: query.isDefault } : {}),
      ...(query.posDeviceId ? { posDeviceId: query.posDeviceId } : {}),
      ...(query.primaryUpi ? { primaryUpi: query.primaryUpi } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { serialNumber: { contains: query.search, mode: 'insensitive' } },
              { pinelabMerchantId: { contains: query.search, mode: 'insensitive' } },
              { pinelabImei: { contains: query.search, mode: 'insensitive' } },
              { hospital: { hospitalName: { contains: query.search, mode: 'insensitive' } } },
              { posDevice: { code: { contains: query.search, mode: 'insensitive' } } },
              { posDevice: { name: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.paymentMachines.findMany({
        orderBy: getOrderBy(query, 'createdAt'),
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.paymentMachines.count({ where }),
    ]);

    return {
      items: items.map(toPaymentMachineResponse),
      meta: getPageMeta(page, limit, total),
    };
  }

  async getById(id: string) {
    return toPaymentMachineResponse(await this.findActivePaymentMachine(id));
  }

  /** What was sent to the machine, newest first: its payments and the sends refused. */
  async logs(id: string) {
    await this.findActivePaymentMachine(id);
    const [payments, refused] = await Promise.all([
      this.paymentMachines.findPayments(id, LOG_LIMIT),
      this.paymentMachines.findRefused(id, LOG_LIMIT),
    ]);

    return [
      ...payments.map((payment) => ({
        amount: Number(payment.amount),
        at: payment.createdAt,
        billNumber: payment.order?.billNumber ?? null,
        error: null as string | null,
        mode: payment.paymentMode,
        reference: payment.providerRef,
        status: payment.status,
      })),
      ...refused.map((entry) => {
        const sent = (entry.newValue ?? {}) as { amount?: number; error?: string; mode?: string };

        return {
          amount: sent.amount ?? 0,
          at: entry.createdAt,
          billNumber: null,
          error: sent.error ?? null,
          mode: sent.mode ?? null,
          reference: null,
          status: 'REFUSED',
        };
      }),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, LOG_LIMIT);
  }

  async create(dto: CreatePaymentMachineDto, context: ActorContext) {
    try {
      const created = await this.paymentMachines.transaction(async (tx) => {
        await this.assertActiveHospital(dto.hospitalId, tx);
        await this.assertActivePosDevice(dto.posDeviceId, dto.hospitalId, tx);

        // The first machine of a POS device is its default without being asked (2026-12-24).
        const isDefault =
          dto.isDefault ||
          (await this.paymentMachines.countForPosDevice(dto.posDeviceId, tx)) === 0;

        if (isDefault) {
          await this.releaseCurrentDefault(dto.posDeviceId, undefined, context, tx);
        }

        const paymentMachine = await this.paymentMachines.create(
          {
            createdBy: context.actorId,
            hospitalId: dto.hospitalId,
            isActive: dto.isActive ?? true,
            isDefault,
            name: dto.name,
            pinelabClientId: dto.pinelabClientId,
            pinelabImei: dto.pinelabImei,
            pinelabMerchantId: dto.pinelabMerchantId,
            pinelabMerchantStorePosCode: dto.pinelabMerchantStorePosCode,
            pinelabSecurityToken: sealField(dto.pinelabSecurityToken),
            pinelabStoreId: dto.pinelabStoreId,
            posDeviceId: dto.posDeviceId,
            primaryUpi: dto.primaryUpi,
            serialNumber: dto.serialNumber,
            updatedBy: context.actorId,
          },
          tx,
        );

        await this.auditLog.record(
          {
            action: 'PAYMENT_MACHINE_CREATE',
            actorId: context.actorId,
            entityId: paymentMachine.id,
            entityName: 'payment_machines',
            hospitalId: paymentMachine.hospitalId,
            ipAddress: context.ipAddress,
            newValue: toPaymentMachineResponse(paymentMachine),
          },
          tx,
        );

        return paymentMachine;
      });

      return toPaymentMachineResponse(created);
    } catch (error) {
      handlePrismaError(error, 'Payment machine');
    }
  }

  async update(id: string, dto: UpdatePaymentMachineDto, context: ActorContext) {
    try {
      const updated = await this.paymentMachines.transaction(async (tx) => {
        const existing = await this.findActivePaymentMachine(id, tx);
        const hospitalId = dto.hospitalId ?? existing.hospitalId;
        const posDeviceId = dto.posDeviceId ?? existing.posDeviceId;
        const data: Prisma.PaymentMachineUpdateInput = {};

        if (dto.hospitalId !== undefined) {
          await this.assertActiveHospital(dto.hospitalId, tx);
          data.hospital = {
            connect: {
              id: dto.hospitalId,
            },
          };
        }

        if (dto.hospitalId !== undefined || dto.posDeviceId !== undefined) {
          await this.assertActivePosDevice(posDeviceId, hospitalId, tx);
        }

        if (dto.isActive !== undefined) {
          data.isActive = dto.isActive;
        }

        if (dto.isDefault !== undefined) {
          if (dto.isDefault) {
            await this.releaseCurrentDefault(posDeviceId, id, context, tx);
          }

          data.isDefault = dto.isDefault;
        } else if (dto.posDeviceId !== undefined && existing.isDefault) {
          // Moving a default machine to another POS device must not leave two defaults behind.
          await this.releaseCurrentDefault(posDeviceId, id, context, tx);
        }

        if (dto.name !== undefined) {
          data.name = dto.name;
        }

        if (dto.pinelabClientId !== undefined) {
          data.pinelabClientId = dto.pinelabClientId;
        }

        if (dto.pinelabStoreId !== undefined) {
          data.pinelabStoreId = dto.pinelabStoreId;
        }

        if (dto.pinelabImei !== undefined) {
          data.pinelabImei = dto.pinelabImei;
        }

        if (dto.pinelabMerchantId !== undefined) {
          data.pinelabMerchantId = dto.pinelabMerchantId;
        }

        if (dto.pinelabMerchantStorePosCode !== undefined) {
          data.pinelabMerchantStorePosCode = dto.pinelabMerchantStorePosCode;
        }

        if (dto.pinelabSecurityToken !== undefined) {
          data.pinelabSecurityToken = sealField(dto.pinelabSecurityToken);
        }

        if (dto.posDeviceId !== undefined) {
          data.posDevice = {
            connect: {
              id: dto.posDeviceId,
            },
          };
        }

        if (dto.primaryUpi !== undefined) {
          data.primaryUpi = dto.primaryUpi;
        }

        if (dto.serialNumber !== undefined) {
          data.serialNumber = dto.serialNumber;
        }

        if (Object.keys(data).length > 0) {
          data.updatedBy = context.actorId;
        }

        const paymentMachine = Object.keys(data).length
          ? await this.paymentMachines.update(id, data, tx)
          : existing;

        await this.auditLog.record(
          {
            action:
              dto.isActive !== undefined && dto.isActive !== existing.isActive
                ? 'PAYMENT_MACHINE_STATUS_CHANGE'
                : 'PAYMENT_MACHINE_UPDATE',
            actorId: context.actorId,
            entityId: id,
            entityName: 'payment_machines',
            hospitalId: paymentMachine.hospitalId,
            ipAddress: context.ipAddress,
            newValue: toPaymentMachineResponse(paymentMachine),
            oldValue: toPaymentMachineResponse(existing),
          },
          tx,
        );

        return paymentMachine;
      });

      return toPaymentMachineResponse(updated);
    } catch (error) {
      handlePrismaError(error, 'Payment machine');
    }
  }

  async remove(id: string, context: ActorContext) {
    const existing = await this.findActivePaymentMachine(id);

    await this.paymentMachines.transaction(async (tx) => {
      await this.paymentMachines.update(
        id,
        {
          deletedAt: new Date(),
          isActive: false,
          isDefault: false,
          updatedBy: context.actorId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          action: 'PAYMENT_MACHINE_DELETE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'payment_machines',
          hospitalId: existing.hospitalId,
          ipAddress: context.ipAddress,
          oldValue: toPaymentMachineResponse(existing),
        },
        tx,
      );
    });

    return { id };
  }

  private async assertActiveHospital(id: string, client: PaymentMachineClient): Promise<void> {
    const hospital = await this.paymentMachines.findActiveHospital(id, client);

    if (!hospital || !hospital.isActive) {
      throw new BadRequestException('Location not found or inactive');
    }
  }

  private async assertActivePosDevice(
    id: string,
    hospitalId: string,
    client: PaymentMachineClient,
  ): Promise<void> {
    const posDevice = await this.paymentMachines.findActivePosDevice(id, hospitalId, client);

    if (!posDevice) {
      throw new BadRequestException('POS device not found for selected location');
    }
  }

  /**
   * BA rule (Menu 2 validations): only one live payment machine per POS device can be the default.
   * Setting a new default demotes the previous one inside the same transaction so the grid toggle
   * behaves like a radio choice rather than failing the save.
   */
  private async releaseCurrentDefault(
    posDeviceId: string,
    excludeId: string | undefined,
    context: ActorContext,
    client: PaymentMachineClient,
  ): Promise<void> {
    const currentDefaults = await this.paymentMachines.findDefaultsForPosDevice(
      posDeviceId,
      excludeId,
      client,
    );

    for (const currentDefault of currentDefaults) {
      const demoted = await this.paymentMachines.update(
        currentDefault.id,
        {
          isDefault: false,
          updatedBy: context.actorId,
        },
        client,
      );

      await this.auditLog.record(
        {
          action: 'PAYMENT_MACHINE_DEFAULT_CHANGE',
          actorId: context.actorId,
          entityId: currentDefault.id,
          entityName: 'payment_machines',
          hospitalId: currentDefault.hospitalId,
          ipAddress: context.ipAddress,
          newValue: toPaymentMachineResponse(demoted),
          oldValue: toPaymentMachineResponse(currentDefault),
        },
        client,
      );
    }
  }

  private async findActivePaymentMachine(
    id: string,
    client?: PaymentMachineClient,
  ): Promise<PaymentMachineWithRelations> {
    const paymentMachine = await this.paymentMachines.findActiveById(id, client);

    if (!paymentMachine) {
      throw new NotFoundException('Payment machine not found');
    }

    return paymentMachine;
  }
}
