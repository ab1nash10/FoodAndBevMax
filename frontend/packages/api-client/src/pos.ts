import type { ListQuery } from './http';
import type { HospitalSummary } from './organization';

export type PrimaryUpiProvider =
  'BHARATPE' | 'GOOGLE_PAY' | 'OTHER' | 'PHONEPE' | 'UPI_BHARAT_QR' | 'UPI_PAYTM' | 'UPI_SALE';

export interface PosDeviceRestaurantSummary {
  id: string;
  isActive: boolean;
  restaurantCode: string;
  restaurantName: string;
}

/** A counter a POS device's till bills at: one in each restaurant it serves, made as it is saved. */
export interface PosDeviceCounter {
  counterCode: string;
  counterName: string;
  /** Whether a set-up till reaches it. */
  hasTill: boolean;
  id: string;
  isActive: boolean;
  /** Its open shift; one on a counter no till reaches only an admin can end. */
  openShift: { id: string; openedAt: string; openedByName: string | null } | null;
  restaurant: { restaurantName: string };
  restaurantId: string;
}

export interface PosDevice {
  code: string;
  counters: PosDeviceCounter[];
  createdAt: string;
  deletedAt: string | null;
  hostName: string | null;
  /** Whether this POS device currently has an enrolled browser till key. */
  hasActiveTillKey?: boolean;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  isInvoicePrintEnabled: boolean;
  isKotPrintEnabled: boolean;
  /** The legal entity the device bills under. */
  legalEntityId: string | null;
  name: string;
  restaurantIds: string[];
  restaurants: PosDeviceRestaurantSummary[];
  updatedAt: string;
  /** Who may open its till, each only from their own computer. */
  users: PosDeviceUser[];
}

export interface PosDeviceUser {
  employeeCode: string;
  /** They typed the computer's name there, so it is their till now. */
  enrolled: boolean;
  hostName: string;
  name: string;
  userId: string;
}

/** A user who may be listed on a POS device: active, at its location. */
export interface PosDeviceUserOption {
  employeeCode: string;
  id: string;
  name: string;
}

export interface PosDeviceInput {
  code: string;
  hospitalId: string;
  /** null removes the link. */
  legalEntityId?: string | null;
  hostName?: string;
  isActive?: boolean;
  isInvoicePrintEnabled?: boolean;
  isKotPrintEnabled?: boolean;
  name: string;
  restaurantIds?: string[];
  /** Replaces the list when sent. */
  users?: Array<{ hostName: string; userId: string }>;
}

export interface PosDeviceListQuery extends ListQuery {
  hospitalId?: string;
  hostName?: string;
  restaurantId?: string;
}

export interface PaymentMachine {
  createdAt: string;
  deletedAt: string | null;
  hasPinelabSecurityToken: boolean;
  hospital: HospitalSummary;
  hospitalId: string;
  id: string;
  isActive: boolean;
  isDefault: boolean;
  name: string;
  pinelabClientId: string | null;
  pinelabImei: string | null;
  pinelabMerchantId: string | null;
  pinelabMerchantStorePosCode: string | null;
  pinelabSecurityToken: string | null;
  pinelabStoreId: string | null;
  posDevice: Pick<PosDevice, 'code' | 'id' | 'isActive' | 'name'>;
  posDeviceId: string;
  primaryUpi: PrimaryUpiProvider | null;
  serialNumber: string | null;
  updatedAt: string;
}

/** One thing sent to a payment machine: a payment, or a send Pine Labs refused. */
export interface PaymentMachineLog {
  amount: number;
  at: string;
  billNumber: string | null;
  /** Pine Labs' reason, for a refused send. */
  error: string | null;
  mode: string | null;
  /** Pine Labs' transaction number (PTRN). */
  reference: string | null;
  status: 'CANCELLED' | 'EXPIRED' | 'PAID' | 'PENDING' | 'REFUSED';
}

export interface PaymentMachineInput {
  hospitalId: string;
  isActive?: boolean;
  isDefault?: boolean;
  name: string;
  pinelabClientId?: string;
  pinelabImei?: string;
  pinelabMerchantId?: string;
  pinelabMerchantStorePosCode?: string;
  pinelabSecurityToken?: string;
  pinelabStoreId?: string;
  posDeviceId: string;
  /** null clears it. */
  primaryUpi?: PrimaryUpiProvider | null;
  serialNumber?: string;
}

export interface PaymentMachineListQuery extends ListQuery {
  hospitalId?: string;
  isDefault?: boolean;
  posDeviceId?: string;
  primaryUpi?: PrimaryUpiProvider;
}
