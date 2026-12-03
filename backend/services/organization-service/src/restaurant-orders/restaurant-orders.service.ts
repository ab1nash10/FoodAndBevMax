import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { OrderChannel, OrderSource, OrderStatus, Prisma, UserStatus } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { AuditLogService } from '../common/audit/audit-log.service';
import { istDay } from '../dashboard/service-day';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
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
  stewardId: true,
  undeliveredReason: true,
} satisfies Prisma.RestaurantOrderSelect;

// ponytail: stewards are found by this role's name; give them a permission of their own if roles
// start being renamed.
export const STEWARD_ROLE = 'Delivery Operator';

/** Active users with the steward role at a location (their home one or one assigned). */
export const stewardsAt = (hospitalId: string): Prisma.UserWhereInput => ({
  deletedAt: null,
  OR: [{ hospitalId }, { assignedHospitals: { some: { deletedAt: null, hospitalId } } }],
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

@Injectable()
export class RestaurantOrdersService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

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

    // A resend never moves the kitchen's progress back; only a cancel changes the status.
    const saved = await this.prisma.restaurantOrder.upsert({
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
      update: {
        ...details,
        cancelledAt,
        orderNumber: dto.orderNumber.trim(),
        ...(dto.items ? { items } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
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
    return this.withStewardNames(
      await this.prisma.restaurantOrder.findMany({
        orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
        select: kitchenSelect,
        take: 300,
        where: { placedAt: { gte: activeSince() }, restaurantId, status: { in: ACTIVE_STATUSES } },
      }),
    );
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

  /** Gives an order to a steward (or, with null, takes it off them) until it is handed over. */
  async setSteward(id: string, stewardId: string | null, context: ActorContext) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { channel: true, hospitalId: true, status: true, stewardId: true },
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

    // Only onto the steward just read, and never once handed over or cancelled: a change made in
    // between is not undone. The kitchen moving it along meanwhile is fine.
    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: {
        stewardAssignedAt: stewardId ? new Date() : null,
        stewardId,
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
      newValue: { stewardId },
      oldValue: { stewardId: order.stewardId },
    });
    const [updated] = await this.withStewardNames([
      await this.prisma.restaurantOrder.findFirstOrThrow({ select: kitchenSelect, where: { id } }),
    ]);

    return updated;
  }

  /**
   * Room deliveries for those who run them (admins, the kitchen; stewards have My deliveries):
   * every open room order at the location (left out, every location the user may see), whose
   * steward has it, the Delivery Operators an order could go to, and today's delivered count.
   */
  async roomDeliveries(hospitalId?: string) {
    // Today in India time, for what was delivered.
    const today = new Date(`${istDay(new Date())}T00:00:00+05:30`);
    const where = { channel: OrderChannel.ROOM, ...(hospitalId ? { hospitalId } : {}) };
    const deliveredWhere = {
      ...where,
      deliveredAt: { gte: today },
      status: OrderStatus.COLLECTED,
    };
    const [orders, delivered, deliveredToday] = await Promise.all([
      this.prisma.restaurantOrder.findMany({
        orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
        select: {
          ...kitchenSelect,
          hospitalId: true,
          restaurant: { select: { restaurantName: true } },
        },
        take: 300,
        where: { ...where, placedAt: { gte: activeSince() }, status: { in: ACTIVE_STATUSES } },
      }),
      // ponytail: the latest 300 only (the count below stays exact); page it if a location ever
      // delivers more in a day.
      this.prisma.restaurantOrder.findMany({
        orderBy: [{ deliveredAt: 'desc' }, { id: 'asc' }],
        select: {
          ...kitchenSelect,
          deliveredAt: true,
          hospitalId: true,
          restaurant: { select: { restaurantName: true } },
        },
        take: 300,
        where: deliveredWhere,
      }),
      this.prisma.restaurantOrder.count({ where: deliveredWhere }),
    ]);
    const named = <T extends { restaurant: { restaurantName: string }; stewardId: string | null }>(
      rows: T[],
    ) =>
      this.withStewardNames(rows).then((withNames) =>
        withNames.map(({ restaurant, ...order }) => ({
          ...order,
          restaurantName: restaurant.restaurantName,
        })),
      );
    const hospitalIds = [...new Set(orders.map((order) => order.hospitalId))];
    const stewards = hospitalIds.length
      ? await this.prisma.user.findMany({
          orderBy: { name: 'asc' },
          select: {
            assignedHospitals: { select: { hospitalId: true }, where: { deletedAt: null } },
            employeeCode: true,
            hospitalId: true,
            id: true,
            name: true,
          },
          where: { OR: hospitalIds.map(stewardsAt) },
        })
      : [];

    return {
      delivered: await named(delivered),
      deliveredToday,
      orders: await named(orders),
      stewards: stewards.map(({ assignedHospitals, hospitalId: home, ...steward }) => ({
        ...steward,
        hospitalIds: [
          ...new Set([home, ...assignedHospitals.map((assigned) => assigned.hospitalId)]),
        ].filter(Boolean),
      })),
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
        deliveredAt: true,
        deliveryCode: true,
        restaurant: { select: { restaurantName: true } },
        stewardAssignedAt: true,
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

    // Whether the guest's code is needed, never the code: it is theirs to show at the bed.
    return orders.map(({ deliveryCode, restaurant, ...order }) => ({
      ...order,
      needsCode: Boolean(deliveryCode),
      restaurantName: restaurant.restaurantName,
    }));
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

    return this.setStatus(id, OrderStatus.COLLECTED, context);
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

  async setStatus(id: string, status: OrderStatus, context: ActorContext) {
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { acceptedAt: true, channel: true, source: true, status: true, stewardId: true },
      where: { id },
    });

    if (!order) {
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

    // A counter bill is cancelled from its bill, which needs a reason and puts its stock back.
    if (order.source === OrderSource.COUNTER && status === OrderStatus.CANCELLED) {
      throw new ConflictException(
        'Cancel a counter bill from Bill History: it records why and restocks the counter.',
      );
    }

    if (!NEXT_STATUSES[order.status].includes(status)) {
      throw new ConflictException(`An order that is ${order.status} cannot be marked ${status}.`);
    }

    // Only from the status just read: two screens tapping at once cannot skip a step.
    const { count } = await this.prisma.restaurantOrder.updateMany({
      data: {
        // The first time the kitchen takes it (a READY sent back keeps it), and the handover.
        acceptedAt: status === OrderStatus.PREPARING && !order.acceptedAt ? new Date() : undefined,
        cancelledAt: status === OrderStatus.CANCELLED ? new Date() : undefined,
        deliveredAt: status === OrderStatus.COLLECTED ? new Date() : undefined,
        // A READY sent back to PREPARING is not ready any more.
        readyAt:
          status === OrderStatus.READY
            ? new Date()
            : status === OrderStatus.PREPARING
              ? null
              : undefined,
        status,
        updatedBy: context.actorId,
      },
      where: { id, status: order.status },
    });

    if (count === 0) {
      throw new ConflictException('Someone else just updated this order. Refresh and try again.');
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
                order.placedAt.getTime() + (order.prepMinutes ?? DEFAULT_PREP_MINUTES) * 60_000,
              ).toISOString(),
              status: 'PREPARING' as const,
            }),
      })),
      restaurantName: restaurant.restaurantName,
      serverTime: now.toISOString(),
    };
  }

  /** The restaurant's board secret, made on first use; regenerate turns the old link off. */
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

  async boardLink(restaurantId: string, regenerate: boolean, context: ActorContext) {
    const restaurant = await this.prisma.restaurant.findFirst({
      select: { boardToken: true, id: true },
      where: { deletedAt: null, id: restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }

    if (restaurant.boardToken && !regenerate) {
      return { boardToken: restaurant.boardToken };
    }

    const boardToken = randomBytes(24).toString('base64url');

    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        data: { boardToken, updatedBy: context.actorId },
        where: { id: restaurant.id },
      });
      await this.auditLog.record(
        {
          action: restaurant.boardToken
            ? 'RESTAURANT_BOARD_LINK_RESET'
            : 'RESTAURANT_BOARD_LINK_CREATE',
          actorId: context.actorId,
          entityId: restaurant.id,
          entityName: 'restaurants',
          ipAddress: context.ipAddress,
        },
        tx,
      );
    });

    return { boardToken };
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
