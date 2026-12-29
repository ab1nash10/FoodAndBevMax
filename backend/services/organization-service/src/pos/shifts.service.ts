import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CounterShiftStatus, Prisma, ShiftMode, type CounterShift } from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { lockRow } from '../common/row-lock';
import { optionalText, toDateOnly, toNumber } from '../common/values';
import type {
  ApproveHandoverDto,
  CloseDayDto,
  EndShiftDto,
  EndShiftWithoutTillDto,
  OpenShiftDto,
} from './dto/shift.dto';
import { siteBusinessDate } from './pos-pricing';
import { PosService } from './pos.service';
import { settleHandover } from './shift-review';
import { listShifts, shiftHandover } from './shift-stock';
import {
  counterStockNow,
  countersWithTill,
  fixedShiftAt,
  shiftFigures,
  toShiftViews,
  userNames,
  type ShiftTiming,
} from './shifts';

/**
 * Shifts at a counter and closing its day. A cashier opens a shift (with the till's cash) before
 * billing; it ends with the cash counted against opening cash plus the shift's cash bills, and is
 * either handed over, the next cashier then taking on its cash and the counter's stock, or closed
 * for the day: its handover is then reviewed (approveHandover) before kitchen items sell again.
 * An admin closes the counter's day once no shift is open: later bills go on the next day.
 */
@Injectable()
export class ShiftsService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly pos: PosService,
    private readonly prisma: PrismaService,
  ) {}

  /** Counter shifts at a location that opened between two site days (today by default), newest first. */
  async list(query: { counterId?: string; from?: string; hospitalId: string; to?: string }) {
    const today = siteBusinessDate(new Date());
    return listShifts(this.prisma, { ...query, from: query.from ?? today, to: query.to ?? today });
  }

  /** One shift's handover sheet and its operator's sign-in sessions. */
  async handover(id: string) {
    return shiftHandover(this.prisma, id);
  }

  /**
   * Approves the handover of a shift closed for the day (the user, 2026-12-29): the wastage
   * entered is written off, the ready-made stock left goes back to the kitchen, and kitchen items
   * sell at the counter again.
   */
  async approveHandover(id: string, dto: ApproveHandoverDto, context: ActorContext) {
    return this.prisma.$transaction(
      async (tx) => {
        await lockRow(tx, 'counter_shifts', id);
        const shift = await tx.counterShift.findFirst({ where: { id } });

        if (!shift) {
          throw new NotFoundException('Shift not found.');
        }

        if (!shift.reviewNeeded || !shift.closedAt) {
          throw new ConflictException('Only a shift closed for the day is reviewed.');
        }

        if (shift.reviewedAt) {
          throw new ConflictException('This handover has already been approved.');
        }

        // Oldest first: a later sheet still counts the earlier one's leftovers.
        if (
          await tx.counterShift.findFirst({
            select: { id: true },
            where: {
              closedAt: { lt: shift.closedAt },
              counterId: shift.counterId,
              reviewNeeded: true,
              reviewedAt: null,
            },
          })
        ) {
          throw new ConflictException('Approve this counter’s earlier handover first.');
        }

        // Bills and payments at the counter wait, so none takes the stock being settled.
        await this.pos.lockCounterStock(tx, shift.counterId);
        const now = new Date();
        const settled = await settleHandover(
          tx,
          shift,
          new Map(dto.rows.map((row) => [row.itemId, row.wastage])),
          now,
          context.actorId,
        );
        await tx.counterShift.update({
          data: { reviewedAt: now, reviewedBy: context.actorId ?? null },
          where: { id },
        });
        await this.auditLog.record(
          {
            action: 'SHIFT_REVIEW',
            actorId: context.actorId,
            entityId: id,
            entityName: 'counter_shifts',
            hospitalId: shift.hospitalId,
            ipAddress: context.ipAddress,
            newValue: { items: settled },
          },
          tx,
        );

        return shiftHandover(tx, id);
      },
      { timeout: 30_000 },
    );
  }

  /**
   * A cashier may have a shift open at each restaurant of one till, `tillCounterIds` (the user,
   * 2026-12-29: Log out then asks which to end), but not on two tills at once.
   */
  async open(dto: OpenShiftDto, context: ActorContext, tillCounterIds: string[] = []) {
    const counter = await this.pos.findCounter(dto.counterId);
    const actorId = context.actorId;

    if (!actorId) {
      throw new ForbiddenException('Sign in again to open a shift.');
    }

    // Most cashiers who reach an open counter are turned away here, without a transaction: queued
    // on the counter's row lock, each held a database connection until the pool ran dry for
    // everyone (3,000 people at once, 2026-11-11). The check below still settles a real race.
    if (
      await this.prisma.counterShift.findFirst({
        select: { id: true },
        where: { counterId: counter.id, status: CounterShiftStatus.OPEN },
      })
    ) {
      throw new ConflictException('A shift is already open at this counter. End it first.');
    }

    const now = new Date();
    const shift = await this.prisma.$transaction(async (tx) => {
      // One open shift per counter, and one till per cashier: the counter's row lock queues two
      // cashiers opening at once, the cashier's own row one cashier opening on two tills at once.
      await lockRow(tx, 'counters', counter.id);
      await lockRow(tx, 'users', actorId);
      const [open, mine, handover, restaurant] = await Promise.all([
        tx.counterShift.findFirst({
          select: { id: true },
          where: { counterId: counter.id, status: CounterShiftStatus.OPEN },
        }),
        tx.counterShift.findFirst({
          select: { counter: { select: { restaurant: { select: { restaurantName: true } } } } },
          where: {
            counterId: { notIn: tillCounterIds },
            openedBy: actorId,
            status: CounterShiftStatus.OPEN,
          },
        }),
        tx.counterShift.findFirst({
          orderBy: { closedAt: 'desc' },
          select: { id: true },
          where: {
            counterId: counter.id,
            status: CounterShiftStatus.HANDED_OVER,
            takenOverBy: { is: null },
          },
        }),
        tx.restaurant.findFirstOrThrow({
          select: { shiftMode: true, shiftTimings: true },
          where: { id: counter.restaurantId },
        }),
      ]);

      if (open) {
        throw new ConflictException('A shift is already open at this counter. End it first.');
      }

      if (mine) {
        throw new ConflictException(
          `You already have a shift open at ${mine.counter.restaurant.restaurantName}. End it before opening another.`,
        );
      }

      const created = await tx.counterShift.create({
        data: {
          counterId: counter.id,
          hospitalId: counter.hospitalId,
          name:
            restaurant.shiftMode === ShiftMode.FIXED
              ? fixedShiftAt(restaurant.shiftTimings as unknown as ShiftTiming[], now)
              : null,
          openedAt: now,
          openedBy: actorId,
          openingCash: dto.openingCash,
          takenOverFromId: handover?.id ?? null,
        },
      });

      await this.auditLog.record(
        {
          action: 'SHIFT_OPEN',
          actorId,
          entityId: created.id,
          entityName: 'counter_shifts',
          hospitalId: counter.hospitalId,
          ipAddress: context.ipAddress,
          newValue: {
            counterId: counter.id,
            openingCash: dto.openingCash,
            takenOverFromId: handover?.id ?? null,
          },
        },
        tx,
      );

      return created;
    });
    const [view] = await toShiftViews(this.prisma, [shift]);

    return view;
  }

  async end(id: string, dto: EndShiftDto, context: ActorContext) {
    const shift = await this.prisma.$transaction(async (tx) => {
      // Billing holds this lock too, so no bill lands in the shift while it is being counted.
      await lockRow(tx, 'counter_shifts', id);
      const existing = await tx.counterShift.findFirst({ where: { id } });

      if (!existing) {
        throw new NotFoundException('Shift not found.');
      }

      if (existing.status !== CounterShiftStatus.OPEN) {
        throw new ConflictException('This shift has already ended.');
      }

      if (
        existing.openedBy !== context.actorId &&
        !context.permissions?.includes('POS_DAY_CLOSE')
      ) {
        throw new ForbiddenException(
          'Only the cashier who opened this shift, or an admin, can end it.',
        );
      }

      return await this.finish(tx, existing, dto, context);
    });
    const [view] = await toShiftViews(this.prisma, [shift]);

    return view;
  }

  /**
   * An admin closes a shift whose counter no till reaches (its till was removed or never set up),
   * so it could never be ended on one: its bills are tallied as on a till, with a reason in place
   * of the note and the cash count only if someone did count it.
   */
  async endWithoutTill(id: string, dto: EndShiftWithoutTillDto, context: ActorContext) {
    const shift = await this.prisma.$transaction(async (tx) => {
      await lockRow(tx, 'counter_shifts', id);
      // Read under the admin's own locations: a shift elsewhere is not found.
      const existing = await tx.counterShift.findFirst({
        include: { counter: { select: { id: true, posDeviceId: true, restaurantId: true } } },
        where: { id },
      });

      if (!existing) {
        throw new NotFoundException('Shift not found.');
      }

      if (existing.status !== CounterShiftStatus.OPEN) {
        throw new ConflictException('This shift has already ended.');
      }

      if ((await countersWithTill(tx, [existing.counter])).size) {
        throw new ConflictException('That counter has a till. End the shift on its till.');
      }

      return await this.finish(
        tx,
        existing,
        { countedCash: dto.countedCash ?? null, handover: false, note: dto.reason },
        context,
        { reason: dto.reason, withoutTill: true },
      );
    });
    const [view] = await toShiftViews(this.prisma, [shift]);

    return view;
  }

  /** Ends an open shift: tallies its bills, works out the cash expected, and records it. */
  private async finish(
    tx: Prisma.TransactionClient,
    existing: CounterShift,
    dto: { countedCash?: number | null; handover: boolean; note?: string },
    context: ActorContext,
    audited: Record<string, unknown> = {},
  ) {
    const id = existing.id;
    const ended = await tx.counterShift.update({
      data: {
        ...(await shiftFigures(tx, existing)),
        closedAt: new Date(),
        closedBy: context.actorId ?? null,
        countedCash: dto.countedCash ?? null,
        handoverStock: dto.handover ? await counterStockNow(tx, existing.counterId) : Prisma.DbNull,
        note: optionalText(dto.note) ?? null,
        // Closed on its till for the day. One no till reaches is only being cleared away.
        reviewNeeded: !dto.handover && !audited.withoutTill,
        status: dto.handover ? CounterShiftStatus.HANDED_OVER : CounterShiftStatus.CLOSED,
      },
      where: { id },
    });

    await this.auditLog.record(
      {
        action: dto.handover ? 'SHIFT_HANDOVER' : 'SHIFT_CLOSE',
        actorId: context.actorId,
        entityId: id,
        entityName: 'counter_shifts',
        hospitalId: existing.hospitalId,
        ipAddress: context.ipAddress,
        newValue: {
          countedCash: dto.countedCash ?? null,
          expectedCash: toNumber(ended.expectedCash ?? 0),
          status: ended.status,
          ...audited,
        },
      },
      tx,
    );

    return ended;
  }

  async closeDay(dto: CloseDayDto, context: ActorContext) {
    const counter = await this.pos.findCounter(dto.counterId);
    const today = siteBusinessDate(new Date());
    const date = dto.date?.slice(0, 10) ?? today;

    if (date > today) {
      throw new BadRequestException('A day can only be closed once it has started.');
    }

    return this.prisma.$transaction(async (tx) => {
      // Opening a shift takes this lock too, so none can open while the day is being closed.
      await lockRow(tx, 'counters', counter.id);
      const [open, closed] = await Promise.all([
        tx.counterShift.findFirst({
          select: { id: true },
          where: { counterId: counter.id, status: CounterShiftStatus.OPEN },
        }),
        tx.counterDayClose.findFirst({
          select: { id: true },
          where: { businessDate: toDateOnly(date), counterId: counter.id },
        }),
      ]);

      if (open) {
        throw new ConflictException('End the open shift at this counter before closing the day.');
      }

      if (closed) {
        throw new ConflictException('This day is already closed at this counter.');
      }

      // No shift is open, so no bill can land on the day while its takings are read.
      const { bills, byPaymentMode, cancelled, complimentary, sales } = await this.pos.summary({
        counterId: counter.id,
        date,
      });
      const close = await tx.counterDayClose.create({
        data: {
          businessDate: toDateOnly(date),
          closedBy: context.actorId ?? null,
          counterId: counter.id,
          hospitalId: counter.hospitalId,
          summary: { bills, byPaymentMode, cancelled, complimentary, sales },
        },
      });

      await this.auditLog.record(
        {
          action: 'DAY_CLOSE',
          actorId: context.actorId,
          entityId: close.id,
          entityName: 'counter_day_closes',
          hospitalId: counter.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { businessDate: date, counterId: counter.id, sales },
        },
        tx,
      );
      const names = await userNames(tx, [close.closedBy]);

      return {
        businessDate: date,
        closedAt: close.closedAt,
        closedByName: close.closedBy ? (names.get(close.closedBy) ?? null) : null,
      };
    });
  }
}
