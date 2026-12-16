/**
 * The access ticks on an operator's record (the user's screen, 2026-12-07), each a set of
 * permission codes. A tick that differs from what the operator's type (role) gives is saved as a
 * per-person override. The backend accepts exactly these codes: OPERATOR_ACCESS in user-service
 * common/operator-roles.ts. Keep the two in step.
 */
export const operatorAccess: ReadonlyArray<{
  boxes: ReadonlyArray<{ codes: readonly string[]; hint?: string; label: string }>;
  heading: string;
}> = [
  {
    boxes: [
      {
        codes: ['POS_COUNTER_ORDER'],
        hint: 'Walk-in orders billed at the till',
        label: 'POS orders',
      },
      { codes: ['POS_ROOM_ORDER'], label: 'Room orders' },
      { codes: ['POS_TABLE_ORDER'], label: 'Table orders' },
      {
        codes: ['POS_ONLINE_ORDER'],
        hint: 'Kiosk, QR and other apps’ orders',
        label: 'Other/online orders',
      },
    ],
    heading: 'Type of order access',
  },
  {
    boxes: [
      {
        codes: ['COUNTER_STOCK_RECEIVE', 'RESTAURANT_TRANSFER_RECEIVE', 'RESTAURANT_TRANSFER_SEND'],
        hint: 'Receive stock at the counter; send and receive leftovers between restaurants',
        label: 'Manage inventory',
      },
    ],
    heading: 'Inventory options',
  },
  {
    boxes: [
      { codes: ['POS_ORDER_HISTORY'], label: 'Order history' },
      {
        codes: ['POS_MENU_UPDATE'],
        hint: 'Mark items available or sold out',
        label: 'Manage menu',
      },
      { codes: ['POS_PRINT_KOT'], label: 'Can print KOT?' },
      { codes: ['POS_PRINT_BILL'], label: 'Can print invoice?' },
      { codes: ['POS_PRINT_COLLECTION'], label: 'Can print collection report?' },
    ],
    heading: 'More options',
  },
  {
    boxes: [
      { codes: ['POS_COMPLIMENTARY_ADD'], label: 'Can add complimentary meal' },
      { codes: ['POS_COMPLIMENTARY_APPROVE'], label: 'Can approve complimentary meal' },
    ],
    heading: 'Complimentary meal',
  },
];

export const operatorAccessCodes = operatorAccess.flatMap(({ boxes }) =>
  boxes.flatMap(({ codes }) => codes),
);

/** The ticks a role (an operator type) gives: its codes among the operator access codes. */
export function accessOfRole(role: { permissions?: Array<{ code: string }> } | undefined) {
  return (role?.permissions ?? [])
    .map(({ code }) => code)
    .filter((code) => operatorAccessCodes.includes(code));
}
