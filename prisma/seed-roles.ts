import { LocationScope, PrismaClient, type Prisma } from '@prisma/client';
import { createPrismaAdapter } from '../backend/packages/auth/src/prisma-adapter';

/**
 * Role definitions are data, not code paths: every role here can be edited in the portal
 * afterwards, and new roles can be created without touching this file. Seeding only guarantees
 * the personas from the operating model exist with a sensible starting permission set.
 *
 * `locationScope` encodes the hierarchy:
 *   ALL    - every location (Super Admin)
 *   MULTI  - the locations explicitly assigned (supervisors and auditors)
 *   SINGLE - exactly the one location assigned to the user (operators)
 *
 * The roles are the user's list of 2026-12-23. There is no Admin role: its work is split between
 * the two supervisors, and set-up (users, locations, rooms, POS devices, employees, items) and
 * every approval (shifts, refunds, complimentary meals) are the Super Admin's.
 *
 * Permission codes are limited to those that guard an endpoint that exists today.
 * POS Operator and Delivery Operator are deliberately thin until the ordering, billing,
 * KOT and delivery modules ship their own permissions.
 */
export const OPERATIONAL_ROLES: Array<{
  description: string;
  locationScope: LocationScope;
  name: string;
  permissionCodes: string[];
}> = [
  {
    description: 'Billing, POS orders and payments at any counter of their location',
    locationScope: LocationScope.SINGLE,
    name: 'POS Operator',
    // Bills, receives stock at the counter and switches menu items on or off there, and passes
    // ready-made leftovers to another restaurant (or takes them in); cancelling a bill (a refund
    // and a stock reversal) stays with the Kitchen Supervisor.
    permissionCodes: [
      'COUNTER_STOCK_RECEIVE',
      'COUNTER_STOCK_VIEW',
      'COUNTER_VIEW',
      'ITEM_PRICE_VIEW',
      'ITEM_VIEW',
      'ORDER_STEWARD_ASSIGN',
      'ORDER_UPDATE',
      'ORDER_VIEW',
      'PAYMENT_MACHINE_VIEW',
      'POS_DEVICE_VIEW',
      'POS_COUNTER_ORDER',
      'POS_MENU_UPDATE',
      'POS_ONLINE_ORDER',
      'POS_ORDER_CREATE',
      'POS_ORDER_HISTORY',
      'POS_ORDER_VIEW',
      'POS_PRINT_BILL',
      'POS_PRINT_COLLECTION',
      'POS_PRINT_KOT',
      'POS_ROOM_ORDER',
      'POS_TABLE_ORDER',
      'POS_SHIFT_MANAGE',
      'RESTAURANT_MENU_VIEW',
      'RESTAURANT_STOCK_VIEW',
      'RESTAURANT_TRANSFER_RECEIVE',
      'RESTAURANT_TRANSFER_SEND',
      'RESTAURANT_VIEW',
    ],
  },
  {
    description: 'Kitchen production entry and order preparation status',
    locationScope: LocationScope.SINGLE,
    name: 'Kitchen Operator',
    // POS menu as in the old app (2026-12-17): Orders, Bill history, Complimentary, Counter menu,
    // Counter stock, Receive inventory; no Billing, no Day summary (POS_ORDER_CREATE).
    permissionCodes: [
      'COUNTER_STOCK_RECEIVE',
      'COUNTER_STOCK_VIEW',
      'ITEM_VIEW',
      'KITCHEN_ITEM_VIEW',
      'KITCHEN_PRODUCTION_CREATE',
      'KITCHEN_PRODUCTION_POST',
      'KITCHEN_PRODUCTION_UPDATE',
      'KITCHEN_PRODUCTION_VIEW',
      'KITCHEN_STOCK_VIEW',
      'KITCHEN_TRANSFER_CREATE',
      'KITCHEN_TRANSFER_DISPATCH',
      'KITCHEN_TRANSFER_VIEW',
      'KITCHEN_VIEW',
      'ORDER_STEWARD_ASSIGN',
      'ORDER_UPDATE',
      'ORDER_VIEW',
      // Every kind of order on the Orders board (2026-12-07); without POS_ORDER_CREATE they bill none.
      'POS_COUNTER_ORDER',
      'POS_MENU_UPDATE',
      'POS_ONLINE_ORDER',
      'POS_ORDER_HISTORY',
      'POS_ORDER_VIEW',
      'POS_ROOM_ORDER',
      'POS_TABLE_ORDER',
      'RESTAURANT_VIEW',
      'TIME_SLOT_VIEW',
    ],
  },
  {
    description: 'Stores, GRNs, stock, transfers and returns at their locations',
    locationScope: LocationScope.MULTI,
    name: 'Store Supervisor',
    permissionCodes: [
      'COUNTER_STOCK_VIEW',
      'COUNTER_VIEW',
      'GRN_POST',
      'GRN_VIEW',
      'ITEM_CATEGORY_VIEW',
      'ITEM_VIEW',
      'KITCHEN_STOCK_VIEW',
      'KITCHEN_VIEW',
      'RESTAURANT_STOCK_VIEW',
      'RESTAURANT_VIEW',
      'STOCK_DISCARD',
      'STOCK_VIEW',
      'STORE_ITEM_CREATE',
      'STORE_ITEM_UPDATE',
      'STORE_ITEM_VIEW',
      'STORE_UPDATE',
      'STORE_VIEW',
      'TRANSFER_ACKNOWLEDGE',
      'TRANSFER_CANCEL',
      'TRANSFER_CREATE',
      'TRANSFER_DISPATCH',
      'TRANSFER_VIEW',
    ],
  },
  {
    description: 'Kitchen, ready-made stock, menus, orders, bills and shifts at their locations',
    locationScope: LocationScope.MULTI,
    name: 'Kitchen Supervisor',
    // Amends and cancels bills, and gives the reasons for a shift's differences; a Super Admin
    // approves the shift. Bills nothing at a till (no POS_ORDER_CREATE): that is a POS Operator's.
    permissionCodes: [
      'COUNTER_STOCK_VIEW',
      'COUNTER_VIEW',
      'ITEM_CATEGORY_VIEW',
      'ITEM_PRICE_VIEW',
      'ITEM_VIEW',
      'KITCHEN_ITEM_CREATE',
      'KITCHEN_ITEM_UPDATE',
      'KITCHEN_ITEM_VIEW',
      'KITCHEN_PRODUCTION_CREATE',
      'KITCHEN_PRODUCTION_POST',
      'KITCHEN_PRODUCTION_UPDATE',
      'KITCHEN_PRODUCTION_VIEW',
      'KITCHEN_STOCK_VIEW',
      'KITCHEN_TRANSFER_CREATE',
      'KITCHEN_TRANSFER_DISPATCH',
      'KITCHEN_TRANSFER_VIEW',
      'KITCHEN_UPDATE',
      'KITCHEN_VIEW',
      'ORDER_AMEND',
      'ORDER_REPORT_VIEW',
      'ORDER_STEWARD_ASSIGN',
      'ORDER_UPDATE',
      'ORDER_VIEW',
      'POS_COUNTER_ORDER',
      'POS_DAY_CLOSE',
      'POS_MENU_UPDATE',
      'POS_ONLINE_ORDER',
      'POS_ORDER_CANCEL',
      'POS_ORDER_HISTORY',
      'POS_ORDER_VIEW',
      'POS_PRINT_BILL',
      'POS_PRINT_COLLECTION',
      'POS_PRINT_KOT',
      'POS_ROOM_ORDER',
      'POS_TABLE_ORDER',
      'RESTAURANT_MENU_CREATE',
      'RESTAURANT_MENU_UPDATE',
      'RESTAURANT_MENU_VIEW',
      'RESTAURANT_STOCK_VIEW',
      'RESTAURANT_VIEW',
      'SHIFT_RECONCILE',
      'TIME_SLOT_CREATE',
      'TIME_SLOT_UPDATE',
      'TIME_SLOT_VIEW',
    ],
  },
  {
    description: 'Runs and downloads the reports of their locations',
    locationScope: LocationScope.MULTI,
    name: 'Auditor',
    permissionCodes: [
      'REPORT_APC',
      'REPORT_CANCELLED',
      'REPORT_ERP',
      'REPORT_IHC',
      'REPORT_ITEM_SALES',
      'REPORT_ITEM_SUMMARY',
      'REPORT_SALES',
      'REPORT_SALES_ADMIN',
      'REPORT_TAX',
      'REPORT_UNPAID',
    ],
  },
  {
    description: 'Order assignment and delivery at an assigned location',
    locationScope: LocationScope.SINGLE,
    name: 'Delivery Operator',
    // My Deliveries: the room orders given to them, marked delivered at the bed.
    permissionCodes: ['ITEM_VIEW', 'ORDER_DELIVER', 'RESTAURANT_MENU_VIEW', 'RESTAURANT_VIEW'],
  },
];

export async function seedOperationalRoles(tx: Prisma.TransactionClient): Promise<void> {
  const permissions = await tx.permission.findMany({ select: { code: true, id: true } });
  const permissionByCode = new Map(
    permissions.map((permission) => [permission.code, permission.id]),
  );

  for (const definition of OPERATIONAL_ROLES) {
    const role = await tx.role.upsert({
      create: {
        description: definition.description,
        locationScope: definition.locationScope,
        name: definition.name,
      },
      update: {
        deletedAt: null,
        description: definition.description,
        locationScope: definition.locationScope,
      },
      where: { name: definition.name },
    });

    const permissionIds = definition.permissionCodes
      .map((code) => permissionByCode.get(code))
      .filter((id): id is string => Boolean(id));

    // Re-seeding reflects the definition above rather than accumulating stale grants.
    await tx.rolePermission.deleteMany({
      where: { permissionId: { notIn: permissionIds }, roleId: role.id },
    });
    await tx.rolePermission.createMany({
      data: permissionIds.map((permissionId) => ({ permissionId, roleId: role.id })),
      skipDuplicates: true,
    });
  }
}

/**
 * Standalone entry point, so the personas can be (re)seeded without running the full seed —
 * useful on an existing database where other seed data would collide. Run it with
 * `pnpm exec tsx --env-file-if-exists=.env prisma/seed-roles.ts` from the repository root.
 */
async function main(): Promise<void> {
  const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

  try {
    await prisma.$transaction(async (tx) => {
      await tx.role.updateMany({
        data: { locationScope: LocationScope.ALL },
        where: { name: 'Super Admin' },
      });
      await seedOperationalRoles(tx);
    });

    const roles = await prisma.role.findMany({
      orderBy: { name: 'asc' },
      select: { _count: { select: { permissions: true } }, locationScope: true, name: true },
    });
    console.table(
      roles.map((role) => ({
        permissions: role._count.permissions,
        role: role.name,
        scope: role.locationScope,
      })),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.includes('seed-roles')) {
  void main();
}
