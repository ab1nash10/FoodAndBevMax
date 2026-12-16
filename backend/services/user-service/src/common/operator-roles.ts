/**
 * The roles listed on the Operators screen; every other role is on Admins. A fixed list of names
 * (the user's call, 2026-11-20), so a renamed or new role stays on Admins until it is added here.
 */
export const OPERATOR_ROLES = [
  'Delivery Operator',
  'Inventory Manager',
  'Kitchen Operator',
  'Restaurant/POS Operator',
  // Approves each closed shift's money check (2026-11-26).
  'Supervisor',
];

export const isOperatorRole = (name: string) => OPERATOR_ROLES.includes(name);

/**
 * The operator roles a user may hold beside one other (admin-side) role: Super Admin, Admin,
 * Supervisor or Inventory Manager plus one of these, or just one of these (the user's call,
 * 2026-12-04). Never two of them.
 */
export const ADD_ON_ROLES = ['Delivery Operator', 'Kitchen Operator', 'Restaurant/POS Operator'];

export const isAddOnRole = (name: string) => ADD_ON_ROLES.includes(name);

/**
 * What the Operators screen ticks per person (the user, 2026-12-07), as permission codes. A tick
 * that differs from the person's roles is stored as an override (user_permissions). The portal
 * groups these into its boxes in lib/operator-access.ts: keep the two lists in step.
 */
export const OPERATOR_ACCESS = [
  'COUNTER_STOCK_RECEIVE',
  'POS_COMPLIMENTARY_ADD',
  'POS_COMPLIMENTARY_APPROVE',
  'POS_COUNTER_ORDER',
  'POS_MENU_UPDATE',
  'POS_ONLINE_ORDER',
  'POS_ORDER_HISTORY',
  'POS_PRINT_BILL',
  'POS_PRINT_COLLECTION',
  'POS_PRINT_KOT',
  'POS_ROOM_ORDER',
  'POS_TABLE_ORDER',
  'RESTAURANT_TRANSFER_RECEIVE',
  'RESTAURANT_TRANSFER_SEND',
];
