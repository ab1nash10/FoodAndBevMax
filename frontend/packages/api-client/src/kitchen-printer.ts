/** One order's kitchen ticket (KOT), as the kitchen printer prints it: never who paid or how. */
export interface KitchenTicket {
  bedNumber: string | null;
  billNumber: string | null;
  cashierCode: string | null;
  counter: { counterName: string };
  id: string;
  instructions: string | null;
  /** Counter, business day and order (C1/261204/0007); null for an order another app sent. */
  kotNumber: string | null;
  lines: Array<{ itemName: string; note: string | null; quantity: number }>;
  orderNumber: string;
  placedAt: string;
  roomNumber: string | null;
  tableName: string | null;
}

/** The kitchen printer's feed: the restaurant's orders of the last hour, cancelled ones aside. */
export interface KitchenTicketFeed {
  restaurantName: string;
  tickets: KitchenTicket[];
}
