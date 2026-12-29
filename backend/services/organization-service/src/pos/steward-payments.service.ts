import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CounterShiftStatus,
  OnlinePaymentProvider,
  OnlinePaymentStatus,
  PaymentMode,
} from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { OnlinePaymentsService } from './online-payments.service';
import type { CollectPaymentDto } from './dto/pos.dto';
import { PosService } from './pos.service';

type Payment = Awaited<ReturnType<OnlinePaymentsService['check']>>;

interface Bill {
  collectedAt: Date | null;
  /** The till that made it: its open shift counts the money. */
  counterId: string;
  /** Its restaurant, which names the till (counter names stay off screens). */
  restaurantName: string;
  machinePaymentId: string | null;
  /** Their Pine Labs machine; null where the location has none set up. */
  stewardMachineId: string | null;
}

/** Where the steward's payment is: collected onto the bill (Delivered is open), or not yet. */
export interface MachinePaymentState {
  collected: boolean;
  /** The latest one sent to their machine; null when none is waiting. */
  payment: Payment | null;
}

/**
 * A steward collects a Pay later room bill at the bed on the Pine Labs machine given to them with
 * it (the user, 2026-12-04): the bill's own total goes to that machine, the guest pays by card or
 * its UPI QR, and once paid it is collected onto the bill as the till would (PosService.collect),
 * into the open shift of the till that made it. Delivered waits for it (RestaurantOrdersService).
 * Or they take it themselves, in cash or paid elsewhere (take): a till room order is Pay later
 * only, so this is where its payment is made (the user, 2026-12-29).
 */
@Injectable()
export class StewardPaymentsService {
  constructor(
    private readonly payments: OnlinePaymentsService,
    private readonly pos: PosService,
    private readonly prisma: PrismaService,
  ) {}

  /** Sends the bill's total to the steward's machine, for the guest's card (or its UPI QR). */
  async start(
    id: string,
    paymentMode: 'CARD' | 'UPI',
    context: ActorContext,
  ): Promise<MachinePaymentState> {
    const bill = await this.billOf(id, context);

    if (bill.collectedAt) return { collected: true, payment: null };
    if (!bill.stewardMachineId) {
      throw new ConflictException(
        'No Pine Labs machine was given with this order. Take cash, or choose Other and enter the transaction ID.',
      );
    }

    // The last one leaves the machine first (tapped again for the other mode, say); paid
    // meanwhile, it is collected instead.
    if (bill.machinePaymentId) {
      const last = await this.payments.cancel(bill.machinePaymentId);

      if (last.status === OnlinePaymentStatus.PAID) {
        return this.collectPaid(id, bill, last, context);
      }
    }

    await this.requireOpenShift(bill);
    const payment = await this.payments.start(
      {
        counterId: bill.counterId,
        orderId: id,
        paymentMode,
        provider: OnlinePaymentProvider.PINELABS,
      },
      context,
      undefined,
      false,
      bill.stewardMachineId,
    );
    // Only onto the payment just read: of two taps at once, one stays on the machine.
    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: { machinePaymentId: payment.id },
      where: { id, machinePaymentId: bill.machinePaymentId },
    });

    if (count === 0) {
      await this.payments.cancel(payment.id);
      throw new ConflictException('Someone else just updated this order. Refresh and try again.');
    }

    return { collected: false, payment };
  }

  /** Taken by the steward: cash, or UPI or card paid elsewhere with its transaction ID ("Other"). */
  async take(
    id: string,
    paid: Pick<CollectPaymentDto, 'paymentMode' | 'paymentReference'>,
    context: ActorContext,
  ): Promise<MachinePaymentState> {
    const bill = await this.billOf(id, context);

    // Off the machine first, so the guest cannot pay twice; paid there already, that one counts.
    if (bill.machinePaymentId && !bill.collectedAt) {
      const last = await this.payments.cancel(bill.machinePaymentId);

      if (last.status === OnlinePaymentStatus.PAID) {
        await this.collectPaid(id, bill, last, context);
        throw new ConflictException(
          'The guest already paid on the Pine Labs machine: give back what you just took.',
        );
      }
    }

    await this.requireOpenShift(bill);
    // Collected meanwhile, at the till say, this refuses: the steward's own must not go unseen.
    await this.pos.collect(id, { counterId: bill.counterId, ...paid }, context);

    return { collected: true, payment: null };
  }

  /** Where it is, asked of the machine while waiting; paid, it is collected onto the bill. */
  async check(id: string, context: ActorContext): Promise<MachinePaymentState> {
    const bill = await this.billOf(id, context);

    if (bill.collectedAt) return { collected: true, payment: null };
    if (!bill.machinePaymentId) return { collected: false, payment: null };

    const payment = await this.payments.check(bill.machinePaymentId);

    return payment.status === OnlinePaymentStatus.PAID
      ? this.collectPaid(id, bill, payment, context)
      : { collected: false, payment };
  }

  /** Let go (the guest pays at the till instead); paid meanwhile, it is collected. */
  async cancel(id: string, context: ActorContext): Promise<MachinePaymentState> {
    const bill = await this.billOf(id, context);

    if (bill.collectedAt) return { collected: true, payment: null };
    if (!bill.machinePaymentId) return { collected: false, payment: null };

    const payment = await this.payments.cancel(bill.machinePaymentId);

    return payment.status === OnlinePaymentStatus.PAID
      ? this.collectPaid(id, bill, payment, context)
      : { collected: false, payment };
  }

  private async collectPaid(
    id: string,
    bill: Bill,
    payment: Payment,
    context: ActorContext,
  ): Promise<MachinePaymentState> {
    await this.requireOpenShift(bill);

    try {
      await this.pos.collect(
        id,
        { counterId: bill.counterId, onlinePaymentId: payment.id },
        context,
      );
    } catch (error) {
      // Collected meanwhile (another check, or the server's sweep): the same payment, once.
      const now = await this.prisma.restaurantOrder.findFirst({
        select: { collectedAt: true },
        where: { id },
      });

      if (!now?.collectedAt) throw error;
    }

    return { collected: true, payment };
  }

  /** The steward's own Pay later bill: anyone else's is not found. */
  private async billOf(id: string, context: ActorContext): Promise<Bill> {
    const bill = await this.prisma.restaurantOrder.findFirst({
      select: {
        collectedAt: true,
        restaurant: { select: { restaurantName: true } },
        counterId: true,
        machinePaymentId: true,
        paymentMode: true,
        stewardId: true,
        stewardMachineId: true,
      },
      where: { id },
    });

    if (!bill || !context.actorId || bill.stewardId !== context.actorId) {
      throw new NotFoundException('Order not found');
    }
    if (!bill.counterId || bill.paymentMode !== PaymentMode.PAY_LATER) {
      throw new ConflictException('This order has nothing to collect.');
    }

    return {
      collectedAt: bill.collectedAt,
      counterId: bill.counterId,
      restaurantName: bill.restaurant.restaurantName,
      machinePaymentId: bill.machinePaymentId ?? null,
      stewardMachineId: bill.stewardMachineId ?? null,
    };
  }

  /** Its money counts in the open shift of the till that made the bill: none open, none taken. */
  private async requireOpenShift(bill: Bill) {
    const shift = await this.prisma.counterShift.findFirst({
      select: { id: true },
      where: { counterId: bill.counterId, status: CounterShiftStatus.OPEN },
    });

    if (!shift) {
      throw new ConflictException(
        `No shift is open at the ${bill.restaurantName} till where this bill was made, so the payment cannot be counted. Ask the till to open one, then collect.`,
      );
    }
  }
}
