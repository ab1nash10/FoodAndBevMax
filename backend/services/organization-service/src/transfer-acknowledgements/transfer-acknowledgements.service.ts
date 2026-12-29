import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  InventoryLocationType,
  ItemType,
  Prisma,
  StockReferenceType,
  StockTransactionType,
  TransferAcknowledgementStatus,
  TransferStatus,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { itemsLabel, qty, total } from '../common/audit/audit-summary';
import { transferItemType } from '../transfers/transfers.helpers';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import type { ActorContext } from '../common/request-context';
import { lockRow } from '../common/row-lock';
import { StoreArrivals, type StoreArrival } from '../common/store-arrivals';
import {
  CreateTransferAcknowledgementDto,
  CreateTransferAcknowledgementLineDto,
} from './dto/create-transfer-acknowledgement.dto';
import { ListTransferAcknowledgementsQueryDto } from './dto/list-transfer-acknowledgements-query.dto';
import {
  TransferAcknowledgementsRepository,
  TransferAcknowledgementWithRelations,
  TransferForAcknowledgement,
} from './transfer-acknowledgements.repository';
import { optionalText, quantitiesMatch, toDate, toDateOnly, toNumber } from '../common/values';

type AcknowledgementClient = Prisma.TransactionClient;

interface PreparedAcknowledgementLine {
  acceptedQty: number;
  rejectedQty: number;
  rejectionReason?: string;
  remarks?: string;
  transferLine: TransferForAcknowledgement['lines'][number];
  /** Of the accepted quantity, what the store writes off as it reviews a return. */
  wastedQty: number;
}

function itemStockBusinessDate(itemType: ItemType, businessDate: Date): Date | null {
  return itemType === ItemType.READYMADE ? toDateOnly(businessDate) : null;
}

function getAcknowledgementStatus(
  lines: PreparedAcknowledgementLine[],
): TransferAcknowledgementStatus {
  const allAccepted = lines.every((line) =>
    quantitiesMatch(line.acceptedQty, toNumber(line.transferLine.sentQty)),
  );
  const allRejected = lines.every((line) =>
    quantitiesMatch(line.rejectedQty, toNumber(line.transferLine.sentQty)),
  );

  if (allAccepted) {
    return TransferAcknowledgementStatus.ACCEPTED_FULL;
  }

  if (allRejected) {
    return TransferAcknowledgementStatus.REJECTED_FULL;
  }

  return TransferAcknowledgementStatus.ACCEPTED_PARTIAL;
}

function toAcknowledgementResponse(acknowledgement: TransferAcknowledgementWithRelations) {
  return {
    acknowledgementDate: acknowledgement.acknowledgementDate,
    createdAt: acknowledgement.createdAt,
    deletedAt: acknowledgement.deletedAt,
    hospital: acknowledgement.hospital,
    hospitalId: acknowledgement.hospitalId,
    id: acknowledgement.id,
    lines: acknowledgement.lines.map((line) => ({
      acceptedQty: toNumber(line.acceptedQty),
      batchNumber: line.batchNumber,
      createdAt: line.createdAt,
      expiryDate: line.expiryDate,
      id: line.id,
      item: { ...line.item, itemName: line.transferLine?.itemName ?? line.item?.itemName },
      itemId: line.itemId,
      rejectedQty: toNumber(line.rejectedQty),
      rejectionReason: line.rejectionReason,
      remarks: line.remarks,
      sentQty: toNumber(line.sentQty),
      transferLineId: line.transferLineId,
      updatedAt: line.updatedAt,
    })),
    remarks: acknowledgement.remarks,
    status: acknowledgement.status,
    transfer: {
      businessDate: acknowledgement.transfer.businessDate,
      destinationId: acknowledgement.transfer.destinationId,
      destinationType: acknowledgement.transfer.destinationType,
      id: acknowledgement.transfer.id,
      sourceId: acknowledgement.transfer.sourceId,
      sourceType: acknowledgement.transfer.sourceType,
      status: acknowledgement.transfer.status,
      transferDate: acknowledgement.transfer.transferDate,
      transferNumber: acknowledgement.transfer.transferNumber,
    },
    transferId: acknowledgement.transferId,
    updatedAt: acknowledgement.updatedAt,
  };
}

@Injectable()
export class TransferAcknowledgementsService {
  constructor(
    private readonly acknowledgements: TransferAcknowledgementsRepository,
    private readonly auditLog: AuditLogService,
    private readonly arrivals: StoreArrivals,
  ) {}

  async list(query: ListTransferAcknowledgementsQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.TransferAcknowledgementWhereInput = {
      deletedAt: null,
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.transferId ? { transferId: query.transferId } : {}),
      ...(query.fromDate || query.toDate
        ? {
            acknowledgementDate: {
              ...(query.fromDate ? { gte: toDate(query.fromDate) } : {}),
              ...(query.toDate ? { lte: toDate(query.toDate) } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { remarks: { contains: query.search, mode: 'insensitive' } },
              { transfer: { transferNumber: { contains: query.search, mode: 'insensitive' } } },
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

    const [items, total] = await Promise.all([
      this.acknowledgements.findMany({
        orderBy: getOrderBy(query, 'createdAt'),
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.acknowledgements.count({ where }),
    ]);

    return {
      items: items.map(toAcknowledgementResponse),
      meta: getPageMeta(page, limit, total),
    };
  }

  async getById(id: string) {
    return toAcknowledgementResponse(await this.findActiveAcknowledgement(id));
  }

  async create(dto: CreateTransferAcknowledgementDto, context: ActorContext) {
    const arrivals: StoreArrival[] = [];
    const created = await this.acknowledgements
      .transaction(async (tx) => {
        // The transfer's lock, as its recall takes: received or recalled, never both.
        await lockRow(tx, 'transfers', dto.transferId);
        const transfer = await this.findTransferForAcknowledgement(dto.transferId, tx, context);
        const existing = await this.acknowledgements.findExistingForTransfer(dto.transferId, tx);

        if (existing) {
          throw new BadRequestException('Transfer has already been acknowledged');
        }

        const lines = this.prepareLines(dto.items, transfer);
        const status = getAcknowledgementStatus(lines);

        // A delivery is taken whole or refused whole (the user, 2026-12-23). Only a return the
        // store counts in may come up short.
        if (
          status === TransferAcknowledgementStatus.ACCEPTED_PARTIAL &&
          transfer.destinationType !== InventoryLocationType.STORE
        ) {
          throw new BadRequestException('Accept the whole transfer or reject the whole transfer');
        }

        const acknowledgement = await this.acknowledgements.create(
          {
            createdBy: context.actorId,
            hospitalId: transfer.hospitalId,
            remarks: optionalText(dto.remarks),
            status,
            transferId: transfer.id,
            updatedBy: context.actorId,
          },
          tx,
        );

        for (const line of lines) {
          await this.acknowledgements.createLine(
            {
              acceptedQty: line.acceptedQty,
              acknowledgementId: acknowledgement.id,
              batchNumber: line.transferLine.batchNumber,
              createdBy: context.actorId,
              expiryDate: line.transferLine.expiryDate,
              itemId: line.transferLine.itemId,
              rejectedQty: line.rejectedQty,
              rejectionReason: line.rejectionReason,
              remarks: line.remarks,
              sentQty: toNumber(line.transferLine.sentQty),
              transferLineId: line.transferLine.id,
              updatedBy: context.actorId,
            },
            tx,
          );

          await this.acknowledgements.updateTransferLine(
            line.transferLine.id,
            {
              acceptedQty: line.acceptedQty,
              rejectedQty: line.rejectedQty,
              rejectionReason: line.rejectionReason,
              updatedBy: context.actorId,
              wastedQty: line.wastedQty,
            },
            tx,
          );

          await this.postAcceptedStock(transfer, acknowledgement.id, line, context, tx);
          await this.postWastage(transfer, acknowledgement.id, line, context, tx);
          await this.postRejectedReturn(transfer, acknowledgement.id, line, context, tx);

          // A return counted into the store, or a refused delivery going back to it.
          const store =
            transfer.destinationType === InventoryLocationType.STORE &&
            line.acceptedQty > line.wastedQty
              ? transfer.destinationId
              : transfer.sourceType === InventoryLocationType.STORE && line.rejectedQty > 0
                ? transfer.sourceId
                : null;
          if (store && line.transferLine.batchNumber) {
            arrivals.push({
              batchNumber: line.transferLine.batchNumber,
              itemId: line.transferLine.itemId,
              storeId: store,
            });
          }
        }

        await this.acknowledgements.updateTransfer(
          transfer.id,
          {
            status: TransferStatus.ACKNOWLEDGED,
            updatedBy: context.actorId,
          },
          tx,
        );

        const created = await this.findActiveAcknowledgement(acknowledgement.id, tx);
        const newValue = toAcknowledgementResponse(created);

        const wasted = new Map(lines.map((line) => [line.transferLine.id, line.wastedQty]));
        const auditLines = created.lines.map((line) => ({
          acceptedQty: toNumber(line.acceptedQty),
          batchNumber: line.batchNumber,
          itemId: line.itemId,
          itemName: line.item?.itemName,
          rejectedQty: toNumber(line.rejectedQty),
          rejectionReason: line.rejectionReason,
          sentQty: toNumber(line.sentQty),
          wastedQty: wasted.get(line.transferLineId) ?? 0,
        }));
        const rejected = total(auditLines.map((line) => line.rejectedQty));
        const wastage = total(auditLines.map((line) => line.wastedQty));

        // Recorded on the transfer, so the transfer's history shows how it was received.
        await this.auditLog.record(
          {
            action: 'TRANSFER_ACKNOWLEDGE',
            actorId: context.actorId,
            entityId: transfer.id,
            entityName: 'transfers',
            hospitalId: acknowledgement.hospitalId,
            ipAddress: context.ipAddress,
            locationId: transfer.destinationId,
            newValue: {
              acknowledgementId: created.id,
              lines: auditLines,
              outcome: created.status,
              transferNumber: created.transfer.transferNumber,
            },
            summary: `${created.status}: accepted ${qty(total(auditLines.map((line) => line.acceptedQty)))} of ${qty(total(auditLines.map((line) => line.sentQty)))} ${itemsLabel(auditLines)}${rejected > 0 ? ` (${qty(rejected)} rejected)` : ''}${wastage > 0 ? ` (${qty(wastage)} wastage)` : ''}`,
          },
          tx,
        );

        return newValue;
      })
      .catch((error: unknown) => {
        // Two people receiving at once: the second one hits the unique transfer, not the check above.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new BadRequestException('Transfer has already been acknowledged');
        }

        throw error;
      });

    await this.arrivals.arrived(arrivals);

    return created;
  }

  private async findActiveAcknowledgement(
    id: string,
    client?: AcknowledgementClient,
  ): Promise<TransferAcknowledgementWithRelations> {
    const acknowledgement = await this.acknowledgements.findActiveById(id, client);

    if (!acknowledgement) {
      throw new NotFoundException('Transfer acknowledgement not found');
    }

    return acknowledgement;
  }

  private async findTransferForAcknowledgement(
    transferId: string,
    client: AcknowledgementClient,
    context: ActorContext,
  ): Promise<TransferForAcknowledgement> {
    const transfer = await this.acknowledgements.findActiveTransfer(transferId, client);

    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    if (transfer.status !== TransferStatus.PENDING_ACKNOWLEDGEMENT) {
      throw new BadRequestException('Only pending transfers can be acknowledged');
    }

    const toStore = transfer.destinationType === InventoryLocationType.STORE;

    // A counter only ever sends stock back to its store.
    if (transfer.sourceType === InventoryLocationType.COUNTER && !toStore) {
      throw new BadRequestException('A counter sends stock back to its store only');
    }

    if (
      !toStore &&
      transfer.destinationType !== InventoryLocationType.RESTAURANT &&
      transfer.destinationType !== InventoryLocationType.COUNTER
    ) {
      throw new BadRequestException(
        'Transfer destination must be a restaurant, a counter or a store',
      );
    }

    if (
      transfer.receiverId &&
      transfer.receiverId !== context.actorId &&
      !context.roles?.includes('Super Admin')
    ) {
      const [receiver] = await client.user.findMany({
        select: { name: true },
        where: { id: transfer.receiverId },
      });
      throw new ForbiddenException(
        `Only ${receiver?.name ?? 'the operator it was sent to'}, the operator it was sent to, can acknowledge it`,
      );
    }

    // A cashier receives at their counter, restaurant staff take another restaurant's leftovers;
    // every other restaurant receipt stays with TRANSFER_ACKNOWLEDGE.
    const permissions = context.permissions ?? [];
    // The store counts a restaurant's return in: store staff who post goods into stock.
    const mayReceive = toStore
      ? permissions.includes('GRN_POST')
      : permissions.includes('TRANSFER_ACKNOWLEDGE') ||
        (transfer.destinationType === InventoryLocationType.COUNTER &&
          permissions.includes('COUNTER_STOCK_RECEIVE')) ||
        (transfer.sourceType === InventoryLocationType.RESTAURANT &&
          permissions.includes('RESTAURANT_TRANSFER_RECEIVE'));

    if (!mayReceive) {
      throw new ForbiddenException('You do not have permission to receive this transfer.');
    }

    return transfer;
  }

  private prepareLines(
    dtoLines: CreateTransferAcknowledgementLineDto[],
    transfer: TransferForAcknowledgement,
  ): PreparedAcknowledgementLine[] {
    const transferLineMap = new Map(transfer.lines.map((line) => [line.id, line]));
    const dtoLineIds = new Set(dtoLines.map((line) => line.transferLineId));

    if (dtoLineIds.size !== dtoLines.length) {
      throw new BadRequestException('Duplicate acknowledgement lines are not allowed');
    }

    if (dtoLineIds.size !== transfer.lines.length) {
      throw new BadRequestException('All transfer lines must be acknowledged');
    }

    return dtoLines.map((dtoLine, index) => {
      const transferLine = transferLineMap.get(dtoLine.transferLineId);
      const lineLabel = `Line ${index + 1}`;

      if (!transferLine) {
        throw new BadRequestException(`${lineLabel}: transfer line does not belong to transfer`);
      }

      if (dtoLine.itemId && dtoLine.itemId !== transferLine.itemId) {
        throw new BadRequestException(`${lineLabel}: item does not match transfer line`);
      }

      if (dtoLine.batchNumber && dtoLine.batchNumber.trim() !== transferLine.batchNumber) {
        throw new BadRequestException(`${lineLabel}: batch does not match transfer line`);
      }

      if (
        dtoLine.expiryDate &&
        (!transferLine.expiryDate ||
          toDateOnly(dtoLine.expiryDate).getTime() !==
            toDateOnly(transferLine.expiryDate).getTime())
      ) {
        throw new BadRequestException(`${lineLabel}: expiry date does not match transfer line`);
      }

      if (
        dtoLine.sentQty !== undefined &&
        !quantitiesMatch(dtoLine.sentQty, toNumber(transferLine.sentQty))
      ) {
        throw new BadRequestException(`${lineLabel}: sent quantity does not match transfer line`);
      }

      if (
        !quantitiesMatch(dtoLine.acceptedQty + dtoLine.rejectedQty, toNumber(transferLine.sentQty))
      ) {
        throw new BadRequestException(
          `${lineLabel}: accepted plus rejected quantity must equal sent quantity`,
        );
      }

      if (dtoLine.rejectedQty > 0 && !optionalText(dtoLine.rejectionReason)) {
        throw new BadRequestException(`${lineLabel}: rejection reason is required`);
      }

      const wastedQty = dtoLine.wastedQty ?? 0;

      if (wastedQty > 0 && transfer.destinationType !== InventoryLocationType.STORE) {
        throw new BadRequestException(`${lineLabel}: only a return to the store has wastage`);
      }

      if (wastedQty > dtoLine.acceptedQty) {
        throw new BadRequestException(
          `${lineLabel}: wastage cannot be more than the quantity received`,
        );
      }

      return {
        acceptedQty: dtoLine.acceptedQty,
        rejectedQty: dtoLine.rejectedQty,
        rejectionReason: optionalText(dtoLine.rejectionReason),
        remarks: optionalText(dtoLine.remarks),
        transferLine,
        wastedQty,
      };
    });
  }

  private async postAcceptedStock(
    transfer: TransferForAcknowledgement,
    acknowledgementId: string,
    line: PreparedAcknowledgementLine,
    context: ActorContext,
    client: AcknowledgementClient,
  ): Promise<void> {
    if (line.acceptedQty <= 0) {
      return;
    }

    const balance = await this.acknowledgements.upsertStockBalance(
      {
        actorId: context.actorId,
        batchNumber: line.transferLine.batchNumber,
        businessDate: itemStockBusinessDate(
          transferItemType(transfer.sourceType, transfer.destinationType),
          transfer.businessDate,
        ),
        expiryDate: line.transferLine.expiryDate,
        hospitalId: transfer.hospitalId,
        itemId: line.transferLine.itemId,
        itemType: transferItemType(transfer.sourceType, transfer.destinationType),
        locationId: transfer.destinationId,
        locationType: transfer.destinationType,
        quantity: line.acceptedQty,
      },
      client,
    );

    await this.acknowledgements.createStockLedger(
      {
        balanceAfter: toNumber(balance.availableQty),
        batchNumber: line.transferLine.batchNumber,
        businessDate: transfer.businessDate,
        createdBy: context.actorId,
        expiryDate: line.transferLine.expiryDate,
        hospitalId: transfer.hospitalId,
        itemId: line.transferLine.itemId,
        itemType: transferItemType(transfer.sourceType, transfer.destinationType),
        locationId: transfer.destinationId,
        locationType: transfer.destinationType,
        qtyIn: line.acceptedQty,
        qtyOut: 0,
        referenceId: acknowledgementId,
        referenceType: StockReferenceType.TRANSFER_ACKNOWLEDGEMENT,
        remarks: line.remarks,
        transactionDateTime: new Date(),
        transactionType:
          transfer.destinationType === InventoryLocationType.COUNTER
            ? StockTransactionType.COUNTER_RECEIVE_IN
            : transfer.destinationType === InventoryLocationType.STORE
              ? StockTransactionType.STORE_RETURN_IN
              : StockTransactionType.RESTAURANT_TRANSFER_IN,
        updatedBy: context.actorId,
      },
      client,
    );
  }

  /** A return's wastage: written off the store's batch it has just been received into. */
  private async postWastage(
    transfer: TransferForAcknowledgement,
    acknowledgementId: string,
    line: PreparedAcknowledgementLine,
    context: ActorContext,
    client: AcknowledgementClient,
  ): Promise<void> {
    if (line.wastedQty <= 0) return;

    const stock = {
      batchNumber: line.transferLine.batchNumber,
      expiryDate: line.transferLine.expiryDate,
      hospitalId: transfer.hospitalId,
      itemId: line.transferLine.itemId,
      itemType: ItemType.MRP,
      locationId: transfer.destinationId,
      locationType: transfer.destinationType,
    };
    // The row is this transaction's (postAcceptedStock), holding at least what it just received.
    const balance = await this.acknowledgements.upsertStockBalance(
      { ...stock, actorId: context.actorId, businessDate: null, quantity: -line.wastedQty },
      client,
    );

    await this.acknowledgements.createStockLedger(
      {
        ...stock,
        balanceAfter: toNumber(balance.availableQty),
        businessDate: transfer.businessDate,
        createdBy: context.actorId,
        qtyIn: 0,
        qtyOut: line.wastedQty,
        referenceId: acknowledgementId,
        referenceType: StockReferenceType.TRANSFER_ACKNOWLEDGEMENT,
        remarks: `Wastage in return ${transfer.transferNumber}`,
        transactionDateTime: new Date(),
        transactionType: StockTransactionType.DISCARD_OUT,
        updatedBy: context.actorId,
      },
      client,
    );
  }

  private async postRejectedReturn(
    transfer: TransferForAcknowledgement,
    acknowledgementId: string,
    line: PreparedAcknowledgementLine,
    context: ActorContext,
    client: AcknowledgementClient,
  ): Promise<void> {
    if (line.rejectedQty <= 0) {
      return;
    }

    const balance = await this.acknowledgements.upsertStockBalance(
      {
        actorId: context.actorId,
        batchNumber: line.transferLine.batchNumber,
        businessDate: itemStockBusinessDate(
          transferItemType(transfer.sourceType, transfer.destinationType),
          transfer.businessDate,
        ),
        expiryDate: line.transferLine.expiryDate,
        hospitalId: transfer.hospitalId,
        itemId: line.transferLine.itemId,
        itemType: transferItemType(transfer.sourceType, transfer.destinationType),
        locationId: transfer.sourceId,
        locationType: transfer.sourceType,
        quantity: line.rejectedQty,
      },
      client,
    );

    await this.acknowledgements.createStockLedger(
      {
        balanceAfter: toNumber(balance.availableQty),
        batchNumber: line.transferLine.batchNumber,
        businessDate: transfer.businessDate,
        createdBy: context.actorId,
        expiryDate: line.transferLine.expiryDate,
        hospitalId: transfer.hospitalId,
        itemId: line.transferLine.itemId,
        itemType: transferItemType(transfer.sourceType, transfer.destinationType),
        locationId: transfer.sourceId,
        locationType: transfer.sourceType,
        qtyIn: line.rejectedQty,
        qtyOut: 0,
        referenceId: acknowledgementId,
        referenceType: StockReferenceType.TRANSFER_ACKNOWLEDGEMENT,
        remarks: line.rejectionReason,
        transactionDateTime: new Date(),
        transactionType: StockTransactionType.TRANSFER_REJECTED_RETURN_IN,
        updatedBy: context.actorId,
      },
      client,
    );
  }
}
