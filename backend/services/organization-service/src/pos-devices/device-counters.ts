import { codeCase } from '@aahar/config';
import { ConflictException } from '@nestjs/common';
import { CounterShiftStatus, type Prisma } from '@prisma/client';

type Client = Prisma.TransactionClient;

const counterSelect = {
  counterCode: true,
  counterName: true,
  hospitalId: true,
  id: true,
  isActive: true,
  posDeviceId: true,
  restaurantId: true,
} satisfies Prisma.CounterSelect;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DeviceCounter = Prisma.CounterGetPayload<{ select: typeof counterSelect }>;

/** What a sync changed, for the audit log: each counter before (null: made now) and after. */
export type CounterChange = { after: DeviceCounter; before: DeviceCounter | null };

/** `code` as counter codes are saved (upper case), or the first of code-2, code-3… not taken. */
export function freeCounterCode(code: string, taken: ReadonlySet<string>): string {
  const base = codeCase(code);
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;

  return candidate;
}

/**
 * A POS device's till bills at one counter in each restaurant it serves: its own. Each active
 * restaurant it serves without one gets one: the restaurant's counter no device has (one with a
 * shift open first, else the oldest), else a new one named after the device. One it has but
 * switched off is switched on. With `release`, its counters at restaurants it no longer serves
 * are let go of, unless a shift is open there: that shift could then be ended nowhere.
 */
export async function syncDeviceCounters(
  tx: Client,
  device: { code: string; id: string; name: string },
  actorId: string | undefined,
  { release }: { release: boolean },
): Promise<CounterChange[]> {
  const [links, own] = await Promise.all([
    tx.posDeviceRestaurant.findMany({
      select: { restaurant: { select: { hospitalId: true, id: true, isActive: true } } },
      where: { deletedAt: null, isActive: true, posDeviceId: device.id },
    }),
    tx.counter.findMany({
      orderBy: { createdAt: 'asc' },
      select: counterSelect,
      where: { deletedAt: null, posDeviceId: device.id },
    }),
  ]);
  const served = new Set(links.map((link) => link.restaurant.id));
  const changes: CounterChange[] = [];

  if (release) {
    changes.push(
      ...(await releaseCounters(
        tx,
        own.filter((counter) => !served.has(counter.restaurantId)),
        actorId,
        (restaurantName) => `before taking ${restaurantName} off this device`,
      )),
    );
  }

  for (const { restaurant } of links) {
    if (!restaurant.isActive) continue;

    const mine = own.filter((counter) => counter.restaurantId === restaurant.id);

    if (mine.length) {
      if (!mine.some((counter) => counter.isActive)) {
        const before = mine.at(-1)!;
        const after = await tx.counter.update({
          data: { isActive: true, updatedBy: actorId },
          select: counterSelect,
          where: { id: before.id },
        });
        changes.push({ after, before });
      }
      continue;
    }

    const active = await tx.counter.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        ...counterSelect,
        shifts: { select: { id: true }, take: 1, where: { status: CounterShiftStatus.OPEN } },
      },
      where: { deletedAt: null, isActive: true, restaurantId: restaurant.id },
    });
    // No device's: none named, or one deleted, or text that names no device (typed in by hand).
    const named = [
      ...new Set(
        active.flatMap(({ posDeviceId }) =>
          posDeviceId && uuid.test(posDeviceId) ? [posDeviceId] : [],
        ),
      ),
    ];
    const live = named.length
      ? new Set(
          (
            await tx.posDevice.findMany({
              select: { id: true },
              where: { deletedAt: null, id: { in: named } },
            })
          ).map((entry) => entry.id),
        )
      : new Set<string>();
    const free = active.filter(({ posDeviceId }) => !posDeviceId || !live.has(posDeviceId));
    const adopted = free.find((counter) => counter.shifts.length) ?? free[0];

    if (adopted) {
      const { shifts: _shifts, ...before } = adopted;
      const after = await tx.counter.update({
        data: { posDeviceId: device.id, updatedBy: actorId },
        select: counterSelect,
        where: { id: adopted.id },
      });
      changes.push({ after, before });
      continue;
    }

    const taken = await tx.counter.findMany({
      select: { counterCode: true },
      where: { restaurantId: restaurant.id },
    });
    const after = await tx.counter.create({
      data: {
        counterCode: freeCounterCode(device.code, new Set(taken.map((row) => row.counterCode))),
        counterName: device.name,
        createdBy: actorId,
        hospitalId: restaurant.hospitalId,
        posDeviceId: device.id,
        restaurantId: restaurant.id,
        updatedBy: actorId,
      },
      select: counterSelect,
    });
    changes.push({ after, before: null });
  }

  return changes;
}

/** A deleted device lets go of all its counters, unless a shift is open at one. */
export async function releaseDeviceCounters(
  tx: Client,
  deviceId: string,
  actorId: string | undefined,
): Promise<CounterChange[]> {
  const own = await tx.counter.findMany({
    select: counterSelect,
    where: { deletedAt: null, posDeviceId: deviceId },
  });

  return releaseCounters(tx, own, actorId, () => 'before deleting this device');
}

async function releaseCounters(
  tx: Client,
  counters: DeviceCounter[],
  actorId: string | undefined,
  before: (restaurantName: string) => string,
): Promise<CounterChange[]> {
  if (!counters.length) return [];

  const open = await tx.counterShift.findFirst({
    select: {
      counter: { select: { restaurant: { select: { restaurantName: true } } } },
    },
    where: {
      counterId: { in: counters.map((counter) => counter.id) },
      status: CounterShiftStatus.OPEN,
    },
  });

  if (open) {
    const { restaurant } = open.counter;
    throw new ConflictException(
      `A shift is still open at ${restaurant.restaurantName}. End it ${before(restaurant.restaurantName)}.`,
    );
  }

  return Promise.all(
    counters.map(async (counter) => ({
      after: await tx.counter.update({
        data: { posDeviceId: null, updatedBy: actorId },
        select: counterSelect,
        where: { id: counter.id },
      }),
      before: counter,
    })),
  );
}
