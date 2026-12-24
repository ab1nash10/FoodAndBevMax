import { strict as assert } from 'node:assert';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { JwtRequestUser } from '@aahar/auth';
import { Prisma } from '@prisma/client';
import { test, vi } from 'vitest';
import type { AuditLogService } from '../common/audit/audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import { UsersService } from './users.service';

// The permission catalogue: id → code.
const catalogue: Record<string, string> = {
  'perm-kot': 'KOT_VIEW',
  'perm-menu': 'MENU_UPDATE',
  'perm-user': 'USER_UPDATE',
};

const role = (
  id: string,
  name: string,
  locationScope: string,
  permissionIds: string[],
  status = 'ACTIVE',
) => ({
  description: null,
  id,
  locationScope,
  name,
  permissionIds,
  // As userInclude reads it: only the operator access codes (none of these fake ones are).
  permissions: [] as Array<{ permission: { code: string } }>,
  status,
});
const roles = {
  admin: role('role-admin', 'Admin', 'MULTI', ['perm-user']),
  kitchen: role('role-kitchen', 'Kitchen', 'SINGLE', ['perm-kot']),
  menu: role('role-menu', 'Menu Lead', 'SINGLE', ['perm-menu']),
  delivery: role('role-delivery', 'Delivery Operator', 'SINGLE', []),
  pos: role('role-pos', 'POS Operator', 'SINGLE', ['perm-kot']),
  retired: role('role-retired', 'Retired', 'SINGLE', [], 'INACTIVE'),
  superAdmin: role('role-sa', 'Super Admin', 'ALL', ['perm-kot', 'perm-menu', 'perm-user']),
};
type RoleRow = ReturnType<typeof role>;

const hospitals = ['h1', 'h2', 'h3'];

function userRow(id: string, name: string, userRole: RoleRow | null, hospitalIds: string[]) {
  return {
    assignedHospitals: hospitalIds.map((hospitalId) => ({
      hospital: { hospitalName: hospitalId, id: hospitalId },
      hospitalId,
    })),
    avatarUrl: null,
    createdAt: new Date(),
    deletedAt: null as Date | null,
    designation: null as string | null,
    email: `${id}@max.in` as string | null,
    employeeCode: id.toUpperCase(),
    hospitalId: hospitalIds[0] ?? null,
    id,
    lastActiveAt: null,
    mobile: `9${String(hospitalIds.length).padStart(9, '0')}`,
    name,
    operatorHospitalId: null as string | null,
    permissionOverrides: [] as Array<{ granted: boolean; permission: { code: string } }>,
    roles: userRole ? [{ role: userRole }] : [],
    sessionVersion: 0,
    status: 'ACTIVE',
    updatedAt: new Date(),
  };
}
type UserRow = ReturnType<typeof userRow>;

const actor = (
  id: string,
  roleNames: string[],
  locationScope: JwtRequestUser['locationScope'],
  allowedHospitalIds: string[] | null,
  permissions: string[],
): JwtRequestUser => ({ allowedHospitalIds, id, locationScope, permissions, roles: roleNames });
const context = (user: JwtRequestUser) => ({
  actor: user,
  actorId: user.id,
  actorRoles: user.roles,
});

const superAdmin = context(
  actor('actor-sa', ['Super Admin'], 'ALL', null, Object.values(catalogue)),
);
// An Admin working at h1 and h2, holding user and KOT permissions but not menu.
const admin = context(
  actor('u-admin', ['Admin'], 'MULTI', ['h1', 'h2'], ['USER_UPDATE', 'KOT_VIEW']),
);
// A single-location supervisor allowed to manage users.
const supervisor = context(
  actor('u-sup', ['Supervisor'], 'SINGLE', ['h1'], ['USER_UPDATE', 'KOT_VIEW']),
);

const onlySuperAdmin = (error: unknown) =>
  error instanceof ForbiddenException &&
  error.message === 'Only a Super Admin can change Super Admin access';
const badRequest = (pattern: RegExp) => (error: unknown) =>
  error instanceof BadRequestException && pattern.test(error.message);
const forbidden = (pattern: RegExp) => (error: unknown) =>
  error instanceof ForbiddenException && pattern.test(error.message);

const newUser = (roleIds: string | string[], hospitalIds?: string[]) => ({
  email: 'Asha.K@Max.IN',
  employeeCode: 'EMP9',
  hospitalIds,
  mobile: '9876543210',
  name: 'Asha K',
  roleIds: [roleIds].flat(),
});

function usersService(options: { createError?: Error; superAdminsLeft?: number } = {}) {
  const users = new Map<string, UserRow>(
    [
      userRow('u-sa', 'Sam', roles.superAdmin, ['h1']),
      userRow('u-admin', 'Anil', roles.admin, ['h1', 'h2']),
      userRow('u-cook', 'Cook', roles.kitchen, ['h1']),
      userRow('u-menu', 'Meera', roles.menu, ['h2']),
      userRow('u-far', 'Vik', roles.kitchen, ['h3']),
      userRow('u-shared', 'Shared', roles.admin, ['h1', 'h3']),
    ].map((user) => [user.id, user]),
  );
  const roleById = new Map(Object.values(roles).map((row) => [row.id, row]));
  const writes: Array<[string, unknown]> = [];
  const write = (name: string, apply?: (args: never) => void) => (args: never) => {
    writes.push([name, args]);
    apply?.(args);
    return Promise.resolve({ count: 1 });
  };
  const userById = (id: string) => {
    const user = users.get(id);
    if (!user) throw new Error(`no user ${id}`);
    return user;
  };
  // The reach filter userReachWhere adds: an OR of "works at one of these hospitals".
  const withinReach = (user: UserRow, where: { OR?: Array<{ hospitalId?: { in: string[] } }> }) => {
    const allowed = where.OR?.[0]?.hospitalId?.in;
    const worksAt = [
      user.hospitalId,
      ...user.assignedHospitals.map(({ hospitalId }) => hospitalId),
    ];
    return !allowed || worksAt.some((id) => id !== null && allowed.includes(id));
  };
  const permissionRows = (ids: string[]) =>
    ids.map((id) => ({
      action: 'X',
      code: catalogue[id] ?? '',
      description: null,
      id,
      module: 'M',
    }));

  const db = {
    $queryRaw: vi.fn((_sql: TemplateStringsArray, ..._values: unknown[]) => Promise.resolve([])),
    hospital: {
      count: ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.filter((id) => hospitals.includes(id)).length),
    },
    permission: {
      count: ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.filter((id) => id in catalogue).length),
      findMany: ({ where }: { where: { id?: { in: string[] } } }) =>
        Promise.resolve(permissionRows(where.id?.in ?? Object.keys(catalogue))),
    },
    role: {
      findFirst: ({ where }: { where: { id: string } }) => {
        const row = roleById.get(where.id);
        return Promise.resolve(
          row && {
            ...row,
            permissions: row.permissionIds.map((id) => ({ permission: { code: catalogue[id] } })),
          },
        );
      },
    },
    rolePermission: {
      findMany: ({ where }: { where: { roleId: { in: string[] } } }) =>
        Promise.resolve(
          where.roleId.in.flatMap(
            (id) => roleById.get(id)?.permissionIds.map((permissionId) => ({ permissionId })) ?? [],
          ),
        ),
    },
    user: {
      count: () => Promise.resolve(options.superAdminsLeft ?? 1),
      create: (args: { data: Partial<UserRow> }) => {
        writes.push(['user.create', args]);
        if (options.createError) return Promise.reject(options.createError);
        users.set('u-new', {
          ...userRow('u-new', 'New', null, []),
          ...args.data,
          hospitalId: null,
        });
        return Promise.resolve({ id: 'u-new' });
      },
      findFirst: ({
        where,
      }: {
        where: { id: string; OR?: Array<{ hospitalId?: { in: string[] } }> };
      }) => {
        const user = users.get(where.id);
        // A copy, like a real query: later writes must not change what the service already read.
        return Promise.resolve(
          user && !user.deletedAt && withinReach(user, where) ? structuredClone(user) : null,
        );
      },
      findFirstOrThrow: ({ where }: { where: { id: string } }) =>
        Promise.resolve(structuredClone(userById(where.id))),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(users.get(where.id) ?? null),
      update: (args: { data: Partial<UserRow>; where: { id: string } }) => {
        writes.push(['user.update', args]);
        Object.assign(userById(args.where.id), args.data);
        return Promise.resolve(structuredClone(userById(args.where.id)));
      },
      // One user by id is written only while it still matches (deletedAt: null), as in Postgres.
      updateMany: (args: {
        data: Partial<UserRow>;
        where: { deletedAt?: null; id: string | { in: string[] } };
      }) => {
        writes.push(['user.updateMany', args]);
        const { data, where } = args;
        if (typeof where.id !== 'string') return Promise.resolve({ count: where.id.in.length });
        const user = users.get(where.id);
        if (!user || (where.deletedAt === null && user.deletedAt)) {
          return Promise.resolve({ count: 0 });
        }
        Object.assign(user, data);
        return Promise.resolve({ count: 1 });
      },
    },
    userHospital: {
      createMany: write(
        'userHospital.createMany',
        ({ data }: { data: Array<{ hospitalId: string; userId: string }> }) => {
          for (const { hospitalId, userId } of data) {
            userById(userId).assignedHospitals.push({
              hospital: { hospitalName: hospitalId, id: hospitalId },
              hospitalId,
            });
          }
        },
      ),
      updateMany: write(
        'userHospital.updateMany',
        ({ where }: { where: { deletedAt?: null; userId: string } }) => {
          if (where.deletedAt === null) userById(where.userId).assignedHospitals = [];
        },
      ),
    },
    // What a user is mapped to in the organization service's tables.
    posDeviceUser: { deleteMany: write('posDeviceUser.deleteMany') },
    restaurantOrder: { updateMany: write('restaurantOrder.updateMany') },
    transfer: { updateMany: write('transfer.updateMany') },
    userPermission: {
      createMany: write('userPermission.createMany'),
      findMany: () => Promise.resolve([]),
      updateMany: write('userPermission.updateMany'),
    },
    userRole: {
      updateMany: write('userRole.updateMany', ({ where }: { where: { userId: string } }) => {
        userById(where.userId).roles = [];
      }),
      upsert: write(
        'userRole.upsert',
        ({ create }: { create: { roleId: string; userId: string } }) => {
          const granted = roleById.get(create.roleId);
          if (granted) userById(create.userId).roles.push({ role: granted });
        },
      ),
    },
  };
  const prisma = {
    ...db,
    $transaction: (work: unknown) =>
      typeof work === 'function'
        ? (work as (tx: unknown) => Promise<unknown>)(db)
        : Promise.all(work as unknown[]),
  };
  const record = vi.fn((_entry: { action: string; newValue?: unknown }) => Promise.resolve());
  const service = new UsersService(
    { record } as unknown as AuditLogService,
    prisma as unknown as PrismaService,
  );
  const wrote = (name: string) => writes.filter(([call]) => call === name).map(([, args]) => args);
  // How many raw queries ran that contain this SQL.
  const ran = (sql: string) =>
    db.$queryRaw.mock.calls.filter(([strings]) => strings.join('?').includes(sql)).length;

  return { db, ran, record, service, users, wrote, writes };
}

test('a non-Super Admin can never grant the Super Admin role', async () => {
  const { service, users, wrote } = usersService();

  await assert.rejects(service.create(newUser('role-sa', ['h1']), admin), onlySuperAdmin);
  await assert.rejects(service.assignRole('u-cook', { roleId: 'role-sa' }, admin), onlySuperAdmin);
  await assert.rejects(
    service.update('u-cook', { hospitalIds: ['h1'], roleIds: ['role-sa'] }, admin),
    onlySuperAdmin,
  );

  assert.equal(wrote('user.create').length, 0);
  assert.equal(wrote('userRole.upsert').length, 0);
  assert.equal(users.get('u-cook')?.roles[0]?.role.name, 'Kitchen');
});

test('a non-Super Admin cannot edit, demote, delete or re-permission a Super Admin user', async () => {
  const { service, users, writes } = usersService();

  for (const dto of [
    { name: 'Sam S' },
    { designation: 'Owner' },
    { email: 'mine@max.in' },
    { status: 'DISABLED' as const },
    { hospitalIds: ['h1'], roleIds: ['role-kitchen'] },
  ]) {
    await assert.rejects(service.update('u-sa', dto, admin), onlySuperAdmin, JSON.stringify(dto));
  }
  await assert.rejects(service.remove('u-sa', admin), onlySuperAdmin);
  await assert.rejects(
    service.assignRole('u-sa', { roleId: 'role-kitchen' }, admin),
    onlySuperAdmin,
  );
  await assert.rejects(
    service.assignLocations({ hospitalIds: ['h1'], userIds: ['u-cook', 'u-sa'] }, admin),
    onlySuperAdmin,
  );
  await assert.rejects(
    service.replacePermissions('u-sa', { permissionIds: [] }, admin),
    onlySuperAdmin,
  );
  // Holding every permission is still not being a Super Admin.
  const powerful = context(actor('u-x', ['Admin'], 'ALL', null, Object.values(catalogue)));
  await assert.rejects(service.update('u-sa', { name: 'Sam S' }, powerful), onlySuperAdmin);

  assert.deepEqual(
    writes.filter(([, args]) => JSON.stringify(args).includes('u-sa')),
    [],
    'nothing was written for the Super Admin user',
  );
  assert.equal(users.get('u-sa')?.name, 'Sam');
});

test('a Super Admin may grant and revoke Super Admin, as long as one active Super Admin remains', async () => {
  const granted = usersService();
  const created = await granted.service.create(newUser('role-sa', ['h1']), superAdmin);
  assert.deepEqual(
    created?.roles.map(({ name }) => name),
    ['Super Admin'],
  );

  // Sam is the last one. The real transaction rolls back; here each attempt gets a fresh store.
  const lastOne = (error: unknown) =>
    error instanceof ConflictException &&
    error.message === 'At least one active Super Admin must remain';
  for (const attempt of [
    (service: UsersService) => service.remove('u-sa', superAdmin),
    (service: UsersService) => service.update('u-sa', { status: 'DISABLED' }, superAdmin),
    (service: UsersService) => service.assignRole('u-sa', { roleId: 'role-admin' }, superAdmin),
  ]) {
    const { ran, service } = usersService({ superAdminsLeft: 0 });
    await assert.rejects(attempt(service), lastOne);
    assert.equal(ran('pg_advisory_xact_lock'), 1, 'the count is taken under the advisory lock');
  }

  // With another Super Admin left, the same demotion goes through.
  const demoted = await usersService({ superAdminsLeft: 1 }).service.assignRole(
    'u-sa',
    { roleId: 'role-admin' },
    superAdmin,
  );
  assert.deepEqual(
    demoted.roles.map(({ name }) => name),
    ['Admin'],
  );
});

test('the role’s location scope decides how many locations a user holds', async () => {
  const create = (roleId: string, hospitalIds?: string[]) =>
    usersService().service.create(newUser(roleId, hospitalIds), superAdmin);

  // SINGLE: exactly one.
  await assert.rejects(create('role-kitchen'), badRequest(/exactly one location/));
  await assert.rejects(create('role-kitchen', ['h1', 'h2']), badRequest(/exactly one location/));
  assert.deepEqual(
    (await create('role-kitchen', ['h2']))?.hospitals.map(({ id }) => id),
    ['h2'],
  );
  // MULTI: at least one.
  await assert.rejects(create('role-admin', []), badRequest(/at least one assigned location/));
  assert.deepEqual(
    (await create('role-admin', ['h1', 'h3']))?.hospitals.map(({ id }) => id),
    ['h1', 'h3'],
  );
  // ALL (Super Admin): at least one too, as they reach only those (the user, 2026-12-24).
  await assert.rejects(create('role-sa', []), badRequest(/at least one assigned location/));
  // Locations must exist.
  await assert.rejects(create('role-kitchen', ['h9']), badRequest(/locations were not found/));
});

test('an admin stays inside their own locations, scope and permissions', async () => {
  const { service } = usersService();

  // Locations outside their own.
  await assert.rejects(
    service.create(newUser('role-kitchen', ['h3']), admin),
    forbidden(/only assign locations within your own access/),
  );
  await assert.rejects(
    service.assignLocations({ hospitalIds: ['h3'], userIds: ['u-cook'] }, admin),
    forbidden(/within your own access/),
  );
  // A user working only elsewhere reads as not found; one also working elsewhere is refused.
  await assert.rejects(service.update('u-far', { name: 'Vik S' }, admin), NotFoundException);
  await assert.rejects(service.getById('u-far', admin), NotFoundException);
  await assert.rejects(
    service.update('u-shared', { name: 'Shared S' }, admin),
    forbidden(/works at a location outside your assigned access/),
  );
  // A wider role than their own scope, a role with permissions they lack, an inactive role.
  await assert.rejects(
    service.create(newUser('role-admin', ['h1']), supervisor),
    forbidden(/You cannot assign the Admin role/),
  );
  await assert.rejects(
    service.create(newUser('role-menu', ['h1']), admin),
    forbidden(/do not hold: MENU_UPDATE/),
  );
  await assert.rejects(
    service.assignRole('u-cook', { roleId: 'role-retired' }, admin),
    badRequest(/Retired role is inactive/),
  );
  await assert.rejects(
    service.replacePermissions('u-cook', { permissionIds: ['perm-kot', 'perm-menu'] }, admin),
    forbidden(/do not hold: MENU_UPDATE/),
  );

  // Inside their reach the same calls work.
  await service.create(newUser('role-kitchen', ['h2']), admin);
  await service.replacePermissions('u-cook', { permissionIds: ['perm-user'] }, admin);
  // A user who already holds a role the admin could not grant keeps saving with it.
  await service.update(
    'u-menu',
    { hospitalIds: ['h2'], name: 'Meera S', roleIds: ['role-menu'] },
    admin,
  );
});

test('only a Super Admin may change their own role, locations, status, permissions or account', async () => {
  const { service } = usersService();
  const ownChange = forbidden(/You cannot change your own/);

  await assert.rejects(
    service.update('u-admin', { hospitalIds: ['h1'], roleIds: ['role-kitchen'] }, admin),
    ownChange,
  );
  await assert.rejects(service.update('u-admin', { hospitalIds: ['h1'] }, admin), ownChange);
  await assert.rejects(service.update('u-admin', { status: 'DISABLED' }, admin), ownChange);
  await assert.rejects(service.assignRole('u-admin', { roleId: 'role-admin' }, admin), ownChange);
  await assert.rejects(
    service.assignLocations({ hospitalIds: ['h1'], userIds: ['u-admin'] }, admin),
    ownChange,
  );
  await assert.rejects(
    service.replacePermissions('u-admin', { permissionIds: [] }, admin),
    ownChange,
  );
  await assert.rejects(service.remove('u-admin', admin), ownChange);

  // Re-sending the same role, locations and status with a new name is not a self change.
  const saved = await service.update(
    'u-admin',
    { hospitalIds: ['h2', 'h1'], name: 'Anil K', roleIds: ['role-admin'], status: 'ACTIVE' },
    admin,
  );
  assert.equal(saved?.name, 'Anil K');
});

test('a new user is saved with a lower-case email and active status, and no password', async () => {
  const { record, service, wrote } = usersService();

  const created = await service.create(newUser('role-kitchen', ['h1']), admin);

  const { data } = wrote('user.create')[0] as {
    data: { email: string; status: string };
  };
  assert.equal(data.email, 'asha.k@max.in');
  assert.equal(data.status, 'ACTIVE');
  // Sign-in is by code to the email or mobile: there is no password to keep.
  assert.equal('passwordHash' in data, false);
  assert.equal(created?.email, 'asha.k@max.in');
  assert.ok(created && !('passwordHash' in created), 'the hash never leaves the service');
  assert.equal(record.mock.calls[0]?.[0].action, 'USER_CREATE');
});

test('a clashing mobile, email or employee code names the field that clashed', async () => {
  const clash = (target: string[]) =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      clientVersion: 'test',
      code: 'P2002',
      meta: { target },
    });

  for (const [target, message] of [
    [
      ['mobile'],
      'This mobile number is already assigned to another user, including disabled users',
    ],
    [['email'], 'This email is already assigned to another user, including disabled users'],
    [
      ['employee_code'],
      'This employee code is already assigned to another user, including disabled users',
    ],
    [['something'], 'User already exists'],
  ] as const) {
    const { service } = usersService({ createError: clash([...target]) });
    await assert.rejects(
      service.create(newUser('role-kitchen', ['h1']), admin),
      (error: unknown) => error instanceof ConflictException && error.message === message,
    );
  }
});

test('re-sending unchanged details keeps the user signed in; a real change ends their sessions', async () => {
  const { service, wrote } = usersService();
  const cook = { email: 'U-COOK@max.in', hospitalIds: ['h1'], mobile: '9000000001', name: 'Cook' };
  const sessionsEnded = () =>
    wrote('user.updateMany').filter((args) => JSON.stringify(args).includes('sessionVersion'));

  await service.update('u-cook', { ...cook, roleIds: ['role-kitchen'], status: 'ACTIVE' }, admin);
  assert.equal(sessionsEnded().length, 0);

  for (const dto of [
    { designation: 'Chef' },
    { email: 'Cook2@Max.in' },
    { status: 'DISABLED' as const },
    { hospitalIds: ['h2'] },
  ]) {
    const before = sessionsEnded().length;
    await service.update('u-cook', dto, admin);
    assert.deepEqual(
      sessionsEnded().slice(before),
      [
        {
          data: { lastActiveAt: null, sessionVersion: { increment: 1 } },
          where: { id: { in: ['u-cook'] } },
        },
      ],
      JSON.stringify(dto),
    );
  }
  const saved = wrote('user.updateMany').find((args) => JSON.stringify(args).includes('cook2'));
  assert.equal((saved as { data: { email: string } }).data.email, 'cook2@max.in');
});

test('an admin cannot reset the sign-in of a user who holds access the admin lacks', async () => {
  const { service } = usersService();

  // Meera's role carries MENU_UPDATE, which the admin does not hold.
  for (const dto of [{ email: 'mine@max.in' }, { mobile: '9111111111' }]) {
    await assert.rejects(
      service.update('u-menu', dto, admin),
      forbidden(/only a Super Admin can change their email or mobile/),
      JSON.stringify(dto),
    );
  }
  // The cook holds nothing the admin lacks.
  await service.update('u-cook', { email: 'cook9@max.in' }, admin);
  await service.update('u-menu', { email: 'menu9@max.in' }, superAdmin);
});

test('an admin cannot disable, re-role, move, re-permission or delete a user holding access they lack', async () => {
  const { service, users, writes } = usersService();
  const holdsMore = (what: string) =>
    forbidden(
      new RegExp(
        `^Meera has access you do not hold, so only a Super Admin can change their ${what}$`,
      ),
    );

  // Meera's role carries MENU_UPDATE, which the admin does not hold.
  for (const dto of [
    { status: 'DISABLED' as const },
    { hospitalIds: ['h1'] },
    { hospitalIds: ['h2'], roleIds: ['role-kitchen'] },
  ]) {
    await assert.rejects(
      service.update('u-menu', dto, admin),
      holdsMore('role, locations or status'),
      JSON.stringify(dto),
    );
  }
  await assert.rejects(
    service.assignRole('u-menu', { roleId: 'role-kitchen' }, admin),
    holdsMore('role'),
  );
  await assert.rejects(
    service.assignLocations({ hospitalIds: ['h1'], userIds: ['u-menu'] }, admin),
    holdsMore('locations'),
  );
  await assert.rejects(
    service.replacePermissions('u-menu', { permissionIds: [] }, admin),
    holdsMore('permissions'),
  );
  await assert.rejects(service.remove('u-menu', admin), holdsMore('account'));
  assert.deepEqual(
    writes.filter(([, args]) => JSON.stringify(args).includes('u-menu')),
    [],
    'nothing was written for Meera',
  );
  assert.equal(users.get('u-menu')?.status, 'ACTIVE');

  // A peer holding no more than the admin, and anyone for a Super Admin, still works.
  await service.update('u-cook', { status: 'DISABLED' }, admin);
  await service.assignRole('u-cook', { roleId: 'role-kitchen' }, admin);
  await service.update('u-menu', { status: 'DISABLED' }, superAdmin);
  await service.remove('u-menu', superAdmin);
});

test('deleting a user disables them, drops their roles and frees their mobile and email', async () => {
  const { ran, record, service, wrote } = usersService();

  assert.deepEqual(await service.remove('u-cook', admin), { id: 'u-cook' });

  const { data } = wrote('user.update')[0] as {
    data: { deletedAt: Date; email: null; mobile: string; status: string };
  };
  assert.equal(data.email, null);
  assert.equal(data.mobile, 'deleted:u-cook');
  assert.equal(data.status, 'DISABLED');
  assert.ok(data.deletedAt instanceof Date);
  assert.equal(wrote('userRole.updateMany').length, 1);
  assert.equal(record.mock.calls[0]?.[0].action, 'USER_DELETE');
  assert.equal(ran('pg_advisory_xact_lock'), 0, 'the Super Admin count only runs for Super Admins');

  await assert.rejects(service.remove('u-cook', admin), NotFoundException, 'already deleted');
});

test('a delete reads the user under its row lock; an edit landing after it never puts their mobile back', async () => {
  const { db, ran, service } = usersService();
  const lockedWhenRead: boolean[] = [];
  const read = db.user.findFirst;
  db.user.findFirst = (args) => {
    lockedWhenRead.push(ran('FOR UPDATE') === 1);
    return read(args);
  };

  await service.remove('u-cook', admin);
  assert.deepEqual(lockedWhenRead, [true]);

  // The delete commits just after the edit read the user.
  const edit = usersService();
  const readBeforeDelete = edit.db.user.findFirst;
  edit.db.user.findFirst = async (args) => {
    const user = await readBeforeDelete(args);
    Object.assign(edit.users.get('u-cook')!, {
      deletedAt: new Date(),
      email: null,
      mobile: 'deleted:u-cook',
    });
    return user;
  };

  await assert.rejects(
    edit.service.update('u-cook', { mobile: '9111111111' }, admin),
    NotFoundException,
  );
  assert.equal(edit.users.get('u-cook')?.mobile, 'deleted:u-cook');
});

test('disabling a user frees their email and mobile for admins at once: the 8 h lock is for active users', async () => {
  const { service, users } = usersService();
  Object.assign(users.get('u-cook')!, { lastActiveAt: new Date() });

  await service.update('u-cook', { status: 'ACTIVE' }, admin);
  assert.ok(users.get('u-cook')?.lastActiveAt);

  const disabled = await service.update('u-cook', { status: 'DISABLED' }, admin);
  assert.equal(users.get('u-cook')?.lastActiveAt, null);
  assert.equal(disabled?.credentialsLockedUntil, null);
});

test('a user’s last activity reaches the Access lists; the audit log leaves it out', async () => {
  const { record, service, users } = usersService();
  const at = new Date('2026-12-17T09:30:00.000Z');
  Object.assign(users.get('u-cook')!, { lastActiveAt: at });

  const saved = await service.update('u-cook', { designation: 'Chef' }, admin);
  assert.deepEqual(saved?.lastActiveAt, at);
  for (const [entry] of record.mock.calls) {
    assert.ok(!('lastActiveAt' in Object(entry.newValue)), `${entry.action} logs no activity time`);
  }
});

test('assigning locations in bulk is all or nothing, held to each user’s role', async () => {
  const { service, wrote } = usersService();

  await assert.rejects(
    service.assignLocations(
      { hospitalIds: ['h1', 'h2'], userIds: ['u-shared', 'u-cook'] },
      superAdmin,
    ),
    badRequest(/Kitchen role works at a single location/),
  );

  const before = wrote('user.updateMany').length;
  assert.deepEqual(
    await service.assignLocations({ hospitalIds: ['h2'], userIds: ['u-cook', 'u-cook'] }, admin),
    { updated: [{ id: 'u-cook', name: 'Cook' }], updatedCount: 1 },
  );
  assert.deepEqual(wrote('user.updateMany').slice(before), [
    {
      data: { lastActiveAt: null, sessionVersion: { increment: 1 } },
      where: { id: { in: ['u-cook'] } },
    },
  ]);
});

const names = (user: { roles: Array<{ name: string }> } | undefined) =>
  user?.roles.map(({ name }) => name);

test('a user holds any number of roles, of which at most one is an operator role', async () => {
  const create = (roleIds: string[], hospitalIds = ['h1'], operatorHospitalId?: string) =>
    usersService().service.create(
      { ...newUser(roleIds, hospitalIds), operatorHospitalId },
      superAdmin,
    );

  // The widest role decides the locations (several here) and comes first, however they were sent.
  const all = await create(['role-pos', 'role-menu', 'role-admin'], ['h1', 'h2'], 'h2');
  assert.deepEqual(names(all), ['Admin', 'Menu Lead', 'POS Operator']);
  assert.equal(all?.locationScope, 'MULTI');
  assert.deepEqual(
    all?.hospitals.map(({ id }) => id),
    ['h1', 'h2'],
  );
  assert.deepEqual(
    all?.roles.map(({ isOperator }) => isOperator),
    [false, false, true],
  );

  // Beside another role, an operator role works at one location of theirs (2026-12-17).
  assert.equal(all?.operatorHospitalId, 'h2');
  await assert.rejects(
    create(['role-admin', 'role-pos'], ['h1', 'h2']),
    badRequest(/Choose the operator location/),
  );
  await assert.rejects(
    create(['role-admin', 'role-pos'], ['h1'], 'h2'),
    badRequest(/must be one of their locations/),
  );

  // Never two operator roles, with or without another role.
  for (const roleIds of [
    ['role-pos', 'role-delivery'],
    ['role-admin', 'role-pos', 'role-delivery'],
  ]) {
    await assert.rejects(create(roleIds, ['h1'], 'h1'), badRequest(/Only one operator role/));
  }

  // On its own it works at the login's one location.
  const pos = await create(['role-pos'], ['h1'], 'h1');
  assert.deepEqual(names(pos), ['POS Operator']);
  assert.equal(pos?.operatorHospitalId, null);
});

test('an edit adds, keeps or removes roles', async () => {
  const { service, users } = usersService();
  const held = () => users.get('u-admin')?.roles.map(({ role: { name } }) => name);
  const hospitalIds = ['h1', 'h2'];

  await assert.rejects(
    service.update(
      'u-admin',
      { hospitalIds, roleIds: ['role-admin', 'role-delivery'] },
      superAdmin,
    ),
    badRequest(/Choose the operator location/),
  );
  await service.update(
    'u-admin',
    { hospitalIds, operatorHospitalId: 'h2', roleIds: ['role-admin', 'role-delivery'] },
    superAdmin,
  );
  assert.deepEqual(held(), ['Admin', 'Delivery Operator']);

  // Left out, the roles stay; so do the locations when only the roles are sent.
  await service.update('u-admin', { name: 'Anil K' }, superAdmin);
  await service.update(
    'u-admin',
    { roleIds: ['role-admin', 'role-menu', 'role-delivery'] },
    superAdmin,
  );
  assert.deepEqual(held(), ['Admin', 'Menu Lead', 'Delivery Operator']);
  assert.equal(users.get('u-admin')?.assignedHospitals.length, 2);

  await assert.rejects(
    service.update('u-admin', { roleIds: ['role-admin', 'role-pos', 'role-delivery'] }, superAdmin),
    badRequest(/Only one operator role/),
  );

  // In bulk too, the operator location has to stay one of theirs.
  assert.equal(users.get('u-admin')?.operatorHospitalId, 'h2');
  await assert.rejects(
    service.assignLocations({ hospitalIds: ['h1'], userIds: ['u-admin'] }, superAdmin),
    badRequest(/must be one of their locations/),
  );

  await service.update('u-admin', { hospitalIds, roleIds: ['role-admin'] }, superAdmin);
  assert.deepEqual(held(), ['Admin']);
  assert.equal(users.get('u-admin')?.operatorHospitalId, null);
});

test('the widest role comes first and the operator role last, however they were stored', async () => {
  const { service, users } = usersService();
  users.get('u-admin')!.roles = [{ role: roles.pos }, { role: roles.menu }, { role: roles.admin }];

  const anil = await service.getById('u-admin', superAdmin);

  assert.deepEqual(names(anil), ['Admin', 'Menu Lead', 'POS Operator']);
  assert.equal(anil.locationScope, 'MULTI');
});

test('an inactive or deleted user is taken off their POS devices, open room orders and waiting transfers', async () => {
  for (const leave of [
    (service: UsersService) => service.update('u-cook', { status: 'DISABLED' }, superAdmin),
    (service: UsersService) => service.remove('u-cook', superAdmin),
  ]) {
    const { service, wrote } = usersService();
    await leave(service);

    assert.deepEqual(wrote('posDeviceUser.deleteMany'), [{ where: { userId: 'u-cook' } }]);
    assert.deepEqual(wrote('restaurantOrder.updateMany'), [
      {
        data: { stewardId: null },
        where: { status: { in: ['PLACED', 'PREPARING', 'READY'] }, stewardId: 'u-cook' },
      },
    ]);
    assert.deepEqual(wrote('transfer.updateMany'), [
      {
        data: { receiverId: null },
        where: { receiverId: 'u-cook', status: 'PENDING_ACKNOWLEDGEMENT' },
      },
    ]);
  }

  // Any other edit leaves them where they are.
  const { service, wrote } = usersService();
  await service.update('u-cook', { name: 'Cook K' }, superAdmin);
  assert.equal(wrote('posDeviceUser.deleteMany').length, 0);
});
