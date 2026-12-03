import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  InventoryLocationType,
  ItemType,
  Prisma,
  StockReferenceType,
  TransferStatus,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { stockItemType } from '../common/item-classification';
import {
  getDocumentOrderBy,
  getPageMeta,
  getPagination,
  toStatusCounts,
} from '../common/pagination';
import { holdsPermission, worksAt } from '../common/permission-holders';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockRow } from '../common/row-lock';
import type { ActorContext } from '../common/request-context';
import { CreateTransferDto, CreateTransferLineDto } from './dto/create-transfer.dto';
import { ListTransfersQueryDto } from './dto/list-transfers-query.dto';
import { TransfersRepository, TransferWithRelations } from './transfers.repository';
import { optionalText, toDate, toDateOnly, toNumber } from '../common/values';
import {
  assertCanMoveStockFrom,
  assertSupportedSource,
  dispatchTransactionType,
  insufficientStockMessage,
  sourceDisplayName,
  transferItemType,
  stockBalanceKey,
  stockKey,
  toNullableDate,
  toNullableText,
  toTransferResponse,
  type PreparedTransferLine,
} from './transfers.helpers';

type TransferClient = Prisma.TransactionClient;

@Injectable()
export class TransfersService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly transfers: TransfersRepository,
    private readonly prisma: PrismaService,
  ) {}

  async list(query: ListTransfersQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.TransferWhereInput = {
      deletedAt: null,
      ...(query.destinationId ? { destinationId: query.destinationId } : {}),
      ...(query.destinationType ? { destinationType: query.destinationType } : {}),
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.sourceId ? { sourceId: query.sourceId } : {}),
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.fromDate || query.toDate
        ? {
            transferDate: {
              ...(query.fromDate ? { gte: toDate(query.fromDate) } : {}),
              ...(query.toDate ? { lte: toDate(query.toDate) } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { transferNumber: { contains: query.search, mode: 'insensitive' } },
              { remarks: { contains: query.search, mode: 'insensitive' } },
              {
                lines: {
                  some: { item: { itemCode: { contains: query.search, mode: 'insensitive' } } },
                },
              },
              {
                lines: {
                  some: { item: { itemName: { contains: query.search, mode: 'insensitive' } } },
                },
              },
            ],
          }
        : {}),
    };

    const [items, total, byStatus] = await Promise.all([
      this.transfers.findMany({
        orderBy: getDocumentOrderBy(query, 'transferNumber', 'createdAt'),
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.transfers.count({ where }),
      // Every status tab's count at once: the other filters, whichever tab is open.
      query.statusCounts
        ? this.transfers.countByStatus({ ...where, status: undefined })
        : undefined,
    ]);

    return {
      items: await this.withCreatorNames(items.map(toTransferResponse)),
      meta: {
        ...getPageMeta(page, limit, total),
        ...(byStatus ? { statusCounts: toStatusCounts(byStatus) } : {}),
      },
    };
  }

  async getById(id: string) {
    const [transfer] = await this.withCreatorNames([
      toTransferResponse(await this.findActiveTransfer(id)),
    ]);

    return transfer;
  }

  /** Adds who raised each transfer (its distributor) and the operator it is for, by name. */
  private async withCreatorNames<T extends { createdBy: string | null; receiverId: string | null }>(
    transfers: T[],
  ) {
    const ids = [
      ...new Set(transfers.flatMap((transfer) => [transfer.createdBy, transfer.receiverId])),
    ].filter((id): id is string => Boolean(id));
    const users = ids.length ? await this.transfers.findUserNames(ids) : [];
    const names = new Map(users.map((user) => [user.id, user.name]));
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);

    return transfers.map((transfer) => ({
      ...transfer,
      createdByName: nameOf(transfer.createdBy),
      receiverName: nameOf(transfer.receiverId),
    }));
  }

  /**
   * Who can be named to receive stock at a location: its active users (or those with every
   * location) who may acknowledge transfers, through a role or a grant, and are not denied it.
   */
  async receivers(hospitalId: string) {
    return this.prisma.user.findMany({
      orderBy: { name: 'asc' },
      select: { employeeCode: true, id: true, name: true },
      where: receiversAt(hospitalId),
    });
  }

  async create(dto: CreateTransferDto, context: ActorContext) {
    assertCanMoveStockFrom(dto.sourceType, 'CREATE', context.permissions);

    const created = await this.transfers.transaction(async (tx) => {
      await this.assertTransferHeader(dto, tx);
      if (
        dto.receiverId &&
        !(await tx.user.findFirst({
          select: { id: true },
          where: { ...receiversAt(dto.hospitalId), id: dto.receiverId },
        }))
      ) {
        throw new BadRequestException('Choose an operator of this location who can receive stock');
      }
      const transferDate = toDate(dto.transferDate);
      const businessDate = dto.businessDate
        ? toDateOnly(dto.businessDate)
        : toDateOnly(transferDate);
      const lines = await this.prepareLines(
        dto.items,
        dto.hospitalId,
        dto.sourceId,
        dto.sourceType,
        dto.destinationType,
        businessDate,
        tx,
      );

      const transfer = await this.transfers.create(
        {
          businessDate,
          createdBy: context.actorId,
          destinationId: dto.destinationId,
          destinationType: dto.destinationType,
          hospitalId: dto.hospitalId,
          receiverId: dto.receiverId ?? null,
          remarks: optionalText(dto.remarks),
          sourceId: dto.sourceId,
          sourceType: dto.sourceType,
          status: TransferStatus.DRAFT,
          transferDate,
          updatedBy: context.actorId,
        },
        tx,
      );

      for (const line of lines) {
        await this.transfers.createLine(
          {
            batchNumber: line.batchNumber,
            createdBy: context.actorId,
            expiryDate: line.expiryDate,
            itemId: line.itemId,
            remarks: line.remarks,
            sentQty: line.sentQty,
            transferId: transfer.id,
            updatedBy: context.actorId,
          },
          tx,
        );
      }

      const created = await this.findActiveTransfer(transfer.id, tx);
      const newValue = toTransferResponse(created);

      await this.auditLog.record(
        {
          action: 'TRANSFER_CREATE',
          actorId: context.actorId,
          entityId: created.id,
          entityName: 'transfers',
          hospitalId: created.hospitalId,
          ipAddress: context.ipAddress,
          newValue,
        },
        tx,
      );

      return newValue;
    });
    const [receiver] = created.receiverId
      ? await this.transfers.findUserNames([created.receiverId])
      : [];

    return { ...created, receiverName: receiver?.name ?? null };
  }

  async dispatch(id: string, context: ActorContext) {
    return this.transfers.transaction(async (tx) => {
      await lockRow(tx, 'transfers', id);
      const existing = await this.findActiveTransfer(id, tx);

      assertCanMoveStockFrom(existing.sourceType, 'DISPATCH', context.permissions);

      if (existing.status !== TransferStatus.DRAFT) {
        throw new BadRequestException('Only draft transfers can be dispatched');
      }

      await this.assertTransferEntitiesActive(
        {
          destinationId: existing.destinationId,
          destinationType: existing.destinationType,
          hospitalId: existing.hospitalId,
          sourceId: existing.sourceId,
          sourceType: existing.sourceType,
        },
        tx,
      );

      for (const line of existing.lines) {
        const balance = await this.findSourceBalanceForLine(
          existing.hospitalId,
          existing.sourceId,
          existing.sourceType,
          existing.destinationType,
          existing.businessDate,
          line,
          tx,
        );
        const sentQty = toNumber(line.sentQty);
        const updatedBalance = await this.transfers.decrementStockBalance(
          balance.id,
          sentQty,
          context.actorId,
          tx,
        );

        if (!updatedBalance) {
          throw new BadRequestException(
            `${line.item.itemName}: sent quantity exceeds current ${sourceDisplayName(
              existing.sourceType,
            )} available quantity`,
          );
        }

        await this.transfers.createStockLedger(
          {
            balanceAfter: toNumber(updatedBalance.availableQty),
            batchNumber: line.batchNumber,
            businessDate: existing.businessDate,
            createdBy: context.actorId,
            expiryDate: line.expiryDate,
            hospitalId: existing.hospitalId,
            itemId: line.itemId,
            itemType: stockItemType(line.item),
            locationId: existing.sourceId,
            locationType: existing.sourceType,
            qtyIn: 0,
            qtyOut: sentQty,
            referenceId: existing.id,
            referenceType: StockReferenceType.TRANSFER,
            remarks: existing.remarks,
            transactionDateTime: new Date(),
            transactionType: dispatchTransactionType(existing.sourceType, existing.destinationType),
            updatedBy: context.actorId,
          },
          tx,
        );
      }

      const dispatched = await this.transfers.update(
        id,
        {
          status: TransferStatus.PENDING_ACKNOWLEDGEMENT,
          updatedBy: context.actorId,
        },
        tx,
      );

      await this.auditLog.record(
        {
          action: 'TRANSFER_DISPATCH',
          actorId: context.actorId,
          entityId: id,
          entityName: 'transfers',
          hospitalId: dispatched.hospitalId,
          ipAddress: context.ipAddress,
          newValue: toTransferResponse(dispatched),
          oldValue: toTransferResponse(existing),
        },
        tx,
      );

      return toTransferResponse(dispatched);
    });
  }

  async cancel(id: string, context: ActorContext) {
    return this.transfers.transaction(async (tx) => {
      await lockRow(tx, 'transfers', id);
      const existing = await this.findActiveTransfer(id, tx);

      if (existing.status !== TransferStatus.DRAFT) {
        throw new BadRequestException('Only draft transfers can be cancelled');
      }

      const cancelled = await this.transfers.update(
        id,
        {
          status: TransferStatus.CANCELLED,
          updatedBy: context.actorId,
        },
        tx,
      );

      await this.auditLog.record(
        {
          action: 'TRANSFER_CANCEL',
          actorId: context.actorId,
          entityId: id,
          entityName: 'transfers',
          hospitalId: cancelled.hospitalId,
          ipAddress: context.ipAddress,
          newValue: toTransferResponse(cancelled),
          oldValue: toTransferResponse(existing),
        },
        tx,
      );

      return toTransferResponse(cancelled);
    });
  }

  private async assertTransferHeader(dto: CreateTransferDto, client: TransferClient) {
    assertSupportedSource(dto.sourceType, dto.destinationType);

    if (dto.sourceId === dto.destinationId) {
      throw new BadRequestException('Source and destination cannot be same');
    }

    await this.assertTransferEntitiesActive(dto, client);
  }

  private async assertTransferEntitiesActive(
    transfer: Pick<
      CreateTransferDto,
      'destinationId' | 'destinationType' | 'hospitalId' | 'sourceId' | 'sourceType'
    >,
    client: TransferClient,
  ) {
    assertSupportedSource(transfer.sourceType, transfer.destinationType);

    const toCounter = transfer.destinationType === InventoryLocationType.COUNTER;
    const toStore = transfer.destinationType === InventoryLocationType.STORE;

    if (
      toStore &&
      transfer.sourceType !== InventoryLocationType.RESTAURANT &&
      transfer.sourceType !== InventoryLocationType.COUNTER
    ) {
      throw new BadRequestException('Only a restaurant or a counter sends stock back to a store');
    }

    if (!toCounter && !toStore && transfer.destinationType !== InventoryLocationType.RESTAURANT) {
      throw new BadRequestException('Destination must be a restaurant, a counter or a store');
    }

    if (toCounter && transfer.sourceType === InventoryLocationType.RESTAURANT) {
      throw new BadRequestException('A restaurant sends its leftovers to another restaurant only');
    }

    const [hospital, source, restaurant] = await Promise.all([
      this.transfers.findActiveHospital(transfer.hospitalId, client),
      transfer.sourceType === InventoryLocationType.KITCHEN
        ? this.transfers.findActiveKitchen(transfer.sourceId, client)
        : transfer.sourceType === InventoryLocationType.RESTAURANT
          ? this.transfers.findActiveRestaurant(transfer.sourceId, client)
          : transfer.sourceType === InventoryLocationType.COUNTER
            ? this.transfers.findActiveCounter(transfer.sourceId, client)
            : this.transfers.findActiveStore(transfer.sourceId, client),
      toStore
        ? this.transfers.findActiveStore(transfer.destinationId, client)
        : toCounter
          ? this.transfers.findActiveCounter(transfer.destinationId, client)
          : this.transfers.findActiveRestaurant(transfer.destinationId, client),
    ]);

    if (!hospital || !hospital.isActive) {
      throw new BadRequestException('Location not found or inactive');
    }

    if (!source || !source.isActive) {
      throw new BadRequestException(
        `${sourceDisplayName(transfer.sourceType)} not found or inactive`,
      );
    }

    const destinationName = toStore ? 'Store' : toCounter ? 'Counter' : 'Restaurant';

    if (!restaurant || !restaurant.isActive) {
      throw new BadRequestException(`${destinationName} not found or inactive`);
    }

    if (source.hospitalId !== transfer.hospitalId) {
      throw new BadRequestException(
        `${sourceDisplayName(transfer.sourceType)} does not belong to selected location`,
      );
    }

    if (restaurant.hospitalId !== transfer.hospitalId) {
      throw new BadRequestException(`${destinationName} does not belong to selected location`);
    }
  }

  private async findActiveTransfer(
    id: string,
    client?: TransferClient,
  ): Promise<TransferWithRelations> {
    const transfer = await this.transfers.findActiveById(id, client);

    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    return transfer;
  }

  private async findSourceBalanceForLine(
    hospitalId: string,
    sourceId: string,
    sourceType: InventoryLocationType,
    destinationType: InventoryLocationType,
    businessDate: Date,
    line: TransferWithRelations['lines'][number],
    client: TransferClient,
  ) {
    const lineStockKey = stockBalanceKey(
      {
        batchNumber: line.batchNumber,
        expiryDate: line.expiryDate,
        itemId: line.itemId,
      },
      businessDate,
    );
    const [balance] = await this.transfers.findActiveSourceStockBalances(
      hospitalId,
      sourceId,
      sourceType,
      transferItemType(sourceType, destinationType),
      [lineStockKey],
      client,
    );

    if (!balance || toNumber(balance.availableQty) < toNumber(line.sentQty)) {
      throw new BadRequestException(
        insufficientStockMessage(
          {
            batchNumber: line.batchNumber,
            expiryDate: line.expiryDate,
            itemName: line.item.itemName,
          },
          businessDate,
          balance ? toNumber(balance.availableQty) : 0,
          toNumber(line.sentQty),
        ),
      );
    }

    return balance;
  }

  private async prepareLines(
    lines: CreateTransferLineDto[],
    hospitalId: string,
    sourceId: string,
    sourceType: InventoryLocationType,
    destinationType: InventoryLocationType,
    businessDate: Date,
    client: TransferClient,
  ): Promise<PreparedTransferLine[]> {
    const itemIds = [...new Set(lines.map((line) => line.itemId))];
    const items = await this.transfers.findItemsByIds(itemIds, client);
    const itemMap = new Map(items.map((item) => [item.id, item]));
    const expectedItemType = transferItemType(sourceType, destinationType);
    // MRP stock is kept by batch: a store's, and a restaurant's sending it back.
    const byBatch = expectedItemType === ItemType.MRP;
    const prepared = lines.map((line, index) => {
      const item = itemMap.get(line.itemId);
      const lineLabel = `Line ${index + 1}`;
      const batchNumber = toNullableText(line.batchNumber);
      const expiryDate = toNullableDate(line.expiryDate);

      if (!item) {
        throw new BadRequestException(`${lineLabel}: This item is inactive and cannot be used.`);
      }

      if (item.itemType !== expectedItemType) {
        throw new BadRequestException(
          `${lineLabel}: ${sourceDisplayName(sourceType)} transfers support only ${expectedItemType} items`,
        );
      }

      if (byBatch && !batchNumber) {
        throw new BadRequestException(`${lineLabel}: batch number is required`);
      }

      if (byBatch && !expiryDate) {
        throw new BadRequestException(`${lineLabel}: expiry date is required`);
      }

      if (!byBatch && (batchNumber || expiryDate)) {
        throw new BadRequestException(
          `${lineLabel}: READYMADE transfers must not include batch or expiry`,
        );
      }

      return {
        batchNumber,
        expiryDate,
        itemId: line.itemId,
        itemName: item.itemName,
        itemType: item.itemType,
        remarks: optionalText(line.remarks),
        sentQty: line.sentQty,
      };
    });
    const totals = new Map<string, number>();
    const lineByKey = new Map<string, PreparedTransferLine>();

    prepared.forEach((line) => {
      const key = stockKey(stockBalanceKey(line, businessDate));
      totals.set(key, (totals.get(key) ?? 0) + line.sentQty);
      lineByKey.set(key, line);
    });

    const balances = await this.transfers.findActiveSourceStockBalances(
      hospitalId,
      sourceId,
      sourceType,
      expectedItemType,
      prepared.map((line) => stockBalanceKey(line, businessDate)),
      client,
    );
    const balanceMap = new Map(balances.map((balance) => [stockKey(balance), balance]));

    for (const [key, requestedQty] of totals.entries()) {
      const balance = balanceMap.get(key);
      const line = lineByKey.get(key);

      if (!balance || toNumber(balance.availableQty) < requestedQty) {
        throw new BadRequestException(
          insufficientStockMessage(
            line!,
            businessDate,
            balance ? toNumber(balance.availableQty) : 0,
            requestedQty,
          ),
        );
      }
    }

    return prepared;
  }
}

/** Users who can be named to receive stock at a location (see TransfersService.receivers). */
export const receiversAt = (hospitalId: string): Prisma.UserWhereInput => ({
  AND: [
    {
      OR: [
        ...(worksAt(hospitalId).OR ?? []),
        { roles: { some: { deletedAt: null, role: { deletedAt: null, locationScope: 'ALL' } } } },
      ],
    },
    holdsPermission('TRANSFER_ACKNOWLEDGE'),
  ],
});
