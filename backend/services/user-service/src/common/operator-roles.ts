/**
 * The operator roles. A login holds any number of roles, of which at most one of these (the user,
 * 2026-12-23). Matched by name, so a renamed role stops being one until it is changed here.
 */
export const OPERATOR_ROLES = ['Delivery Operator', 'Kitchen Operator', 'POS Operator'];

export const isOperatorRole = (name: string) => OPERATOR_ROLES.includes(name);

/**
 * What the Users screen ticks per operator (the user, 2026-12-07), as permission codes. A tick
 * that differs from the person's roles is stored as an override (user_permissions). The portal
 * groups these into its boxes in lib/operator-access.ts: keep the two lists in step. Approving
 * complimentary meals is not one of them: only Super Admins approve (2026-12-23).
 */
export const OPERATOR_ACCESS = [
  'COUNTER_STOCK_RECEIVE',
  'POS_COMPLIMENTARY_ADD',
  'POS_MENU_UPDATE',
  'POS_ORDER_HISTORY',
  'POS_PRINT_BILL',
  'POS_PRINT_COLLECTION',
  'POS_PRINT_KOT',
  'RESTAURANT_TRANSFER_RECEIVE',
  'RESTAURANT_TRANSFER_SEND',
];
