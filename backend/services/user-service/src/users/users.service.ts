import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { credentialsLockedUntil, uniqueViolationTarget, type JwtRequestUser } from '@aahar/auth';
import {
  LocationScope,
  OrderStatus,
  Prisma,
  RecordStatus,
  Role,
  TransferStatus,
  UserStatus,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  SUPER_ADMIN_ROLE,
  assertSuperAdminActor,
  assertSuperAdminRemains,
  holdsSuperAdminRole,
  isSuperAdminRole,
} from '../common/super-admin';
import {
  assertCanGrantScope,
  assertHoldsAccessOf,
  assertHoldsPermissions,
  assertHospitalsWithinReach,
  assertNotSelf,
  assertUserWithinReach,
  hospitalIdsOf,
  sameIds,
  userReachWhere,
  usersWorkingAt,
} from '../common/actor-scope';
import {
  ADD_ON_ROLES,
  OPERATOR_ACCESS,
  OPERATOR_ROLES,
  isAddOnRole,
  isOperatorRole,
} from '../common/operator-roles';
import { diffPermissionOverrides } from '../common/permission-overrides';
import { AssignRoleDto } from './dto/assign-role.dto';
import { AssignUserLocationsDto } from './dto/assign-user-locations.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { ReplaceUserPermissionsDto } from './dto/replace-user-permissions.dto';

// Only the operator access codes (the Operators screen's ticks) are read for accessOf.
const accessPermission = { code: { in: OPERATOR_ACCESS }, deletedAt: null };

const userInclude = {
  assignedHospitals: {
    include: { hospital: { select: { hospitalName: true, id: true } } },
    where: { deletedAt: null },
  },
  permissionOverrides: {
    select: { granted: true, permission: { select: { code: true } } },
    where: { deletedAt: null, permission: accessPermission },
  },
  roles: {
    include: {
      role: {
        include: {
          permissions: {
            select: { permission: { select: { code: true } } },
            where: { deletedAt: null, permission: accessPermission },
          },
        },
      },
    },
    where: {
      deletedAt: null,
      role: { deletedAt: null },
    },
  },
} satisfies Prisma.UserInclude;

type UserWithRoles = Prisma.UserGetPayload<{ include: typeof userInclude }>;

// Arbitrary constant naming the "last Super Admin" advisory lock.
const SUPER_ADMIN_LOCK_KEY = 7_201_001;

interface ActorContext {
  actor?: JwtRequestUser;
  actorId?: string;
  actorRoles?: string[];
  ipAddress?: string;
}

/**
 * One sign-in, listed once per screen its roles belong to (the user, 2026-12-12): Operators when
 * it holds an operator role, Admins when it holds any other role or none. An Admin who is also a
 * Restaurant/POS Operator is on both.
 */
function inGroup(group: 'ADMINS' | 'OPERATORS'): Prisma.UserWhereInput {
  const holding = (name?: Prisma.StringFilter) => ({
    deletedAt: null,
    role: { deletedAt: null, ...(name ? { name } : {}) },
  });

  return group === 'OPERATORS'
    ? { roles: { some: holding({ in: OPERATOR_ROLES }) } }
    : {
        OR: [
          { roles: { some: holding({ notIn: OPERATOR_ROLES }) } },
          { roles: { none: holding() } },
        ],
      };
}

/**
 * An inactive or deleted user is shown nowhere as mapped (2026-12-04), so they come off what they
 * are mapped to: their POS devices, the open room orders they were taking (each needs a steward
 * again) and the transfers waiting for them (anyone at the location may then acknowledge).
 * Made active again, they are mapped afresh. Past work keeps their name.
 */
async function detachUser(userId: string, tx: Prisma.TransactionClient): Promise<void> {
  await tx.posDeviceUser.deleteMany({ where: { userId } });
  await tx.restaurantOrder.updateMany({
    data: { stewardId: null },
    where: {
      status: { in: [OrderStatus.PLACED, OrderStatus.PREPARING, OrderStatus.READY] },
      stewardId: userId,
    },
  });
  await tx.transfer.updateMany({
    data: { receiverId: null },
    where: { receiverId: userId, status: TransferStatus.PENDING_ACKNOWLEDGEMENT },
  });
}

type HeldRole = UserWithRoles['roles'][number];

/** The role that decides a user's locations and list: the one that is not an operator role. */
function mainRoleOf(roles: HeldRole[]): HeldRole | undefined {
  return roles.find(({ role }) => !isAddOnRole(role.name)) ?? roles[0];
}

/** The operator role held beside the main role, if any. */
function operatorRoleOf(roles: HeldRole[]): HeldRole | undefined {
  const main = mainRoleOf(roles);

  return roles.find((held) => held !== main && isAddOnRole(held.role.name));
}

/** One role, or a non-operator role plus one operator role (2026-12-04): never two operator roles. */
function assertRoleCombination(main: Role, operatorRole: Role | null): void {
  if (!operatorRole) return;

  if (!isAddOnRole(operatorRole.name)) {
    throw new BadRequestException(
      `The operator role must be one of ${ADD_ON_ROLES.join(', ')}, not ${operatorRole.name}`,
    );
  }

  if (isAddOnRole(main.name)) {
    throw new BadRequestException(
      `${main.name} is already an operator role, so a second operator role cannot be added`,
    );
  }
}

/**
 * Operators of a location: an operator-only login at its one location; one whose operator role sits
 * beside an admin role, at its operator location only (the user, 2026-12-17).
 */
function operatingAt(hospitalId: string): Prisma.UserWhereInput {
  return {
    OR: [
      { operatorHospitalId: hospitalId },
      { AND: [{ operatorHospitalId: null }, usersWorkingAt([hospitalId])] },
    ],
  };
}

/**
 * Where an operator role held beside an admin role works: exactly one location, one of the user's
 * own (any, for a role that reaches every location). Null with no operator role beside.
 */
function operatorLocation(
  main: Role,
  operatorRole: Role | null,
  requested: string | null | undefined,
  hospitalIds: string[],
): string | null {
  if (!operatorRole) return null;
  if (!requested) {
    throw new BadRequestException(
      `Choose the operator location: a ${operatorRole.name} works at one location`,
    );
  }
  if (main.locationScope !== LocationScope.ALL && !hospitalIds.includes(requested)) {
    throw new BadRequestException('The operator location must be one of their locations');
  }
  return requested;
}

/**
 * The operator access ticks the user holds: what their active roles give, with their overrides on
 * top, as AccessResolver works out their permissions at sign-in.
 */
function accessOf(user: Pick<UserWithRoles, 'permissionOverrides' | 'roles'>): string[] {
  const held = new Set(
    user.roles
      .filter(({ role }) => role.status === RecordStatus.ACTIVE)
      .flatMap(({ role }) => role.permissions.map(({ permission }) => permission.code)),
  );

  user.permissionOverrides.forEach(({ granted, permission }) =>
    granted ? held.add(permission.code) : held.delete(permission.code),
  );

  return [...held].sort();
}

function toUserResponse(user: UserWithRoles) {
  const main = mainRoleOf(user.roles);
  // Main role first: screens read roles[0] as the user's role.
  const roles = main ? [main, ...user.roles.filter((held) => held !== main)] : [];

  return {
    access: accessOf(user),
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
    defaultLocationId: user.hospitalId,
    deletedAt: user.deletedAt,
    designation: user.designation,
    email: user.email,
    employeeCode: user.employeeCode,
    id: user.id,
    /** Their last use of the portal while signed in; cleared when they sign out. */
    lastActiveAt: user.lastActiveAt,
    lastLoginAt: user.lastLoginAt,
    mobile: user.mobile,
    name: user.name,
    /** With an operator role beside an admin role: the one location they operate at. */
    operatorHospitalId: user.operatorHospitalId,
    hospitals: user.assignedHospitals.map(({ hospital }) => ({
      id: hospital.id,
      name: hospital.hospitalName,
    })),
    locationScope: main?.role.locationScope ?? null,
    roles: roles.map((userRole) => ({
      description: userRole.role.description,
      id: userRole.role.id,
      isAddOn: isAddOnRole(userRole.role.name),
      isOperator: isOperatorRole(userRole.role.name),
      locationScope: userRole.role.locationScope,
      name: userRole.role.name,
      status: userRole.role.status,
    })),
    status: user.status,
    updatedAt: user.updatedAt,
    /** While set, an admin cannot change this user's email or mobile. */
    credentialsLockedUntil: credentialsLockedUntil(user.lastActiveAt),
  };
}

// The audit snapshot leaves out the lock and the activity time: they move with the clock and
// use, not with the change.
function toUserSnapshot(user: UserWithRoles) {
  const {
    credentialsLockedUntil: _lock,
    lastActiveAt: _active,
    ...snapshot
  } = toUserResponse(user);

  return snapshot;
}

/**
 * A signed-in user's email and mobile cannot be changed by an admin until 8 hours
 * after their last activity, or until they sign out: the change would end their session
 * mid-work. A Super Admin may change anyone's at any time. Nobody changes their own
 * (assertNotOwnContact).
 */
function changesCredentials(existing: UserWithRoles, dto: UpdateUserDto): boolean {
  return (
    (dto.email !== undefined && dto.email.toLowerCase() !== existing.email) ||
    (dto.mobile !== undefined && dto.mobile !== existing.mobile)
  );
}

/**
 * Your own email and mobile are where your sign-in codes go, so another administrator changes
 * them: a stolen session alone must not be able to move them. 400, never 401: the portal treats
 * every 401 as an expired session and signs the user out.
 */
export function assertNotOwnContact(
  existing: UserWithRoles,
  dto: UpdateUserDto,
  context: ActorContext,
): void {
  if (context.actorId === existing.id && changesCredentials(existing, dto)) {
    throw new BadRequestException(
      'Your own email and mobile receive your sign-in codes, so another administrator changes them.',
    );
  }
}

export function assertCredentialsUnlocked(
  existing: UserWithRoles,
  dto: UpdateUserDto,
  context: ActorContext,
): void {
  const lockedUntil = credentialsLockedUntil(existing.lastActiveAt);

  if (
    !changesCredentials(existing, dto) ||
    !lockedUntil ||
    context.actorId === existing.id ||
    context.actorRoles?.includes(SUPER_ADMIN_ROLE)
  ) {
    return;
  }

  const until = lockedUntil.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });

  throw new ConflictException(
    `${existing.name} is signed in. Their email and mobile can be changed after ${until}, or once they sign out.`,
  );
}

@Injectable()
export class UsersService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Ends every session the users have open, so they sign in again and pick up the change.
   * Their tokens carry the old session version, which the auth layer then refuses. Signed out,
   * the 8-hour lock on their email and mobile goes too, as on signing out themselves.
   */
  private async endSessions(userIds: string[], tx: Prisma.TransactionClient): Promise<void> {
    await tx.user.updateMany({
      data: { lastActiveAt: null, sessionVersion: { increment: 1 } },
      where: { id: { in: userIds } },
    });
  }

  async list(query: ListUsersQueryDto, context: ActorContext) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.UserWhereInput = {
      AND: [
        userReachWhere(context.actor),
        ...(query.hospitalId
          ? [
              query.group === 'OPERATORS'
                ? operatingAt(query.hospitalId)
                : usersWorkingAt([query.hospitalId]),
            ]
          : []),
        ...(query.group ? [inGroup(query.group)] : []),
      ],
      deletedAt: null,
      ...(query.roleId
        ? {
            roles: {
              some: {
                deletedAt: null,
                roleId: query.roleId,
              },
            },
          }
        : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { employeeCode: { contains: query.search, mode: 'insensitive' } },
              { name: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
              { mobile: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        include: userInclude,
        // id breaks ties, so a page boundary never repeats or skips a row.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: items.map(toUserResponse),
      meta: {
        limit,
        page,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getById(id: string, context: ActorContext) {
    const user = await this.findActiveUser(id, this.prisma, context);

    return toUserResponse(user);
  }

  async create(dto: CreateUserDto, context: ActorContext) {
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const role = await this.findActiveRole(dto.roleId, tx, context, true);
        const operatorRole = dto.operatorRoleId
          ? await this.findActiveRole(dto.operatorRoleId, tx, context, true)
          : null;
        assertRoleCombination(role, operatorRole);
        const operatorHospitalId = operatorLocation(
          role,
          operatorRole,
          dto.operatorHospitalId,
          dto.hospitalIds ?? [],
        );
        if (operatorHospitalId) {
          assertHospitalsWithinReach([operatorHospitalId], context.actor);
          await this.assertActiveHospital(operatorHospitalId, tx);
        }
        const user = await tx.user.create({
          data: {
            operatorHospitalId,
            avatarUrl: dto.avatarUrl,
            createdBy: context.actorId,
            designation: dto.designation,
            email: dto.email.toLowerCase(),
            employeeCode: dto.employeeCode,
            mobile: dto.mobile,
            name: dto.name,
            status: dto.status ?? UserStatus.ACTIVE,
            updatedBy: context.actorId,
          },
          // Only the id is used; the roles are read back after the role is assigned.
          select: { id: true },
        });

        await this.assignUserRole(user.id, role.id, context, tx);
        if (operatorRole) await this.assignUserRole(user.id, operatorRole.id, context, tx);
        await this.replaceUserHospitals(user.id, role, dto.hospitalIds, context, tx);
        if (dto.access) await this.applyAccess(user.id, dto.access, context, tx);

        const userWithRole = await tx.user.findFirstOrThrow({
          include: userInclude,
          where: {
            deletedAt: null,
            id: user.id,
          },
        });

        await this.auditLog.record(
          {
            action: 'USER_CREATE',
            actorId: context.actorId,
            entityId: user.id,
            entityName: 'users',
            ipAddress: context.ipAddress,
            newValue: {
              ...toUserSnapshot(userWithRole),
              hospitalIds: dto.hospitalIds,
            },
          },
          tx,
        );

        return userWithRole;
      });

      return toUserResponse(created);
    } catch (error) {
      this.handlePrismaError(error, 'User');
    }
  }

  async update(id: string, dto: UpdateUserDto, context: ActorContext) {
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const existing = await this.findActiveUser(id, tx, context);

        this.assertCanManageUser(existing, context);

        // The portal sends roles, locations and status on every save, so only a real change counts.
        const existingMain = mainRoleOf(existing.roles)?.role;
        const existingOperator = operatorRoleOf(existing.roles)?.role ?? null;
        const mainChanged = dto.roleId !== undefined && dto.roleId !== existingMain?.id;
        const operatorChanged =
          dto.operatorRoleId !== undefined &&
          (dto.operatorRoleId ?? null) !== (existingOperator?.id ?? null);
        const roleChanged = mainChanged || operatorChanged;
        const hospitalsChanged =
          dto.hospitalIds !== undefined && !sameIds(dto.hospitalIds, hospitalIdsOf(existing));
        const statusChanged = dto.status !== undefined && dto.status !== existing.status;
        const operatorHospitalChanged =
          dto.operatorHospitalId !== undefined &&
          (dto.operatorHospitalId ?? null) !== existing.operatorHospitalId;

        if (roleChanged || hospitalsChanged || statusChanged || operatorHospitalChanged) {
          assertNotSelf(id, context.actor, 'role, locations or status');
          await this.assertHoldsAccessOf(existing, tx, context, 'role, locations or status');
        }

        const detailsChanged =
          (dto.avatarUrl !== undefined && dto.avatarUrl !== existing.avatarUrl) ||
          (dto.designation !== undefined && dto.designation !== existing.designation) ||
          (dto.email !== undefined && dto.email.toLowerCase() !== existing.email) ||
          (dto.mobile !== undefined && dto.mobile !== existing.mobile) ||
          (dto.name !== undefined && dto.name !== existing.name);

        assertCredentialsUnlocked(existing, dto, context);

        assertNotOwnContact(existing, dto, context);

        if (changesCredentials(existing, dto) && context.actorId !== id) {
          await this.assertHoldsAccessOf(existing, tx, context);
        }

        if (
          detailsChanged ||
          roleChanged ||
          hospitalsChanged ||
          statusChanged ||
          operatorHospitalChanged
        ) {
          await this.endSessions([id], tx);
        }

        const data: Prisma.UserUpdateManyMutationInput = {};

        if (dto.avatarUrl !== undefined) {
          data.avatarUrl = dto.avatarUrl;
        }

        if (dto.designation !== undefined) {
          data.designation = dto.designation;
        }

        if (dto.email !== undefined) {
          data.email = dto.email.toLowerCase();
        }

        if (dto.mobile !== undefined) {
          data.mobile = dto.mobile;
        }

        if (dto.name !== undefined) {
          data.name = dto.name;
        }

        if (dto.status !== undefined) {
          data.status = dto.status;
        }

        // Disabled, they are signed out for good: the 8 h lock on their email and mobile goes too.
        if (statusChanged && dto.status === UserStatus.DISABLED) {
          data.lastActiveAt = null;
        }

        if (Object.keys(data).length > 0) {
          data.updatedBy = context.actorId;

          // Checked at the write, not only when read: a delete that landed in between must not
          // get the user's real mobile or email back.
          const { count } = await tx.user.updateMany({ data, where: { deletedAt: null, id } });

          if (count === 0) {
            throw new NotFoundException('User not found');
          }
        }

        if (statusChanged && dto.status === UserStatus.DISABLED) {
          await detachUser(id, tx);
        }

        if (dto.roleId !== undefined || dto.operatorRoleId !== undefined) {
          const role = await this.findActiveRole(
            dto.roleId ?? existingMain?.id ?? '',
            tx,
            context,
            mainChanged,
          );
          // Left out, the operator role held now stays (and must still fit the main role).
          const operatorRoleId =
            dto.operatorRoleId === undefined ? existingOperator?.id : dto.operatorRoleId;
          const operatorRole = operatorRoleId
            ? await this.findActiveRole(operatorRoleId, tx, context, operatorChanged)
            : null;

          assertRoleCombination(role, operatorRole);
          await this.replaceUserRoles(
            id,
            operatorRole ? [role.id, operatorRole.id] : [role.id],
            context,
            tx,
          );

          if (dto.roleId !== undefined) {
            await this.replaceUserHospitals(id, role, dto.hospitalIds, context, tx);
          }
        }

        if (dto.roleId === undefined && dto.hospitalIds !== undefined) {
          // Locations changed on their own, so validate against the role the user already holds.
          const currentRole = existingMain;

          if (!currentRole) {
            throw new BadRequestException('Assign a role before assigning locations');
          }

          await this.replaceUserHospitals(id, currentRole, dto.hospitalIds, context, tx);
        }

        // The operator location, against the roles and locations as saved above: one of theirs while
        // an operator role sits beside an admin role, none otherwise.
        if (roleChanged || hospitalsChanged || operatorHospitalChanged) {
          const saved = await tx.user.findFirstOrThrow({ include: userInclude, where: { id } });
          const main = mainRoleOf(saved.roles)?.role;
          const operatorHospitalId = main
            ? operatorLocation(
                main,
                operatorRoleOf(saved.roles)?.role ?? null,
                dto.operatorHospitalId === undefined
                  ? existing.operatorHospitalId
                  : dto.operatorHospitalId,
                hospitalIdsOf(saved),
              )
            : null;
          if (operatorHospitalId && operatorHospitalId !== existing.operatorHospitalId) {
            assertHospitalsWithinReach([operatorHospitalId], context.actor);
            await this.assertActiveHospital(operatorHospitalId, tx);
          }
          await tx.user.update({ data: { operatorHospitalId }, where: { id } });
        }

        // Against the roles as saved above. Only a real change counts: the portal sends every tick.
        if (dto.access !== undefined && (await this.applyAccess(id, dto.access, context, tx))) {
          assertNotSelf(id, context.actor, 'access');
          await this.assertHoldsAccessOf(existing, tx, context, 'access');
          await this.endSessions([id], tx);
        }

        const userWithRoles = await tx.user.findFirstOrThrow({
          include: userInclude,
          where: {
            deletedAt: null,
            id,
          },
        });

        await this.auditLog.record(
          {
            action: 'USER_UPDATE',
            actorId: context.actorId,
            entityId: id,
            entityName: 'users',
            ipAddress: context.ipAddress,
            newValue: {
              ...toUserSnapshot(userWithRoles),
              hospitalIds: dto.hospitalIds,
            },
            oldValue: toUserSnapshot(existing),
          },
          tx,
        );

        if (holdsSuperAdminRole(existing.roles)) {
          await this.assertSuperAdminRemains(tx);
        }

        return userWithRoles;
      });

      return toUserResponse(updated);
    } catch (error) {
      this.handlePrismaError(error, 'User');
    }
  }

  async remove(id: string, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      // Locked, then read and written in one transaction: an edit cannot land between the read
      // and the delete, and what the checks and the audit row see is what gets deleted.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await this.findActiveUser(id, tx, context);

      this.assertCanManageUser(existing, context);
      assertNotSelf(id, context.actor, 'account');
      await this.assertHoldsAccessOf(existing, tx, context, 'account');

      await tx.user.update({
        data: {
          deletedAt: new Date(),
          // Free the login identifiers for reuse: mobile and email are unique, so a deleted user
          // kept blocking them for good. The originals stay in the audit log's oldValue below.
          email: null,
          mobile: `deleted:${id}`,
          status: UserStatus.DISABLED,
          updatedBy: context.actorId,
        },
        where: {
          id,
        },
      });
      await tx.userRole.updateMany({
        data: {
          deletedAt: new Date(),
          updatedBy: context.actorId,
        },
        where: {
          deletedAt: null,
          userId: id,
        },
      });
      await detachUser(id, tx);
      await this.auditLog.record(
        {
          action: 'USER_DELETE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'users',
          ipAddress: context.ipAddress,
          oldValue: toUserSnapshot(existing),
        },
        tx,
      );

      if (holdsSuperAdminRole(existing.roles)) {
        await this.assertSuperAdminRemains(tx);
      }
    });

    return {
      id,
    };
  }

  async assignRole(id: string, dto: AssignRoleDto, context: ActorContext) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await this.findActiveUser(id, tx, context);

      this.assertCanManageUser(existing, context);
      assertNotSelf(id, context.actor, 'role');
      await this.assertHoldsAccessOf(existing, tx, context, 'role');

      const role = await this.findActiveRole(dto.roleId, tx, context, true);

      await this.replaceUserRoles(id, [role.id], context, tx);
      // One role now, so no operator role beside it and no operator location.
      await tx.user.update({ data: { operatorHospitalId: null }, where: { id } });
      // Keep the user's locations but hold them to the new role's scope rules, as a role change
      // through PUT /users/:id does; before, this path left a SINGLE role holding many locations.
      const homeFirst = [
        ...(existing.hospitalId ? [existing.hospitalId] : []),
        ...hospitalIdsOf(existing).filter((hospitalId) => hospitalId !== existing.hospitalId),
      ];
      await this.replaceUserHospitals(id, role, homeFirst, context, tx);
      await this.endSessions([id], tx);

      const userWithRoles = await tx.user.findFirstOrThrow({
        include: userInclude,
        where: {
          deletedAt: null,
          id,
        },
      });

      await this.auditLog.record(
        {
          action: 'USER_ROLE_ASSIGN',
          actorId: context.actorId,
          entityId: id,
          entityName: 'user_roles',
          ipAddress: context.ipAddress,
          newValue: {
            roleId: role.id,
            roleName: role.name,
          },
          oldValue: {
            roles: existing.roles.map((userRole) => userRole.role.name),
          },
        },
        tx,
      );

      if (holdsSuperAdminRole(existing.roles)) {
        await this.assertSuperAdminRemains(tx);
      }

      return userWithRoles;
    });

    return toUserResponse(updated);
  }

  /**
   * Replaces the assigned locations for several users at once.
   *
   * Runs as one transaction: every user is validated against their own role's scope first, so a
   * batch containing a single-location user and two locations fails as a whole rather than
   * leaving half the users reassigned.
   */
  async assignLocations(dto: AssignUserLocationsDto, context: ActorContext) {
    const userIds = [...new Set(dto.userIds)];

    return this.prisma.$transaction(async (tx) => {
      const updated: Array<{ id: string; name: string }> = [];

      for (const userId of userIds) {
        const user = await this.findActiveUser(userId, tx, context);

        this.assertCanManageUser(user, context);
        assertNotSelf(userId, context.actor, 'locations');
        await this.assertHoldsAccessOf(user, tx, context, 'locations');

        const role = mainRoleOf(user.roles)?.role;

        if (!role) {
          throw new BadRequestException(
            `${user.name} has no role, so locations cannot be assigned`,
          );
        }

        await this.replaceUserHospitals(userId, role, dto.hospitalIds, context, tx);

        await this.auditLog.record(
          {
            action: 'USER_LOCATION_ASSIGN',
            actorId: context.actorId,
            entityId: userId,
            entityName: 'user_hospitals',
            ipAddress: context.ipAddress,
            newValue: { hospitalIds: dto.hospitalIds },
          },
          tx,
        );

        updated.push({ id: user.id, name: user.name });
      }

      await this.endSessions(userIds, tx);

      return { updated, updatedCount: updated.length };
    });
  }

  async getPermissions(id: string, context: ActorContext) {
    await this.findActiveUser(id, this.prisma, context);

    return this.getPermissionsForUser(id, this.prisma);
  }

  async replacePermissions(id: string, dto: ReplaceUserPermissionsDto, context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const user = await this.findActiveUser(id, tx, context);

      this.assertCanManageUser(user, context);
      assertNotSelf(id, context.actor, 'permissions');
      await this.assertHoldsAccessOf(user, tx, context, 'permissions');

      await this.assertPermissionsExist(dto.permissionIds, tx);
      const inheritedPermissionIds = await this.getRolePermissionIds(user, tx);
      const currentOverrides = await tx.userPermission.findMany({
        where: { deletedAt: null, userId: id },
      });
      const currentEffective = this.getEffectivePermissionIds(
        inheritedPermissionIds,
        currentOverrides,
      );
      // Only what this save adds must be held by the actor; re-sending what the user already has,
      // or removing something, is not a grant.
      const addedIds = dto.permissionIds.filter(
        (permissionId) => !currentEffective.has(permissionId),
      );

      if (addedIds.length) {
        const added = await tx.permission.findMany({
          select: { code: true },
          where: { id: { in: addedIds } },
        });
        assertHoldsPermissions(
          added.map(({ code }) => code),
          context.actor,
        );
      }
      const { grants, revokes } = diffPermissionOverrides(
        dto.permissionIds,
        inheritedPermissionIds,
      );

      await tx.userPermission.updateMany({
        data: { deletedAt: new Date(), updatedBy: context.actorId },
        where: { deletedAt: null, userId: id },
      });

      await this.writeOverrides(id, grants, true, context, tx);
      await this.writeOverrides(id, revokes, false, context, tx);
      await this.endSessions([id], tx);

      await this.auditLog.record(
        {
          action: 'USER_PERMISSION_ASSIGN',
          actorId: context.actorId,
          entityId: id,
          entityName: 'user_permissions',
          ipAddress: context.ipAddress,
          newValue: { permissionIds: dto.permissionIds },
        },
        tx,
      );

      return this.getPermissionsForUser(id, tx);
    });
  }

  /**
   * Sets the user's operator access ticks (OPERATOR_ACCESS) to exactly `access`: a tick their
   * roles already give needs no row, any other difference is an override. Other overrides stay.
   * Returns whether anything changed.
   */
  private async applyAccess(
    userId: string,
    access: string[],
    context: ActorContext,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    const user = await tx.user.findFirstOrThrow({ include: userInclude, where: { id: userId } });
    const before = accessOf(user);
    const inherited = new Set(accessOf({ ...user, permissionOverrides: [] }));
    const wanted = new Set(access);

    if (before.length === wanted.size && before.every((code) => wanted.has(code))) {
      return false;
    }

    // Only what this save adds must be held by the actor; taking a tick away is not a grant.
    assertHoldsPermissions(
      access.filter((code) => !before.includes(code)),
      context.actor,
    );

    const permissions = await tx.permission.findMany({
      select: { code: true, id: true },
      where: accessPermission,
    });
    const idsOf = (codes: string[]) =>
      permissions.filter(({ code }) => codes.includes(code)).map(({ id }) => id);

    await tx.userPermission.updateMany({
      data: { deletedAt: new Date(), updatedBy: context.actorId },
      where: { deletedAt: null, permission: accessPermission, userId },
    });
    await this.writeOverrides(
      userId,
      idsOf(access.filter((code) => !inherited.has(code))),
      true,
      context,
      tx,
    );
    await this.writeOverrides(
      userId,
      idsOf([...inherited].filter((code) => !wanted.has(code))),
      false,
      context,
      tx,
    );

    return true;
  }

  /** Revives the override rows that already exist, then inserts the rest. Two bulk statements. */
  private async writeOverrides(
    userId: string,
    permissionIds: string[],
    granted: boolean,
    context: ActorContext,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    if (!permissionIds.length) {
      return;
    }

    await tx.userPermission.updateMany({
      data: { deletedAt: null, granted, updatedBy: context.actorId },
      where: { permissionId: { in: permissionIds }, userId },
    });
    await tx.userPermission.createMany({
      data: permissionIds.map((permissionId) => ({
        createdBy: context.actorId,
        granted,
        permissionId,
        updatedBy: context.actorId,
        userId,
      })),
      skipDuplicates: true,
    });
  }

  private async getPermissionsForUser(
    id: string,
    client: Prisma.TransactionClient | PrismaService,
  ) {
    const user = await this.findActiveUser(id, client);
    const [permissions, overrides, inheritedPermissionIds] = await Promise.all([
      client.permission.findMany({
        orderBy: [{ module: 'asc' }, { action: 'asc' }, { code: 'asc' }],
        where: { deletedAt: null },
      }),
      client.userPermission.findMany({ where: { deletedAt: null, userId: id } }),
      this.getRolePermissionIds(user, client),
    ]);
    const effectivePermissionIds = this.getEffectivePermissionIds(
      inheritedPermissionIds,
      overrides,
    );

    return {
      effectivePermissionIds: [...effectivePermissionIds],
      permissions: permissions.map((permission) => ({
        action: permission.action,
        code: permission.code,
        description: permission.description,
        id: permission.id,
        module: permission.module,
      })),
    };
  }

  private getEffectivePermissionIds(
    inheritedPermissionIds: Set<string>,
    overrides: Array<{ granted: boolean; permissionId: string }>,
  ) {
    const effectivePermissionIds = new Set(inheritedPermissionIds);
    overrides.forEach(({ granted, permissionId }) => {
      if (granted) effectivePermissionIds.add(permissionId);
      else effectivePermissionIds.delete(permissionId);
    });
    return effectivePermissionIds;
  }

  private async getEffectivePermissionCodes(
    user: UserWithRoles,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<string[]> {
    const [inherited, overrides] = await Promise.all([
      this.getRolePermissionIds(user, client),
      client.userPermission.findMany({ where: { deletedAt: null, userId: user.id } }),
    ]);
    const permissions = await client.permission.findMany({
      select: { code: true },
      where: {
        deletedAt: null,
        id: { in: [...this.getEffectivePermissionIds(inherited, overrides)] },
      },
    });

    return permissions.map(({ code }) => code);
  }

  private async getRolePermissionIds(
    user: UserWithRoles,
    client: Prisma.TransactionClient | PrismaService,
  ) {
    const roleIds = user.roles.map((userRole) => userRole.role.id);
    if (!roleIds.length) return new Set<string>();
    const rolePermissions = await client.rolePermission.findMany({
      select: { permissionId: true },
      where: { deletedAt: null, permission: { deletedAt: null }, roleId: { in: roleIds } },
    });
    return new Set(rolePermissions.map(({ permissionId }) => permissionId));
  }

  private async assertPermissionsExist(
    permissionIds: string[],
    client: Prisma.TransactionClient | PrismaService,
  ) {
    const count = await client.permission.count({
      where: { deletedAt: null, id: { in: permissionIds } },
    });
    if (count !== permissionIds.length)
      throw new BadRequestException('One or more permissions were not found');
  }

  private async assignUserRole(
    userId: string,
    roleId: string,
    context: ActorContext,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await tx.userRole.upsert({
      create: {
        createdBy: context.actorId,
        roleId,
        updatedBy: context.actorId,
        userId,
      },
      update: {
        deletedAt: null,
        updatedBy: context.actorId,
      },
      where: {
        userId_roleId: {
          roleId,
          userId,
        },
      },
    });
  }

  private async replaceUserRoles(
    userId: string,
    roleIds: string[],
    context: ActorContext,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await tx.userRole.updateMany({
      data: {
        deletedAt: new Date(),
        updatedBy: context.actorId,
      },
      where: {
        deletedAt: null,
        userId,
      },
    });
    for (const roleId of roleIds) {
      await this.assignUserRole(userId, roleId, context, tx);
    }
  }

  /**
   * With a context, a user outside the actor's hospitals reads as not found; changing one also
   * needs every hospital the user works at to be the actor's (assertCanManageUser).
   */
  private async findActiveUser(
    id: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
    context?: ActorContext,
  ): Promise<UserWithRoles> {
    const user = await client.user.findFirst({
      include: userInclude,
      where: {
        ...(context ? userReachWhere(context.actor) : {}),
        deletedAt: null,
        id,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  /**
   * `granting` is false when a save only re-sends the role the user already holds, so an existing
   * assignment keeps saving even where the actor could not grant that role afresh.
   */
  private async findActiveRole(
    id: string,
    client: Prisma.TransactionClient | PrismaService,
    context: ActorContext,
    granting: boolean,
  ): Promise<Role> {
    const role = await client.role.findFirst({
      include: {
        permissions: {
          include: { permission: { select: { code: true } } },
          where: { deletedAt: null, permission: { deletedAt: null } },
        },
      },
      where: {
        deletedAt: null,
        id,
      },
    });

    if (!role) {
      throw new BadRequestException('Role not found');
    }

    // Every path that grants a role to a user comes through here.
    if (isSuperAdminRole(role)) {
      assertSuperAdminActor(context.actorRoles);
    }

    if (granting) {
      if (role.status !== RecordStatus.ACTIVE) {
        throw new BadRequestException(`The ${role.name} role is inactive`);
      }

      assertCanGrantScope(role, context.actor);
      assertHoldsPermissions(
        role.permissions.map(({ permission }) => permission.code),
        context.actor,
      );
    }

    return role;
  }

  private async assertActiveHospital(id: string, tx: Prisma.TransactionClient): Promise<void> {
    if (!(await tx.hospital.count({ where: { deletedAt: null, id: { in: [id] } } }))) {
      throw new BadRequestException('One or more locations were not found');
    }
  }

  /**
   * Applies the location hierarchy when a user is saved.
   *
   * ALL    - Super Admin reaches every location, so assignments are not required.
   * MULTI  - Admin must hold at least one location and may hold several.
   * SINGLE - every operational role is limited to exactly one location.
   */
  private async replaceUserHospitals(
    userId: string,
    role: Role,
    hospitalIds: string[] | undefined,
    context: ActorContext,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const requested = [...new Set(hospitalIds ?? [])];

    assertHospitalsWithinReach(requested, context.actor);

    if (role.locationScope === LocationScope.SINGLE && requested.length !== 1) {
      throw new BadRequestException(
        `The ${role.name} role works at a single location, so exactly one location must be assigned`,
      );
    }

    if (role.locationScope === LocationScope.MULTI && requested.length === 0) {
      throw new BadRequestException(
        `The ${role.name} role requires at least one assigned location`,
      );
    }

    // Every user starts in a default location, so even a role that reaches every location keeps
    // one: given here, or the one the user already has.
    if (role.locationScope === LocationScope.ALL && requested.length === 0) {
      const user = await tx.user.findUnique({
        select: { hospitalId: true },
        where: { id: userId },
      });

      if (!user?.hospitalId) {
        throw new BadRequestException(`Choose a default location for the ${role.name} role`);
      }
    }

    if (requested.length) {
      const count = await tx.hospital.count({
        where: { deletedAt: null, id: { in: requested } },
      });

      if (count !== requested.length) {
        throw new BadRequestException('One or more locations were not found');
      }
    }

    await tx.userHospital.updateMany({
      data: { deletedAt: new Date(), updatedBy: context.actorId },
      where: { deletedAt: null, userId },
    });

    if (!requested.length) {
      return;
    }

    await tx.userHospital.updateMany({
      data: { deletedAt: null, updatedBy: context.actorId },
      where: { hospitalId: { in: requested }, userId },
    });
    await tx.userHospital.createMany({
      data: requested.map((hospitalId) => ({
        createdBy: context.actorId,
        hospitalId,
        updatedBy: context.actorId,
        userId,
      })),
      skipDuplicates: true,
    });

    // The home hospital keeps single-location users working with code that still reads it.
    await tx.user.update({
      data: { hospitalId: requested[0], updatedBy: context.actorId },
      where: { id: userId },
    });
  }

  /** Guards the reverse direction: altering a user who already holds Super Admin. */
  private assertCanManageUser(user: UserWithRoles, context: ActorContext): void {
    if (holdsSuperAdminRole(user.roles)) {
      assertSuperAdminActor(context.actorRoles);
    }

    assertUserWithinReach(user, context.actor);
  }

  /**
   * Changing another user's sign-in or access needs everything they hold (Super Admin exempt), so
   * location reach alone never lets an Admin take over, disable or demote a peer who holds more.
   */
  private async assertHoldsAccessOf(
    user: UserWithRoles,
    client: Prisma.TransactionClient | PrismaService,
    context: ActorContext,
    what?: string,
  ): Promise<void> {
    assertHoldsAccessOf(
      {
        name: user.name,
        permissionCodes: await this.getEffectivePermissionCodes(user, client),
        scopes: user.roles.map(({ role }) => role.locationScope),
      },
      context.actor,
      what,
    );
  }

  /**
   * Run inside the transaction after writing, and only when the edited user held Super Admin, so
   * that any demotion path — role change, status change, delete — rolls back if it would lock
   * everyone out. Skipping it otherwise keeps a database with no Super Admin at all usable.
   */
  private async assertSuperAdminRemains(tx: Prisma.TransactionClient): Promise<void> {
    // Serialises the count: two Super Admins disabling each other at once would otherwise each
    // still see the other as active under READ COMMITTED, both commit, and none would remain.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${SUPER_ADMIN_LOCK_KEY})::text AS locked`;

    assertSuperAdminRemains(
      await tx.user.count({
        where: {
          deletedAt: null,
          roles: {
            some: {
              deletedAt: null,
              role: { deletedAt: null, name: SUPER_ADMIN_ROLE },
            },
          },
          status: UserStatus.ACTIVE,
        },
      }),
    );
  }

  private handlePrismaError(error: unknown, entityName: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // Name the clashing field: "User already exists" read as though the save itself were a
      // duplicate, when the real cause was a number or email held by another (often disabled) user.
      const target = uniqueViolationTarget(error.meta);
      const field = /mobile/i.test(target)
        ? 'mobile number'
        : /email/i.test(target)
          ? 'email'
          : /employee_?code/i.test(target)
            ? 'employee code'
            : undefined;

      throw new ConflictException(
        field
          ? `This ${field} is already assigned to another user, including disabled users`
          : `${entityName} already exists`,
      );
    }

    throw error;
  }
}
