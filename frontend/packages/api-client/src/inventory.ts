import type { ItemSummary, ItemType } from './catalog';
import type { ListQuery } from './http';
import type { HospitalSummary } from './organization';

export type InventoryLocationType = 'COUNTER' | 'KITCHEN' | 'RESTAURANT' | 'STORE';

export type StockReferenceType =
  /** GRN_ENTRY: a batch of a GRN sent by the ERP. */
  | 'GRN_ENTRY'
  | 'GRN'
  | 'KITCHEN_PRODUCTION'
  | 'ORDER'
  /** A shift's handover review. */
  | 'SHIFT'
  | 'TRANSFER'
  | 'TRANSFER_ACKNOWLEDGEMENT';

export type StockTransactionType =
  | 'COUNTER_RECEIVE_IN'
  /** Thrown away from a batch; the reason is in the ledger line's remarks. */
  | 'DISCARD_OUT'
  /** Ready-made leftovers sent from one restaurant to another. */
  | 'RESTAURANT_TRANSFER_OUT'
  /** MRP stock a restaurant sent back to the store. */
  | 'RESTAURANT_RETURN_OUT'
  /** A restaurant's return, counted into the store. */
  | 'STORE_RETURN_IN'
  | 'GRN_IN'
  /** Sent back to the vendor: an ERP return GRN, once verified. */
  | 'GRN_RETURN_OUT'
  | 'KITCHEN_PRODUCTION_IN'
  /** Ready-made leftovers back from a counter (out) to the kitchen (in), on a handover's review. */
  | 'KITCHEN_RETURN_IN'
  | 'KITCHEN_RETURN_OUT'
  | 'KITCHEN_TRANSFER_OUT'
  | 'RESTAURANT_TRANSFER_IN'
  | 'RESTAURANT_RECEIVE_IN'
  | 'SALE_CANCEL_IN'
  | 'SALE_OUT'
  | 'STORE_TO_RESTAURANT_OUT'
  | 'TRANSFER_REJECTED_RETURN_IN'
  | 'TRANSFER_RECALL_IN'
  | 'GRN_BATCH_FIX_OUT'
  | 'GRN_BATCH_FIX_IN';

export type StockBalanceStatus =
  'AVAILABLE' | 'EXPIRED' | 'LOW_STOCK' | 'NEAR_EXPIRY' | 'OUT_OF_STOCK';

export type TransferStatus = 'ACKNOWLEDGED' | 'CANCELLED' | 'DRAFT' | 'PENDING_ACKNOWLEDGEMENT';

export type TransferAcknowledgementStatus = 'ACCEPTED_FULL' | 'ACCEPTED_PARTIAL' | 'REJECTED_FULL';

export interface StockLocationSummary {
  code: string | null;
  id: string;
  name: string;
  type: InventoryLocationType;
}

export type StockDiscardReason = 'DAMAGED' | 'EXPIRED' | 'OTHER' | 'SPILLED' | 'SPOILT';

export interface StockDiscardInput {
  /** Required for OTHER. */
  note?: string;
  quantity: number;
  reason: StockDiscardReason;
  stockBalanceId: string;
}

export interface StockBalance {
  availableQty: number;
  /** A store batch the storeman has not scanned in yet: it cannot be sent anywhere. */
  awaitingScan: boolean;
  batchNumber: string | null;
  businessDate: string | null;
  createdAt: string;
  deletedAt: string | null;
  expiryDate: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  item: ItemSummary;
  itemId: string;
  itemType: ItemType;
  lastUpdatedOn: string;
  location: StockLocationSummary;
  locationId: string;
  locationType: InventoryLocationType;
  status: StockBalanceStatus;
  updatedAt: string;
}

export interface StoreStockBatchSummary {
  availableQty: number;
  batchNumber: string | null;
  expiryDate: string | null;
  status: StockBalanceStatus;
  stockBalanceId: string;
}

/** A store item against how fast it goes (GET /store-stock/levels). */
export interface StoreStockLevel {
  averageDailyIssue: number;
  batches: Array<{
    availableQty: number;
    batchNumber: string | null;
    expiryDate: string | null;
    receivedOn: string;
  }>;
  /** On hand over the average daily issue; null when nothing went out in the window. */
  coverDays: number | null;
  hospitalId: string;
  issuedLast28Days: number;
  itemCode: string;
  itemId: string;
  itemName: string;
  /** OUT: none on hand. LOW: under `lowCoverDays` of cover. */
  level: 'LOW' | 'OK' | 'OUT';
  nextExpiryDate: string | null;
  onHand: number;
  storeCode: string | null;
  storeId: string;
  storeName: string;
}

export interface StoreStockLevels {
  items: StoreStockLevel[];
  lowCoverDays: number;
  windowDays: number;
}

/**
 * A restaurant's or counter's store item against how fast it goes, by the same rule as a store's
 * (GET /restaurant-stock/levels, /counter-stock/levels).
 */
export type LocationStockLevel = Omit<StoreStockLevel, 'storeCode' | 'storeId' | 'storeName'> & {
  locationCode: string | null;
  locationId: string;
  locationName: string;
};

export interface LocationStockLevels {
  items: LocationStockLevel[];
  lowCoverDays: number;
  windowDays: number;
}

/** What one restaurant holds now of one ready-made item (GET /kitchen-stock/restaurants). */
export interface RestaurantReadymadeLine {
  itemCode: string;
  itemId: string;
  itemName: string;
  /** Null when it never held any. */
  lastUpdatedOn: string | null;
  quantity: number;
  restaurantId: string;
  restaurantName: string;
  type: ItemSummary['type'];
}

export interface RestaurantReadymadeStock {
  items: RestaurantReadymadeLine[];
  /** Every restaurant of the location, those holding nothing included. */
  restaurants: Array<{ id: string; name: string }>;
}

export interface LocationStockLevelsQuery {
  hospitalId?: string;
  locationId?: string;
}

export interface StoreStockMovementDay {
  /** A business date, YYYY-MM-DD, in the site's time zone. */
  date: string;
  qtyIn: number;
  qtyOut: number;
}

export interface StoreStockLevelsQuery {
  hospitalId?: string;
  storeId?: string;
}

export interface StoreStockMovementsQuery extends StoreStockLevelsQuery {
  days?: number;
  itemId?: string;
}

export interface StoreStockSummary {
  batchCount: number;
  batches: StoreStockBatchSummary[];
  categoryName: string | null;
  hospitalId: string;
  itemCode: string;
  itemId: string;
  itemName: string;
  itemType: ItemType;
  lastUpdatedOn: string;
  nearestExpiryDate: string | null;
  status: StockBalanceStatus;
  storeCode: string | null;
  storeId: string;
  storeName: string;
  totalAvailableQty: number;
}

export interface StockLedger {
  balanceAfter: number;
  batchNumber: string | null;
  businessDate: string;
  createdAt: string;
  deletedAt: string | null;
  expiryDate: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  item: ItemSummary;
  itemId: string;
  itemType: ItemType;
  location: StockLocationSummary;
  locationId: string;
  locationType: InventoryLocationType;
  qtyIn: number;
  qtyOut: number;
  /**
   * The record the row came from, as a person finds it: its number and the record to open. An
   * acknowledgement is given as its transfer, a bill by its bill number.
   */
  referenceDocument?: {
    id: string;
    number: string;
    type: 'GRN' | 'KITCHEN_PRODUCTION' | 'ORDER' | 'TRANSFER';
  } | null;
  referenceId: string | null;
  referenceType: StockReferenceType | null;
  remarks: string | null;
  transactionDateTime: string;
  transactionType: StockTransactionType;
  updatedAt: string;
}

export interface StockBalanceListQuery extends ListQuery {
  /** Adds meta.statusCounts: every tab's count in the same request. */
  statusCounts?: boolean;
  batchNumber?: string;
  businessDate?: string;
  expiryDate?: string;
  hospitalId?: string;
  itemId?: string;
  itemType?: ItemType;
  locationId?: string;
  locationType?: InventoryLocationType;
  /** Only items a kitchen makes for this restaurant's menu. */
  menuRestaurantId?: string;
  status?: StockBalanceStatus;
}

export interface StockLedgerListQuery extends ListQuery {
  /** Adds meta.referenceTypeCounts: every reference type tab's count in the same request. */
  referenceTypeCounts?: boolean;
  batchNumber?: string;
  businessDate?: string;
  expiryDate?: string;
  fromDate?: string;
  hospitalId?: string;
  itemId?: string;
  itemType?: ItemType;
  locationId?: string;
  locationType?: InventoryLocationType;
  referenceType?: StockReferenceType;
  toDate?: string;
  transactionType?: StockTransactionType;
}

export interface TransferLine {
  acceptedQty: number;
  batchNumber: string | null;
  createdAt: string;
  expiryDate: string | null;
  id: string;
  item: ItemSummary;
  itemId: string;
  rejectedQty: number;
  rejectionReason: string | null;
  remarks: string | null;
  sentQty: number;
  transferId: string;
  updatedAt: string;
  /** Of the accepted quantity, what the store wrote off when it reviewed the return. */
  wastedQty: number;
}

/** One batch of a return to the store: what the counter held and had sold when it sent it. */
export interface ReturnSheetRow {
  /** What the counter held of the batch as it sent the return. */
  closing: number;
  lineId: string;
  onlineSale: number;
  posSale: number;
  /** Closing plus the sales since the counter's last return: stock carried over counts. */
  received: number;
}

export interface Transfer {
  /** When it was received (acknowledged); null until then. */
  acknowledgedAt: string | null;
  businessDate: string;
  createdAt: string;
  createdBy: string | null;
  /** Who raised (distributed) it. */
  createdByName: string | null;
  deletedAt: string | null;
  destinationId: string;
  destinationType: InventoryLocationType;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  lines: TransferLine[];
  /** The operator named to acknowledge it: only they (or a Super Admin) can. Null: anyone may. */
  receiverId: string | null;
  receiverName: string | null;
  remarks: string | null;
  /** A return sent to a store (GET /transfers/:id only): the sheet the store reviews it on. */
  returnSheet?: {
    restaurantName: string | null;
    reviewedByName: string | null;
    rows: ReturnSheetRow[];
  } | null;
  /** To a counter (GET /transfers/:id only): the shift it was received in, or open when sent. */
  shift?: { id: string; name: string | null; openedAt: string; openedByName: string | null } | null;
  sourceId: string;
  sourceType: InventoryLocationType;
  status: TransferStatus;
  transferDate: string;
  transferNumber: string;
  updatedAt: string;
}

/** One item of a shift handover sheet (GET /pos/shift-stock/:id), as the user's old app. */
export interface ShiftStockRow {
  /** What the sales left: received less total sale, before wastage and return. */
  closing: number;
  itemId: string;
  itemName: string;
  /** Still on the shelf: the most the review can add to the wastage. */
  left: number;
  onlineSale: number;
  posSale: number;
  /** Stock carried in from before the shift counts as received. */
  received: number;
  /** The last column: passed to the next shift (Transfer), or back to the kitchen (Return). */
  returned: number;
  totalSale: number;
  wastage: number;
}

/** A counter shift in Inventory → Counter shifts (GET /pos/shift-stock). */
export interface CounterShiftListItem {
  /** Only once the shift that closed the counter for that day is reviewed. */
  canDownload: boolean;
  closedAt: string | null;
  counterId: string;
  id: string;
  openedAt: string;
  operatorId: string;
  operatorName: string | null;
  restaurantName: string;
  /** Closed for the day: a supervisor reviews its handover. Else its operator did, ending it. */
  reviewNeeded: boolean;
  reviewedAt: string | null;
  reviewedByName: string | null;
  /** SHIFT-<DDMMYY>-<running number>. */
  shiftNumber: string;
}

/** A shift's handover sheet and its operator's sign-in sessions (GET /pos/shift-stock/:id). */
export interface ShiftHandover extends CounterShiftListItem {
  rows: ShiftStockRow[];
  sessions: Array<{ endsAt: string | null; operatorName: string | null; startsAt: string }>;
}

/** An operator of a location who can be named to receive a transfer (GET /transfers/receivers). */
export interface TransferReceiver {
  employeeCode: string;
  id: string;
  name: string;
}

export interface TransferLineInput {
  batchNumber?: string;
  expiryDate?: string;
  itemId: string;
  remarks?: string;
  sentQty: number;
}

export interface TransferInput {
  businessDate?: string;
  destinationId: string;
  destinationType: InventoryLocationType;
  hospitalId: string;
  items: TransferLineInput[];
  /** The operator who must acknowledge it (from listTransferReceivers). */
  receiverId?: string;
  remarks?: string;
  sourceId: string;
  sourceType: InventoryLocationType;
  transferDate: string;
}

export interface TransferListQuery extends ListQuery {
  /** Leaves cancelled transfers out (Stock distribute, 2026-12-28). */
  hideCancelled?: boolean;
  /** Adds meta.statusCounts: every status tab's count in the same request. */
  statusCounts?: boolean;
  /** One place, or several (a counter and its restaurant). */
  destinationId?: string | string[];
  /** One type, or several (sent as RESTAURANT,COUNTER). */
  destinationType?: InventoryLocationType | InventoryLocationType[];
  fromDate?: string;
  hospitalId?: string;
  sourceId?: string;
  sourceType?: InventoryLocationType;
  status?: TransferStatus;
  toDate?: string;
  /** Sent to this restaurant, or to one of its counters. */
  toRestaurantId?: string;
  /** Named for this operator, or for no one (POS -> Receive inventory). */
  forReceiverId?: string;
}

export interface TransferAcknowledgementLine {
  acceptedQty: number;
  batchNumber: string | null;
  createdAt: string;
  expiryDate: string | null;
  id: string;
  item: ItemSummary;
  itemId: string;
  rejectedQty: number;
  rejectionReason: string | null;
  remarks: string | null;
  sentQty: number;
  transferLineId: string;
  updatedAt: string;
}

export interface TransferAcknowledgement {
  acknowledgementDate: string;
  createdAt: string;
  deletedAt: string | null;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  lines: TransferAcknowledgementLine[];
  remarks: string | null;
  status: TransferAcknowledgementStatus;
  transfer: Pick<
    Transfer,
    | 'businessDate'
    | 'destinationId'
    | 'destinationType'
    | 'id'
    | 'sourceId'
    | 'sourceType'
    | 'status'
    | 'transferDate'
    | 'transferNumber'
  >;
  transferId: string;
  updatedAt: string;
}

export interface TransferAcknowledgementLineInput {
  acceptedQty: number;
  batchNumber?: string;
  expiryDate?: string;
  itemId?: string;
  rejectedQty: number;
  rejectionReason?: string;
  remarks?: string;
  sentQty?: number;
  transferLineId: string;
  /** A return to a store only: of the accepted quantity, what is written off. */
  wastedQty?: number;
}

export interface TransferAcknowledgementInput {
  items: TransferAcknowledgementLineInput[];
  remarks?: string;
  transferId: string;
}

export interface TransferAcknowledgementListQuery extends ListQuery {
  fromDate?: string;
  hospitalId?: string;
  status?: TransferAcknowledgementStatus;
  toDate?: string;
  transferId?: string;
}
