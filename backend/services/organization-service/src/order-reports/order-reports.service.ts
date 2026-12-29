import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ErpPostingStatus,
  OnlinePaymentStatus,
  OrderAmendmentType,
  OrderSource,
  OrderStatus,
  QrOrderStatus,
  ShiftReconciliationStatus,
  UserStatus,
  type OnlinePaymentProvider,
  type PaymentMode,
  type Prisma,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { getOrderBy, getPageMeta, getPagination } from '../common/pagination';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { lockRow } from '../common/row-lock';
import { toDateOnly, toNumber } from '../common/values';
import { billedAsOf } from '../pos/billed-as';
import { providerLabels, providersAt } from '../pos/online-payment-providers';
import { PosService } from '../pos/pos.service';
import { billFinality, countedSelect, lockBill, recountFrozen, userNames } from '../pos/shifts';
import type { CancelPosOrderDto } from '../pos/dto/pos.dto';
import type {
  CreateAmendmentDto,
  FindAmendableQueryDto,
  ListAmendmentsQueryDto,
  ListOrderReportQueryDto,
  OperatorsQueryDto,
} from './dto/order-reports.dto';
import {
  AMEND_WINDOW_MS,
  amendRefusal,
  billRefusal,
  cancelRefusal,
  referenceFor,
  reportFacts,
} from './order-report';
import { UNBILLED_GRACE_MS } from '../pos/stock-holds';

const money = (value: Prisma.Decimal | null) => (value === null ? null : toNumber(value));

// Until then a till's paid payment is its own to bill (the bill may be on its way, sent
// offline), and holds its stock.

/**
 * Paid online and owed back to the guest, not yet refunded: its bill was cancelled, or no bill
 * took it (a guest's order that could not be billed; a till's payment 15 minutes on).
 */
export const refundOwed = (now: Date): Prisma.OnlinePaymentWhereInput => ({
  OR: [
    { order: { is: { status: OrderStatus.CANCELLED } } },
    { orderId: null, qrOrder: { is: { status: QrOrderStatus.PAID_NOT_BILLED } } },
    {
      orderId: null,
      paidAt: { lt: new Date(now.valueOf() - UNBILLED_GRACE_MS) },
      qrOrder: { is: null },
    },
  ],
  refundedAt: null,
  status: OnlinePaymentStatus.PAID,
});
const dayKey = (restaurantId: string, day: Date | null) =>
  `${restaurantId}|${day?.toISOString().slice(0, 10) ?? ''}`;

const reportSelect = {
  acceptedAt: true,
  bedNumber: true,
  billedAs: true,
  billNumber: true,
  businessDate: true,
  cancelReason: true,
  cancelledAt: true,
  channel: true,
  complimentaryReason: true,
  counter: { select: { counterCode: true, counterName: true, posDeviceId: true } },
  createdBy: true,
  // A Pay later bill's payment, once a till collected it (paid from then; its mode).
  collectedAt: true,
  collectedMode: true,
  deliveredAt: true,
  discountTotal: true,
  grandTotal: true,
  gstTotal: true,
  id: true,
  isComplimentary: true,
  items: true,
  onlinePayment: { select: { paidAt: true, provider: true, refundedAt: true, status: true } },
  orderNumber: true,
  paymentMode: true,
  paymentReference: true,
  placedAt: true,
  posDeviceId: true,
  readyAt: true,
  restaurant: { select: { id: true, restaurantName: true } },
  restaurantId: true,
  roomNumber: true,
  roundOff: true,
  shiftId: true,
  status: true,
  stewardId: true,
  subtotal: true,
  tableName: true,
} satisfies Prisma.RestaurantOrderSelect;

type ReportOrder = Prisma.RestaurantOrderGetPayload<{ select: typeof reportSelect }>;

/** The gateway or card machine's confirmation, when it took the payment. */
const onlinePaidAt = (order: ReportOrder) =>
  order.onlinePayment?.status === OnlinePaymentStatus.PAID
    ? (order.onlinePayment.paidAt ?? order.placedAt)
    : null;

/**
 * Orders & Reports: every counter bill with its steps, flags and money, and the amendments
 * admins make to a bill's payment mode within 48 hours of billing. Reads are limited to the
 * user's locations by the Prisma scope.
 */
@Injectable()
export class OrderReportsService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly pos: PosService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async list(query: ListOrderReportQueryDto) {
    const { limit, page } = getPagination(query);
    const search = query.search?.trim();
    const and: Prisma.RestaurantOrderWhereInput[] = [];

    // The till it was billed at; a bill from before tills were kept, its counter's own till.
    if (query.posDeviceId) {
      and.push({
        OR: [
          { posDeviceId: query.posDeviceId },
          { counter: { posDeviceId: query.posDeviceId }, posDeviceId: null },
        ],
      });
    }
    if (query.discounted === true) and.push({ discountTotal: { gt: 0 } });
    if (query.discounted === false) {
      and.push({ OR: [{ discountTotal: null }, { discountTotal: { lte: 0 } }] });
    }
    if (search) {
      and.push({
        OR: [
          { billNumber: { contains: search, mode: 'insensitive' } },
          { orderNumber: { contains: search, mode: 'insensitive' } },
          { customerMobile: { contains: search } },
          { customerName: { contains: search, mode: 'insensitive' } },
          { employeeCode: { contains: search, mode: 'insensitive' } },
          { roomNumber: { contains: search, mode: 'insensitive' } },
          { tableName: { contains: search, mode: 'insensitive' } },
          { paymentReference: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.RestaurantOrderWhereInput = {
      AND: and,
      source: OrderSource.COUNTER,
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}),

      ...(query.operatorId ? { createdBy: query.operatorId } : {}),
      ...(query.isComplimentary !== undefined ? { isComplimentary: query.isComplimentary } : {}),
      ...(query.from || query.to
        ? {
            businessDate: {
              ...(query.from ? { gte: toDateOnly(query.from) } : {}),
              ...(query.to ? { lte: toDateOnly(query.to) } : {}),
            },
          }
        : {}),
    };
    const [orders, total] = await Promise.all([
      limit
        ? this.prisma.restaurantOrder.findMany({
            orderBy: getOrderBy(query, 'placedAt'),
            select: reportSelect,
            skip: (page - 1) * limit,
            take: limit,
            where,
          })
        : Promise.resolve([]),
      this.prisma.restaurantOrder.count({ where }),
    ]);

    return { items: await this.toRows(orders), meta: getPageMeta(page, limit, total) };
  }

  /** The page's extra facts, a query each for the whole page: tills, cashiers, kiosk, ERP. */
  private async toRows(orders: ReportOrder[]) {
    if (orders.length === 0) return [];

    const ids = orders.map((order) => order.id);
    const tillOf = (order: ReportOrder) => order.posDeviceId ?? order.counter?.posDeviceId ?? null;
    const deviceIds = [...new Set(orders.map(tillOf).filter(Boolean))] as string[];
    const shiftIds = [...new Set(orders.map((order) => order.shiftId).filter(Boolean))] as string[];
    const [devices, operators, kiosk, posted, approved] = await Promise.all([
      deviceIds.length
        ? this.prisma.posDevice.findMany({
            select: { code: true, id: true, name: true },
            where: { id: { in: deviceIds } },
          })
        : [],
      userNames(
        this.prisma,
        orders.flatMap((order) => [order.createdBy, order.stewardId]),
      ),
      Promise.all([
        this.prisma.kioskOrder.findMany({
          select: { billedOrderId: true },
          where: { billedOrderId: { in: ids } },
        }),
        this.prisma.qrOrder.findMany({
          select: { billedOrderId: true },
          where: { billedOrderId: { in: ids } },
        }),
      ]).then((lists) => lists.flat()),
      this.prisma.erpPosting.findMany({
        select: { businessDate: true, restaurantId: true },
        where: {
          OR: orders.map((order) => ({
            businessDate: order.businessDate ?? undefined,
            restaurantId: order.restaurantId,
          })),
          status: ErpPostingStatus.SUCCESS,
        },
      }),
      shiftIds.length
        ? this.prisma.shiftReconciliation.findMany({
            select: { shiftId: true },
            where: { shiftId: { in: shiftIds }, status: ShiftReconciliationStatus.APPROVED },
          })
        : [],
    ]);
    const approvedShifts = new Set(approved.map((entry) => entry.shiftId));
    const deviceById = new Map(devices.map((device) => [device.id, device]));
    const fromKiosk = new Set(kiosk.map((entry) => entry.billedOrderId));
    const sentDays = new Set(posted.map((post) => dayKey(post.restaurantId, post.businessDate)));

    return orders.map(({ billedAs, createdBy, onlinePayment, posDeviceId, ...order }) => {
      // The restaurant and the cashier as billed.
      const billed = billedAsOf({ billedAs });
      const till = tillOf({ ...order, billedAs, createdBy, onlinePayment, posDeviceId });
      const discountTotal = money(order.discountTotal) ?? 0;
      const paidOnline = onlinePaidAt({
        ...order,
        billedAs,
        createdBy,
        onlinePayment,
        posDeviceId,
      });

      return {
        ...order,
        ...reportFacts({
          ...order,
          discountTotal,
          onlinePaidAt: paidOnline,
          onlineRefundedAt: onlinePayment?.refundedAt ?? null,
        }),
        discountTotal,
        erpSent: sentDays.has(dayKey(order.restaurantId, order.businessDate)),
        grandTotal: money(order.grandTotal),
        gstTotal: money(order.gstTotal),
        onlineProvider: paidOnline ? (onlinePayment?.provider ?? null) : null,
        operatorName: billed?.cashier?.name ?? operators.get(createdBy ?? '') ?? null,
        posDevice: till ? (deviceById.get(till) ?? null) : null,
        // Billed at the till itself; a kiosk or QR order was ordered elsewhere and billed there.
        posOrder: !fromKiosk.has(order.id),
        restaurant: {
          ...order.restaurant,
          restaurantName: billed?.restaurant.restaurantName ?? order.restaurant.restaurantName,
        },
        roundOff: money(order.roundOff),
        shiftApproved: order.shiftId !== null && approvedShifts.has(order.shiftId),
        stewardAssigned: order.stewardId !== null,
        stewardName: order.stewardId ? (operators.get(order.stewardId) ?? null) : null,
        subtotal: money(order.subtotal),
      };
    });
  }

  /** Who has made bills (at the location), for the POS Operator filter. */
  async operators(query: OperatorsQueryDto) {
    const groups = await this.prisma.restaurantOrder.groupBy({
      by: ['createdBy'],
      where: {
        createdBy: { not: null },
        source: OrderSource.COUNTER,
        ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      },
    });
    // Active users only: an inactive one is offered nowhere (their bills still show their name).
    const users = await this.prisma.user.findMany({
      select: { id: true, name: true },
      where: {
        deletedAt: null,
        id: { in: groups.flatMap((group) => (group.createdBy ? [group.createdBy] : [])) },
        status: UserStatus.ACTIVE,
      },
    });

    return { items: users.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /**
   * Money owed back to guests: paid online, and either no bill took it (a QR or kiosk order that
   * could not be billed; a till's payment given up, or lost with its bill) or its bill was
   * cancelled since. Worked out from the payment and its bill (refundOwed), so nothing has to
   * remember to flag it.
   */
  async refunds(query: OperatorsQueryDto) {
    const payments = await this.prisma.onlinePayment.findMany({
      include: {
        counter: { select: { restaurant: { select: { restaurantName: true } } } },
        order: {
          select: { billNumber: true, cancelReason: true, channel: true, roomNumber: true },
        },
        qrOrder: { select: { channel: true, failureReason: true, roomNumber: true } },
      },
      orderBy: { paidAt: 'desc' },
      take: 100,
      where: {
        ...refundOwed(new Date()),
        ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      },
    });

    // Who asked for each refund waiting for approval, and who rejected one.
    const userIds = [
      ...new Set(
        payments.flatMap((payment) => [payment.refundRequestedBy, payment.refundRejectedBy]),
      ),
    ].filter(Boolean) as string[];
    const names = new Map(
      (userIds.length
        ? await this.prisma.user.findMany({
            select: { id: true, name: true },
            where: { id: { in: userIds } },
          })
        : []
      ).map((user) => [user.id, user.name]),
    );

    return {
      items: payments.map((payment) => ({
        amount: toNumber(payment.amount),
        /** Asked for and waiting for an approver (the user, 2026-12-21). */
        approval: payment.refundRequestedAt
          ? {
              at: payment.refundRequestedAt,
              by: names.get(payment.refundRequestedBy ?? '') ?? null,
              send: Boolean(payment.refundRequestSend),
            }
          : null,
        rejected: payment.refundRejectReason
          ? {
              by: names.get(payment.refundRejectedBy ?? '') ?? null,
              reason: payment.refundRejectReason,
            }
          : null,
        billNumber: payment.order?.billNumber ?? null,
        channel: payment.qrOrder?.channel ?? payment.order?.channel ?? null,
        createdAt: payment.createdAt,
        id: payment.id,
        paidAt: payment.paidAt,
        paymentReference: payment.paidReference,
        provider: payment.provider,
        reason: payment.order
          ? `Bill ${payment.order.billNumber ?? ''} was cancelled: ${payment.order.cancelReason ?? ''}`
          : (payment.qrOrder?.failureReason ?? 'Paid at the till, but no bill took it.'),
        restaurantName: payment.counter.restaurant.restaurantName,
        roomNumber: payment.qrOrder?.roomNumber ?? payment.order?.roomNumber ?? null,
      })),
    };
  }

  /**
   * Refund or Mark refunded, approved like complimentary meals (the user, 2026-12-21): whoever may
   * approve refunds (REFUND_APPROVE) does it at once; anyone else's waits for an approver.
   */
  async refundOrAsk(id: string, context: ActorContext, { send = false } = {}) {
    if (context.permissions?.includes('REFUND_APPROVE')) {
      await this.markRefunded(id, context, { send });
      return { refunded: true, requested: false };
    }

    await this.prisma.$transaction(async (tx) => {
      const payment = await this.owedUnderLock(tx, id);

      if (payment.refundRequestedAt) {
        throw new ConflictException('This refund is already waiting for approval.');
      }

      const now = new Date();
      await tx.onlinePayment.update({
        data: {
          refundRejectReason: null,
          refundRejectedBy: null,
          refundRequestSend: send,
          refundRequestedAt: now,
          refundRequestedBy: context.actorId ?? null,
        },
        where: { id },
      });
      await this.auditLog.record(
        {
          action: 'UPDATE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'online_payments',
          hospitalId: payment.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { refundRequestSend: send, refundRequestedAt: now },
          summary: `Refund of ${toNumber(payment.amount)} (${payment.provider}) sent for approval`,
        },
        tx,
      );
    });

    return { refunded: false, requested: true };
  }

  /** The approver approves a refund asked for: it is done as asked (gateway, or by hand). */
  async approveRefund(id: string, context: ActorContext) {
    const payment = await this.prisma.onlinePayment.findFirst({
      select: { refundRequestSend: true, refundRequestedAt: true },
      where: { id, refundedAt: null },
    });

    if (!payment?.refundRequestedAt) {
      throw new ConflictException('There is nothing waiting for approval on this payment.');
    }

    await this.markRefunded(id, context, { send: Boolean(payment.refundRequestSend) });
  }

  /** The approver rejects it, with why: it stays owed, and may be asked for again. */
  async rejectRefund(id: string, reason: string, context: ActorContext) {
    const found = await this.prisma.onlinePayment.findFirst({
      select: { hospitalId: true },
      where: { id },
    });

    if (!found) throw new NotFoundException('Payment not found.');

    const { count } = await this.prisma.onlinePayment.updateMany({
      data: {
        refundRejectReason: reason,
        refundRejectedBy: context.actorId ?? null,
        refundRequestSend: null,
        refundRequestedAt: null,
        refundRequestedBy: null,
      },
      where: { id, refundRequestedAt: { not: null }, refundedAt: null },
    });

    if (count === 0) {
      throw new ConflictException('There is nothing waiting for approval on this payment.');
    }

    await this.auditLog.record({
      action: 'UPDATE',
      actorId: context.actorId,
      entityId: id,
      entityName: 'online_payments',
      hospitalId: found.hospitalId,
      ipAddress: context.ipAddress,
      newValue: { refundRejectReason: reason },
      summary: `Refund rejected: ${reason}`,
    });
  }

  /** Read through the location scope, then locked and read again as still owed back. */
  private async owedUnderLock(tx: Prisma.TransactionClient, id: string) {
    const found = await tx.onlinePayment.findFirst({ select: { id: true }, where: { id } });

    if (!found) throw new NotFoundException('Payment not found.');

    await lockRow(tx, 'online_payments', id);
    const payment = await tx.onlinePayment.findFirst({
      select: { amount: true, hospitalId: true, provider: true, refundRequestedAt: true },
      where: { id, ...refundOwed(new Date()) },
    });

    if (!payment) {
      throw new ConflictException(
        'This payment is no longer owed back: a bill took it, or it is already marked refunded.',
      );
    }

    return payment;
  }

  /**
   * Refunded: the payment leaves the refund list, and a guest's QR or kiosk order says so on their
   * page. send: the gateway that took it sends the money back first (PayU, Razorpay); without it,
   * it was refunded by hand. Read first, through the location scope, so only the user's own
   * locations' payments can be refunded; then under the payment's lock, which billing with it also
   * waits on: a bill and a refund of the same money cannot both happen, nor two refunds.
   */
  async markRefunded(id: string, context: ActorContext, { send = false } = {}) {
    // ponytail: the lock is held over the gateway's call (15 s at most), so a second Refund waits
    // and then finds it refunded. Fine for an admin's button; a queue if refunds ever go in bulk.
    await this.prisma.$transaction(
      async (tx) => {
        const found = await tx.onlinePayment.findFirst({ select: { id: true }, where: { id } });

        if (!found) throw new NotFoundException('Payment not found.');

        await lockRow(tx, 'online_payments', id);
        const now = new Date();
        const payment = await tx.onlinePayment.findFirst({
          select: {
            amount: true,
            hospitalId: true,
            paidReference: true,
            provider: true,
            qrOrder: { select: { id: true } },
          },
          where: { id, ...refundOwed(now) },
        });

        if (!payment) {
          throw new ConflictException(
            'This payment is no longer owed back: a bill took it, or it is already marked refunded.',
          );
        }

        const refundId = send ? await this.sendRefund(tx, id, payment) : null;

        await tx.onlinePayment.update({
          data: { refundedAt: now, refundedBy: context.actorId ?? null },
          where: { id },
        });

        if (payment.qrOrder) {
          await tx.qrOrder.updateMany({
            data: { status: QrOrderStatus.REFUNDED },
            where: { id: payment.qrOrder.id, status: QrOrderStatus.PAID_NOT_BILLED },
          });
        }

        await this.auditLog.record(
          {
            action: 'STATUS_CHANGE',
            actorId: context.actorId,
            entityId: id,
            entityName: 'online_payments',
            hospitalId: payment.hospitalId,
            ipAddress: context.ipAddress,
            newValue: { refundedAt: now, ...(refundId ? { refundId } : {}) },
            summary: `${payment.provider} payment of ${toNumber(payment.amount)} refunded to the guest${refundId ? ` (${providerLabels[payment.provider]} refund ${refundId})` : ''}`,
          },
          tx,
        );
        // The gateway may take its 15 seconds inside this transaction.
      },
      { timeout: 30_000 },
    );
  }

  /** The gateway that took the payment, on its location's account, sends it back. */
  private async sendRefund(
    tx: Prisma.TransactionClient,
    id: string,
    payment: {
      amount: Prisma.Decimal;
      hospitalId: string;
      paidReference: string | null;
      provider: OnlinePaymentProvider;
    },
  ) {
    const gateway = (await providersAt(tx, this.config, payment.hospitalId)).get(payment.provider);
    const label = providerLabels[payment.provider];

    // Pine Labs (a card machine) is given back in cash (the user, 2026-12-10); a gateway the
    // location no longer uses, in that gateway. Both by hand, then marked.
    if (!gateway?.refund || !payment.paidReference) {
      throw new BadRequestException(
        payment.provider === 'PINELABS'
          ? 'Pine Labs payments are refunded in cash. Give it back to the guest, then mark it refunded.'
          : `${label} payments are not refunded from here. Refund it in ${label}, then mark it refunded.`,
      );
    }

    return gateway.refund({
      amount: toNumber(payment.amount),
      key: id,
      paymentId: payment.paidReference,
    });
  }

  /**
   * The POS operator rejects a guest's QR order the kitchen does not have yet (the user,
   * 2026-12-23): cancelled and refunded at once.
   */
  rejectQrOrder(id: string, context: ActorContext) {
    return this.takeBack(id, context, {
      reason: 'Rejected by the POS operator',
      sources: [OrderSource.QR],
      statuses: [OrderStatus.PLACED],
    });
  }

  /** Cancel order & refund on the order board: a QR or kiosk order not yet handed over. */
  cancelAndRefund(id: string, context: ActorContext) {
    return this.takeBack(id, context, {
      reason: 'Cancelled on the order board',
      sources: [OrderSource.QR, OrderSource.KIOSK],
      statuses: [OrderStatus.PLACED, OrderStatus.PREPARING, OrderStatus.READY],
    });
  }

  /**
   * Cancels a guest's own order as the till cancels a bill (stock back), and sends its payment
   * back without an approver. A refund the gateway refuses stays on Refunds owed.
   */
  private async takeBack(
    id: string,
    context: ActorContext,
    {
      reason,
      sources,
      statuses,
    }: { reason: string; sources: OrderSource[]; statuses: OrderStatus[] },
  ) {
    const paymentId = await this.prisma.$transaction(async (tx) => {
      const found = await tx.restaurantOrder.findFirst({
        select: { ...countedSelect, onlinePayment: { select: { id: true } } },
        where: { id, source: { in: sources } },
      });

      if (!found) throw new NotFoundException('Order not found.');

      const order = await lockBill(tx, found);
      const { status } = await tx.restaurantOrder.findUniqueOrThrow({
        select: { status: true },
        where: { id },
      });

      // Moved on (or cancelled by the guest) meanwhile: no longer this button's to take back.
      if (!statuses.includes(status)) {
        throw new ConflictException('This order was already accepted, delivered or cancelled.');
      }

      await this.pos.cancelLocked(tx, order, reason, context);

      return found.onlinePayment?.id;
    });

    if (!paymentId) return { refunded: false };

    try {
      await this.markRefunded(paymentId, context, { send: true });
      return { refunded: true };
    } catch (error) {
      return { reason: (error as Error).message, refunded: false };
    }
  }

  /** One bill with its lines, for the invoice: the POS's own, without a till. */
  bill(id: string) {
    return this.pos.detail(id);
  }

  async amendments(query: ListAmendmentsQueryDto) {
    const { limit, page } = getPagination(query);
    const search = query.search?.trim();
    const where: Prisma.OrderAmendmentWhereInput = {
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(search
        ? {
            OR: [
              { order: { billNumber: { contains: search, mode: 'insensitive' } } },
              { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
              { remarks: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      limit
        ? this.prisma.orderAmendment.findMany({
            include: { order: { select: { billNumber: true, id: true, orderNumber: true } } },
            orderBy: [{ amendedAt: 'desc' }, { id: 'desc' }],
            skip: (page - 1) * limit,
            take: limit,
            where,
          })
        : Promise.resolve([]),
      this.prisma.orderAmendment.count({ where }),
    ]);
    const names = await userNames(
      this.prisma,
      rows.map((row) => row.amendedBy),
    );

    return {
      items: rows.map((row) => {
        const before = row.oldValue as { paymentMode?: PaymentMode; paymentReference?: string };
        const after = row.newValue as { paymentMode?: PaymentMode; paymentReference?: string };

        return {
          amendedAt: row.amendedAt,
          amendedByName: row.amendedBy ? (names.get(row.amendedBy) ?? null) : null,
          billNumber: row.order.billNumber,
          fromPaymentMode: before.paymentMode ?? null,
          fromPaymentReference: before.paymentReference ?? null,
          id: row.id,
          orderId: row.order.id,
          orderNumber: row.order.orderNumber,
          remarks: row.remarks,
          toPaymentMode: after.paymentMode ?? null,
          toPaymentReference: after.paymentReference ?? null,
          type: row.type,
        };
      }),
      meta: getPageMeta(page, limit, total),
    };
  }

  /**
   * Bills of the last 48 hours with this order number (it repeats each day and per counter, so
   * there may be several) or bill number, each with why it cannot be amended, if it cannot.
   */
  async findAmendable(query: FindAmendableQueryDto) {
    const q = query.q.trim();
    const orders = await this.prisma.restaurantOrder.findMany({
      orderBy: { placedAt: 'desc' },
      select: reportSelect,
      take: 20,
      where: {
        OR: [{ billNumber: { equals: q, mode: 'insensitive' } }, { orderNumber: q }],
        placedAt: { gte: new Date(Date.now() - AMEND_WINDOW_MS) },
        source: OrderSource.COUNTER,
        ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      },
    });
    const rows = await this.toRows(orders);
    const now = new Date();

    return {
      items: rows.map((row) => ({
        ...row,
        cancelRefusal: cancelRefusal(row, now),
        refusal: billRefusal({ ...row, onlinePaid: row.online }, now),
      })),
    };
  }

  /** Changes a bill's payment mode, with remarks; the bill and its amendment in one go. */
  async amend(id: string, dto: CreateAmendmentDto, context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.restaurantOrder.findFirst({
        select: { ...reportSelect, ...countedSelect },
        where: { id, source: OrderSource.COUNTER },
      });

      if (!order) throw new NotFoundException('Bill not found.');

      // Two admins amending at once: the second sees the first's change. Locked as a cancel is
      // (pos/shifts lockBill): a Super Admin approving its shift, or its day being closed, at the
      // same moment either lands first or sees this.
      const counted = await lockBill(tx, order);
      const current = await tx.restaurantOrder.findUniqueOrThrow({
        select: { hospitalId: true, paymentMode: true, paymentReference: true, status: true },
        where: { id },
      });
      // A closed day does not stop an amendment within its 48 hours: its takings are counted
      // again below. A day sent to the ERP, or an approved shift, does.
      const { erpSent, shiftApproved } = await billFinality(tx, counted);
      const refusal = amendRefusal(
        {
          erpSent,
          isComplimentary: order.isComplimentary,
          onlinePaid: onlinePaidAt(order) !== null,
          paymentMode: current.paymentMode,
          paymentReference: current.paymentReference,
          placedAt: order.placedAt,
          shiftApproved,
          status: current.status,
        },
        dto,
        new Date(),
      );

      if (refusal) throw new ConflictException(refusal);

      const before = {
        paymentMode: current.paymentMode,
        paymentReference: current.paymentReference,
      };
      const after = {
        paymentMode: dto.paymentMode,
        paymentReference: referenceFor(dto.paymentMode, dto.paymentReference),
      };
      const remarks = dto.remarks.trim();

      await tx.restaurantOrder.update({
        data: { ...after, updatedBy: context.actorId },
        where: { id },
      });
      // Its ended shift's figures and its closed day's takings, by the new payment mode.
      await recountFrozen(tx, counted);
      const amendment = await tx.orderAmendment.create({
        data: {
          amendedBy: context.actorId,
          hospitalId: current.hospitalId,
          newValue: after,
          oldValue: before,
          orderId: id,
          remarks,
          type: OrderAmendmentType.PAYMENT_MODE,
        },
      });
      await this.auditLog.record(
        {
          action: 'AMEND',
          actorId: context.actorId,
          entityId: id,
          entityName: 'restaurant_orders',
          ipAddress: context.ipAddress,
          newValue: { ...after, remarks },
          oldValue: before,
        },
        tx,
      );

      return { id: amendment.id, orderId: id, ...after };
    });
  }

  /**
   * Cancels a bill from Order amendments, with remarks: paid by hand or online alike (money taken
   * online is then owed back, under Refunds). Within 48 hours, before its day is sent to the ERP
   * or its shift approved; unlike the till, a closed day or an ended shift does not stop it.
   */
  async cancel(id: string, dto: CancelPosOrderDto, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.restaurantOrder.findFirst({
        select: countedSelect,
        where: { id, source: OrderSource.COUNTER },
      });

      if (!found) throw new NotFoundException('Bill not found.');

      const order = await lockBill(tx, found);
      const current = await tx.restaurantOrder.findUniqueOrThrow({
        select: {
          isComplimentary: true,
          paymentMode: true,
          paymentReference: true,
          placedAt: true,
        },
        where: { id },
      });
      const { erpSent, shiftApproved } = await billFinality(tx, order);
      const refusal = cancelRefusal(
        {
          erpSent,
          isComplimentary: current.isComplimentary,
          placedAt: current.placedAt,
          shiftApproved,
          status: order.status,
        },
        new Date(),
      );

      if (refusal) throw new ConflictException(refusal);

      const remarks = dto.reason.trim();
      await this.pos.cancelLocked(tx, order, remarks, context);
      await tx.orderAmendment.create({
        data: {
          amendedBy: context.actorId,
          hospitalId: order.hospitalId,
          newValue: { status: OrderStatus.CANCELLED },
          oldValue: {
            paymentMode: current.paymentMode,
            paymentReference: current.paymentReference,
            status: order.status,
          },
          orderId: id,
          remarks,
          type: OrderAmendmentType.CANCEL,
        },
      });
    });

    return this.pos.detail(id);
  }
}
