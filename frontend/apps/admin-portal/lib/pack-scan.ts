import { parseGs1, readScan } from './gs1';

/** A batch as a pack names it. */
export interface PackBatch {
  batchNumber: string;
  /** YYYY-MM-DD. */
  expiryDate: string | null;
}

/** A batch, and the item it is of. */
export interface Pack<B extends PackBatch = PackBatch, I = unknown> {
  batch: B;
  item: I;
}

export type PackFind<P> =
  /** The pack; several when the scan does not say which (ask). */
  | { packs: P[] }
  /** No such batch among these. */
  | { problem: 'batch'; batch: string }
  /** The batch, but another expiry than the pack's. */
  | { problem: 'expiry'; batch: string; expected: string | null; expiry: string }
  /** A barcode with no batch in it. */
  | { problem: 'noBatch' };

export const sameBatch = (a: PackBatch, b: PackBatch) =>
  a.batchNumber === b.batchNumber && a.expiryDate === b.expiryDate;

/** dd/mm/yyyy, as the till's messages give a date. */
export const indiaDate = (iso: string) =>
  `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Which of these packs a scan (or a batch number typed by hand) names: several when two items here
 * share the batch number. Null when the text is no pack at all.
 */
export function findPacks<P extends Pack>(raw: string, packs: readonly P[]): PackFind<P> | null {
  const read = readScan(
    raw,
    packs.map((pack) => pack.batch.batchNumber),
  );

  if (!read.batch) {
    if (read.scanned) return { batch: read.scanned, problem: 'batch' };
    // A plain retail barcode (EAN, UPC) is digits alone, and names only the product.
    return parseGs1(raw) || /^\d{8,14}$/.test(raw.trim()) ? { problem: 'noBatch' } : null;
  }

  const { batch, expiry, expiryMonthOnly } = read;
  const named = packs.filter((pack) => pack.batch.batchNumber === batch);
  const dated = named.filter(
    ({ batch: { expiryDate } }) =>
      !expiry ||
      !expiryDate ||
      (expiryMonthOnly ? expiryDate.slice(0, 7) === expiry.slice(0, 7) : expiryDate === expiry),
  );

  return dated.length > 0
    ? { packs: dated }
    : { batch, expected: named[0]!.batch.expiryDate, expiry: expiry!, problem: 'expiry' };
}

// A gun held on a pack reads it again at once; nobody scans two packs this fast.
const REPEAT_MS = 500;
let last = { at: 0, code: '' };

/** Whether this is the same pack read twice by the gun, on whichever box it typed into. */
export function isRepeatScan(raw: string): boolean {
  const code = raw.trim();
  const at = Date.now();
  const repeat = code === last.code && at - last.at < REPEAT_MS;
  last = { at, code };
  return repeat;
}
