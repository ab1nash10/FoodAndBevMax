import type { ListQuery } from './http';

export type OnlinePaymentOption = 'NONE' | 'PAYU' | 'RAZORPAY';
/** On the hospital's payroll, or supplied by an outsourcing agency. */
export type EmploymentType = 'ON_ROLL' | 'OUTSOURCED';

export interface Hospital {
  address: string | null;
  area: string | null;
  billPrefix: string | null;
  city: string | null;
  createdAt: string;
  deletedAt: string | null;
  displayName: string;
  gstApplicable: boolean;
  hospitalCode: string;
  hospitalName: string;
  id: string;
  invoicePrefix: string | null;
  ipAddress: string | null;
  isActive: boolean;
  latitude: string | null;
  /** The legal entity the location bills under. */
  legalEntityId: string | null;
  locationCode: string;
  longitude: string | null;
  onlinePaymentOption: OnlinePaymentOption;
  /** The location's own gateway account; unset, it uses the shared server keys. */
  payuClientId: string | null;
  /** Masked ("••••last4"), or null when unset: the secret itself is never sent back. */
  payuClientSecret: string | null;
  payuMerchantId: string | null;
  postalCode: string | null;
  razorpayKeyId: string | null;
  /** Masked, or null when unset. */
  razorpayKeySecret: string | null;
  /** Its tills sell MRP items by scanning the pack; off, the cashier taps them. */
  scanToSell: boolean;
  state: string | null;
  title: string;
  updatedAt: string;
  visitingCardAddress: string | null;
}

/** A legal entity a location or restaurant bills under. */
export interface LegalEntity {
  createdAt: string;
  entityAddress: string;
  entityName: string;
  gstNumber: string;
  id: string;
  isActive: boolean;
  /** The site it bills for, e.g. "MSSH SKT"; one company can have several. */
  locationName: string | null;
  updatedAt: string;
}

export interface LegalEntityInput {
  entityAddress: string;
  entityName: string;
  locationName: string;
  /** The 15-character GSTIN; stored without spaces, in capitals. */
  gstNumber: string;
  isActive?: boolean;
}

export type LegalEntityListQuery = ListQuery;

/**
 * Title (or hospitalName), location code (or hospitalCode), city and state are required on
 * create; the display name defaults to the title. null clears an optional field.
 */
export interface HospitalInput {
  address?: string | null;
  area?: string | null;
  billPrefix?: string | null;
  city?: string;
  displayName?: string;
  gstApplicable?: boolean;
  hospitalCode?: string;
  hospitalName?: string;
  invoicePrefix?: string | null;
  ipAddress?: string | null;
  isActive?: boolean;
  latitude?: string | null;
  /** null removes the link. */
  legalEntityId?: string | null;
  locationCode?: string;
  longitude?: string | null;
  onlinePaymentOption?: OnlinePaymentOption;
  payuClientId?: string | null;
  /** Left out, the saved secret stays. */
  payuClientSecret?: string;
  payuMerchantId?: string | null;
  postalCode?: string | null;
  razorpayKeyId?: string | null;
  /** Left out, the saved secret stays. */
  razorpayKeySecret?: string;
  scanToSell?: boolean;
  state?: string;
  title?: string;
  visitingCardAddress?: string | null;
}

export type HospitalSummary = Pick<Hospital, 'hospitalCode' | 'hospitalName' | 'id' | 'isActive'> &
  Partial<
    Pick<Hospital, 'city' | 'displayName' | 'locationCode' | 'postalCode' | 'state' | 'title'>
  >;

/** A master kept by one location, or shared by every location when hospitalId is null. */
export interface LocationOwned {
  hospital: HospitalSummary | null;
  hospitalId: string | null;
}

export interface HospitalListQuery extends ListQuery {
  city?: string;
  /** Every location, not just their own: a Super Admin ticking what a user reaches. */
  forAccess?: boolean;
  onlinePaymentOption?: OnlinePaymentOption;
  state?: string;
}

export interface Location {
  address: string | null;
  area: string | null;
  building: string | null;
  createdAt: string;
  deletedAt: string | null;
  floor: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  locationName: string;
  updatedAt: string;
}

export interface LocationInput {
  address?: string;
  area?: string;
  building?: string;
  floor?: string;
  hospitalId: string;
  isActive?: boolean;
  locationName: string;
}

export interface LocationListQuery extends ListQuery {
  area?: string;
  building?: string;
  floor?: string;
  hospitalId?: string;
}

export interface Store {
  address: string | null;
  createdAt: string;
  deletedAt: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  location: Pick<Location, 'id' | 'isActive' | 'locationName'> | null;
  locationId: string | null;
  storeCode: string;
  storeName: string;
  storeType: string | null;
  updatedAt: string;
}

export interface StoreInput {
  address?: string;
  hospitalId: string;
  isActive?: boolean;
  locationId?: string;
  storeCode?: string;
  storeName: string;
  storeType?: string;
}

export interface StoreListQuery extends ListQuery {
  hospitalId?: string;
  locationId?: string;
  storeType?: string;
}

export interface Kitchen {
  closingTime: string | null;
  createdAt: string;
  deletedAt: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  kitchenCode: string;
  kitchenName: string;
  location: Pick<Location, 'id' | 'isActive' | 'locationName'> | null;
  locationId: string | null;
  openingTime: string | null;
  updatedAt: string;
}

export interface KitchenInput {
  closingTime?: string;
  hospitalId: string;
  isActive?: boolean;
  kitchenCode?: string;
  kitchenName: string;
  locationId?: string;
  openingTime?: string;
}

export interface KitchenListQuery extends ListQuery {
  hospitalId?: string;
  locationId?: string;
}

/**
 * A room or bed at a location, or (with a restaurant) a restaurant's dine-in table. Its QR opens
 * ordering with it filled in.
 */
export interface Room {
  createdAt: string;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  /** A table's restaurant; null for a room or bed. */
  restaurant: {
    /** At Table Dining: until it is on, the table's QR takes no orders. */
    atTableDining: boolean;
    id: string;
    restaurantCode: string;
    restaurantName: string;
  } | null;
  restaurantId: string | null;
  /** Given by the server: R-000001, … for rooms, T-000001, … for tables. */
  roomCode: string;
  /** A room's or bed's Room no.; a table's name. */
  roomName: string;
  /** The bed in that room ("A"); null for a whole room and for a table. */
  bedId?: string | null;
  updatedAt: string;
}

export interface RoomInput {
  /** The bed in that room; blank or null: the whole room. */
  bedId?: string | null;
  hospitalId: string;
  isActive?: boolean;
  /** Makes it a table of this restaurant (at the same location). */
  restaurantId?: string;
  roomName: string;
}

export interface RoomListQuery extends ListQuery {
  hospitalId?: string;
  /** ROOM: rooms and beds only; TABLE: tables only. */
  kind?: 'ROOM' | 'TABLE';
  restaurantId?: string;
}

/** A table's QR, on the guest's phone: its restaurant's ordering link and the table. */
export interface QrTable {
  restaurantId: string;
  restaurantName: string;
  tableName: string;
  token: string;
}

/** A room's QR, on the guest's phone: where it is and the restaurants that deliver to it. */
export interface QrRoom {
  locationAddress: string | null;
  locationName: string;
  restaurants: Array<{
    id: string;
    /** Taking orders now: its QR counter has a shift open. */
    open: boolean;
    /** "HH:mm" as set on the restaurant, or null. */
    opensAt: string | null;
    /** Its quickest and slowest room dish, in minutes; null when none has a time. */
    readyMinutes: { max: number; min: number } | null;
    restaurantName: string;
    token: string;
  }>;
  /** The bed in that room; null for a whole room. */
  bedId?: string | null;
  roomName: string;
}

/** One QR for several restaurants of a location: the guest orders from any of them, pays once. */
export interface MultiRestaurantQr {
  createdAt: string;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  name: string;
  restaurantIds: string[];
  /** Those still there, in the order picked. */
  restaurants: Array<{ id: string; isActive: boolean; restaurantName: string }>;
  updatedAt: string;
}

export interface MultiRestaurantQrInput {
  hospitalId: string;
  isActive?: boolean;
  name: string;
  /** Two or more of the location's restaurants. */
  restaurantIds: string[];
}

/** A multi-restaurant QR on the guest's phone: its restaurants, each with its ordering secret. */
export interface QrMulti {
  locationName: string;
  name: string;
  restaurants: Array<{
    coverImageUrl: string | null;
    id: string;
    open: boolean;
    opensAt: string | null;
    restaurantName: string;
    thumbnailUrl: string | null;
    token: string;
  }>;
}

export type ShiftMode = 'CASHIER' | 'FIXED';

/** A fixed shift, e.g. Morning 07:00–15:00; one ending before it starts runs past midnight. */
export interface ShiftTiming {
  endTime: string;
  name: string;
  startTime: string;
}

export interface Restaurant {
  address: string | null;
  accountNumber: string | null;
  atTableDining: boolean;
  b2cQrEnabled: boolean;
  bankBranch: string | null;
  bankName: string | null;
  bankNameBranch: string | null;
  closingTime: string | null;
  coverImageUrl: string | null;
  createdAt: string;
  deletedAt: string | null;
  delivery: boolean;
  email: string | null;
  fssaiNumber: string | null;
  fssaiNumbers: string | null;
  gstNumber: string | null;
  gstAddress: string | null;
  homeDelivery: boolean;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  ifscCode: string | null;
  inCarDining: boolean;
  inRoomDining: boolean;
  inRoomDiningEnabled: boolean;
  inventory: boolean;
  isActive: boolean;
  isAtTableDiningEnabled: boolean;
  isDeliveryEnabled: boolean;
  isHomeDeliveryEnabled: boolean;
  isInCarDiningEnabled: boolean;
  isInRoomDiningEnabled: boolean;
  isInventoryEnabled: boolean;
  ihcOnly: boolean;
  isIhcOnly: boolean;
  isOffline: boolean;
  isOnlineOrdersEnabled: boolean;
  isOpen24x7: boolean;
  isPosOrdersEnabled: boolean;
  isRegisteredInGst: boolean;
  isTakeawayEnabled: boolean;
  isVegOnly: boolean;
  kitchen: Pick<Kitchen, 'id' | 'isActive' | 'kitchenCode' | 'kitchenName'> | null;
  kitchenId: string | null;
  kitchenIds: string[];
  kitchens: Pick<Kitchen, 'id' | 'isActive' | 'kitchenCode' | 'kitchenName'>[];
  /** The legal entity the restaurant bills under. */
  legalEntityId: string | null;
  legalName: string | null;
  location: Pick<Location, 'id' | 'isActive' | 'locationName'> | null;
  locationId: string | null;
  mobile: string | null;
  normalDiscountApplicable: boolean;
  offline: boolean;
  onlineOrders: boolean;
  onlineOrderingEnabled: boolean;
  openingTime: string | null;
  open24x7: boolean;
  panNumber: string | null;
  posOrders: boolean;
  /** The counter kiosk orders, paid at the kiosk, are billed at; null: the kiosk takes none. */
  kioskCounterId: string | null;
  qrUnitName: string | null;
  unitNameForQr: string | null;
  restaurantCode: string;
  restaurantName: string;
  staffDiscountApplicable: boolean;
  /** CASHIER: each cashier opens and closes their own shift; FIXED: shifts follow shiftTimings. */
  shiftMode: ShiftMode;
  shiftTimings: ShiftTiming[];
  store: Pick<Store, 'id' | 'isActive' | 'storeCode' | 'storeName'> | null;
  storeId: string | null;
  sodexoMid: string | null;
  sodexoTid: string | null;
  sunBu: string | null;
  sunT1: string | null;
  sunT2: string | null;
  takeaway: boolean;
  thumbnailUrl: string | null;
  updatedAt: string;
  upiId: string | null;
  vegOnly: boolean;
}

/** On an edit, null clears an optional text field; leaving it out keeps the saved value. */
export interface RestaurantInput {
  accountNumber?: string | null;
  address?: string | null;
  atTableDining?: boolean;
  b2cQrEnabled?: boolean;
  bankBranch?: string;
  bankName?: string;
  bankNameBranch?: string | null;
  closingTime?: string;
  coverImageUrl?: string;
  delivery?: boolean;
  email?: string | null;
  fssaiNumber?: string;
  fssaiNumbers?: string | null;
  gstNumber?: string | null;
  gstAddress?: string | null;
  homeDelivery?: boolean;
  hospitalId: string;
  ifscCode?: string | null;
  inCarDining?: boolean;
  inRoomDining?: boolean;
  inRoomDiningEnabled?: boolean;
  inventory?: boolean;
  isActive?: boolean;
  isAtTableDiningEnabled?: boolean;
  isDeliveryEnabled?: boolean;
  isHomeDeliveryEnabled?: boolean;
  isInCarDiningEnabled?: boolean;
  isInRoomDiningEnabled?: boolean;
  isInventoryEnabled?: boolean;
  isIhcOnly?: boolean;
  isOffline?: boolean;
  isOnlineOrdersEnabled?: boolean;
  isOpen24x7?: boolean;
  isPosOrdersEnabled?: boolean;
  isRegisteredInGst?: boolean;
  isTakeawayEnabled?: boolean;
  isVegOnly?: boolean;
  kitchenId?: string;
  kitchenIds?: string[];
  /** null removes the link. */
  legalEntityId?: string | null;
  legalName?: string | null;
  locationId?: string;
  mobile?: string | null;
  normalDiscountApplicable?: boolean;
  offline?: boolean;
  onlineOrders?: boolean;
  onlineOrderingEnabled?: boolean;
  openingTime?: string;
  open24x7?: boolean;
  panNumber?: string | null;
  posOrders?: boolean;
  qrUnitName?: string;
  unitNameForQr?: string | null;
  restaurantCode?: string;
  restaurantName: string;
  staffDiscountApplicable?: boolean;
  shiftMode?: ShiftMode;
  shiftTimings?: ShiftTiming[];
  storeId?: string;
  sodexoMid?: string | null;
  sodexoTid?: string | null;
  sunBu?: string | null;
  sunT1?: string | null;
  sunT2?: string | null;
  takeaway?: boolean;
  thumbnailUrl?: string;
  upiId?: string | null;
  vegOnly?: boolean;
}

export interface RestaurantListQuery extends ListQuery {
  hospitalId?: string;
  kitchenId?: string;
  locationId?: string;
  storeId?: string;
}

export interface Counter {
  counterCode: string;
  counterName: string;
  createdAt: string;
  deletedAt: string | null;
  hospital: HospitalSummary;
  /** Whether a set-up till reaches it (in the list only). */
  hasTill?: boolean;
  hospitalId: string;
  id: string;
  isActive: boolean;
  /** Its open shift (in the list only); one on a counter with no till only an admin can end. */
  openShift?: { id: string; openedAt: string; openedByName: string | null } | null;
  paymentDeviceId: string | null;
  pineLabsDeviceId: string | null;
  posDeviceId: string | null;
  /** Its till's name (in the list only): how a counter is told apart, never by its own name. */
  posDeviceName?: string | null;
  restaurant: Pick<Restaurant, 'id' | 'isActive' | 'restaurantCode' | 'restaurantName'>;
  restaurantId: string;
  updatedAt: string;
}

export interface CounterInput {
  counterCode: string;
  counterName: string;
  hospitalId: string;
  isActive?: boolean;
  paymentDeviceId?: string;
  pineLabsDeviceId?: string;
  posDeviceId?: string;
  restaurantId: string;
}

export interface CounterListQuery extends ListQuery {
  hospitalId?: string;
  restaurantId?: string;
}

export type Gender = 'FEMALE' | 'MALE';

export interface Employee extends LocationOwned {
  /** The day alone, YYYY-MM-DD. */
  birthDate: string | null;
  createdAt: string;
  deletedAt: string | null;
  department: string | null;
  designation: string | null;
  eligibleForDiscount: boolean;
  employeeCode: string;
  employeeLevel: string | null;
  employeeName: string;
  /** Null for employees recorded before the type was asked for. */
  employmentType: EmploymentType | null;
  gender: Gender | null;
  id: string;
  isActive: boolean;
  /** The day alone, YYYY-MM-DD. */
  joiningDate: string | null;
  legalEntityId: string | null;
  mobile: string | null;
  officialEmail: string | null;
  reportingManager: { employeeCode: string; employeeName: string; id: string } | null;
  reportingManagerId: string | null;
  updatedAt: string;
}

/** On an update, null clears an optional field. */
export interface EmployeeInput {
  birthDate?: string | null;
  department?: string | null;
  designation?: string | null;
  eligibleForDiscount?: boolean;
  /** Left out on create, the next free EMP code is given; on update, the code stays. */
  employeeCode?: string;
  employeeLevel?: string | null;
  employeeName: string;
  gender?: Gender | null;
  joiningDate?: string | null;
  legalEntityId?: string | null;
  officialEmail?: string | null;
  reportingManagerId?: string | null;
  /** Required on create; older employees may still have none. */
  employmentType?: EmploymentType;
  /** The location it belongs to; null shares it with every location. */
  hospitalId?: string | null;
  isActive?: boolean;
  mobile?: string | null;
}

export interface EmployeeListQuery extends ListQuery {
  eligibleForDiscount?: boolean;
  /** Shared records plus this location's. */
  hospitalId?: string;
}

export interface EmployeeValidation {
  department: string | null;
  designation: string | null;
  eligibleForDiscount: boolean;
  employeeCode: string;
  employeeId: string;
  employeeName: string;
  isActive: boolean;
  mobile: string | null;
}
