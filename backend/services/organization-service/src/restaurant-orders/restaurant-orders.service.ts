import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ItemType,
  OrderChannel,
  OrderSource,
  OrderStatus,
  PaymentMode,
  Prisma,
  UserStatus,
} from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { AuditLogService } from '../common/audit/audit-log.service';
import { menuItemType } from '../common/item-classification';
import { toNumber } from '../common/values';
// The helpers only: pos.service imports this file, so no POS service is imported here.
import { billedAsOf } from '../pos/billed-as';
import { cardMachinesAt, plutusBaseUrl } from '../pos/online-payment-providers';
import { istDay } from '../dashboard/service-day';
import { modeLabels } from '../order-reports/order-report';
import { erpUnit } from '../reports/erp-journal';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { operatesAt } from '../common/permission-holders';
import { boardSchedule } from './board-schedule';
import type { PushOrderDto } from './dto/push-order.dto';

/** Orders older than this drop off the kitchen screen and the board: yesterday's leftovers. */
const ACTIVE_WINDOW_MS = 12 * 60 * 60 * 1000;
const ACTIVE_STATUSES = [OrderStatus.PLACED, OrderStatus.PREPARING, OrderStatus.READY];

/** Where an order may go next from each status. READY -> PREPARING undoes a mistaken tap. */
export const NEXT_STATUSES: Record<OrderStatus, OrderStatus[]> = {
  CANCELLED: [],
  COLLECTED: [],
  PLACED: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  PREPARING: [OrderStatus.READY, OrderStatus.CANCELLED],
  READY: [OrderStatus.COLLECTED, OrderStatus.PREPARING],
};

/**
 * Who may cancel an order, in one place. The channel that sent it only before it is ready:
 * NEXT_STATUSES above (pushOrder). The kitchen also once it is ready, until handed over (the user,
 * 2026-12-21): kitchenMay (setStatus). A counter bill only at the till
 * (PosService.cancel), with a reason that restocks the counter, at any status but cancelled: one
 * already handed over is a refund.
 */
export function tillCancelRefusal(status: OrderStatus): string | null {
  return status === OrderStatus.CANCELLED ? 'This bill is already cancelled.' : null;
}

/** The kitchen's moves: the channel's, plus cancelling an order that is ready. */
const kitchenMay = (from: OrderStatus, to: OrderStatus) =>
  NEXT_STATUSES[from].includes(to) || (from === OrderStatus.READY && to === OrderStatus.CANCELLED);

const orderSelect = {
  bedNumber: true,
  billNumber: true,
  channel: true,
  id: true,
  instructions: true,
  items: true,
  orderNumber: true,
  placedAt: true,
  readyAt: true,
  roomNumber: true,
  source: true,
  status: true,
  tableName: true,
} satisfies Prisma.RestaurantOrderSelect;

/** The kitchen screen's: also who is taking it to the guest. Not for senders or the board. */
const kitchenSelect = {
  ...orderSelect,
  // A Pay later bill still due goes to its steward with a Pine Labs machine to collect it on.
  collectedAt: true,
  paymentMode: true,
  pickedUpAt: true,
  stewardId: true,
  stewardMachineId: true,
  undeliveredReason: true,
} satisfies Prisma.RestaurantOrderSelect;

/** The minutes an order was delayed by; none unless the kitchen asked for longer. */
const pushedBack = (minutes: number | null | undefined) => minutes ?? 0;

/** A Pay later bill whose payment is still to be taken. */
const isDue = (bill: { collectedAt: Date | null; paymentMode: PaymentMode | null }) =>
  bill.paymentMode === PaymentMode.PAY_LATER && !bill.collectedAt;

// ponytail: stewards are found by this role's name; give them a permission of their own if roles
// start being renamed.
export const STEWARD_ROLE = 'Delivery Operator';

/** Active users with the steward role at a location (their home one or one assigned). */
export const stewardsAt = (hospitalId: string): Prisma.UserWhereInput => ({
  ...operatesAt(hospitalId),
  deletedAt: null,
  roles: { some: { deletedAt: null, role: { deletedAt: null, name: STEWARD_ROLE } } },
  status: UserStatus.ACTIVE,
});

export function hashOrderKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

// ponytail: one estimate for every order the sender gave none for; derive it from the menu's
// preparationTimeMinutes if senders start sending item ids.
const DEFAULT_PREP_MINUTES = 10;

/** How many items an order has, from its stored [{ name, quantity }] list. */
export function itemCount(items: Prisma.JsonValue): number {
  return Array.isArray(items)
    ? items.reduce<number>(
        (sum, item) =>
          sum +
          (item && typeof item === 'object' && 'quantity' in item ? Number(item.quantity) || 0 : 0),
        0,
      )
    : 0;
}

function activeSince(): Date {
  return new Date(Date.now() - ACTIVE_WINDOW_MS);
}

/** How far back the kitchen printer looks: an older order is no longer news to the kitchen. */
const KITCHEN_TICKET_WINDOW_MS = 60 * 60_000;

/**
 * The kitchen ticket's number: the location's short code (as its bill numbers have it), the
 * business day and the order, e.g. PPG/261203/0001 (the user, 2026-12-04). Order numbers count
 * per counter, so two counters' KOTs may share one; the KOT's POS line tells them apart.
 */
export function kotNumber(order: {
  businessDate: Date | null;
  hospital: Parameters<typeof erpUnit>[0];
  orderNumber: string;
}): string {
  const day = order.businessDate?.toISOString().slice(2, 10).replaceAll('-', '') ?? '';

  return `${erpUnit(order.hospital)}/${day}/${order.orderNumber}`;
}

/** An order's stored kitchen list ([{ name, quantity, note? }]) as KOT lines. */
function kitchenLines(items: Prisma.JsonValue) {
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const { name, note, quantity } = item;

    return typeof name === 'string' && typeof quantity === 'number'
      ? [{ itemName: name, note: typeof note === 'string' ? note : null, quantity }]
      : [];
  });
}

@Injectable()
export class RestaurantOrdersService {
  /** Pine Labs' Plutus Cloud API; unset, stewards get no machine (the till collects Pay later). */
  private readonly plutusUrl: string;

  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
    config?: ConfigService,
  ) {
    this.plutusUrl = config ? plutusBaseUrl(config) : '';
  }

  /**
   * Any channel sends an order. A POS device's key sends for the restaurants mapped to that
   * device (always source POS); a restaurant's order key sends for that restaurant only, from a
   * kiosk, QR ordering or any other app.
   */
  async pushOrder(orderKey: string | undefined, dto: PushOrderDto) {
    if (!orderKey) {
      throw new UnauthorizedException('Send the order key in the x-order-key header.');
    }

    const sender = await this.resolveSender(hashOrderKey(orderKey), dto.restaurantCode?.trim());
    const externalOrderId = dto.orderId.trim();
    const counterId = dto.counterCode
      ? await this.counterIdFor(sender.restaurant.id, dto.counterCode.trim())
      : undefined;
    const details = {
      ...(counterId ? { counterId } : {}),
      ...(dto.prepMinutes ? { prepMinutes: dto.prepMinutes } : {}),
      ...(dto.serviceType ? { serviceType: dto.serviceType } : {}),
    };
    const items = (dto.items ?? []).map(({ name, note, quantity }) => ({
      name: name.trim(),
      quantity,
      ...(note?.trim() ? { note: note.trim() } : {}),
    }));
    const where = { senderId_externalOrderId: { externalOrderId, senderId: sender.id } };

    // A channel's cancel follows the kitchen screen's rules: a collected order stays collected.
    const existing = dto.status
      ? await this.prisma.restaurantOrder.findUnique({ select: { status: true }, where })
      : null;

    if (
      dto.status &&
      existing &&
      existing.status !== dto.status &&
      !NEXT_STATUSES[existing.status].includes(dto.status)
    ) {
      throw new ConflictException(
        `An order that is ${existing.status} cannot be marked ${dto.status}.`,
      );
    }

    // When it was cancelled, for the reports; a retried cancel keeps the first time.
    const cancelledAt =
      dto.status === OrderStatus.CANCELLED && existing?.status !== OrderStatus.CANCELLED
        ? new Date()
        : undefined;
    const update = {
      ...details,
      cancelledAt,
      orderNumber: dto.orderNumber.trim(),
      ...(dto.items ? { items } : {}),
      ...(dto.status ? { status: dto.status } : {}),
    };

    // A status from the channel moves the order only from the status just checked: the kitchen
    // marking it ready (or handed over) meanwhile is not overwritten by a cancel.
    if (existing && dto.status) {
      const { count } = await this.prisma.restaurantOrder.updateMany({
        data: update,
        where: {
          externalOrderId,
          senderId: sender.id,
          status: existing.status,
        },
      });

      if (count === 0) {
        throw new ConflictException(
          'The kitchen just updated this order. Read it again and send the change again.',
        );
      }
    }

    // A resend never moves the kitchen's progress back; only a status sent with it changes it.
    const saved =
      existing && dto.status
        ? await this.prisma.restaurantOrder.findUniqueOrThrow({ select: orderSelect, where })
        : await this.prisma.restaurantOrder.upsert({
            create: {
              ...details,
              cancelledAt,
              externalOrderId,
              hospitalId: sender.restaurant.hospitalId,
              items,
              orderNumber: dto.orderNumber.trim(),
              posDeviceId: sender.posDeviceId,
              restaurantId: sender.restaurant.id,
              senderId: sender.id,
              source: sender.posDeviceId ? OrderSource.POS : (dto.source ?? OrderSource.OTHER),
              status: dto.status ?? OrderStatus.PLACED,
            },
            select: orderSelect,
            // Sent without a status, a resend changes the details only. With one, the order did
            // not exist a moment ago: one sent at the same moment keeps its status.
            update: dto.status ? { ...update, cancelledAt: undefined, status: undefined } : update,
            where,
          });

    // Sent by a POS or channel with its order key: no signed-in actor.
    await this.auditLog.record({
      action: dto.status ? 'STATUS_CHANGE' : 'CREATE',
      entityId: saved.id,
      entityName: 'restaurant_orders',
      hospitalId: sender.restaurant.hospitalId,
      newValue: {
        externalOrderId,
        items,
        orderNumber: dto.orderNumber.trim(),
        status: saved.status,
      },
      summary: `Order ${dto.orderNumber.trim()} received (${saved.status})`,
    });

    return saved;
  }

  private async resolveSender(keyHash: string, restaurantCode: string | undefined) {
    const device = await this.prisma.posDevice.findFirst({
      select: {
        id: true,
        restaurants: {
          select: { restaurant: { select: { hospitalId: true, id: true } } },
          take: 1,
          where: {
            deletedAt: null,
            isActive: true,
            restaurant: { deletedAt: null, restaurantCode },
          },
        },
      },
      where: { apiKeyHash: keyHash, deletedAt: null, isActive: true },
    });

    if (device) {
      if (!restaurantCode) {
        throw new BadRequestException('restaurantCode is required with a POS key.');
      }

      const restaurant = device.restaurants[0]?.restaurant;

      if (!restaurant) {
        throw new ForbiddenException(
          `This POS is not mapped to restaurant ${restaurantCode}. Map it under POS & Payment Machines.`,
        );
      }

      return { id: device.id, posDeviceId: device.id, restaurant };
    }

    const restaurant = await this.prisma.restaurant.findFirst({
      select: { hospitalId: true, id: true, restaurantCode: true },
      where: { deletedAt: null, orderKeyHash: keyHash },
    });

    if (!restaurant) {
      throw new UnauthorizedException('This order key is not valid, or its POS is disabled.');
    }

    if (restaurantCode && restaurantCode !== restaurant.restaurantCode) {
      throw new ForbiddenException(`This key is for restaurant ${restaurant.restaurantCode} only.`);
    }

    return { id: restaurant.id, posDeviceId: null, restaurant };
  }

  /** The kitchen screen: today's open orders, oldest first. */
  async listActive(restaurantId: string) {
    const orders = await this.prisma.restaurantOrder.findMany({
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      select: {
        ...kitchenSelect,
        delayMinutes: true,
        grandTotal: true,
        lines: {
          select: {
            restaurantMenu: {
              select: {
                itemType: true,
                preparationTimeMinutes: true,
                storeId: true,
              },
            },
          },
        },
        // A guest's bill is made at the counter: said as the QR or kiosk order it is.
        qrOrder: { select: { source: true } },
      },
      take: 300,
      where: { placedAt: { gte: activeSince() }, restaurantId, status: { in: ACTIVE_STATUSES } },
    });

    // When it should be ready (the slowest dish after it was placed), for the card's Delayed.
    return this.withStewardNames(
      orders.map(({ delayMinutes, grandTotal, lines, qrOrder, ...order }) => {
        const minutes = Math.max(
          0,
          ...lines.map((line) => line.restaurantMenu?.preparationTimeMinutes ?? 0),
        );

        return {
          ...order,
          grandTotal: grandTotal == null ? null : toNumber(grandTotal),
          // A guest's order with MRP packs: staff scan the ones they hand over.
          hasPacks:
            Boolean(qrOrder) &&
            lines.some(
              (line) => line.restaurantMenu && menuItemType(line.restaurantMenu) === ItemType.MRP,
            ),
          source: qrOrder ? qrOrder.source : order.source,
          readyBy: minutes
            ? new Date(
                order.placedAt.valueOf() + (minutes + pushedBack(delayMinutes)) * 60_000,
              ).toISOString()
            : null,
        };
      }),
    );
  }

  /**
   * A kitchen's board: its dishes on every order not yet handed over, whichever restaurant took
   * it, each with when it should be ready (its slowest dish here after it was placed).
   */
  async kitchenBoard(kitchenId: string) {
    const kitchen = await this.prisma.kitchen.findFirst({
      select: { kitchenName: true },
      where: { deletedAt: null, id: kitchenId },
    });

    if (!kitchen) throw new NotFoundException('Kitchen not found');

    const ofKitchen = { restaurantMenu: { kitchenId } };
    // ponytail: only billed orders carry lines, so one pushed by another app (names only) is not
    // on any kitchen's board; give those a kitchen if such a sender goes live.
    const orders = await this.prisma.restaurantOrder.findMany({
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      select: {
        delayMinutes: true,
        id: true,
        // What was typed when ordering (the user, 2026-12-23): the order's and each dish's.
        instructions: true,
        lines: {
          select: {
            itemName: true,
            note: true,
            quantity: true,
            restaurantMenu: { select: { preparationTimeMinutes: true } },
          },
          where: ofKitchen,
        },
        orderNumber: true,
        placedAt: true,
        restaurant: { select: { restaurantName: true } },
        status: true,
      },
      take: 300,
      where: {
        lines: { some: ofKitchen },
        // A guest's QR order waits for the POS operator to accept it.
        NOT: { qrOrder: { isNot: null }, status: OrderStatus.PLACED },
        placedAt: { gte: activeSince() },
        status: { in: ACTIVE_STATUSES },
      },
    });

    return {
      kitchenName: kitchen.kitchenName,
      orders: orders.map(({ delayMinutes, lines, restaurant, ...order }) => {
        const minutes =
          Math.max(0, ...lines.map((line) => line.restaurantMenu.preparationTimeMinutes ?? 0)) ||
          DEFAULT_PREP_MINUTES;

        return {
          ...order,
          items: lines.map((line) => ({
            name: line.itemName,
            ...(line.note ? { note: line.note } : {}),
            quantity: line.quantity,
          })),
          readyBy: new Date(
            order.placedAt.valueOf() + (minutes + pushedBack(delayMinutes)) * 60_000,
          ).toISOString(),
          restaurantName: restaurant.restaurantName,
        };
      }),
      // The screen times its columns by this, so a wrong clock on the kitchen's PC cannot.
      serverTime: new Date().toISOString(),
    };
  }

  /** Each order with its steward's name (null when it has none). */
  private async withStewardNames<T extends { stewardId: string | null }>(orders: T[]) {
    const ids = [...new Set(orders.map((order) => order.stewardId).filter(Boolean))] as string[];
    const users = ids.length
      ? await this.prisma.user.findMany({
          select: { id: true, name: true },
          where: { id: { in: ids } },
        })
      : [];
    const names = new Map(users.map((user) => [user.id, user.name]));

    return orders.map((order) => ({
      ...order,
      stewardName: order.stewardId ? (names.get(order.stewardId) ?? null) : null,
    }));
  }

  /** Who may take a restaurant's orders to guests: its location's Delivery Operators. */
  async stewards(restaurantId: string) {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { hospitalId: true },
      where: { id: restaurantId },
    });

    if (!restaurant) throw new NotFoundException('Restaurant not found');

    return this.prisma.user.findMany({
      orderBy: { name: 'asc' },
      select: { employeeCode: true, id: true, name: true },
      where: stewardsAt(restaurant.hospitalId),
    });
  }

  /** The Pine Labs machines a restaurant's stewards may carry: its location's, set up, by name. */
  async stewardMachines(restaurantId: string) {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { hospitalId: true },
      where: { id: restaurantId },
    });

    if (!restaurant) throw new NotFoundException('Restaurant not found');

    return cardMachinesAt(this.prisma, this.plutusUrl, restaurant.hospitalId);
  }

  /**
   * Gives an order to a steward (or, with null, takes it off them) until it is handed over. A
   * Pay later bill still due goes with the Pine Labs machine they collect it on at the bed, where
   * the location has one set up; where it has none, they take cash or a transaction ID.
   */
  async setSteward(
    id: string,
    stewardId: string | null,
    context: ActorContext,
    paymentMachineId?: string | null,
    /** Ends a machine payment under way on the machine the order leaves (the controller's). */
    endMachinePayment?: (paymentId: string, counterId: string) => Promise<void>,
  ) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: {
        channel: true,
        collectedAt: true,
        counterId: true,
        hospitalId: true,
        machinePaymentId: true,
        paymentMode: true,
        status: true,
        stewardId: true,
        stewardMachineId: true,
      },
      where: { id },
    });

    if (!order) throw new NotFoundException('Order not found');
    // Stewards take orders to rooms. Taking one off a counter order is still allowed.
    if (stewardId && order.channel !== OrderChannel.ROOM) {
      throw new ConflictException(
        'This order is picked up at the counter, so it needs no steward. Stewards are for room orders.',
      );
    }
    if (order.status === OrderStatus.COLLECTED) {
      throw new ConflictException(
        'This order is already handed over, so its steward cannot change.',
      );
    }
    if (order.status === OrderStatus.CANCELLED) {
      throw new ConflictException('This order is cancelled, so it needs no steward.');
    }
    if (
      stewardId &&
      !(await this.prisma.user.findFirst({
        select: { id: true },
        where: { ...stewardsAt(order.hospitalId), id: stewardId },
      }))
    ) {
      throw new ConflictException(
        'Choose a steward: a Delivery Operator at this order’s location.',
      );
    }

    const machines =
      stewardId && isDue(order)
        ? await cardMachinesAt(this.prisma, this.plutusUrl, order.hospitalId)
        : [];
    const stewardMachineId = machines.length ? (paymentMachineId ?? null) : null;

    if (machines.length && !machines.some((machine) => machine.id === stewardMachineId)) {
      throw new ConflictException(
        stewardMachineId
          ? 'Pick a Pine Labs machine of this order’s location that is switched on and set up.'
          : 'This bill is Pay later: pick the Pine Labs machine the steward takes, to collect it at the bed.',
      );
    }

    // A machine payment started on the steward's machine stays there: taken off them, or given
    // another machine, it is ended on the old one first (the guest cannot pay it twice), and if
    // the guest paid it meanwhile it is collected onto the bill.
    if (
      order.machinePaymentId &&
      order.counterId &&
      isDue(order) &&
      (stewardId !== order.stewardId || stewardMachineId !== order.stewardMachineId)
    ) {
      await endMachinePayment?.(order.machinePaymentId, order.counterId);
    }

    // Only onto the steward just read, and never once handed over or cancelled: a change made in
    // between is not undone. The kitchen moving it along meanwhile is fine.
    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: {
        // Whoever takes it now has not picked it up yet.
        pickedUpAt: null,
        stewardAssignedAt: stewardId ? new Date() : null,
        stewardId,
        stewardMachineId,
        // A steward's "Couldn't deliver" is settled once someone decides who takes it now.
        undeliveredAt: null,
        undeliveredBy: null,
        undeliveredReason: null,
        updatedBy: context.actorId,
      },
      where: {
        id,
        status: { notIn: [OrderStatus.COLLECTED, OrderStatus.CANCELLED] },
        stewardId: order.stewardId,
      },
    });

    if (count === 0) {
      throw new ConflictException('Someone else just updated this order. Refresh and try again.');
    }
    await this.auditLog.record({
      action: 'STEWARD_ASSIGN',
      actorId: context.actorId,
      entityId: id,
      entityName: 'restaurant_orders',
      ipAddress: context.ipAddress,
      newValue: { stewardId, stewardMachineId },
      oldValue: { stewardId: order.stewardId, stewardMachineId: order.stewardMachineId },
    });
    const [updated] = await this.withStewardNames([
      await this.prisma.restaurantOrder.findFirstOrThrow({ select: kitchenSelect, where: { id } }),
    ]);

    return updated;
  }

  /**
   * A restaurant's room deliveries, beside its orders on the POS Orders screen: its open room
   * orders and whose steward has each (stewards are picked on the order cards), and what was
   * delivered at the bed today.
   */
  async roomDeliveries(restaurantId: string) {
    // Today in India time, for what was delivered.
    const today = new Date(`${istDay(new Date())}T00:00:00+05:30`);
    const where = { channel: OrderChannel.ROOM, restaurantId };
    const deliveredWhere = {
      ...where,
      deliveredAt: { gte: today },
      status: OrderStatus.COLLECTED,
    };
    const [orders, delivered, deliveredToday] = await Promise.all([
      this.prisma.restaurantOrder.findMany({
        orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
        select: kitchenSelect,
        take: 300,
        where: { ...where, placedAt: { gte: activeSince() }, status: { in: ACTIVE_STATUSES } },
      }),
      // ponytail: the latest 300 only (the count below stays exact); page it if a restaurant ever
      // delivers more in a day.
      this.prisma.restaurantOrder.findMany({
        orderBy: [{ deliveredAt: 'desc' }, { id: 'asc' }],
        select: { ...kitchenSelect, deliveredAt: true },
        take: 300,
        where: deliveredWhere,
      }),
      this.prisma.restaurantOrder.count({ where: deliveredWhere }),
    ]);

    return {
      delivered: await this.withStewardNames(delivered),
      deliveredToday,
      orders: await this.withStewardNames(orders),
    };
  }

  /** A steward's own room orders today, at any restaurant: ready ones to take, and what is coming. */
  async myDeliveries(stewardId: string) {
    // Today in India time, for what they delivered or gave back.
    const today = new Date(`${istDay(new Date())}T00:00:00+05:30`);
    const orders = await this.prisma.restaurantOrder.findMany({
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      select: {
        ...orderSelect,
        collectedAt: true,
        deliveredAt: true,
        deliveryCode: true,
        grandTotal: true,
        paymentMode: true,
        restaurant: { select: { restaurantName: true } },
        stewardAssignedAt: true,
        stewardMachineId: true,
        undeliveredAt: true,
        undeliveredReason: true,
      },
      take: 200,
      where: {
        channel: OrderChannel.ROOM,
        OR: [
          { stewardId, status: { in: ACTIVE_STATUSES }, placedAt: { gte: activeSince() } },
          { stewardId, status: OrderStatus.COLLECTED, deliveredAt: { gte: today } },
          { undeliveredBy: stewardId, undeliveredAt: { gte: today } },
        ],
      },
    });

    const machineIds = [
      ...new Set(orders.map((order) => order.stewardMachineId).filter(Boolean)),
    ] as string[];
    const machines = machineIds.length
      ? await this.prisma.paymentMachine.findMany({
          select: { id: true, name: true },
          where: { id: { in: machineIds } },
        })
      : [];

    return orders.map(
      ({
        collectedAt,
        deliveryCode,
        grandTotal,
        paymentMode,
        restaurant,
        stewardMachineId,
        ...order
      }) => ({
        ...order,
        // A Pay later bill to take at the bed before Delivered: on their Pine Labs machine (null
        // where they were given none), in cash, or paid elsewhere.
        collect: isDue({ collectedAt, paymentMode })
          ? {
              amount: toNumber(grandTotal ?? 0),
              machineName: stewardMachineId
                ? (machines.find((machine) => machine.id === stewardMachineId)?.name ??
                  'Pine Labs machine')
                : null,
            }
          : null,
        // Whether the guest's code is needed, never the code: it is theirs to show at the bed.
        needsCode: Boolean(deliveryCode),
        restaurantName: restaurant.restaurantName,
      }),
    );
  }

  /**
   * The steward hands a ready room order over at the bed. Only theirs: anyone else's is not found.
   * One the guest placed on their phone needs their code (scanned from their QR, or typed): the
   * proof it reached them. The till and kitchen can still mark it delivered from the order board.
   */
  async markDelivered(id: string, code: string | undefined, context: ActorContext) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { deliveryCode: true, status: true, stewardId: true },
      where: { id },
    });

    if (!order || !context.actorId || order.stewardId !== context.actorId) {
      throw new NotFoundException('Order not found');
    }
    if (order.status !== OrderStatus.READY) {
      throw new ConflictException('This order is not ready yet: the kitchen marks it ready first.');
    }
    // ponytail: six digits and the service's request limit stand against guessing; count wrong
    // tries per order if a steward is ever found guessing.
    if (order.deliveryCode && code !== order.deliveryCode) {
      throw new ConflictException(
        code
          ? 'That code doesn’t match this order. Scan the guest’s QR again, or check the six digits with them.'
          : 'Scan the guest’s QR, or type the six digits under it, to mark this delivered.',
      );
    }

    // Still theirs when it is marked: taken off them a moment ago, it is not theirs to deliver.
    return this.setStatus(id, OrderStatus.COLLECTED, context, context.actorId);
  }

  /**
   * The steward could not hand it over (discharged, not in the room, refused): it comes off them
   * with why, for the cashier or kitchen to give it to a steward again or cancel it. Only theirs,
   * and only before it is delivered.
   */
  async notDelivered(id: string, reason: string, context: ActorContext) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { status: true, stewardId: true },
      where: { id },
    });

    if (!order || !context.actorId || order.stewardId !== context.actorId) {
      throw new NotFoundException('Order not found');
    }
    if (order.status === OrderStatus.COLLECTED) {
      throw new ConflictException('This order is already delivered.');
    }
    if (order.status === OrderStatus.CANCELLED) {
      throw new ConflictException('This order is cancelled, so there is nothing to deliver.');
    }

    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: {
        stewardAssignedAt: null,
        pickedUpAt: null,
        stewardId: null,
        undeliveredAt: new Date(),
        undeliveredBy: context.actorId,
        undeliveredReason: reason,
        updatedBy: context.actorId,
      },
      where: { id, status: { in: ACTIVE_STATUSES }, stewardId: context.actorId },
    });

    if (count === 0) {
      throw new ConflictException('Someone else just updated this order. Refresh and try again.');
    }
    await this.auditLog.record({
      action: 'ORDER_NOT_DELIVERED',
      actorId: context.actorId,
      entityId: id,
      entityName: 'restaurant_orders',
      ipAddress: context.ipAddress,
      newValue: { stewardId: null, undeliveredReason: reason },
      oldValue: { stewardId: order.stewardId },
    });

    return { id, undeliveredReason: reason };
  }

  /**
   * Every step of an order, oldest first, with who took it: ordered and paid (on the phone) or
   * billed (at the till), then each kitchen and steward step from the audit log, to the handover.
   */
  async history(id: string) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: {
        billNumber: true,
        channel: true,
        createdBy: true,
        customerName: true,
        onlinePayment: { select: { paidAt: true } },
        paymentMode: true,
        placedAt: true,
        qrOrder: { select: { createdAt: true, source: true } },
      },
      where: { id },
    });

    if (!order) throw new NotFoundException('Order not found');

    const logs = await this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'asc' },
      select: { action: true, createdAt: true, newValue: true, oldValue: true, userId: true },
      where: { entityId: id, entityName: 'restaurant_orders' },
    });
    const field = (value: Prisma.JsonValue, key: string) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined;
    const ids = [
      order.createdBy,
      ...logs.flatMap((log) => [
        log.userId,
        field(log.newValue, 'stewardId'),
        field(log.oldValue, 'stewardId'),
      ]),
    ].filter((value): value is string => typeof value === 'string');
    const users = ids.length
      ? await this.prisma.user.findMany({
          select: { id: true, name: true },
          where: { id: { in: [...new Set(ids)] } },
        })
      : [];
    const nameOf = (userId: unknown) => users.find((user) => user.id === userId)?.name ?? null;
    const bill = order.billNumber ? `, bill ${order.billNumber}` : '';
    const paid = order.paymentMode ? ` · ${modeLabels[order.paymentMode]}` : '';
    const guest = order.customerName ?? 'Guest';
    const steps: Array<{ at: Date; by: string | null; text: string }> = order.qrOrder
      ? [
          {
            at: order.qrOrder.createdAt,
            by: guest,
            text:
              order.qrOrder.source === 'KIOSK' ? 'Ordered at the kiosk' : 'Ordered on the phone',
          },
          ...(order.onlinePayment?.paidAt
            ? [{ at: order.onlinePayment.paidAt, by: guest, text: 'Paid online' }]
            : []),
          { at: order.placedAt, by: null, text: `Billed${bill}` },
        ]
      : [
          {
            at: order.placedAt,
            by: nameOf(order.createdBy),
            text: order.billNumber ? `Billed at the till${bill}${paid}` : 'Order received',
          },
        ];

    for (const log of logs) {
      const after = (key: string) => field(log.newValue, key);
      const said = (key: string) => {
        const value = after(key);
        return typeof value === 'string' ? value : '';
      };
      const steward = (value: unknown, fallback: string) => nameOf(value) ?? fallback;
      const status = after('status');
      const statusText: Record<string, string> = {
        [OrderStatus.CANCELLED]: 'Cancelled',
        [OrderStatus.COLLECTED]:
          order.channel === OrderChannel.ROOM ? 'Delivered at the bed' : 'Handed over',
        // A READY sent back is the kitchen undoing a mistaken "Ready".
        [OrderStatus.PREPARING]:
          field(log.oldValue, 'status') === OrderStatus.READY
            ? 'Sent back to the kitchen'
            : 'Kitchen started preparing',
        [OrderStatus.READY]:
          order.channel === OrderChannel.ROOM ? 'Ready for delivery' : 'Ready for pickup',
      };
      const text = {
        CANCEL: `Cancelled: ${said('reason')}`,
        ORDER_NOT_DELIVERED: `Couldn’t deliver: ${said('undeliveredReason')}`,
        PAYMENT_COLLECT: `Payment collected · ${modeLabels[after('collectedMode') as PaymentMode]}`,
        STATUS_CHANGE:
          typeof status === 'string'
            ? statusText[status]
            : after('pickedUpAt')
              ? 'Picked up for delivery'
              : typeof field(log.newValue, 'delayMinutes') === 'number'
                ? `Delayed by ${field(log.newValue, 'delayMinutes') as number} min`
                : undefined,
        // The log keeps only what changed: given to whoever already had it leaves neither.
        STEWARD_ASSIGN: after('stewardId')
          ? `Given to ${steward(after('stewardId'), 'a steward')}`
          : field(log.oldValue, 'stewardId')
            ? `Taken off ${steward(field(log.oldValue, 'stewardId'), 'the steward')}`
            : undefined,
      }[log.action];

      if (text) steps.push({ at: log.createdAt, by: nameOf(log.userId), text });
    }

    // Stable: a step logged in the same instant as the bill stays after it.
    return steps.sort((left, right) => left.at.getTime() - right.at.getTime());
  }

  /**
   * `steward`: only while the order is still theirs (a steward marking it delivered).
   * `onAccept`: runs first, in the same transaction, when this takes a new order into the kitchen.
   */
  async setStatus(
    id: string,
    status: OrderStatus,
    context: ActorContext,
    steward?: string,
    onAccept?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: {
        acceptedAt: true,
        channel: true,
        collectedAt: true,
        grandTotal: true,
        paymentMode: true,
        source: true,
        status: true,
        stewardId: true,
        stewardMachineId: true,
      },
      where: { id },
    });

    if (!order || (steward !== undefined && order.stewardId !== steward)) {
      throw new NotFoundException('Order not found');
    }

    // Someone answers for every room delivery: no steward, no "Delivered".
    if (
      status === OrderStatus.COLLECTED &&
      order.channel === OrderChannel.ROOM &&
      !order.stewardId
    ) {
      throw new ConflictException('Give this room order to a steward before marking it delivered.');
    }

    // A Pay later bill is paid before its steward hands it over. The order board may close one
    // unpaid only where no Pine Labs machine went with it: the till collects it later.
    if (
      status === OrderStatus.COLLECTED &&
      (steward !== undefined || order.stewardMachineId) &&
      isDue(order)
    ) {
      throw new ConflictException(
        `Collect ₹${toNumber(order.grandTotal ?? 0).toFixed(2)} before marking it delivered: the steward takes it at the bed (Collect, in their app), or the till collects it.`,
      );
    }

    // A counter bill is cancelled from its bill, which needs a reason and puts its stock back.
    if (order.source === OrderSource.COUNTER && status === OrderStatus.CANCELLED) {
      throw new ConflictException(
        'Cancel a counter bill from Bill History: it records why and restocks the counter.',
      );
    }

    if (!kitchenMay(order.status, status)) {
      throw new ConflictException(`An order that is ${order.status} cannot be marked ${status}.`);
    }

    const cancelled = status === OrderStatus.CANCELLED;
    // Only from the status and steward just read: two screens tapping at once cannot skip a
    // step, and a steward taken off (or given) it meanwhile is not passed over.
    const change = {
      data: {
        // The first time the kitchen takes it (a READY sent back keeps it), and the handover.
        acceptedAt: status === OrderStatus.PREPARING && !order.acceptedAt ? new Date() : undefined,
        cancelledAt: cancelled ? new Date() : undefined,
        deliveredAt: status === OrderStatus.COLLECTED ? new Date() : undefined,
        // A READY sent back to PREPARING is not ready any more.
        readyAt:
          status === OrderStatus.READY
            ? new Date()
            : status === OrderStatus.PREPARING
              ? null
              : undefined,
        pickedUpAt: status === OrderStatus.PREPARING ? null : undefined,
        status,
        // Cancelled, nothing is left to take to the guest: off its steward.
        ...(cancelled
          ? {
              stewardAssignedAt: null,
              stewardId: null,
              stewardMachineId: null,
              undeliveredAt: null,
              undeliveredBy: null,
              undeliveredReason: null,
            }
          : {}),
        updatedBy: context.actorId,
      },
      where: { id, status: order.status, stewardId: order.stewardId },
    } satisfies Prisma.RestaurantOrderUpdateManyArgs;
    const save = async (client: Pick<Prisma.TransactionClient, 'restaurantOrder'>) => {
      const { count } = await client.restaurantOrder.updateMany(change);

      if (count === 0) {
        throw new ConflictException('Someone else just updated this order. Refresh and try again.');
      }
    };

    if (onAccept && order.status === OrderStatus.PLACED && status === OrderStatus.PREPARING) {
      await this.prisma.$transaction(async (tx) => {
        await onAccept(tx);
        await save(tx);
      });
    } else {
      await save(this.prisma);
    }

    await this.auditLog.record({
      action: 'STATUS_CHANGE',
      actorId: context.actorId,
      entityId: id,
      entityName: 'restaurant_orders',
      ipAddress: context.ipAddress,
      newValue: { status },
      oldValue: { status: order.status },
    });

    return this.prisma.restaurantOrder.findFirstOrThrow({ select: orderSelect, where: { id } });
  }

  /** A ready room order leaves the kitchen with its steward: "To be delivered" from now. */
  async pickedUp(id: string, context: ActorContext) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { channel: true, status: true, stewardId: true },
      where: { id },
    });

    if (!order) throw new NotFoundException('Order not found');

    const refused = new ConflictException(
      'Only a ready room order with a steward can be picked up. Refresh and try again.',
    );

    if (
      order.channel !== OrderChannel.ROOM ||
      order.status !== OrderStatus.READY ||
      !order.stewardId
    ) {
      throw refused;
    }

    const pickedUpAt = new Date();
    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: { pickedUpAt, updatedBy: context.actorId },
      // Only as just read, and once: two screens tapping at once record one pickup.
      where: { id, pickedUpAt: null, status: OrderStatus.READY, stewardId: order.stewardId },
    });

    if (count === 0) throw refused;

    await this.auditLog.record({
      action: 'STATUS_CHANGE',
      actorId: context.actorId,
      entityId: id,
      entityName: 'restaurant_orders',
      ipAddress: context.ipAddress,
      newValue: { pickedUpAt },
    });

    return this.prisma.restaurantOrder.findFirstOrThrow({ select: orderSelect, where: { id } });
  }

  /** The kitchen needs longer: the expected-ready time moves back, on every screen. */
  async delay(id: string, minutes: number, context: ActorContext) {
    const found = await this.prisma.restaurantOrder.findFirst({
      select: { id: true },
      where: { id },
    });

    if (!found) throw new NotFoundException('Order not found');

    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: { delayMinutes: { increment: minutes }, updatedBy: context.actorId },
      where: { id, status: { in: [OrderStatus.PLACED, OrderStatus.PREPARING] } },
    });

    if (count === 0) {
      throw new ConflictException('Only an order still being made can be delayed.');
    }

    await this.auditLog.record({
      action: 'STATUS_CHANGE',
      actorId: context.actorId,
      entityId: id,
      entityName: 'restaurant_orders',
      ipAddress: context.ipAddress,
      newValue: { delayMinutes: minutes },
    });

    return this.prisma.restaurantOrder.findFirstOrThrow({ select: orderSelect, where: { id } });
  }

  private async counterIdFor(restaurantId: string, counterCode: string): Promise<string> {
    const counter = await this.prisma.counter.findFirst({
      select: { id: true },
      where: { counterCode, deletedAt: null, restaurantId },
    });

    if (!counter) {
      throw new BadRequestException(`This restaurant has no counter ${counterCode}.`);
    }

    return counter.id;
  }

  /**
   * The TV pickup board's feed: the restaurant, its meal slot and open hours, and its open
   * orders. Order numbers and counters only, never a guest's name, phone or payment. The
   * restaurant id and its board secret must match.
   */
  async board(restaurantId: string, token: string | undefined) {
    const now = new Date();
    const restaurant = token
      ? await this.prisma.restaurant.findFirst({
          select: {
            closingTime: true,
            counters: {
              orderBy: { counterCode: 'asc' },
              select: { counterName: true },
              take: 1,
              where: { deletedAt: null, isActive: true },
            },
            hospital: { select: { hospitalName: true } },
            hospitalId: true,
            id: true,
            isActive: true,
            location: { select: { locationName: true } },
            offline: true,
            open24x7: true,
            openingTime: true,
            restaurantName: true,
          },
          where: { boardToken: token, deletedAt: null, id: restaurantId },
        })
      : null;

    if (!restaurant) {
      throw new NotFoundException('This board link is no longer valid.');
    }

    const [slots, orders] = await Promise.all([
      this.prisma.timeSlot.findMany({
        select: { endTime: true, slotName: true, startTime: true },
        where: {
          deletedAt: null,
          isActive: true,
          isAlwaysAvailable: false,
          OR: [{ hospitalId: null }, { hospitalId: restaurant.hospitalId }],
        },
      }),
      this.prisma.restaurantOrder.findMany({
        orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
        select: {
          counter: { select: { counterName: true } },
          items: true,
          orderNumber: true,
          placedAt: true,
          delayMinutes: true,
          prepMinutes: true,
          readyAt: true,
          serviceType: true,
          status: true,
        },
        take: 300,
        where: {
          // Room orders go to the bed and table orders to the table, so nobody looks for them on
          // the pickup board. Orders with no channel (other apps) stay: "not in" alone would
          // drop them too, as NULL.
          OR: [{ channel: null }, { channel: { notIn: [OrderChannel.ROOM, OrderChannel.TABLE] } }],
          placedAt: { gte: activeSince() },
          restaurantId: restaurant.id,
          status: { in: ACTIVE_STATUSES },
        },
      }),
    ]);

    return {
      ...boardSchedule(restaurant, slots, now),
      helpCounterName: restaurant.counters[0]?.counterName,
      locationName: restaurant.location?.locationName ?? restaurant.hospital.hospitalName,
      orders: orders.map((order) => ({
        counterName: order.counter?.counterName,
        itemCount: itemCount(order.items),
        orderNumber: order.orderNumber,
        serviceType: order.serviceType ?? undefined,
        ...(order.status === OrderStatus.READY
          ? { readyAt: (order.readyAt ?? order.placedAt).toISOString(), status: 'READY' as const }
          : {
              estimatedReadyAt: new Date(
                order.placedAt.getTime() +
                  ((order.prepMinutes ?? DEFAULT_PREP_MINUTES) + pushedBack(order.delayMinutes)) *
                    60_000,
              ).toISOString(),
              status: 'PREPARING' as const,
            }),
      })),
      restaurantName: restaurant.restaurantName,
      serverTime: now.toISOString(),
    };
  }

  /**
   * The kitchen printer's feed (the user, 2026-12-04): every order the restaurant took in the
   * last hour, cancelled ones aside, as its kitchen ticket: what to cook, its notes and where it
   * goes, never a guest's name, phone or payment. A browser beside the kitchen's printer prints
   * each new one. The restaurant id and its kitchen printer secret must match.
   */
  async kitchenTickets(restaurantId: string, token: string | undefined) {
    const restaurant = token
      ? await this.prisma.restaurant.findFirst({
          select: { id: true, restaurantName: true },
          where: { deletedAt: null, id: restaurantId, kitchenPrinterToken: token },
        })
      : null;

    if (!restaurant) {
      throw new NotFoundException('This kitchen printer link is no longer valid.');
    }

    const orders = await this.prisma.restaurantOrder.findMany({
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      select: {
        bedNumber: true,
        billedAs: true,
        billNumber: true,
        businessDate: true,
        createdBy: true,
        hospital: { select: { billPrefix: true, hospitalCode: true } },
        id: true,
        instructions: true,
        items: true,
        orderNumber: true,
        placedAt: true,
        roomNumber: true,
        tableName: true,
      },
      take: 200,
      where: {
        placedAt: { gte: new Date(Date.now() - KITCHEN_TICKET_WINDOW_MS) },
        restaurantId: restaurant.id,
        status: { not: OrderStatus.CANCELLED },
      },
    });
    const cashierIds = [...new Set(orders.flatMap((order) => order.createdBy ?? []))];
    const cashiers = cashierIds.length
      ? await this.prisma.user.findMany({
          select: { employeeCode: true, id: true },
          where: { id: { in: cashierIds } },
        })
      : [];
    const codes = new Map(cashiers.map((cashier) => [cashier.id, cashier.employeeCode]));

    return {
      restaurantName: restaurant.restaurantName,
      tickets: orders.map((order) => ({
        bedNumber: order.bedNumber,
        billNumber: order.billNumber,
        cashierCode: order.createdBy ? (codes.get(order.createdBy) ?? null) : null,
        // Counter names stay off screens and slips (the user, 2026-12-04): the restaurant's name.
        counter: { counterName: restaurant.restaurantName },
        id: order.id,
        instructions: order.instructions,
        // Only a bill has a business day to number its ticket by.
        kotNumber: order.businessDate
          ? kotNumber({ ...order, hospital: billedAsOf(order)?.hospital ?? order.hospital })
          : null,
        lines: kitchenLines(order.items),
        orderNumber: order.orderNumber,
        placedAt: order.placedAt.toISOString(),
        roomNumber: order.roomNumber,
        tableName: order.tableName,
      })),
    };
  }

  /** The restaurant's kitchen printer secret, made on first use; regenerate turns the old off. */
  async kitchenPrinterLink(restaurantId: string, regenerate: boolean, context: ActorContext) {
    return {
      token: await this.linkSecret(restaurantId, 'kitchenPrinterToken', regenerate, context),
    };
  }

  /**
   * A restaurant link's secret (the TV board's or the kitchen printer's), made on first use;
   * regenerate replaces it and turns the old link off. It is first written only while there is
   * none, so screens asking at once on first use all get the one saved, never one overwritten.
   */
  private async linkSecret(
    restaurantId: string,
    field: 'boardToken' | 'kitchenPrinterToken',
    regenerate: boolean,
    context: ActorContext,
  ): Promise<string> {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { boardToken: true, id: true, kitchenPrinterToken: true },
      where: { deletedAt: null, id: restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }

    const current = restaurant[field];

    if (current && !regenerate) {
      return current;
    }

    const secret = randomBytes(24).toString('base64url');
    const saved = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.restaurant.updateMany({
        data:
          field === 'boardToken'
            ? { boardToken: secret, updatedBy: context.actorId }
            : { kitchenPrinterToken: secret, updatedBy: context.actorId },
        where: {
          id: restaurant.id,
          ...(regenerate
            ? {}
            : field === 'boardToken'
              ? { boardToken: null }
              : { kitchenPrinterToken: null }),
        },
      });

      if (!count) return false;

      await this.auditLog.record(
        {
          action: `RESTAURANT_${field === 'boardToken' ? 'BOARD' : 'KITCHEN_PRINTER'}_LINK_${current ? 'RESET' : 'CREATE'}`,
          actorId: context.actorId,
          entityId: restaurant.id,
          entityName: 'restaurants',
          ipAddress: context.ipAddress,
        },
        tx,
      );

      return true;
    });

    if (saved) return secret;

    // Another request made it a moment ago: theirs is the link.
    const made = await this.prisma.restaurant.findFirstOrThrow({
      select: { boardToken: true, kitchenPrinterToken: true },
      where: { id: restaurant.id },
    });

    return made[field]!;
  }

  /**
   * The counter kiosk orders are billed at, into its open shift; null stops them. (QR orders go
   * to the restaurant's first counter: nothing to set.)
   */
  async setKioskCounter(restaurantId: string, counterId: string | null, context: ActorContext) {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { hospitalId: true, id: true, kioskCounterId: true },
      where: { deletedAt: null, id: restaurantId },
    });

    if (!restaurant) throw new NotFoundException('Restaurant not found');

    if (
      counterId &&
      !(await this.prisma.counter.findFirst({
        select: { id: true },
        where: { deletedAt: null, id: counterId, isActive: true, restaurantId },
      }))
    ) {
      throw new BadRequestException('Choose an active counter of this restaurant.');
    }

    await this.prisma.restaurant.update({
      data: { kioskCounterId: counterId, updatedBy: context.actorId },
      where: { id: restaurantId },
    });
    await this.auditLog.record({
      action: 'UPDATE',
      actorId: context.actorId,
      entityId: restaurantId,
      entityName: 'restaurants',
      hospitalId: restaurant.hospitalId,
      ipAddress: context.ipAddress,
      newValue: { kioskCounterId: counterId },
      oldValue: { kioskCounterId: restaurant.kioskCounterId },
      summary: `Kiosk ${counterId ? 'counter set' : 'turned off'}`,
    });

    return { kioskCounterId: counterId };
  }

  /** The restaurant's TV board secret, made on first use; regenerate turns the old link off. */
  async boardLink(restaurantId: string, regenerate: boolean, context: ActorContext) {
    return { boardToken: await this.linkSecret(restaurantId, 'boardToken', regenerate, context) };
  }

  /**
   * A new key for the restaurant's kiosks, QR ordering and other apps to send orders with.
   * Shown once; the old key stops working.
   */
  async issueRestaurantKey(restaurantId: string, context: ActorContext) {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { id: true },
      where: { deletedAt: null, id: restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }

    const apiKey = `rsk_${randomBytes(24).toString('base64url')}`;

    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        data: { orderKeyHash: hashOrderKey(apiKey), updatedBy: context.actorId },
        where: { id: restaurant.id },
      });
      await this.auditLog.record(
        {
          action: 'RESTAURANT_ORDER_KEY_ISSUE',
          actorId: context.actorId,
          entityId: restaurant.id,
          entityName: 'restaurants',
          ipAddress: context.ipAddress,
        },
        tx,
      );
    });

    return { apiKey };
  }

  /** A new key for the POS to send orders with. Shown once; the old key stops working. */
  async issuePosKey(posDeviceId: string, context: ActorContext) {
    const device = await this.prisma.posDevice.findFirst({
      select: { id: true },
      where: { deletedAt: null, id: posDeviceId },
    });

    if (!device) {
      throw new NotFoundException('POS device not found');
    }

    const apiKey = `posk_${randomBytes(24).toString('base64url')}`;

    await this.prisma.$transaction(async (tx) => {
      await tx.posDevice.update({
        data: { apiKeyHash: hashOrderKey(apiKey), updatedBy: context.actorId },
        where: { id: device.id },
      });
      await this.auditLog.record(
        {
          action: 'POS_DEVICE_API_KEY_ISSUE',
          actorId: context.actorId,
          entityId: device.id,
          entityName: 'pos_devices',
          ipAddress: context.ipAddress,
        },
        tx,
      );
    });

    return { apiKey };
  }
}
