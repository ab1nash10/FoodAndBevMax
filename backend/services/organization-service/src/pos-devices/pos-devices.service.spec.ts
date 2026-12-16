import { strict as assert } from 'node:assert';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { test } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PosDevicesRepository } from './pos-devices.repository';
import { freeCounterCode } from './device-counters';
import { PosDevicesService } from './pos-devices.service';

interface Device {
  code: string;
  deletedAt: Date | null;
  hospitalId: string;
  hostName: string | null;
  id: string;
  isActive: boolean;
  legalEntityId: string | null;
  name: string;
  restaurantIds: string[];
  /** Who may open its till, from which computer. */
  users?: Array<{ hostName: string; tillKeyHash: string | null; userId: string }>;
}

const people: Record<string, string> = { 'am-1': 'Area Manager', 'cashier-1': 'Cashier One' };

const hospitals = [
  { id: 'saket', isActive: true, legalEntityId: 'entity-a' },
  { id: 'closed', isActive: false, legalEntityId: 'entity-a' },
  { id: 'patparganj', isActive: true, legalEntityId: 'entity-b' },
];
const restaurants = [
  { hospitalId: 'saket', id: 'cafe', legalEntityId: null, restaurantName: 'Cafe' },
  { hospitalId: 'saket', id: 'canteen', legalEntityId: 'entity-b', restaurantName: 'Canteen' },
  { hospitalId: 'patparganj', id: 'kiosk', legalEntityId: null, restaurantName: 'Kiosk' },
];
const entityName = (id: string | null) => (id ? { entityName: id, id } : null);

// Stands in for the repository and the transaction client: devices and their restaurant links in
// memory, filtered like the real queries (host names compared case-insensitively).
function serviceWith(devices: Device[]) {
  const audits: string[] = [];
  const synced: Array<{ id: string; restaurantIds: string[] }> = [];
  // Counter syncs, in order: the device, and whether it let go of counters (a delete: all).
  const counterSyncs: Array<[string, 'add' | 'all' | 'release']> = [];
  const withRelations = (device: Device) => ({
    ...device,
    hospital: {
      hospitalCode: device.hospitalId,
      hospitalName: device.hospitalId,
      id: device.hospitalId,
      isActive: true,
    },
    isInvoicePrintEnabled: false,
    isKotPrintEnabled: false,
    users: (device.users ?? []).map((row) => ({
      ...row,
      user: { employeeCode: row.userId, name: people[row.userId] },
    })),
    restaurants: device.restaurantIds.map((restaurantId) => ({
      restaurant: {
        ...restaurants.find((entry) => entry.id === restaurantId)!,
        isActive: true,
        restaurantCode: restaurantId,
      },
      restaurantId,
    })),
  });
  const tx = {
    // Every listed user here is active, except 'gone'.
    user: {
      count: ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => id in people).length,
    },
    // Other live devices and their computers; the service compares the names itself.
    posDevice: {
      findMany: ({ where }: { where: { id?: { not: string } } }) =>
        devices
          .filter((entry) => !entry.deletedAt && entry.id !== where.id?.not)
          .map((entry) => ({
            hostName: entry.hostName,
            name: entry.name,
            users: (entry.users ?? []).map(({ hostName }) => ({ hostName })),
          })),
    },
    legalEntity: {
      findFirst: ({ where }: { where: { id: string } }) =>
        ['entity-a', 'entity-b'].includes(where.id) ? { id: where.id } : null,
    },
    // The legal-entity check: every link of the device, with each side's entity.
    posDeviceRestaurant: {
      findMany: ({ where }: { where: { AND: Array<{ posDeviceId?: string }> } }) => {
        const device = devices.find((entry) => entry.id === where.AND[0]!.posDeviceId)!;
        const deviceHospital = hospitals.find((entry) => entry.id === device.hospitalId)!;
        return device.restaurantIds.map((restaurantId) => {
          const restaurant = restaurants.find((entry) => entry.id === restaurantId)!;
          const restaurantHospital = hospitals.find((entry) => entry.id === restaurant.hospitalId)!;
          return {
            posDevice: {
              hospital: { legalEntity: entityName(deviceHospital.legalEntityId) },
              legalEntity: entityName(device.legalEntityId),
              name: device.name,
            },
            restaurant: {
              hospital: { legalEntity: entityName(restaurantHospital.legalEntityId) },
              legalEntity: entityName(restaurant.legalEntityId),
              restaurantName: restaurant.restaurantName,
            },
          };
        });
      },
    },
  };
  const repository = {
    create: (data: Omit<Device, 'deletedAt' | 'id' | 'restaurantIds'>) => {
      const device = {
        ...data,
        deletedAt: null,
        id: `device-${devices.length + 1}`,
        restaurantIds: [],
      };
      devices.push(device);
      return withRelations(device);
    },
    findActiveById: (id: string) => {
      const device = devices.find((entry) => entry.id === id && !entry.deletedAt);
      return device ? withRelations(device) : null;
    },
    count: () => devices.filter((entry) => !entry.deletedAt).length,
    findMany: () => devices.filter((entry) => !entry.deletedAt).map(withRelations),
    findActiveHospital: (id: string) => hospitals.find((entry) => entry.id === id) ?? null,
    findActiveRestaurants: (ids: string[], hospitalId: string) =>
      restaurants.filter((entry) => ids.includes(entry.id) && entry.hospitalId === hospitalId),
    findByCodeWithinHospital: (hospitalId: string, code: string, excludeId?: string) =>
      devices.find(
        (entry) => entry.hospitalId === hospitalId && entry.code === code && entry.id !== excludeId,
      ) ?? null,
    // Each restaurant it serves has its counter, named after the device; the first sync makes it.
    findCounters: (ids: string[]) =>
      devices
        .filter((entry) => ids.includes(entry.id))
        .flatMap((entry) =>
          entry.restaurantIds.map((restaurantId) => ({
            counterCode: entry.code,
            counterName: entry.name,
            hasTill: false,
            id: `counter-${entry.id}-${restaurantId}`,
            isActive: true,
            openShift: null,
            posDeviceId: entry.id,
            restaurant: { restaurantName: restaurantId },
            restaurantId,
          })),
        ),
    releaseCounters: (id: string) => {
      counterSyncs.push([id, 'all']);
      return [];
    },
    syncCounters: (entry: { id: string }, _actorId: string, release: boolean) => {
      counterSyncs.push([entry.id, release ? 'release' : 'add']);
      return counterSyncs.filter(([id]) => id === entry.id).length === 1
        ? [{ after: { hospitalId: 'saket', id: `counter-${entry.id}` }, before: null }]
        : [];
    },
    softDeleteChildren: (id: string) => {
      devices.find((entry) => entry.id === id)!.restaurantIds = [];
    },
    syncRestaurants: (id: string, restaurantIds: string[]) => {
      synced.push({ id, restaurantIds });
      devices.find((entry) => entry.id === id)!.restaurantIds = restaurantIds;
    },
    // As the real one: a changed computer loses its key, a dropped user their row.
    syncUsers: (id: string, users: Array<{ hostName: string; userId: string }>) => {
      const device = devices.find((entry) => entry.id === id)!;
      device.users = users.map((user) => {
        const row = device.users?.find((entry) => entry.userId === user.userId);
        return row?.hostName === user.hostName ? row : { ...user, tillKeyHash: null };
      });
    },
    transaction: <T>(handler: (client: unknown) => Promise<T>) => handler(tx),
    update: (id: string, data: Record<string, unknown>) => {
      const device = devices.find((entry) => entry.id === id)!;
      const { hospital, legalEntity, ...rest } = data as {
        hospital?: { connect: { id: string } };
        legalEntity?: { connect?: { id: string }; disconnect?: true };
      };
      Object.assign(device, rest);
      if (hospital) device.hospitalId = hospital.connect.id;
      if (legalEntity) device.legalEntityId = legalEntity.connect?.id ?? null;
      return withRelations(device);
    },
  };
  const service = new PosDevicesService(
    {
      record: (entry: { action: string }) => {
        audits.push(entry.action);
        return Promise.resolve();
      },
    } as unknown as AuditLogService,
    repository as unknown as PosDevicesRepository,
  );

  return { audits, counterSyncs, service, synced };
}

const device = (overrides: Partial<Device>): Device => ({
  code: 'POS-01',
  deletedAt: null,
  hospitalId: 'saket',
  hostName: 'MAX-SKT-POS-01',
  id: 'device-1',
  isActive: true,
  legalEntityId: null,
  name: 'Ground floor till',
  restaurantIds: ['cafe'],
  ...overrides,
});
const actor = { actorId: 'admin-1' };

test('a till host name is tagged to one POS device only, whatever its case', async () => {
  const { service } = serviceWith([device({})]);

  await assert.rejects(
    service.create(
      { code: 'POS-02', hospitalId: 'saket', hostName: ' max-skt-pos-01 ', name: 'Second till' },
      actor,
    ),
    (error: unknown) =>
      error instanceof ConflictException &&
      error.message ===
        'max-skt-pos-01 is already on POS device Ground floor till. A computer can open only one POS device: remove it there first, or use another computer.',
  );
  // A device keeps its own host name on an edit.
  await assert.doesNotReject(service.update('device-1', { hostName: 'MAX-SKT-POS-01' }, actor));
});

test('a host name freed by a deleted device can be used again', async () => {
  const { service } = serviceWith([device({ deletedAt: new Date() })]);

  const created = await service.create(
    { code: 'POS-02', hospitalId: 'saket', hostName: 'MAX-SKT-POS-01', name: 'Replacement' },
    actor,
  );
  assert.equal(created.hostName, 'MAX-SKT-POS-01');
});

// The user, 2026-12-07: a POS can be opened from many computers, a computer opens one POS.
test('a computer opens one POS device only, whoever is listed with it', async () => {
  const { service } = serviceWith([
    device({ users: [{ hostName: 'SKT-POS-07', tillKeyHash: null, userId: 'cashier-1' }] }),
  ]);
  const taken = (computer: string) => (error: unknown) =>
    error instanceof ConflictException &&
    error.message ===
      `${computer} is already on POS device Ground floor till. A computer can open only one POS device: remove it there first, or use another computer.`;

  // Another user with that computer (any case, with its domain) on a second device.
  await assert.rejects(
    service.create(
      {
        code: 'POS-02',
        hospitalId: 'saket',
        name: 'Second till',
        users: [{ hostName: 'skt-pos-07.maxhealthcare.com', userId: 'am-1' }],
      },
      actor,
    ),
    taken('skt-pos-07.maxhealthcare.com'),
  );
  // A second device's host name: neither a computer listed on the first nor the first's host name.
  for (const hostName of ['SKT-POS-07', 'max-skt-pos-01']) {
    await assert.rejects(
      service.create({ code: 'POS-02', hospitalId: 'saket', hostName, name: 'Second till' }, actor),
      taken(hostName),
    );
  }
  // One device: many computers, and users sharing one.
  await assert.doesNotReject(
    service.update(
      'device-1',
      {
        hostName: 'MAX-SKT-POS-01',
        users: [
          { hostName: 'SKT-POS-07', userId: 'cashier-1' },
          { hostName: 'SKT-POS-08', userId: 'am-1' },
        ],
      },
      actor,
    ),
  );
  await assert.doesNotReject(
    service.update(
      'device-1',
      {
        users: [
          { hostName: 'SKT-POS-07', userId: 'cashier-1' },
          { hostName: 'skt-pos-07', userId: 'am-1' },
        ],
      },
      actor,
    ),
  );
});

test('a device code is unique within its location', async () => {
  const { service } = serviceWith([device({})]);

  await assert.rejects(
    service.create({ code: 'POS-01', hospitalId: 'saket', name: 'Clash' }, actor),
    ConflictException,
  );
  await assert.doesNotReject(
    service.create({ code: 'POS-01', hospitalId: 'patparganj', name: 'Other site' }, actor),
  );
});

test('a device serves only active restaurants of its own active location', async () => {
  const { service } = serviceWith([]);

  await assert.rejects(
    service.create({ code: 'P', hospitalId: 'closed', name: 'Till' }, actor),
    BadRequestException,
  );
  await assert.rejects(
    service.create(
      { code: 'P', hospitalId: 'saket', name: 'Till', restaurantIds: ['kiosk'] },
      actor,
    ),
    (error: unknown) => error instanceof BadRequestException && /do not belong/.test(error.message),
  );
  await assert.rejects(
    service.create({ code: 'P', hospitalId: 'saket', legalEntityId: 'gone', name: 'Till' }, actor),
    (error: unknown) => error instanceof BadRequestException && /active entity/.test(error.message),
  );
});

test('a device bills for one legal entity, so it cannot serve another entity’s restaurant', async () => {
  const { audits, service, synced } = serviceWith([]);

  await assert.rejects(
    service.create(
      { code: 'P', hospitalId: 'saket', name: 'Till', restaurantIds: ['cafe', 'canteen'] },
      actor,
    ),
    (error: unknown) =>
      error instanceof BadRequestException &&
      /Till bills under entity-a, but Canteen belongs to entity-b/.test(error.message),
  );

  // The same restaurant twice is linked once.
  const created = await service.create(
    { code: 'Q', hospitalId: 'saket', name: 'Till', restaurantIds: ['cafe', 'cafe'] },
    actor,
  );
  assert.deepEqual(created.restaurantIds, ['cafe']);
  assert.deepEqual(synced.at(-1), { id: created.id, restaurantIds: ['cafe'] });
  assert.equal(created.isActive, true);
  assert.equal(audits.at(-1), 'POS_DEVICE_CREATE');
});

test('restaurant links change only when sent, or when the device moves location', async () => {
  const { service, synced } = serviceWith([device({})]);

  await service.update('device-1', { name: 'Renamed' }, actor);
  assert.equal(synced.length, 0);

  // Moving location drops links to the old location's restaurants.
  const moved = await service.update('device-1', { hospitalId: 'patparganj' }, actor);
  assert.deepEqual(synced, [{ id: 'device-1', restaurantIds: [] }]);
  assert.equal(moved.hospitalId, 'patparganj');
  assert.deepEqual(moved.restaurantIds, []);
});

test('switching a device off is logged as a status change; deleting it drops its links', async () => {
  const { audits, service } = serviceWith([device({})]);

  await service.update('device-1', { isActive: false }, actor);
  assert.equal(audits.at(-1), 'POS_DEVICE_STATUS_CHANGE');
  await service.update('device-1', { isActive: false, name: 'Same status' }, actor);
  assert.equal(audits.at(-1), 'POS_DEVICE_UPDATE');

  assert.deepEqual(await service.remove('device-1', actor), { id: 'device-1' });
  assert.equal(audits.at(-1), 'POS_DEVICE_DELETE');
  await assert.rejects(service.getById('device-1'), NotFoundException);
});

test('only a Super Admin may move a POS device to another legal entity', async () => {
  const { service } = serviceWith([device({ legalEntityId: 'entity-a', restaurantIds: [] })]);

  await assert.rejects(
    service.update('device-1', { legalEntityId: 'entity-b' }, actor),
    (error: unknown) =>
      error instanceof ForbiddenException &&
      error.message === 'Only a Super Admin can change the legal entity',
  );
  await assert.rejects(
    service.update('device-1', { legalEntityId: null }, actor),
    ForbiddenException,
  );
  // The form sends the current entity back with every save.
  await assert.doesNotReject(
    service.update('device-1', { legalEntityId: 'entity-a', name: 'Till' }, actor),
  );

  const moved = await service.update(
    'device-1',
    { legalEntityId: 'entity-b' },
    { ...actor, roles: ['Super Admin'] },
  );
  assert.equal(moved.legalEntityId, 'entity-b');
});

test('a device lists who may open its till, each with their own computer, once and active', async () => {
  const devices: Device[] = [
    {
      code: 'P1',
      deletedAt: null,
      hospitalId: 'saket',
      hostName: null,
      id: 'device-1',
      isActive: true,
      legalEntityId: 'entity-a',
      name: 'Cafe Till',
      restaurantIds: [],
      users: [{ hostName: 'SKT-POS-01', tillKeyHash: 'hash-1', userId: 'cashier-1' }],
    },
  ];
  const { service } = serviceWith(devices);
  const actor = { actorId: 'admin' };

  // The area manager is added with his laptop; the cashier's computer and key stay as they were.
  const saved = await service.update(
    'device-1',
    {
      users: [
        { hostName: 'SKT-POS-01', userId: 'cashier-1' },
        { hostName: 'HO-LAP-1651', userId: 'am-1' },
      ],
    },
    actor,
  );
  assert.deepEqual(
    saved.users.map((user) => [user.name, user.hostName, user.enrolled]),
    [
      ['Cashier One', 'SKT-POS-01', true],
      ['Area Manager', 'HO-LAP-1651', false],
    ],
  );
  assert.equal(saved.hasActiveTillKey, true);

  // Each user once; only active users.
  await assert.rejects(
    service.update(
      'device-1',
      {
        users: [
          { hostName: 'A', userId: 'am-1' },
          { hostName: 'B', userId: 'am-1' },
        ],
      },
      actor,
    ),
    BadRequestException,
  );
  await assert.rejects(
    service.update('device-1', { users: [{ hostName: 'A', userId: 'gone' }] }, actor),
    BadRequestException,
  );

  // A user's computer opens one device: typing its name must say which.
  await assert.rejects(
    service.create(
      {
        code: 'P2',
        hospitalId: 'saket',
        name: 'Canteen Till',
        users: [{ hostName: 'ho-lap-1651.maxhealthcare.com', userId: 'am-1' }],
      },
      actor,
    ),
    (error: unknown) =>
      error instanceof ConflictException &&
      error.message.startsWith('ho-lap-1651.maxhealthcare.com is already on POS device Cafe Till.'),
  );

  // A new computer name loses the old key; a user left off is removed.
  const moved = await service.update(
    'device-1',
    { users: [{ hostName: 'SKT-POS-02', userId: 'cashier-1' }] },
    actor,
  );
  assert.deepEqual(
    moved.users.map((user) => [user.userId, user.enrolled]),
    [['cashier-1', false]],
  );
});

test('a new counter code takes the device code, numbered on when a counter has it', () => {
  assert.equal(freeCounterCode(' pos-01 ', new Set()), 'POS-01');
  assert.equal(freeCounterCode('POS-01', new Set(['POS-01', 'POS-01-2'])), 'POS-01-3');
});

test('every save gives the device its counters; only a changed restaurant list lets any go', async () => {
  const { audits, counterSyncs, service } = serviceWith([]);

  const created = await service.create(
    { code: 'Q', hospitalId: 'saket', name: 'Till', restaurantIds: ['cafe'] },
    actor,
  );
  assert.deepEqual(counterSyncs, [[created.id, 'add']]);
  // The counter it got is logged, and the device shows it, with its shift.
  assert.deepEqual(audits, ['COUNTER_CREATE', 'POS_DEVICE_CREATE']);
  assert.deepEqual(created.counters, [
    {
      counterCode: 'Q',
      counterName: 'Till',
      hasTill: false,
      id: `counter-${created.id}-cafe`,
      isActive: true,
      openShift: null,
      restaurant: { restaurantName: 'cafe' },
      restaurantId: 'cafe',
    },
  ]);
  assert.deepEqual((await service.getById(created.id)).counters, created.counters);
  assert.deepEqual(
    (await service.list({})).items.map((entry) => entry.counters.length),
    [1],
  );

  // A save that keeps its restaurants still fills in a missing counter, and lets none go.
  await service.update(created.id, { name: 'Renamed' }, actor);
  await service.update(created.id, { restaurantIds: [] }, actor);
  assert.deepEqual(counterSyncs.slice(1), [
    [created.id, 'add'],
    [created.id, 'release'],
  ]);

  await service.remove(created.id, actor);
  assert.deepEqual(counterSyncs.at(-1), [created.id, 'all']);
});
