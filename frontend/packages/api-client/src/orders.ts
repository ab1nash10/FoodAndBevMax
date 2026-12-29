import type { FoodType } from './catalog';
import type { EmploymentType } from './organization';
import type { ListQuery } from './http';

export type OrderStatus = 'CANCELLED' | 'COLLECTED' | 'PLACED' | 'PREPARING' | 'READY';

/** Where an order was placed. */
export type OrderSource = 'COUNTER' | 'KIOSK' | 'OTHER' | 'POS' | 'QR';

export interface RestaurantOrder {
  /** Set on bills raised in AAHAR's POS; null on orders other systems send. */
  bedNumber: string | null;
  billNumber: string | null;
  channel: OrderChannel | null;
  id: string;
  instructions: string | null;
  items: Array<{ name: string; note?: string; quantity: number }>;
  orderNumber: string;
  /** A guest's order with MRP packs, on the order board: staff scan the ones they hand over. */
  hasPacks?: boolean;
  /** The bill's total, on the order board. */
  grandTotal?: number | null;
  /** A ready room order that has left the kitchen with its steward. */
  pickedUpAt?: string | null;
  placedAt: string;
  readyAt: string | null;
  roomNumber: string | null;
  /** The dine-in table of a TABLE order. */
  tableName: string | null;
  source: OrderSource;
  status: OrderStatus;
  /** The steward (Delivery Operator) taking it to the guest; kitchen screen only. */
  stewardId?: string | null;
  stewardName?: string | null;
  /**
   * Kitchen screen only: a bill's payment mode, and (Pay later) when it was collected. A Pay
   * later room bill still due goes to its steward with a Pine Labs machine, stewardMachineId.
   */
  collectedAt?: string | null;
  paymentMode?: PaymentMode | null;
  stewardMachineId?: string | null;
  /** Why the last steward could not deliver it (kitchen screen); cleared once given again. */
  undeliveredReason?: string | null;
  /** Kitchen screen: when it should be ready (its slowest dish after it was placed); past it, Delayed. */
  readyBy?: string | null;
}

/** Why a steward could not hand a room order over: they pick one at the bed. */
export const UNDELIVERED_REASONS = [
  'Patient discharged',
  'Patient not in room',
  'Patient refused it',
] as const;

export type UndeliveredReason = (typeof UNDELIVERED_REASONS)[number];

/** One step of an order's history: when, what happened, and who did it (null: the system). */
export interface OrderStep {
  at: string;
  by: string | null;
  text: string;
}

/** A restaurant's room deliveries, beside its orders (stewards have My deliveries). */
/** A kitchen's dishes on every order not yet handed over. */
export interface KitchenBoardFeed {
  kitchenName: string;
  orders: Array<{
    id: string;
    /** What was typed for the whole order when it was placed. */
    instructions: string | null;
    /** A dish's note, typed for it when ordering. */
    items: Array<{ name: string; note?: string; quantity: number }>;
    orderNumber: string;
    placedAt: string;
    /** When the slowest of this kitchen's dishes on it should be done. */
    readyBy: string;
    restaurantName: string;
    status: 'PLACED' | 'PREPARING' | 'READY';
  }>;
  serverTime: string;
}

export interface RoomDeliveries {
  /** Room orders handed over at the bed today, newest first (the latest 300). */
  delivered: Array<RestaurantOrder & { deliveredAt: string }>;
  /** How many were handed over at the bed today. */
  deliveredToday: number;
  /** Its open room orders, oldest first, with whose steward has each. */
  orders: RestaurantOrder[];
}

/** One of a steward's room orders today: to take, delivered, or given back. */
export type Delivery = RestaurantOrder & {
  /** A Pay later bill to take at the bed before Delivered; no machine: cash, or paid elsewhere. */
  collect: { amount: number; machineName: string | null } | null;
  deliveredAt: string | null;
  /** Placed on the guest's phone: Delivered needs their code (scanned from their QR, or typed). */
  needsCode: boolean;
  restaurantName: string;
  stewardAssignedAt: string | null;
  undeliveredAt: string | null;
};

/** One order on the TV pickup board: its number and pickup details, never the guest's. */
export interface BoardOrder {
  counterName?: string;
  /** For PREPARING. */
  estimatedReadyAt?: string;
  itemCount: number;
  orderNumber: string;
  /** For READY. */
  readyAt?: string;
  serviceType?: 'DINE_IN' | 'TAKE_AWAY';
  status: 'PREPARING' | 'READY';
}

/** The TV pickup board's feed (GET /order-board/:restaurantId). */
export interface BoardFeed {
  /** The restaurant's first counter, for "Can't see your number? Ask at ...". */
  helpCounterName?: string;
  isOpen: boolean;
  locationName: string;
  /** While closed: when it next opens (ISO). */
  opensAt?: string;
  orders: BoardOrder[];
  restaurantName: string;
  /** The server's clock; the board's minutes and clock follow it, not the TV's. */
  serverTime: string;
  slotEndsAt?: string;
  slotName?: string;
}

// AAHAR's own POS: bills raised at a counter.

/** COUNTER = walk-in at the counter; ROOM = a patient room (room price where one is set). */
export type PosChannel = 'COUNTER' | 'ROOM';

/** What a bill or order can be: the till's channels, or TABLE (a dine-in table's QR order). */
export type OrderChannel = PosChannel | 'TABLE';

/** PAY_LATER: a room order billed now, its payment collected later at a till (collected*). */
export type PaymentMode = 'CARD' | 'CASH' | 'OTHER' | 'PAY_LATER' | 'UPI';

export interface PosCounter {
  counterCode: string;
  counterName: string;
  hospital: {
    billPrefix: string | null;
    gstApplicable: boolean;
    hospitalCode: string;
    hospitalName: string;
    id: string;
    /** MRP items sell by scanning the pack; off, the cashier taps them. */
    scanToSell: boolean;
  };
  hospitalId: string;
  id: string;
  restaurant: {
    id: string;
    /** Takes room orders (In-room dining): the till offers Room only then. */
    inRoomDiningEnabled: boolean;
    legalName: string | null;
    restaurantCode: string;
    restaurantName: string;
    /** Where UPI payments go: the till and the bill show a QR for it. */
    upiId: string | null;
  };
  restaurantId: string;
  /** The counter's shift now: billing needs an open one. */
  shift: PosCounterShiftState;
}

export type PosShiftStatus = 'CLOSED' | 'HANDED_OVER' | 'OPEN';

/** Takings of a set of bills: by payment mode, with complimentary and cancelled kept apart. */
export interface PosTakings {
  bills: number;
  byPaymentMode: Array<{ amount: number; count: number; mode: PaymentMode }>;
  cancelled: { amount: number; count: number };
  complimentary: { amount: number; count: number };
  sales: number;
}

/** A cashier's turn at a counter, ended by closing it or handing it over to the next cashier. */
export interface PosShift {
  closedAt: string | null;
  closedByName: string | null;
  counterId: string;
  countedCash: number | null;
  /** Opening cash plus the shift's cash bills, worked out when it ended. */
  expectedCash: number | null;
  /** The counter's stock when it was handed over. */
  handoverStock: Array<{ itemId: string; itemName: string; quantity: number }> | null;
  id: string;
  /** The fixed shift it opened in, when the restaurant uses fixed shift times. */
  name: string | null;
  note: string | null;
  openedAt: string;
  openedBy: string;
  openedByName: string | null;
  openingCash: number;
  status: PosShiftStatus;
  summary: PosTakings | null;
  takenOverFromId: string | null;
}

/** A cashier's own open shift: where it is and since when. */
export interface PosOwnShift {
  counterName: string;
  /** Whether a till reaches that counter; if none does, only an admin can end the shift. */
  hasTill: boolean;
  /** The shift's. */
  id: string;
  openedAt: string;
  restaurantName: string;
}

export interface PosCounterShiftState {
  /** Today's business day is closed here: new bills go on the next day. */
  dayClosed: boolean;
  /** The signed-in cashier's own open shift on another till: they open none here till it ends. */
  elsewhere?: PosOwnShift | null;
  /** A handed-over shift waiting for the next cashier to take on. */
  handover: PosShift | null;
  open: PosShift | null;
}

export interface PosMenuItem {
  /** "HH:mm-HH:mm" windows it is on sale in; none means all day. */
  availableTimes: string[];
  category: { categoryName: string; id: string; sortOrder: number } | null;
  daysOfWeek: string[];
  foodType: FoodType;
  gstPercent: number;
  /** The menu item's id: what a bill line sends. */
  id: string;
  isAvailable: boolean;
  /** Whether staff discount applies to it. */
  isDiscountable: boolean;
  isGstInclusive: boolean;
  /** Switched on, on today's days and inside its time window. */
  isOnSale: boolean;
  itemCode: string;
  itemId: string;
  itemName: string;
  menuItemCode: string;
  preparationTimeMinutes: number | null;
  /** The channel's price; null when none is set (it cannot be billed). */
  price: number | null;
  /**
   * Unexpired stock at the counter; null when the counter keeps no stock of it (kitchen items
   * only: an MRP item with none there is 0).
   */
  stock: number | null;
  /** MRP items sell by the batch scanned off the pack, unless the location taps them too. */
  itemType: 'MRP' | 'READYMADE' | 'LIVE';
  /** MRP items: the counter's batches with stock, earliest expiry first. */
  batches?: PosCounterBatch[];
  /**
   * More at the counter, of a batch the location still owes the vendor (an ERP return waiting):
   * on hold, not for sale and not in `stock`. Absent when none.
   */
  held?: number;
}

/** One batch of an MRP item at a counter. */
export interface PosCounterBatch {
  batchNumber: string;
  /** Past its expiry: not for sale; it goes back to the store. */
  expired: boolean;
  /** YYYY-MM-DD. */
  expiryDate: string | null;
  /** On hold for a return to the vendor: not for sale. */
  held: boolean;
  qty: number;
}

/** An MRP item on a guest's order, and the batches its packs may be. */
export interface OrderPackItem {
  /** `qty`: the most of the batch this order can have. */
  batches: PosCounterBatch[];
  itemId: string;
  itemName: string;
  quantity: number;
}

/** One batch handed over, and how many packs of it. */
export interface OrderPackInput {
  batchNumber: string;
  expiryDate?: string;
  itemId: string;
  quantity: number;
}

export interface PosMenu {
  counter: PosCounter;
  /** The last day-end handover waits for its review: only MRP items sell until then. */
  handoverWaiting?: boolean;
  items: PosMenuItem[];
}

export interface PosBillLineInput {
  /** MRP items: the batch scanned off the pack, and its expiry (YYYY-MM-DD). */
  batchNumber?: string;
  expiryDate?: string;
  menuId: string;
  note?: string;
  quantity: number;
}

export interface PosBillInput {
  bedNumber?: string;
  channel: PosChannel;
  /** The till's own id for this bill, made once per bill: a retry returns the same bill. */
  clientOrderId: string;
  complimentaryReason?: string;
  /** Whom a complimentary meal is for (the old app, 2026-12-23). */
  complimentaryFor?: 'CUSTOMER' | 'STAFF';
  /** The approver picked, and the token their code gave (POST /pos/complimentary-approvers/verify). */
  approverId?: string;
  approverToken?: string;
  counterId: string;
  customerMobile?: string;
  /** Who paid (optional); sent to Razorpay with an online payment, kept on the bill. */
  customerName?: string;
  employeeCode?: string;
  /** From verifyStaffDiscountOtp: the employee confirmed their staff discount; one bill uses it. */
  employeeToken?: string;
  instructions?: string;
  isComplimentary?: boolean;
  lines: PosBillLineInput[];
  /** Required unless complimentary. */
  paymentMode?: PaymentMode;
  paymentReference?: string;
  /** Required for ROOM. */
  roomNumber?: string;
  /** A paid online payment (UPI, or a card on Pine Labs) for exactly this bill; it pays one bill. */
  onlinePaymentId?: string;
}

/** Razorpay and PayU take UPI by a QR; Pine Labs takes a card on the counter's machine. */
export type OnlinePaymentProvider = 'PAYU' | 'PINELABS' | 'RAZORPAY';

/**
 * A payment taken online for a bill before it is made: a UPI link shown as a QR, or (Pine Labs)
 * the amount sent to the counter's card machine, with an empty paymentUrl.
 */
export interface OnlinePayment {
  amount: number;
  id: string;
  /** Pine Labs' PTRN: typed on a machine set to fetch by hand (Fetch Transaction). Else null. */
  machineReference: string | null;
  /** The provider's payment id once paid; the bill keeps it as its payment reference. */
  paidReference: string | null;
  /** The bill made with it is in this mode: UPI, or what the Pine Labs machine took. */
  paymentMode: 'CARD' | 'UPI';
  paymentUrl: string;
  provider: OnlinePaymentProvider;
  status: 'CANCELLED' | 'EXPIRED' | 'PAID' | 'PENDING';
}

/** A steward's Pine Labs payment for a Pay later bill at the bed. */
export interface MachinePaymentState {
  /** Collected onto the bill: Delivered is open. */
  collected: boolean;
  /** The latest one sent to their machine; null when none is waiting. */
  payment: OnlinePayment | null;
}

/** A Pine Labs machine a steward may carry (set up at the restaurant's location). */
export interface StewardMachine {
  id: string;
  name: string;
}

/**
 * The bill an online payment is for: the server prices it. Or, with orderId, a Pay later bill
 * whose payment it is, for that bill's own total (no channel or lines).
 */
export type OnlinePaymentInput = Pick<
  PosBillInput,
  'counterId' | 'customerMobile' | 'customerName' | 'employeeCode' | 'employeeToken'
> &
  Partial<Pick<PosBillInput, 'channel' | 'lines'>> & {
    orderId?: string;
    /** Pine Labs only: the machine takes a card (the default) or shows its UPI QR. */
    paymentMode?: 'CARD' | 'UPI';
    provider: OnlinePaymentProvider;
  };

/** A Pay later bill's payment, taken at a till: a mode (and reference), or a paid online one. */
export interface PosCollectInput {
  counterId: string;
  onlinePaymentId?: string;
  paymentMode?: Exclude<PaymentMode, 'PAY_LATER'>;
  paymentReference?: string;
}

/** A Pay later bill's payment, once a till collected it; null while it is due. */
export interface PosCollected {
  collectedAt: string | null;
  collectedMode: PaymentMode | null;
}

export interface PosBillLine {
  /** Staff discount on the line; taxableAmount is after it. */
  discountAmount: number;
  gstAmount: number;
  gstPercent: number;
  /** HSN, or the restaurant service SAC 996331. */
  hsnCode: string | null;
  id: string;
  isDiscountable: boolean;
  isGstInclusive: boolean;
  itemId: string;
  itemName: string;
  lineTotal: number;
  menuId: string;
  menuItemCode: string;
  note: string | null;
  quantity: number;
  taxableAmount: number;
  unitPrice: number;
}

export interface PosBill extends PosCollected {
  bedNumber: string | null;
  collectedReference: string | null;
  billNumber: string;
  businessDate: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** The cashier's employee code: the bill's UID / operator id. */
  cashierCode: string | null;
  cashierName: string | null;
  channel: OrderChannel;
  complimentaryReason: string | null;
  counter: { counterCode: string; counterName: string; id: string };
  customerMobile: string | null;
  customerName: string | null;
  /** The staff discount rate given, and what it took off (0 when none). */
  discountPercent: number | null;
  discountTotal: number;
  /** The employee whose ID the bill was made with: the IHC slip's customer and department. */
  employee: { department: string | null; name: string } | null;
  employeeCode: string | null;
  grandTotal: number;
  gstTotal: number;
  /** state is the place of supply. */
  hospital: {
    address: string | null;
    city: string | null;
    hospitalName: string;
    id: string;
    state: string | null;
  };
  id: string;
  instructions: string | null;
  isComplimentary: boolean;
  /** Times its invoice (or IHC slip) was printed: after the first, each is a duplicate. */
  invoicePrints: number;
  /** The kitchen ticket number, e.g. COUNTER-01/261021/0003. */
  kotNumber: string;
  /** Times its KOT was printed: after the first, each is a duplicate. */
  kotPrints: number;
  lines: PosBillLine[];
  /** The gateway or machine that took the money; null when the cashier took it by hand. */
  onlineProvider: OnlinePaymentProvider | null;
  orderNumber: string;
  paymentMode: PaymentMode | null;
  paymentReference: string | null;
  placedAt: string;
  restaurant: {
    /** The payee's bank account and IFSC, as GST's invoice QR names them; null when not set. */
    accountNumber: string | null;
    address: string | null;
    fssaiNumber: string | null;
    gstAddress: string | null;
    gstNumber: string | null;
    id: string;
    ifscCode: string | null;
    legalEntity: { entityAddress: string; entityName: string; gstNumber: string } | null;
    legalName: string | null;
    restaurantName: string;
    upiId: string | null;
  };
  roomNumber: string | null;
  /** The dine-in table of a TABLE order. */
  tableName: string | null;
  roundOff: number;
  status: OrderStatus;
  subtotal: number;
}

export interface PosBillSummary extends PosCollected {
  billNumber: string;
  businessDate: string;
  cancelReason: string | null;
  channel: OrderChannel;
  complimentaryReason: string | null;
  counter: { counterCode: string; counterName: string; id: string };
  customerMobile: string | null;
  customerName: string | null;
  discountPercent: number | null;
  discountTotal: number;
  employeeCode: string | null;
  grandTotal: number;
  gstTotal: number;
  id: string;
  instructions: string | null;
  isComplimentary: boolean;
  /** Total quantity on the bill. */
  itemCount: number;
  items: Array<{ name: string; note?: string; quantity: number }>;
  lineCount: number;
  orderNumber: string;
  paymentMode: PaymentMode | null;
  paymentReference: string | null;
  placedAt: string;
  restaurant: { id: string; restaurantName: string };
  roomNumber: string | null;
  /** The dine-in table of a TABLE order. */
  tableName: string | null;
  status: OrderStatus;
  subtotal: number;
}

export interface PosBillListQuery extends ListQuery {
  /** Adds meta.statusCounts: the count per status, and meta.complimentaryCount, in the same request. */
  statusCounts?: boolean;
  channel?: OrderChannel;
  counterId?: string;
  /** Business dates, YYYY-MM-DD. */
  from?: string;
  hospitalId?: string;
  isComplimentary?: boolean;
  /** Pay later bills no till has collected yet. */
  paymentDue?: boolean;
  paymentMode?: PaymentMode;
  restaurantId?: string;
  sortBy?: 'billNumber' | 'grandTotal' | 'placedAt';
  status?: OrderStatus;
  to?: string;
}

export interface PosDaySummary extends PosTakings {
  counter: Omit<PosCounter, 'shift'>;
  /** YYYY-MM-DD. */
  date: string;
  /** Set once an admin has closed the day at the counter. */
  dayClose: { closedAt: string; closedByName: string | null } | null;
  /** The day's shifts, oldest first, and any still open. */
  shifts: PosShift[];
}

/**
 * Where a closed shift's money check stands (POS → Reconciliation and Approvals): its
 * differences need the Kitchen Supervisor's reasons, it waits for a Super Admin, or was decided.
 */
export type ShiftCheckStatus = 'APPROVED' | 'NEEDS_REASON' | 'SENT_BACK' | 'WAITING';

export type ShiftCheckKey = 'CARD' | 'CASH' | 'UPI';

/** One payment mode of a shift: what its bills say against what was received. */
export interface ShiftMoneyRow {
  /** For cash, the opening cash plus the cash bills. */
  billed: number;
  /** received − billed; null when nothing can be checked (not counted, or Other). */
  difference: number | null;
  mode: PaymentMode;
  /** Cash counted at shift end; UPI and card confirmed by a gateway. */
  received: number | null;
}

/** A difference that needs a reason. */
export interface ShiftCheck {
  /** Cash short/over: its size; UPI/card: received − billed; null when cash was not counted. */
  amount: number | null;
  /** UPI or card bills no gateway confirmed. */
  bills: Array<{ amount: number; id: string; number: string }>;
  key: ShiftCheckKey;
  kind: 'not-counted' | 'over' | 'short' | 'unconfirmed';
  /** Payments a gateway confirmed at the till with no bill made. */
  payments: Array<{ amount: number; id: string; paidAt: string | null; reference: string | null }>;
  /** The reasons that may be picked. */
  reasons: string[];
}

export interface ShiftReasonEntry {
  note?: string | null;
  reason: string;
}

export type ShiftReasons = Partial<Record<ShiftCheckKey, ShiftReasonEntry>>;

export interface ShiftReconciliation {
  cashierName: string | null;
  checks: ShiftCheck[];
  closedAt: string | null;
  /** The Supervisor's comment: why it was sent back, or a note on approval. */
  comment: string | null;
  counterName: string;
  decidedAt: string | null;
  decidedByName: string | null;
  hospitalId: string;
  money: ShiftMoneyRow[];
  openedAt: string;
  /** Cash in the till when the shift opened: part of the cash expected. */
  openingCash: number;
  reasons: ShiftReasons;
  restaurantId: string;
  restaurantName: string;
  shiftId: string;
  shiftName: string | null;
  status: ShiftCheckStatus;
  submittedAt: string | null;
  submittedByName: string | null;
}

/** A counter's stock per item for one business day (every menu item, zeros included). */
export interface PosStockSummary {
  counter: PosCounter;
  /** YYYY-MM-DD. */
  date: string;
  items: Array<{
    /** Unexpired stock at the counter now. */
    available: number;
    /** Sold that day, less what cancelled bills put back. */
    consumed: number;
    /** False when the counter has never held stock of it (e.g. made to order). */
    isTracked: boolean;
    itemCode: string;
    itemId: string;
    itemName: string;
    /** Received at the counter that day. */
    received: number;
  }>;
}

/** Who an Employee ID entered at the till belongs to, and the staff discount they get there. */
export interface PosEmployee {
  department: string | null;
  /** The Employee Discount rule that applies now; null when none does. */
  discountName: string | null;
  /** 0 when the restaurant gives none, the employee is not eligible, or no rule applies now. */
  discountPercent: number;
  employeeCode: string;
  employeeName: string;
  employmentType: EmploymentType | null;
}

/** One weekday, as restaurant menus and employee discounts store their serve days. */
export type DayOfWeek =
  'MONDAY' | 'TUESDAY' | 'WEDNESDAY' | 'THURSDAY' | 'FRIDAY' | 'SATURDAY' | 'SUNDAY';

/** An Employee Discount rule: % off an eligible employee's bill at one restaurant. */
export interface EmployeeDiscount {
  archivedAt: string | null;
  createdAt: string;
  /** Who created the rule; on list rows only. */
  createdByName?: string | null;
  /** Serve days; empty is every day. */
  daysOfWeek: DayOfWeek[];
  discountPercent: number;
  /** Employee level; null is every employee. */
  employmentType: EmploymentType | null;
  /** Special timings (HH:mm); both null is all day. */
  endTime: string | null;
  hospitalId: string;
  id: string;
  name: string;
  restaurant: { id: string; restaurantCode: string; restaurantName: string };
  restaurantId: string;
  startTime: string | null;
  updatedAt: string;
}

export interface EmployeeDiscountInput {
  daysOfWeek?: DayOfWeek[];
  discountPercent: number;
  employmentType?: EmploymentType | null;
  endTime?: string | null;
  name: string;
  restaurantId: string;
  startTime?: string | null;
}

export interface EmployeeDiscountListQuery extends ListQuery {
  /** true: archived only; default live only. */
  archived?: boolean;
  hospitalId?: string;
  restaurantId?: string;
}

/** What the self-service kiosk sells right now, at the counter price. */
export interface KioskMenu {
  items: KioskMenuItem[];
  locationName: string;
  /** Paid at the kiosk: true while its kiosk counter has a shift open and a way to pay. */
  open: boolean;
  /** How the guest can pay at the kiosk: UPI (a QR for the amount) and/or the counter's card machine. */
  payWith: Array<'CARD' | 'UPI'>;
  restaurantName: string;
}

export interface KioskPaidOrderInput {
  /** The kiosk's own id for the order, made once: a retry returns the same order. */
  clientOrderId: string;
  /** The guest signed in for this order (name and mobile, by OTP): both go on the bill, and an employee's mobile gets their discount. */
  guestToken: string;
  lines: Array<{ menuId: string; quantity: number }>;
  method: 'CARD' | 'UPI';
}

export interface KioskMenuItem {
  category: { categoryName: string; id: string; sortOrder: number } | null;
  foodType: FoodType;
  gstPercent: number;
  id: string;
  isDiscountable: boolean;
  /** Set on the restaurant menu; the kiosk's welcome screen shows these. */
  isFeatured: boolean;
  isGstInclusive: boolean;
  itemName: string;
  preparationTimeMinutes: number | null;
  price: number;
  /** Left at the counter, so an order adds no more; null when it keeps no stock of it. */
  stock?: number | null;
}

/** A bill's row in Orders & Reports: the bill, each step's time and the yes/no columns. */
export interface OrderReportRow {
  acceptedAt: string | null;
  accepted: boolean;
  bedNumber: string | null;
  billNumber: string;
  businessDate: string;
  cancelReason: string | null;
  cancelled: boolean;
  cancelledAt: string | null;
  channel: OrderChannel;
  complimentaryReason: string | null;
  counter: { counterCode: string; counterName: string; posDeviceId: string | null } | null;
  delivered: boolean;
  deliveredAt: string | null;
  /** Minutes from ready to handed over; null until both are known. */
  deliveryMinutes: number | null;
  discounted: boolean;
  discountTotal: number;
  /** The restaurant's day has been posted to the ERP. */
  erpSent: boolean;
  finalStatus: 'Cancelled' | 'Complimentary' | 'Paid';
  grandTotal: number | null;
  gstTotal: number | null;
  id: string;
  /** In-House Consumption: a complimentary bill. */
  ihc: boolean;
  inRoom: boolean;
  isComplimentary: boolean;
  items: Array<{ name: string; note?: string; quantity: number }>;
  kitchenMinutes: number | null;
  /** The payment gateway or card machine confirmed the payment. */
  online: boolean;
  onlineProvider: OnlinePaymentProvider | null;
  operatorName: string | null;
  orderMinutes: number | null;
  orderNumber: string;
  paid: boolean;
  paidAt: string | null;
  paymentMode: PaymentMode | null;
  paymentReference: string | null;
  placedAt: string;
  posDevice: { code: string; id: string; name: string } | null;
  /** Billed at the till itself (false: ordered at the kiosk). */
  posOrder: boolean;
  ready: boolean;
  readyAt: string | null;
  /** Cancelled, paid online, and not yet refunded through the provider: on the refund list. */
  refundDue: boolean;
  refunded: boolean;
  restaurant: { id: string; restaurantName: string };
  restaurantId: string;
  roomNumber: string | null;
  /** The dine-in table of a TABLE order. */
  tableName: string | null;
  roundOff: number | null;
  status: OrderStatus;
  stewardAssigned: boolean;
  stewardName: string | null;
  subtotal: number | null;
  totalMinutes: number | null;
}

export interface OrderReportQuery extends ListQuery {
  /** true: discounted bills only; false: without discount only. */
  discounted?: boolean;
  /** Business dates, YYYY-MM-DD. */
  from?: string;
  hospitalId?: string;
  isComplimentary?: boolean;
  operatorId?: string;
  posDeviceId?: string;
  restaurantId?: string;
  sortBy?: 'billNumber' | 'grandTotal' | 'placedAt';
  to?: string;
}

/** A bill found to amend, with why it cannot be, if it cannot. */
export interface AmendableBill extends OrderReportRow {
  /** Why it cannot be cancelled from Order amendments; null when it can. */
  cancelRefusal: string | null;
  /** Why its payment mode cannot be changed; null when it can. */
  refusal: string | null;
}

export interface OrderAmendment {
  amendedAt: string;
  amendedByName: string | null;
  billNumber: string;
  fromPaymentMode: PaymentMode | null;
  fromPaymentReference: string | null;
  id: string;
  orderId: string;
  orderNumber: string;
  remarks: string;
  toPaymentMode: PaymentMode | null;
  toPaymentReference: string | null;
  /** CANCEL: the bill was cancelled (no payment mode after). */
  type: 'CANCEL' | 'PAYMENT_MODE';
}

export interface OrderAmendmentInput {
  paymentMode: PaymentMode;
  paymentReference?: string;
  remarks: string;
}

/** A dish on the QR (room service) menu, at the room price. */
export interface QrMenuItem extends Omit<KioskMenuItem, 'isFeatured'> {
  /** False while it is off sale or sold out (stock 0): listed, not orderable. */
  available: boolean;
  /** Left at the QR counter; null when it keeps no stock of it. */
  stock: number | null;
}

export interface QrMenu {
  /** The restaurant's address, else its location's. */
  address: string | null;
  /** The restaurant's cover photo, shown as a banner over the menu; absent when it has none. */
  coverImageUrl?: string | null;
  items: QrMenuItem[];
  locationName: string;
  /** False while the restaurant's QR counter has no shift open: no orders are taken. */
  open: boolean;
  /** The counter pickup orders are collected from (the QR counter), while it is open. */
  pickupCounter: string | null;
  restaurantName: string;
  /** In Room Dining: it delivers to rooms. Without it, pickup at the counter only. */
  roomDelivery: boolean;
}

/**
 * ROOM: delivered to a patient's room. COUNTER: staff and visitors pick it up at the counter.
 * TABLE: served at a dine-in table, from the counter menu.
 */
export type QrChannel = 'COUNTER' | 'ROOM' | 'TABLE';

export interface QrOrderInput {
  /** ROOM when left out. */
  channel?: QrChannel;
  /** The phone's own id for the order, made once: a retry returns the same order. */
  clientOrderId: string;
  /** The guest's sign-in: their name and mobile go on the bill; an employee's gets their discount. */
  guestToken: string;
  instructions?: string;
  lines: Array<{ menuId: string; quantity: number }>;
  /** The page the payment provider sends the guest back to. */
  returnUrl?: string;
  /** Needed for ROOM: the id on the bed's QR. The restaurant's QR is pickup only. */
  roomId?: string;
  /** Needed for TABLE: the id on the table's QR. */
  tableId?: string;
}

/** A multi-restaurant QR order: dishes from several of its restaurants, paid once. */
export interface MultiQrOrderInput {
  clientOrderId: string;
  guestToken: string;
  instructions?: string;
  /** Each restaurant once, with its dishes. */
  parts: Array<{ lines: Array<{ menuId: string; quantity: number }>; restaurantId: string }>;
  returnUrl?: string;
}

/** The orders a guest placed together from a multi-restaurant QR: one payment, an order each. */
export interface MultiQrOrderView {
  checkout: QrCheckout | null;
  grandTotal: number;
  id: string;
  /** Reads it again (GET /qr/multi-orders/:id?key=). */
  key: string;
  /** Each restaurant's order, as its own page shows it; picked up at each restaurant. */
  parts: QrOrderView[];
  paymentUrl: string | null;
  provider: OnlinePaymentProvider;
  settled: boolean;
  /** AWAITING_PAYMENT until the one payment settles. */
  status: QrOrderStatus;
}

/** A QR guest signed in on their phone: name and mobile, confirmed by OTP. */
export interface QrGuest {
  /** When the sign-in lapses (30 days). */
  expiresAt: string;
  guestToken: string;
  mobile: string;
  name: string;
}

export type QrOrderStatus =
  'AWAITING_PAYMENT' | 'BILLED' | 'CLOSED' | 'PAID_NOT_BILLED' | 'REFUNDED';

/** Razorpay's checkout for a QR order, opened on the guest's page (amount in paise). */
export interface QrCheckout {
  amount: number;
  currency: string;
  keyId: string;
  name: string;
  orderId: string;
  prefill: { contact?: string; name?: string };
}

/** A guest's QR order as their phone sees it. */
export interface QrOrderView {
  /** When the kitchen took it; until then the guest may cancel it. */
  acceptedAt?: string | null;
  billNumber: string | null;
  channel: OrderChannel;
  /** Razorpay's checkout on this page, while it waits for payment; else the payment page. */
  checkout: QrCheckout | null;
  deliveredAt: string | null;
  /** A room order's six digits, shown as a QR for the steward to scan at the bed; gone once delivered. */
  deliveryCode: string | null;
  grandTotal: number;
  id: string;
  /** Reads this order again (GET /qr/orders/:id?key=). */
  key: string;
  /** Where the kitchen has it, once billed. */
  kitchenStatus: OrderStatus | null;
  /** The dishes as billed; empty until it is paid. */
  lines: Array<{ amount: number; itemName: string; quantity: number }>;
  message: string | null;
  orderNumber: string | null;
  /** The UPI page, while it waits for payment. */
  paymentUrl: string | null;
  /** When it was paid and billed. */
  paidAt: string | null;
  provider: OnlinePaymentProvider;
  readyAt: string | null;
  /** When it should be ready: the slowest dish's time after it was paid. */
  readyBy: string | null;
  /** The restaurant's phone, for the guest's Call restaurant button. */
  restaurantMobile?: string | null;
  restaurantId?: string;
  restaurantName: string;
  roomNumber: string | null;
  /** The dine-in table of a TABLE order. */
  tableName: string | null;
  /** Nothing more will happen to it (the server's word): the page stops asking. */
  settled: boolean;
  status: QrOrderStatus;
}

/**
 * An online payment owed back to the guest: no bill took it (a QR or kiosk order that could not be
 * placed, a till payment given up) or its bill was cancelled since. id is the payment's.
 */
export interface RefundOwed {
  amount: number;
  /** Asked for by someone who may not approve refunds; waiting for an approver (2026-12-21). */
  approval?: { at: string; by: string | null; send: boolean } | null;
  /** The last request's rejection, with why; it stays owed and may be asked for again. */
  rejected?: { by: string | null; reason: string } | null;
  /** The cancelled bill that had taken it; null when no bill did. */
  billNumber: string | null;
  channel: OrderChannel | null;
  createdAt: string;
  id: string;
  paidAt: string | null;
  paymentReference: string | null;
  provider: OnlinePaymentProvider;
  reason: string | null;
  restaurantName: string;
  roomNumber: string | null;
}

/**
 * A complimentary meal sent for approval (2026-12-07) by someone who may add one but not approve
 * it: nothing is billed or cooked until an approver approves it.
 */
export interface ComplimentaryRequest {
  channel: PosChannel;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  id: string;
  items: Array<{ name: string; quantity: number }>;
  /** The IHC bill its approval made. */
  orderId: string | null;
  reason: string;
  rejectReason: string | null;
  requestedBy: string;
  restaurantName: string;
  roomNumber: string | null;
  status: 'APPROVED' | 'PENDING' | 'REJECTED';
}
