import type { Prisma } from '@prisma/client';

/**
 * The storeman scans each batch of an ERP goods-in with the barcode gun (the user, 2026-12-04):
 * the stock is in the store on arrival, but a batch leaves the store only once every goods-in
 * row of it has been scanned. MRP stock only; returns and other stock-ins need no scan.
 */
export interface BatchKey {
  batchNumber: string | null;
  expiryDate: Date | null;
  itemId: string;
}

export const batchScanKey = (key: BatchKey) =>
  `${key.itemId}|${(key.batchNumber ?? '').toLowerCase()}|${key.expiryDate?.toISOString().slice(0, 10) ?? ''}`;

type ScanClient = Pick<Prisma.TransactionClient, 'grnEntry'>;

/** Of `keys` at each store, the batches still waiting for the storeman's scan, by store. */
export async function unscannedBatches(
  client: ScanClient,
  storeIds: string[],
  itemIds: string[],
): Promise<Map<string, Set<string>>> {
  const waiting = new Map<string, Set<string>>();

  if (storeIds.length === 0 || itemIds.length === 0) return waiting;

  const rows = await client.grnEntry.findMany({
    select: { batchNumber: true, expiryDate: true, itemId: true, storeId: true },
    where: {
      flag: 0,
      itemId: { in: [...new Set(itemIds)] },
      scannedAt: null,
      storeId: { in: [...new Set(storeIds)] },
    },
  });

  for (const row of rows) {
    const keys = waiting.get(row.storeId) ?? new Set<string>();
    keys.add(batchScanKey(row));
    waiting.set(row.storeId, keys);
  }

  return waiting;
}
