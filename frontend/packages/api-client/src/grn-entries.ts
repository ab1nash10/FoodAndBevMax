import { createApiClient, type ApiClientOptions, type ApiList, type ApiResponse } from './http';

/**
 * An ERP GRN moves stock the moment it arrives. PENDING: a reverse (flag 1) still waiting for
 * stock to come back to the store. VERIFIED: everything moved. CLOSED: a waiting reverse a store
 * admin closed, the rest written off with a reason.
 */
export type GrnEntryStatus = 'PENDING' | 'VERIFIED' | 'CLOSED';

/**
 * One row of a GRN the ERP sent (one batch of one item), in the ERP's own field names, with
 * what moved. Item name and HSN come from the Item master when the ERP left them out.
 */
export interface GrnEntryRow {
  'Discount/Extra Charges': number | null;
  'HSN No': string | null;
  MRP: number | null;
  'Tax Rate': string | null;
  'Total Value': number | null;
  UOM: string | null;
  'Unit Rate': number | null;
  /** What moved: into the store (flag 0) or out of it (flag 1). */
  accepted_qty: number;
  batch: string;
  /** When the goods moved (ISO). */
  date: string;
  /** YYYY-MM-DD; null when the ERP gave none (the store may fill it in before the scan). */
  expiry_date: string | null;
  /** 0 = goods in, 1 = return to vendor. */
  flag: 0 | 1;
  grn_No: string;
  issued_by: string | null;
  item_name: string | null;
  /** The location's code. */
  location: string;
  part_item_code: string;
  /** What a reverse still waits for (0 once done or closed). */
  pending_qty: number;
  purchase_order: string | null;
  /** What was closed without moving. */
  rejected_qty: number;
  rejection_reason: string | null;
  requisition: string | null;
  /** The row's own id. */
  row_id: string;
  /**
   * Goods in only: when the storeman scanned the batch in with the barcode gun. A batch leaves
   * the store once scanned; null on returns and on batches still to scan.
   */
  scanned_at: string | null;
  /** The vendor code. */
  supplier: string | null;
  /** AAHAR's number for the request that sent the row (the same on every row of it). */
  transaction_number: string;
  transaction_qty: number;
}

export interface GrnEntry {
  grn_No: string;
  hospital_id: string;
  location: string;
  location_name: string;
  received_at: string;
  /** Whether a waiting reverse runs again by itself when its batch reaches the store. */
  rerun_active: boolean;
  rows: GrnEntryRow[];
  status: GrnEntryStatus;
  store_code: string;
  store_id: string;
  store_name: string;
  /** Batches coming in that the storeman has still to scan (0 when every one is scanned). */
  to_scan: number;
  totals: {
    accepted_qty: number;
    pending_qty: number;
    rejected_qty: number;
    transaction_qty: number;
  };
  /** AAHAR's number for the request that sent this GRN, given to the ERP in its response. */
  transaction_number: string;
  /** When it finished or was closed; by whom when a user did it. */
  verified_at: string | null;
  verified_by: { employeeCode: string; name: string } | null;
}

export interface GrnEntryQuery {
  hospitalId?: string;
  limit?: number;
  page?: number;
  /** Received on or after / on or before these days (YYYY-MM-DD, India). */
  receivedFrom?: string;
  receivedTo?: string;
  /** Matches the GRN number, or the start of the transaction number. */
  search?: string;
  status?: GrnEntryStatus;
}

/** A GRN the ERP sent that AAHAR refused: nothing was saved and no stock moved. */
/**
 * An EAM item code and the F&B item it is mapped to (2026-12-22): set the first time a GRN brings
 * the code; a code F&B never had made a new item (`itemCreated`).
 */
export interface ErpItemCode {
  createdAt: string;
  erpCode: string;
  /** The GRN that first brought the code (none for codes mapped before 2026-12-22 by migration). */
  grnNumber: string | null;
  itemCode: string;
  itemCreated: boolean;
  itemId: string;
  itemIsActive: boolean;
  itemName: string;
}

export interface GrnRefusal {
  /** Every reason, in plain words. */
  errors: string[];
  /** Fixed and received from ERP GRN errors: when and by whom (null until then). */
  fixed_at: string | null;
  fixed_by: string | null;
  grn_No: string;
  /** Null when AAHAR does not know the location the ERP sent. */
  hospital_id: string | null;
  id: string;
  /** The location as the ERP sent it. */
  location: string;
  location_name: string | null;
  received_at: string;
  /** The request's rows, in the ERP's own field names. */
  rows: ErpGrnRowInput[];
  /** The request it became once fixed and received. */
  transaction_number: string | null;
}

/** Every field of a row the ERP sends, as sent: any may be missing (2026-12-09). */
export type ErpGrnRowInput = Partial<Record<ErpGrnField, string | number | null>>;

/** Without these no stock can move: always required. */
export const KEY_GRN_FIELDS = ['location', 'part_item_code', 'transaction_qty', 'grn_No'] as const;

/** What a Super Admin may make required, in the ERP sample's order. */
export const OPTIONAL_GRN_FIELDS = [
  'item_name',
  'UOM',
  'HSN No',
  'date',
  'Unit Rate',
  'MRP',
  'Tax Rate',
  'Discount/Extra Charges',
  'Total Value',
  'issued_by',
  'purchase_order',
  'requisition',
  'supplier',
  'batch',
  'expiry_date',
  'flag',
] as const;

export type OptionalGrnField = (typeof OPTIONAL_GRN_FIELDS)[number];
export type ErpGrnField = (typeof KEY_GRN_FIELDS)[number] | OptionalGrnField;

/** What the store may fill in on a received row, when the ERP left it blank. */
export type FillableGrnField = Exclude<OptionalGrnField, 'item_name' | 'date' | 'flag'>;
export type GrnRowFill = Partial<Record<FillableGrnField, string | number>>;

/** Newest first; `search` matches the GRN number. */
export type GrnRefusalQuery = Omit<GrnEntryQuery, 'status'>;

/** Why a waiting reverse is closed: what became of the stock still owed to the vendor. */
export const GRN_CLOSE_REASONS = {
  SOLD: 'Sold or used',
  WASTED: 'Wasted or damaged',
  ERP_ERROR: 'ERP entry was wrong',
  COUNT_MISMATCH: 'Stock count was wrong',
  OTHER: 'Other',
} as const;

export type GrnCloseReason = keyof typeof GRN_CLOSE_REASONS;

/**
 * What a barcode scan on a GRN did: the batch it ticked off (`already` when it was scanned
 * before), or the items to choose from when the batch number is on more than one.
 */
export interface GrnScanResult {
  choices?: Array<{ itemId: string; itemName: string }>;
  grn: GrnEntry;
  scanned?: { already: boolean; batch: string; item_name: string };
}

export function createGrnEntriesApi(options: ApiClientOptions) {
  const client = createApiClient(options);
  const path = (grnNumber: string, action: string) =>
    `/grn-entries/${encodeURIComponent(grnNumber)}/${action}`;

  return {
    /** Which of the optional fields the ERP must send after all. */
    getGrnSettings() {
      return client.request<ApiResponse<{ requiredFields: OptionalGrnField[] }>>(
        '/grn-entries/settings',
      );
    },
    /** Super Admin only. */
    saveGrnSettings(requiredFields: OptionalGrnField[]) {
      return client.request<ApiResponse<{ requiredFields: OptionalGrnField[] }>>(
        '/grn-entries/settings',
        { body: { requiredFields }, method: 'PUT' },
      );
    },
    /** Fills in what the ERP left blank on a received row. */
    fillGrnRow(grnNumber: string, rowId: string, fill: GrnRowFill) {
      return client.request<ApiResponse<GrnEntry>>(path(grnNumber, `rows/${rowId}`), {
        body: fill,
        method: 'PATCH',
      });
    },
    /** Receives a refused GRN with its rows fixed: the same checks as the ERP's own call. */
    receiveGrnRefusal(id: string, rows: ErpGrnRowInput[]) {
      return client.request<ApiResponse<{ transactionNumber: string }>>(
        `/grn-entries/refusals/${id}/receive`,
        { body: rows, method: 'POST' },
      );
    },
    listGrnEntries(query: GrnEntryQuery = {}) {
      return client.request<ApiResponse<ApiList<GrnEntry>>>('/grn-entries', { query });
    },
    /** Each EAM item code and the F&B item behind it, newest first. */
    listErpItemCodes(query: { limit?: number; page?: number; search?: string } = {}) {
      return client.request<ApiResponse<ApiList<ErpItemCode>>>('/grn-entries/item-codes', {
        query,
      });
    },
    /** GRNs AAHAR refused (Logs → ERP GRN errors), with every reason. */
    listGrnRefusals(query: GrnRefusalQuery = {}) {
      return client.request<ApiResponse<ApiList<GrnRefusal>>>('/grn-entries/refusals', { query });
    },
    /**
     * Ticks off the batch of a goods-in GRN the storeman scanned: `code` is what the barcode
     * gun typed (GS1) or a batch number typed by hand; `itemId` picks one of the `choices`.
     */
    scanGrnBatch(grnNumber: string, code: string, itemId?: string) {
      return client.request<ApiResponse<GrnScanResult>>(path(grnNumber, 'scan'), {
        body: { code, ...(itemId ? { itemId } : {}) },
        method: 'POST',
      });
    },
    /** Runs a waiting reverse now: it takes what the store holds of its batch. */
    runGrnEntry(grnNumber: string) {
      return client.request<ApiResponse<GrnEntry>>(path(grnNumber, 'run'), { method: 'POST' });
    },
    /** Pauses or resumes a waiting reverse running again by itself; resuming runs it at once. */
    setGrnEntryRerun(grnNumber: string, active: boolean) {
      return client.request<ApiResponse<GrnEntry>>(path(grnNumber, 'rerun'), {
        body: { active },
        method: 'PATCH',
      });
    },
    /** Closes a waiting reverse that cannot finish; the rest is written off with the reason. */
    closeGrnEntry(grnNumber: string, reason: GrnCloseReason, note?: string) {
      return client.request<ApiResponse<GrnEntry>>(path(grnNumber, 'close'), {
        body: { note, reason },
        method: 'PATCH',
      });
    },
  };
}
