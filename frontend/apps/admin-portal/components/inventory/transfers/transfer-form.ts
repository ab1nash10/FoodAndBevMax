'use client';

import { z } from 'zod';
import { defaultReceivedDate } from '@/components/inventory/shared/utils';

/** Where a transfer can come from: a store (MRP), a kitchen, or a restaurant's leftovers. */
export type SourceType = 'KITCHEN' | 'RESTAURANT' | 'STORE';

export interface TransferHeaderFormValues {
  businessDate: string;
  destinationType: 'COUNTER' | 'RESTAURANT';
  hospitalId: string;
  remarks: string;
  /**
   * The receiving counter: a restaurant's, which its till sells from. A restaurant's leftovers
   * (destinationType RESTAURANT) go to another restaurant itself.
   */
  restaurantId: string;
  sourceId: string;
  sourceType: SourceType;
  transferDate: string;
}

export interface TransferLineDraft {
  clientId: string;
  itemId: string;
  remarks: string;
  sentQty: string;
  stockBalanceId: string;
}

export const transferHeaderSchema = z.object({
  businessDate: z.string().trim(),
  destinationType: z.enum(['RESTAURANT', 'COUNTER']),
  hospitalId: z.string().uuid('Select a hospital.'),
  remarks: z.string().trim().max(500, 'Remarks can be at most 500 characters.'),
  restaurantId: z.string().uuid('Select where the stock goes.'),
  sourceId: z.string().uuid('Select where the stock comes from.'),
  sourceType: z.enum(['STORE', 'KITCHEN', 'RESTAURANT']),
  transferDate: z.string().trim().min(1, 'Transfer date is required.'),
});

/**
 * Store and kitchen stock goes to a restaurant's counter, which its till sells from (the user,
 * 2026-12-15); a restaurant passes its leftovers to another restaurant.
 */
export function destinationTypeFor(sourceType: SourceType): 'COUNTER' | 'RESTAURANT' {
  return sourceType === 'RESTAURANT' ? 'RESTAURANT' : 'COUNTER';
}

export function defaultTransferDate(): string {
  return defaultReceivedDate();
}
