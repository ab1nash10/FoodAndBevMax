import { LocationScope, PrismaClient, UserStatus } from '@prisma/client';
import { createPrismaAdapter } from '../backend/packages/auth/src/prisma-adapter';
import { seedOperationalRoles } from './seed-roles';

// The seed is one transaction, and Prisma's default limit is 5 s. A fresh database writes every
// permission in it: the 2026-12-04 deploy rehearsal took 5.01 s and crashed the pod once.
const prisma = new PrismaClient({
  adapter: createPrismaAdapter(),
  transactionOptions: { maxWait: 10_000, timeout: 120_000 },
});

const defaultPermissions = [
  ['USER_CREATE', 'USER', 'CREATE', 'Create users'],
  ['USER_VIEW', 'USER', 'VIEW', 'View users'],
  ['USER_UPDATE', 'USER', 'UPDATE', 'Update users'],
  ['USER_DELETE', 'USER', 'DELETE', 'Disable users'],
  ['ROLE_CREATE', 'ROLE', 'CREATE', 'Create roles'],
  ['ROLE_VIEW', 'ROLE', 'VIEW', 'View roles'],
  ['ROLE_UPDATE', 'ROLE', 'UPDATE', 'Update roles'],
  ['ROLE_DELETE', 'ROLE', 'DELETE', 'Disable roles'],
  ['PERMISSION_VIEW', 'PERMISSION', 'VIEW', 'View permissions'],
  ['HOSPITAL_CREATE', 'HOSPITAL', 'CREATE', 'Create hospitals'],
  ['HOSPITAL_VIEW', 'HOSPITAL', 'VIEW', 'View hospitals'],
  ['HOSPITAL_UPDATE', 'HOSPITAL', 'UPDATE', 'Update hospitals'],
  ['HOSPITAL_DELETE', 'HOSPITAL', 'DELETE', 'Disable hospitals'],
  ['LOCATION_CREATE', 'LOCATION', 'CREATE', 'Create locations'],
  ['LOCATION_VIEW', 'LOCATION', 'VIEW', 'View locations'],
  ['LOCATION_UPDATE', 'LOCATION', 'UPDATE', 'Update locations'],
  ['LOCATION_DELETE', 'LOCATION', 'DELETE', 'Disable locations'],
  ['STORE_CREATE', 'STORE', 'CREATE', 'Create stores'],
  ['STORE_VIEW', 'STORE', 'VIEW', 'View stores'],
  ['STORE_UPDATE', 'STORE', 'UPDATE', 'Update stores'],
  ['STORE_DELETE', 'STORE', 'DELETE', 'Disable stores'],
  ['KITCHEN_CREATE', 'KITCHEN', 'CREATE', 'Create kitchens'],
  ['KITCHEN_VIEW', 'KITCHEN', 'VIEW', 'View kitchens'],
  ['KITCHEN_UPDATE', 'KITCHEN', 'UPDATE', 'Update kitchens'],
  ['KITCHEN_DELETE', 'KITCHEN', 'DELETE', 'Disable kitchens'],
  ['ROOM_CREATE', 'ROOM', 'CREATE', 'Create rooms and tables'],
  ['ROOM_VIEW', 'ROOM', 'VIEW', 'View rooms and tables'],
  ['ROOM_UPDATE', 'ROOM', 'UPDATE', 'Update rooms and tables'],
  ['RESTAURANT_CREATE', 'RESTAURANT', 'CREATE', 'Create restaurants'],
  ['RESTAURANT_VIEW', 'RESTAURANT', 'VIEW', 'View restaurants'],
  ['RESTAURANT_UPDATE', 'RESTAURANT', 'UPDATE', 'Update restaurants'],
  ['RESTAURANT_DELETE', 'RESTAURANT', 'DELETE', 'Disable restaurants'],
  ['COUNTER_CREATE', 'COUNTER', 'CREATE', 'Create counters'],
  ['COUNTER_VIEW', 'COUNTER', 'VIEW', 'View counters'],
  ['COUNTER_UPDATE', 'COUNTER', 'UPDATE', 'Update counters'],
  ['COUNTER_DELETE', 'COUNTER', 'DELETE', 'Disable counters'],
  ['POS_DEVICE_CREATE', 'POS_DEVICE', 'CREATE', 'Create POS devices'],
  ['POS_DEVICE_VIEW', 'POS_DEVICE', 'VIEW', 'View POS devices'],
  ['POS_DEVICE_UPDATE', 'POS_DEVICE', 'UPDATE', 'Update POS devices'],
  ['POS_DEVICE_DELETE', 'POS_DEVICE', 'DELETE', 'Disable POS devices'],
  ['PAYMENT_MACHINE_CREATE', 'PAYMENT_MACHINE', 'CREATE', 'Create payment machines'],
  ['PAYMENT_MACHINE_VIEW', 'PAYMENT_MACHINE', 'VIEW', 'View payment machines'],
  ['PAYMENT_MACHINE_UPDATE', 'PAYMENT_MACHINE', 'UPDATE', 'Update payment machines'],
  ['PAYMENT_MACHINE_DELETE', 'PAYMENT_MACHINE', 'DELETE', 'Disable payment machines'],
  ['ITEM_CATEGORY_CREATE', 'ITEM_CATEGORY', 'CREATE', 'Create item categories'],
  ['ITEM_CATEGORY_VIEW', 'ITEM_CATEGORY', 'VIEW', 'View item categories'],
  ['ITEM_CATEGORY_UPDATE', 'ITEM_CATEGORY', 'UPDATE', 'Update item categories'],
  ['ITEM_CREATE', 'ITEM', 'CREATE', 'Create items'],
  ['ITEM_VIEW', 'ITEM', 'VIEW', 'View items'],
  ['ITEM_UPDATE', 'ITEM', 'UPDATE', 'Update items'],
  ['ITEM_DELETE', 'ITEM', 'DELETE', 'Disable items'],
  ['ITEM_PRICE_CREATE', 'ITEM_PRICE', 'CREATE', 'Create item sale prices'],
  ['ITEM_PRICE_VIEW', 'ITEM_PRICE', 'VIEW', 'View item sale prices'],
  ['ITEM_PRICE_UPDATE', 'ITEM_PRICE', 'UPDATE', 'Update item sale prices'],
  ['ITEM_PRICE_DELETE', 'ITEM_PRICE', 'DELETE', 'Disable item sale prices'],
  ['EMPLOYEE_CREATE', 'EMPLOYEE', 'CREATE', 'Create employees'],
  ['EMPLOYEE_VIEW', 'EMPLOYEE', 'VIEW', 'View employees'],
  ['EMPLOYEE_UPDATE', 'EMPLOYEE', 'UPDATE', 'Update employees'],
  ['EMPLOYEE_DELETE', 'EMPLOYEE', 'DELETE', 'Disable employees'],
  ['EMPLOYEE_DISCOUNT_VIEW', 'EMPLOYEE_DISCOUNT', 'VIEW', 'View employee discounts'],
  ['EMPLOYEE_DISCOUNT_CREATE', 'EMPLOYEE_DISCOUNT', 'CREATE', 'Create employee discounts'],
  [
    'EMPLOYEE_DISCOUNT_UPDATE',
    'EMPLOYEE_DISCOUNT',
    'UPDATE',
    'Edit and archive employee discounts',
  ],
  ['TIME_SLOT_CREATE', 'TIME_SLOT', 'CREATE', 'Create time slots'],
  ['TIME_SLOT_VIEW', 'TIME_SLOT', 'VIEW', 'View time slots'],
  ['TIME_SLOT_UPDATE', 'TIME_SLOT', 'UPDATE', 'Update time slots'],
  ['TIME_SLOT_DELETE', 'TIME_SLOT', 'DELETE', 'Disable time slots'],
  ['STORE_ITEM_CREATE', 'STORE_ITEM', 'CREATE', 'Create store item mappings'],
  ['STORE_ITEM_VIEW', 'STORE_ITEM', 'VIEW', 'View store item mappings'],
  ['STORE_ITEM_UPDATE', 'STORE_ITEM', 'UPDATE', 'Update store item mappings'],
  ['STORE_ITEM_DELETE', 'STORE_ITEM', 'DELETE', 'Disable store item mappings'],
  ['KITCHEN_ITEM_CREATE', 'KITCHEN_ITEM', 'CREATE', 'Create kitchen item mappings'],
  ['KITCHEN_ITEM_VIEW', 'KITCHEN_ITEM', 'VIEW', 'View kitchen item mappings'],
  ['KITCHEN_ITEM_UPDATE', 'KITCHEN_ITEM', 'UPDATE', 'Update kitchen item mappings'],
  ['KITCHEN_ITEM_DELETE', 'KITCHEN_ITEM', 'DELETE', 'Disable kitchen item mappings'],
  [
    'KITCHEN_PRODUCTION_CREATE',
    'KITCHEN_PRODUCTION',
    'CREATE',
    'Create kitchen production entries',
  ],
  ['KITCHEN_PRODUCTION_VIEW', 'KITCHEN_PRODUCTION', 'VIEW', 'View kitchen production entries'],
  [
    'KITCHEN_PRODUCTION_UPDATE',
    'KITCHEN_PRODUCTION',
    'UPDATE',
    'Update kitchen production entries',
  ],
  [
    'KITCHEN_PRODUCTION_DELETE',
    'KITCHEN_PRODUCTION',
    'DELETE',
    'Delete draft kitchen production entries',
  ],
  ['KITCHEN_PRODUCTION_POST', 'KITCHEN_PRODUCTION', 'POST', 'Post kitchen production to stock'],
  ['KITCHEN_STOCK_VIEW', 'KITCHEN_STOCK', 'VIEW', 'View kitchen stock ledger and balances'],
  ['RESTAURANT_MENU_CREATE', 'RESTAURANT_MENU', 'CREATE', 'Create restaurant menu mappings'],
  ['RESTAURANT_MENU_VIEW', 'RESTAURANT_MENU', 'VIEW', 'View restaurant menu mappings'],
  ['RESTAURANT_MENU_UPDATE', 'RESTAURANT_MENU', 'UPDATE', 'Update restaurant menu mappings'],
  ['RESTAURANT_MENU_DELETE', 'RESTAURANT_MENU', 'DELETE', 'Disable restaurant menu mappings'],
  ['GRN_VIEW', 'GRN', 'VIEW', 'View goods receipt notes'],
  ['GRN_POST', 'GRN', 'POST', 'Post goods receipt notes to stock'],
  ['STOCK_VIEW', 'STOCK', 'VIEW', 'View stock ledger and balances'],
  ['STOCK_DISCARD', 'STOCK', 'DISCARD', 'Discard stock (expired, damaged, spoilt)'],
  ['TRANSFER_CREATE', 'TRANSFER', 'CREATE', 'Create store to restaurant transfers'],
  ['TRANSFER_VIEW', 'TRANSFER', 'VIEW', 'View transfers and acknowledgements'],
  ['TRANSFER_DISPATCH', 'TRANSFER', 'DISPATCH', 'Dispatch transfers from store stock'],
  ['TRANSFER_CANCEL', 'TRANSFER', 'CANCEL', 'Cancel draft transfers'],
  ['TRANSFER_ACKNOWLEDGE', 'TRANSFER', 'ACKNOWLEDGE', 'Acknowledge restaurant transfers'],
  ['KITCHEN_TRANSFER_CREATE', 'TRANSFER', 'CREATE', 'Create kitchen to restaurant transfers'],
  ['KITCHEN_TRANSFER_VIEW', 'TRANSFER', 'VIEW', 'View kitchen to restaurant transfers'],
  ['KITCHEN_TRANSFER_DISPATCH', 'TRANSFER', 'DISPATCH', 'Dispatch transfers from kitchen stock'],
  [
    'RESTAURANT_TRANSFER_SEND',
    'TRANSFER',
    'SEND',
    'Send leftover ready-made items to another restaurant',
  ],
  [
    'RESTAURANT_TRANSFER_RECEIVE',
    'TRANSFER',
    'RECEIVE',
    'Accept ready-made items from another restaurant',
  ],
  ['POS_SHIFT_MANAGE', 'POS_SHIFT', 'MANAGE', 'Open, hand over and close shifts at a counter'],
  ['POS_DAY_CLOSE', 'POS_DAY', 'CLOSE', "Close a counter's business day, and end anyone's shift"],
  [
    'SHIFT_RECONCILE',
    'SHIFT_RECONCILE',
    'MANAGE',
    "See each closed shift's money check and give reasons for its differences",
  ],
  ['SHIFT_APPROVE', 'SHIFT_RECONCILE', 'APPROVE', 'Approve closed shifts, or send them back'],
  ['REPORT_SALES', 'REPORT', 'SALES', 'Export the Sales Report'],
  ['REPORT_SALES_ADMIN', 'REPORT', 'SALES_ADMIN', 'Export the Admin Sales Report'],
  ['REPORT_APC', 'REPORT', 'APC', 'Export the APC Report'],
  ['REPORT_ITEM_SALES', 'REPORT', 'ITEM_SALES', 'Export the Category Wise Sales Report'],
  ['REPORT_ITEM_SUMMARY', 'REPORT', 'ITEM_SUMMARY', 'Export the Day wise Item Summary Report'],
  ['REPORT_TAX', 'REPORT', 'TAX', 'Export the Tax Collection Report'],
  ['REPORT_CANCELLED', 'REPORT', 'CANCELLED', 'Export the Cancelled Bills Report'],
  ['REPORT_IHC', 'REPORT', 'IHC', 'Export the complimentary (In-House Consumption) reports'],
  ['REPORT_UNPAID', 'REPORT', 'UNPAID', 'Export the Unpaid Bills Report'],
  ['REPORT_ERP', 'REPORT', 'ERP', 'Export the ERP (SUN) journal'],
  ['ERP_POSTING_SEND', 'ERP_POSTING', 'SEND', "Send a restaurant's day to the ERP"],
  [
    'RESTAURANT_STOCK_VIEW',
    'RESTAURANT_STOCK',
    'VIEW',
    'View restaurant stock ledger and balances',
  ],
  ['ORDER_VIEW', 'ORDER', 'VIEW', 'View guest orders on the kitchen screen'],
  ['ORDER_UPDATE', 'ORDER', 'UPDATE', 'Move guest orders to preparing, ready and collected'],
  ['ORDER_STEWARD_ASSIGN', 'ORDER', 'STEWARD', 'Assign a steward (delivery person) to an order'],
  ['ORDER_DELIVER', 'ORDER', 'DELIVER', 'See the room orders given to you and mark them delivered'],
  [
    'ORDER_REPORT_VIEW',
    'ORDER_REPORT',
    'VIEW',
    'View Orders & Reports: every bill with its steps and amendments',
  ],
  [
    'ORDER_AMEND',
    'ORDER_REPORT',
    'AMEND',
    "Change a bill's payment mode or cancel it within 48 hours",
  ],
  // Refunds wait for an approver, like complimentary meals (the user, 2026-12-21).
  [
    'REFUND_APPROVE',
    'ORDER_REPORT',
    'REFUND_APPROVE',
    'Approve and send refunds of online payments owed back',
  ],
  // AAHAR's own POS, at a counter.
  ['POS_ORDER_CREATE', 'POS_ORDER', 'CREATE', 'Bill orders at a counter'],
  ['POS_ORDER_VIEW', 'POS_ORDER', 'VIEW', 'View counter bills and their history'],
  ['POS_MENU_UPDATE', 'POS_MENU', 'UPDATE', 'Mark menu items available or sold out at a counter'],
  ['POS_ORDER_CANCEL', 'POS_ORDER', 'CANCEL', 'Cancel counter bills and put their stock back'],
  ['POS_ROOM_ORDER', 'POS_ORDER', 'ROOM', 'Bill room orders at a counter'],
  [
    'POS_COMPLIMENTARY_APPROVE',
    'POS_ORDER',
    'COMPLIMENTARY',
    'Approve and bill complimentary meals',
  ],
  // Ticked per operator on the Operators screen (2026-12-07); migration
  // 20261207180000_operator_access_permissions gave them to whoever did the job before.
  ['POS_COUNTER_ORDER', 'POS_ORDER', 'COUNTER', 'Bill counter (walk-in) orders'],
  ['POS_TABLE_ORDER', 'POS_ORDER', 'TABLE', 'Bill table orders at a counter'],
  [
    'POS_ONLINE_ORDER',
    'POS_ORDER',
    'ONLINE',
    "Handle kiosk, QR and other apps' orders on the Orders board",
  ],
  ['POS_ORDER_HISTORY', 'POS_ORDER', 'HISTORY', 'See past bills (Bill history)'],
  ['POS_PRINT_BILL', 'POS_PRINT', 'BILL', 'Print bills (invoices)'],
  ['POS_PRINT_KOT', 'POS_PRINT', 'KOT', 'Print kitchen order tickets (KOT)'],
  ['POS_PRINT_COLLECTION', 'POS_PRINT', 'COLLECTION', 'Print the collection report (day summary)'],
  [
    'POS_COMPLIMENTARY_ADD',
    'POS_ORDER',
    'COMPLIMENTARY_ADD',
    'Add complimentary meals (an approver approves them)',
  ],
  ['COUNTER_STOCK_VIEW', 'COUNTER_STOCK', 'VIEW', 'View stock held at counters'],
  ['COUNTER_STOCK_RECEIVE', 'COUNTER_STOCK', 'RECEIVE', 'Receive transfers at a counter'],
  ['AUDIT_LOG_VIEW', 'AUDIT_LOG', 'VIEW', 'View audit logs'],
] as const;

const defaultTimeSlots = [
  ['Breakfast', '07:00', '10:30', false],
  ['Lunch', '12:00', '15:00', false],
  ['Dinner', '19:00', '22:30', false],
  ['All Time', null, null, true],
  ['24x7', '00:00', '23:59', true],
] as const;

async function main() {
  await prisma.$transaction(async (tx) => {
    const permissions = await Promise.all(
      defaultPermissions.map(([code, module, action, description]) =>
        tx.permission.upsert({
          create: {
            action,
            code,
            description,
            module,
          },
          update: {
            action,
            deletedAt: null,
            description,
            module,
          },
          where: {
            code,
          },
        }),
      ),
    );

    await tx.permission.updateMany({
      data: {
        deletedAt: new Date(),
      },
      where: {
        module: 'COMPANY',
      },
    });

    const superAdmin = await tx.role.upsert({
      create: {
        description: 'Full platform administration',
        locationScope: LocationScope.ALL,
        name: 'Super Admin',
      },
      update: {
        deletedAt: null,
        description: 'Full platform administration',
        locationScope: LocationScope.ALL,
      },
      where: {
        name: 'Super Admin',
      },
    });

    const admin = await tx.role.upsert({
      create: {
        description: 'Administration role for day-to-day management',
        locationScope: LocationScope.MULTI,
        name: 'Admin',
      },
      update: {
        deletedAt: null,
        description: 'Administration role for day-to-day management',
        locationScope: LocationScope.MULTI,
      },
      where: {
        name: 'Admin',
      },
    });

    await tx.rolePermission.createMany({
      data: permissions.map((permission) => ({
        permissionId: permission.id,
        roleId: superAdmin.id,
      })),
      skipDuplicates: true,
    });

    await tx.rolePermission.createMany({
      data: permissions
        // Posting to the ERP is a finance decision: Super Admin only until granted on purpose.
        // Approving shifts is the Supervisor's: an admin gives the reasons, so does not approve them.
        .filter(
          (permission) =>
            !permission.code.endsWith('_DELETE') &&
            permission.code !== 'ERP_POSTING_SEND' &&
            permission.code !== 'SHIFT_APPROVE',
        )
        .map((permission) => ({
          permissionId: permission.id,
          roleId: admin.id,
        })),
      skipDuplicates: true,
    });

    await seedOperationalRoles(tx);

    // From here on the seed only fills in what is missing. This runs on every deploy, so it must
    // never undo what people do in the app: a record that already exists (even renamed,
    // deactivated or deleted) is left exactly as it is. Permissions and roles above still sync.

    const hospital = await tx.hospital.upsert({
      create: {
        address: 'Saket, New Delhi',
        billPrefix: 'MAX',
        city: 'New Delhi',
        gstApplicable: true,
        hospitalCode: 'MAX',
        hospitalName: 'Max Healthcare',
        isActive: true,
        state: 'Delhi',
      },
      update: {},
      where: {
        hospitalCode: 'MAX',
      },
    });

    const existingLocation = await tx.location.findFirst({
      where: {
        hospitalId: hospital.id,
        locationName: 'Max Saket',
      },
    });

    if (!existingLocation) {
      await tx.location.create({
        data: {
          address: 'Saket campus',
          area: 'Main Block',
          building: 'Hospital Tower',
          floor: 'Ground Floor',
          hospitalId: hospital.id,
          isActive: true,
          locationName: 'Max Saket',
        },
      });
    }

    const store = await tx.store.upsert({
      create: {
        address: 'Ground floor service corridor',
        hospitalId: hospital.id,
        isActive: true,
        storeCode: 'FNB-STORE-01',
        storeName: 'Main F&B Store',
        storeType: 'F&B',
      },
      update: {},
      where: {
        hospitalId_storeCode: {
          hospitalId: hospital.id,
          storeCode: 'FNB-STORE-01',
        },
      },
    });

    const kitchen = await tx.kitchen.upsert({
      create: {
        closingTime: '22:00',
        hospitalId: hospital.id,
        isActive: true,
        kitchenCode: 'MAIN-KITCHEN',
        kitchenName: 'Main Kitchen',
        openingTime: '06:00',
      },
      update: {},
      where: {
        hospitalId_kitchenCode: {
          hospitalId: hospital.id,
          kitchenCode: 'MAIN-KITCHEN',
        },
      },
    });

    const restaurant = await tx.restaurant.upsert({
      create: {
        address: 'Ground floor cafeteria',
        b2cQrEnabled: true,
        atTableDining: true,
        closingTime: '22:00',
        hospitalId: hospital.id,
        inRoomDiningEnabled: true,
        isActive: true,
        kitchenId: kitchen.id,
        onlineOrderingEnabled: true,
        openingTime: '07:00',
        restaurantCode: 'CAFETERIA',
        restaurantName: 'Main Cafeteria',
        storeId: store.id,
      },
      update: {},
      where: {
        hospitalId_restaurantCode: {
          hospitalId: hospital.id,
          restaurantCode: 'CAFETERIA',
        },
      },
    });

    await tx.restaurantKitchen.upsert({
      create: {
        isActive: true,
        kitchenId: kitchen.id,
        restaurantId: restaurant.id,
      },
      update: {},
      where: {
        restaurantId_kitchenId: {
          kitchenId: kitchen.id,
          restaurantId: restaurant.id,
        },
      },
    });

    await tx.counter.upsert({
      create: {
        counterCode: 'COUNTER-01',
        counterName: 'Cafeteria Counter 1',
        hospitalId: hospital.id,
        isActive: true,
        restaurantId: restaurant.id,
      },
      update: {},
      where: {
        restaurantId_counterCode: {
          counterCode: 'COUNTER-01',
          restaurantId: restaurant.id,
        },
      },
    });

    await Promise.all(
      defaultTimeSlots.map(([slotName, startTime, endTime, isAlwaysAvailable]) =>
        tx.timeSlot.upsert({
          create: {
            endTime,
            isActive: true,
            isAlwaysAvailable,
            slotName,
            startTime,
          },
          update: {},
          where: {
            slotName,
          },
        }),
      ),
    );

    const superAdminUser = await tx.user.upsert({
      create: {
        email: 'aahar@admin.local',
        employeeCode: 'SA001',
        hospitalId: hospital.id,
        mobile: '9999999999',
        name: 'Super Admin',
        status: UserStatus.ACTIVE,
      },
      // Create-only. Nothing is re-asserted on an existing account: not its mobile (unique, and
      // re-asserting it failed the deploy once another user held it), name, email or home
      // location, nor its status - disabling it (say after a compromise) survives the next deploy,
      // and the role grant below does not revive itself. The last-Super-Admin guard in
      // user-service stops anyone locking the platform out.
      update: {},
      where: {
        employeeCode: 'SA001',
      },
    });

    await tx.userRole.upsert({
      create: {
        roleId: superAdmin.id,
        userId: superAdminUser.id,
      },
      update: {},
      where: {
        userId_roleId: {
          roleId: superAdmin.id,
          userId: superAdminUser.id,
        },
      },
    });
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
