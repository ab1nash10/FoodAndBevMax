import { randomUUID } from 'node:crypto';
import { logger } from '@aahar/logging';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OnlinePaymentProvider,
  OnlinePaymentStatus,
  OrderStatus,
  PaymentMode,
  type OnlinePayment,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { optionalText, toNumber } from '../common/values';
import type { StartOnlinePaymentDto } from './dto/pos.dto';
import {
  billModeOf,
  findCardMachine,
  providersAt,
  pinelabs,
  plutusBaseUrl,
  providerLabels,
  type PaymentProvider,
} from './online-payment-providers';
import { PosService } from './pos.service';
import { confirmStaffDiscount } from './staff-discount-confirm';

/**
 * A waiting payment is given up (cancelled) this long after it started, on every screen and
 * gateway (the user, 2026-11-26); the screens check it every 5 s, then every 10 s, until then.
 */
export const PAYMENT_WINDOW_MS = 3 * 60_000;
/** The server's backup leaves a till payment to its till this much longer (its own cancel). */
const TILL_GRACE_MS = 30_000;
/** One the backup cannot settle (its gateway refusing it, say) stops being tried after this. */
const ABANDONED_WINDOW_MS = 24 * 60 * 60_000;

function toView(payment: OnlinePayment) {
  return {
    amount: toNumber(payment.amount),
    id: payment.id,
    // Pine Labs' PTRN: a machine set to fetch by hand shows the amount once the cashier types it.
    machineReference:
      payment.provider === OnlinePaymentProvider.PINELABS ? payment.providerRef : null,
    paidReference: payment.paidReference,
    // The bill made with it is in this mode.
    paymentMode: billModeOf(payment),
    paymentUrl: payment.paymentUrl,
    provider: payment.provider,
    status: payment.status,
  };
}

/**
 * Payments taken online at the till: UPI through Razorpay or PayU as the cashier picks, or a card
 * on the counter's Pine Labs machine. The amount is the bill's, priced here from the menu; the
 * till shows the provider's link as a QR (or the machine shows the amount) and checks it until
 * paid, then bills with it (PosService.createOrder takes it once, for that amount only).
 */
@Injectable()
export class OnlinePaymentsService {
  /** Pine Labs' Plutus Cloud API; unset, card machines are not offered. */
  private readonly plutusUrl: string;

  constructor(
    private readonly config: ConfigService,
    private readonly pos: PosService,
    private readonly prisma: PrismaService,
    private readonly auditLog?: AuditLogService,
  ) {
    this.plutusUrl = plutusBaseUrl(config);
  }

  /** The UPI gateway the counter's location offers (its Online Payment Option), if set up. */
  async available(counterId: string) {
    const counter = await this.pos.findCounter(counterId);

    return [...(await this.providersAt(counter.hospitalId)).keys()];
  }

  private providersAt(
    hospitalId: string,
  ): Promise<Map<OnlinePayment['provider'], PaymentProvider>> {
    return providersAt(this.prisma, this.config, hospitalId);
  }

  /** The counter's Pine Labs card machine the till offers for cards, or null when it has none. */
  async cardMachine(counterId: string) {
    const machine = await this.findCardMachine({ counterId });

    return machine ? { name: machine.name } : null;
  }

  /**
   * returnUrl: where a guest paying on their own phone comes back to (QR orders). embedded: paid
   * in the provider's checkout on the guest's page instead of a link page (Razorpay).
   */
  async start(
    dto: StartOnlinePaymentDto,
    context: ActorContext,
    returnUrl?: string,
    embedded = false,
  ) {
    const machine =
      dto.provider === 'PINELABS' && this.plutusUrl
        ? await this.findCardMachine({ counterId: dto.counterId })
        : null;
    const counter = await this.pos.findCounter(dto.counterId);
    // On the machine: a card, unless the till asked for its UPI QR.
    const machineMode = dto.paymentMode === PaymentMode.UPI ? PaymentMode.UPI : PaymentMode.CARD;
    const provider = machine
      ? pinelabs(this.plutusUrl, machine, machineMode)
      : (await this.providersAt(counter.hospitalId)).get(dto.provider);

    if (dto.provider === 'PINELABS' && this.plutusUrl && !machine) {
      throw new BadRequestException(
        'This counter has no Pine Labs card machine. Add its Pine Labs details under POS & Payment Machines.',
      );
    }

    if (!provider) {
      throw new BadRequestException(
        dto.provider === 'PINELABS'
          ? 'Pine Labs is not set up here.'
          : `${providerLabels[dto.provider]} is not set up for this location. Pick it as the location's Online Payment Option, with its keys.`,
      );
    }

    // A Pay later bill's payment is for its own total; any other, the bill priced here now.
    const { discountTotal, grandTotal } = dto.orderId
      ? await this.dueTotal(dto.orderId, counter.hospitalId)
      : await this.pos.quoteBill(counter, { ...dto, channel: dto.channel!, lines: dto.lines! });

    // Checked, not used up: the bill made once it is paid uses it (PosService.billOrder).
    if (discountTotal > 0 && context.actorId && dto.employeeCode) {
      await confirmStaffDiscount(
        this.prisma,
        {
          employeeCode: dto.employeeCode.trim(),
          restaurantId: counter.restaurantId,
          token: dto.employeeToken,
        },
        false,
      );
    }

    if (grandTotal <= 0) {
      throw new BadRequestException('There is nothing to pay on this bill.');
    }

    const id = randomUUID();
    const customer = {
      mobile: optionalText(dto.customerMobile) ?? null,
      name: optionalText(dto.customerName) ?? null,
    };
    const link = await provider.create({
      amount: grandTotal,
      customer,
      description: `${counter.restaurant.restaurantName} · ${counter.counterName}`,
      embedded,
      reference: id,
      returnUrl,
    });

    const created = toView(
      await this.prisma.onlinePayment.create({
        data: {
          amount: grandTotal,
          counterId: counter.id,
          createdBy: context.actorId ?? null,
          customerMobile: customer.mobile,
          customerName: customer.name,
          hospitalId: counter.hospitalId,
          id,
          paymentMachineId: machine?.id ?? null,
          paymentMode: machine ? machineMode : null,
          paymentUrl: link.paymentUrl,
          provider: dto.provider,
          providerRef: link.providerRef,
        },
      }),
    );

    void this.auditLog?.record({
      action: 'CREATE',
      actorId: context.actorId,
      entityId: id,
      entityName: 'online_payments',
      hospitalId: counter.hospitalId,
      newValue: {
        amount: grandTotal,
        counterId: counter.id,
        provider: created.provider,
        status: created.status,
      },
      summary: `${created.provider} payment of ${grandTotal} started`,
    });

    return created;
  }

  /** A Pay later bill's total, while its payment is still due at this location. */
  private async dueTotal(orderId: string, hospitalId: string) {
    const bill = await this.prisma.restaurantOrder.findFirst({
      select: {
        collectedAt: true,
        grandTotal: true,
        hospitalId: true,
        paymentMode: true,
        status: true,
      },
      where: { id: orderId },
    });

    if (
      !bill ||
      bill.paymentMode !== PaymentMode.PAY_LATER ||
      bill.collectedAt ||
      bill.status === OrderStatus.CANCELLED ||
      bill.hospitalId !== hospitalId
    ) {
      throw new ConflictException('This bill has no payment due at this location.');
    }

    return { discountTotal: 0, grandTotal: toNumber(bill.grandTotal ?? 0) };
  }

  /** Asks the provider while it is pending; paid or closed, it is settled for good. */
  async check(id: string) {
    const payment = await this.find(id);
    const provider = await this.providerFor(payment);

    if (payment.status !== OnlinePaymentStatus.PENDING || !provider) {
      return toView(payment);
    }

    const state = await provider.read(payment.providerRef);

    if (!state.paid && !state.closed) {
      return toView(payment);
    }

    // Only a pending one moves: two tills checking at once settle it the same way, once.
    const settled = await this.prisma.onlinePayment.updateMany({
      data: state.paid
        ? { paidAt: new Date(), paidReference: state.reference, status: OnlinePaymentStatus.PAID }
        : { status: OnlinePaymentStatus.EXPIRED },
      where: { id, status: OnlinePaymentStatus.PENDING },
    });

    if (settled.count === 1) {
      this.recordStatusChange(
        payment,
        state.paid ? OnlinePaymentStatus.PAID : OnlinePaymentStatus.EXPIRED,
      );
    }

    return toView(await this.find(id));
  }

  /** Lets an unpaid one go. If the guest paid meanwhile, it comes back PAID for the till to bill. */
  async cancel(id: string) {
    const checked = await this.check(id);

    if (checked.status !== OnlinePaymentStatus.PENDING) {
      return checked;
    }

    const payment = await this.find(id);

    try {
      await (
        await this.providerFor(payment)
      )?.cancel(payment.providerRef, toNumber(payment.amount));
    } catch {
      // Refused (paid a moment ago, say): what the provider says now decides.
      return this.check(id);
    }

    const cancelled = await this.prisma.onlinePayment.updateMany({
      data: { status: OnlinePaymentStatus.CANCELLED },
      where: { id, status: OnlinePaymentStatus.PENDING },
    });

    if (cancelled.count === 1) {
      this.recordStatusChange(payment, OnlinePaymentStatus.CANCELLED);
    }

    return toView(await this.find(id));
  }

  /**
   * The till's server backup: a till payment still waiting 30 s past its 3 minutes (its till was
   * closed, reloaded or lost before its own cancel) is cancelled, after a last check. Found paid,
   * no till billed it: it is kept as paid and flagged for a refund. QR and kiosk orders' payments
   * are QrOrdersService.sweep's, which calls this on each run. The oldest first, 20 per run.
   */
  async cancelAbandoned(now = Date.now()) {
    const waiting = await this.prisma.onlinePayment.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true },
      take: 20,
      where: {
        createdAt: {
          gte: new Date(now - ABANDONED_WINDOW_MS),
          lt: new Date(now - PAYMENT_WINDOW_MS - TILL_GRACE_MS),
        },
        qrOrder: { is: null },
        status: OnlinePaymentStatus.PENDING,
      },
    });

    for (const { id } of waiting) {
      try {
        const settled = await this.cancel(id);

        if (settled.status === OnlinePaymentStatus.PAID) {
          const payment = await this.find(id);
          void this.auditLog?.record({
            action: 'STATUS_CHANGE',
            entityId: id,
            entityName: 'online_payments',
            hospitalId: payment.hospitalId,
            newValue: { status: OnlinePaymentStatus.PAID },
            oldValue: { status: OnlinePaymentStatus.PENDING },
            summary: `${payment.provider} payment of ${toNumber(payment.amount)} paid, but no till billed it: refund it`,
          });
        }
      } catch (error) {
        logger.warn({ err: error, onlinePaymentId: id }, 'online_payment_abandon_failed');
      }
    }
  }

  /**
   * A cancelled payment asked again (QrOrdersService's sweep, for Razorpay orders): Razorpay has
   * no cancel for an order, so its checkout can still take a payment after AAHAR let it go.
   * Found paid, it is PAID, on no bill, and flagged for a refund. True when this call moved it.
   */
  async paidAfterCancel(id: string) {
    const payment = await this.find(id);
    const provider = await this.providerFor(payment);

    if (payment.status !== OnlinePaymentStatus.CANCELLED || !provider) return false;

    const state = await provider.read(payment.providerRef);

    if (!state.paid) return false;

    const { count } = await this.prisma.onlinePayment.updateMany({
      data: {
        paidAt: new Date(),
        paidReference: state.reference,
        status: OnlinePaymentStatus.PAID,
      },
      where: { id, status: OnlinePaymentStatus.CANCELLED },
    });

    if (count === 1) {
      void this.auditLog?.record({
        action: 'STATUS_CHANGE',
        entityId: id,
        entityName: 'online_payments',
        hospitalId: payment.hospitalId,
        newValue: { status: OnlinePaymentStatus.PAID },
        oldValue: { status: payment.status },
        summary: `${payment.provider} payment of ${toNumber(payment.amount)} paid after it was cancelled: refund it`,
      });
    }

    return count === 1;
  }

  /** Saved in the background: settling a payment never waits on, or fails with, its audit row. */
  private recordStatusChange(payment: OnlinePayment, status: OnlinePaymentStatus): void {
    void this.auditLog?.record({
      action: 'STATUS_CHANGE',
      entityId: payment.id,
      entityName: 'online_payments',
      hospitalId: payment.hospitalId,
      newValue: { status },
      oldValue: { status: payment.status },
      summary: `${payment.provider} payment of ${toNumber(payment.amount)} ${status.toLowerCase()}`,
    });
  }

  /** Who to ask about a payment: a Pine Labs one goes back to the machine it was sent to. */
  private async providerFor(payment: OnlinePayment) {
    if (payment.provider !== 'PINELABS') {
      // ponytail: asked on the location's account as it is now; keys changed while a payment is
      // pending make it unreadable there (the till then expires it).
      return (await this.providersAt(payment.hospitalId)).get(payment.provider);
    }

    const machine =
      this.plutusUrl && payment.paymentMachineId
        ? await this.findCardMachine({ id: payment.paymentMachineId })
        : null;

    return machine ? pinelabs(this.plutusUrl, machine) : undefined;
  }

  private findCardMachine(by: { counterId: string } | { id: string }) {
    return findCardMachine(this.prisma, this.plutusUrl, by);
  }

  private async find(id: string) {
    const payment = await this.prisma.onlinePayment.findFirst({ where: { id } });

    if (!payment) {
      throw new NotFoundException('Payment not found.');
    }

    return payment;
  }
}
