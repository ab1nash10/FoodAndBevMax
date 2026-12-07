/**
 * Reads a GS1 barcode (GS1-128, DataMatrix, QR) as a scanner gun types it: the product (01), the
 * batch (10) and the expiry (17). The till reads with this copy of organization-service
 * src/common/gs1.ts (the store scan's reader); change both together.
 */
export interface Gs1Fields {
  batch?: string;
  /** YYYY-MM-DD. */
  expiry?: string;
  /** The pack gave only a month (day 00): the expiry is that month's last day. */
  expiryMonthOnly: boolean;
  gtin?: string;
}

// The separator a variable-length field ends with (FNC1). Keyboard-mode guns often drop it.
const GS = '\u001d';

/** Each AI's length: a number is fixed, `max` is variable (ends at GS or that many characters). */
const AIS: Record<string, number | { max: number }> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '10': { max: 20 },
  '11': 6,
  '12': 6,
  '13': 6,
  '15': 6,
  '16': 6,
  '17': 6,
  '20': 2,
  '21': { max: 20 },
  '22': { max: 20 },
  '240': { max: 30 },
  '241': { max: 30 },
  '250': { max: 30 },
  '251': { max: 30 },
  '30': { max: 8 },
  '37': { max: 8 },
  '400': { max: 30 },
  '401': { max: 30 },
  '420': { max: 20 },
  '422': 3,
  '7003': 10,
  '90': { max: 30 },
};

function aiAt(text: string, at: number): [string, number | { max: number }] | null {
  for (const size of [2, 3, 4]) {
    const ai = text.slice(at, at + size);
    if (AIS[ai] !== undefined) return [ai, AIS[ai]];
  }

  const four = text.slice(at, at + 4);
  // 31nn–36nn: measures, six digits. 39nn: amounts. 91–99: company internal.
  if (/^3[1-6]\d\d$/.test(four)) return [four, 6];
  if (/^39\d\d$/.test(four)) return [four, { max: 15 }];
  if (/^9[1-9]$/.test(text.slice(at, at + 2))) return [text.slice(at, at + 2), { max: 90 }];

  return null;
}

function expiryOf(yymmdd: string): Pick<Gs1Fields, 'expiry' | 'expiryMonthOnly'> | null {
  const year = 2000 + Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  const day = Number(yymmdd.slice(4, 6));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();

  if (month < 1 || month > 12 || day > lastDay) return null;

  return {
    expiry: `${year}-${String(month).padStart(2, '0')}-${String(day || lastDay).padStart(2, '0')}`,
    expiryMonthOnly: day === 0,
  };
}

/** The GS1 fields in `raw`, or null when it is not a GS1 barcode (a retail EAN-13, any text). */
export function parseGs1(raw: string): Gs1Fields | null {
  let text = raw.trim().replace(/^\][A-Za-z]\d/, '');

  // The printed form, "(01)…(17)…(10)…": each bracketed AI starts a field.
  if (text.startsWith('(')) {
    text = text.replace(/\((\d{2,4})\)/g, `${GS}$1`);
    if (text.startsWith(GS)) text = text.slice(GS.length);
  }

  const fields: Gs1Fields = { expiryMonthOnly: false };
  let at = 0;

  while (at < text.length) {
    if (text[at] === GS) {
      at += 1;
      continue;
    }

    const found = aiAt(text, at);
    if (!found) return null;

    const [ai, length] = found;
    const start = at + ai.length;
    let value: string;

    if (typeof length === 'number') {
      value = text.slice(start, start + length);
      if (!/^\d+$/.test(value) || value.length < length) return null;
      at = start + length;
    } else {
      const gs = text.indexOf(GS, start);
      const end = Math.min(gs === -1 ? text.length : gs, start + length.max);
      value = text.slice(start, end);
      if (!value) return null;
      at = end;
    }

    if (ai === '01') fields.gtin = value;
    if (ai === '10') fields.batch = value;
    if (ai === '17') {
      const expiry = expiryOf(value);
      if (!expiry) return null;
      Object.assign(fields, expiry);
    }
  }

  return fields.gtin || fields.batch || fields.expiry ? fields : null;
}

export interface ScanRead {
  /** The known batch the scan names, spelt as known; null when none matches. */
  batch: string | null;
  expiry: string | null;
  expiryMonthOnly: boolean;
  /** The batch as read from the scan, for messages; null when the scan carries none. */
  scanned: string | null;
}

/**
 * The batch, of those `known` at the place scanning, that a scan names: a GS1 barcode's batch,
 * or a batch number typed by hand when a barcode will not scan. Case is ignored. When the gun
 * dropped the separator after the batch, the fields after it are split off again.
 */
export function readScan(raw: string, known: readonly string[]): ScanRead {
  const text = raw.trim();
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const longestFirst = [...new Set(known)].sort((a, b) => b.length - a.length);
  const parsed = parseGs1(text);

  if (!parsed) {
    const batch = longestFirst.find((candidate) => same(candidate, text)) ?? null;

    return { batch, expiry: null, expiryMonthOnly: false, scanned: batch ? text : null };
  }

  const scanned = parsed.batch ?? null;
  let read = { expiry: parsed.expiry ?? null, expiryMonthOnly: parsed.expiryMonthOnly };
  let batch = scanned ? (longestFirst.find((candidate) => same(candidate, scanned)) ?? null) : null;

  for (const candidate of scanned && !batch ? longestFirst : []) {
    if (!scanned!.toLowerCase().startsWith(candidate.toLowerCase())) continue;
    const tail = parseGs1(scanned!.slice(candidate.length));
    if (!tail) continue;

    batch = candidate;
    if (tail.expiry) read = { expiry: tail.expiry, expiryMonthOnly: tail.expiryMonthOnly };
    break;
  }

  return { batch, ...read, scanned };
}
