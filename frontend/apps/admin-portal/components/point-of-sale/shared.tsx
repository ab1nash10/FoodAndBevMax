'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Loader2, Printer, Receipt } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';
import {
  ApiClientError,
  type KitchenTicket,
  type OrderChannel,
  type PaymentMode,
  type PosBill,
  type PosBillLine,
  type PosCounter,
} from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { TILL_KEY_STORAGE_KEY } from '@/lib/auth-storage';
import { StatusChip } from '@/components/design-system';
import { useToast } from '@/components/toast-provider';
import { Field, Input, Select, Skeleton } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { isNetworkError } from '@/lib/pos-offline-queue';
import { escapeHtml, printHtml } from '@/lib/print';
import { invalidatePosBillQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';

export const channelLabels: Record<OrderChannel, string> = {
  COUNTER: 'Counter',
  ROOM: 'Room',
  TABLE: 'Table',
};

export const paymentModeLabels: Record<PaymentMode, string> = {
  CARD: 'Card',
  CASH: 'Cash',
  OTHER: 'Other',
  PAY_LATER: 'Pay later',
  UPI: 'UPI',
};

const moneyFormatter = new Intl.NumberFormat('en-IN', {
  currency: 'INR',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: 'currency',
});

export function formatMoney(value: number | null | undefined): string {
  return moneyFormatter.format(value ?? 0);
}

const dateTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatDateTime(value: string): string {
  return dateTimeFormatter.format(new Date(value));
}

/** Today in India as YYYY-MM-DD: the POS business day. */
export { todayInIndia } from '@/lib/today-in-india';

const counterStorageKey = 'aahar.pos.counter';

export function readStoredCounter(): string {
  try {
    return window.localStorage.getItem(counterStorageKey) ?? '';
  } catch {
    return '';
  }
}

/** The key this browser holds when an admin set it up as a till; null anywhere else. */
export function readTillKey(): string | null {
  try {
    return window.localStorage.getItem(TILL_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Keeps the key the server gave when an admin set this browser up as a till. */
export function saveTillKey(tillKey: string): void {
  try {
    window.localStorage.setItem(TILL_KEY_STORAGE_KEY, tillKey);
  } catch {
    // Private windows may refuse storage; the till then lasts for this visit only.
  }
}

/**
 * The till this browser is, as the server knows it from the key it holds. Asked once a session;
 * the POS module opens only where it names a till the user may work.
 */
export function usePosTill() {
  return useQuery({
    queryFn: async () => (await organizationApi.posWhoAmI(readTillKey())).data,
    queryKey: queryKeys.posWhoAmI(),
    // No answer (the services restarting under pnpm dev, a deploy): keep asking for about half a
    // minute instead of leaving "Unable to connect" up until a refresh. A refusal shows at once.
    retry: (failures, error) => isNetworkError(error) && failures < 5,
    staleTime: Infinity,
  });
}

/**
 * The counters of this computer's till, and the one the cashier works at: the till's device's
 * own counters, else its restaurants'. The choice among several is remembered here.
 */
export function usePosCounter() {
  const query = useQuery({
    queryFn: async () => (await organizationApi.listPosCounters(readTillKey())).data,
    queryKey: queryKeys.posCounters('till'),
    // A computer that is no till is an answer, not a hiccup: say so at once.
    retry: (count, error) =>
      !(error instanceof ApiClientError && error.status === 404) && count < 2,
  });
  const counters = query.data ?? [];
  const [storedId, setStoredId] = useState('');

  useEffect(() => {
    setStoredId(readStoredCounter());
  }, []);

  const counter = counters.find((entry) => entry.id === storedId) ?? counters[0] ?? null;
  const setCounterId = useCallback((id: string) => {
    setStoredId(id);
    try {
      window.localStorage.setItem(counterStorageKey, id);
    } catch {
      // Private windows may refuse storage; the choice then lasts for this visit only.
    }
  }, []);

  return { counter, counters, query, setCounterId };
}

/**
 * Stock on its way to any of this till's counters (or their restaurants) and not yet received:
 * the count on the POS home's Receive inventory tile and beside each counter in the picker there.
 */
export function useWaitingTransfers() {
  const { currentUser, roles } = useAuth();
  // Stock distributed to an operator is theirs alone to receive; a Super Admin sees it all.
  const forReceiverId = roles.includes('Super Admin') ? undefined : currentUser?.id;
  const { counters } = usePosCounter();
  const destinations = counters.flatMap((entry) => [entry.id, entry.restaurantId]);
  const { data } = useQuery({
    enabled: destinations.length > 0,
    queryFn: async () =>
      (
        await organizationApi.listTransfers({
          destinationId: destinations,
          destinationType: ['COUNTER', 'RESTAURANT'],
          forReceiverId,
          limit: 100,
          page: 1,
          status: 'PENDING_ACKNOWLEDGEMENT',
        })
      ).data,
    queryKey: queryKeys.transfers('waiting-at-till', destinations.join(), forReceiverId),
    refetchInterval: 60_000,
  });

  return {
    total: data?.meta.total ?? 0,
    waitingAt: (counter: PosCounter) =>
      (data?.items ?? []).filter(({ destinationId }) =>
        [counter.id, counter.restaurantId].includes(destinationId),
      ).length,
  };
}

/** A counter on screen is its restaurant: its own name stays in the backend. */
export function counterLabel(counter: Pick<PosCounter, 'restaurant'>): string {
  return counter.restaurant.restaurantName;
}

export function CounterPicker({
  counter,
  counters,
  onChange,
  waitingAt,
}: Readonly<{
  counter: PosCounter | null;
  counters: PosCounter[];
  onChange: (id: string) => void;
  /** How many transfers wait at a counter, said beside its name. */
  waitingAt?: (counter: PosCounter) => number;
}>) {
  if (counters.length <= 1) {
    return counter ? (
      <span className="inline-flex h-10 items-center rounded-control-lg border border-ds-border bg-ds-subtle px-3 text-sm font-semibold text-ds-text">
        {counterLabel(counter)}
      </span>
    ) : null;
  }

  return (
    <div className="w-56">
      <Select
        aria-label="Counter"
        className="h-10"
        onChange={(event) => onChange(event.target.value)}
        value={counter?.id ?? ''}
      >
        {counters.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {counterLabel(entry)}
            {waitingAt?.(entry) ? ` (${waitingAt(entry)} waiting)` : ''}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** A button in the till's blue bar: clear glass, so the bar reads as one piece. */
export const tillBarButton =
  'border-white/20 bg-white/10 text-white shadow-none hover:border-white/35 hover:bg-white/20 hover:text-white';

export type ManualMode = 'CARD' | 'UPI';

/** Said where UPI or card is picked at a counter with no card machine. */
export const noCardMachine =
  'This counter has no Pine Labs machine. Choose Other and enter the transaction ID.';

/** "Other": paid by UPI or card away from the machine, so both are picked and typed in. */
export function ManualPayment({
  onReference,
  onVia,
  reference,
  via,
}: Readonly<{
  onReference: (value: string) => void;
  onVia: (value: ManualMode) => void;
  reference: string;
  via: ManualMode | null;
}>) {
  return (
    <div className="space-y-2">
      <div aria-label="Paid by" className="grid grid-cols-2 gap-2" role="group">
        {(['UPI', 'CARD'] as const).map((value) => (
          <button
            aria-pressed={via === value}
            className={`h-10 rounded-control border text-sm font-semibold transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary ${
              via === value
                ? 'border-ds-primary bg-ds-primary-soft text-ds-link'
                : 'border-ds-border text-ds-text-2 hover:bg-ds-subtle'
            }`}
            key={value}
            onClick={() => onVia(value)}
            type="button"
          >
            {paymentModeLabels[value]}
          </button>
        ))}
      </div>
      <Input
        aria-label="Transaction ID"
        className="h-10"
        maxLength={100}
        onChange={(event) => onReference(event.target.value)}
        placeholder="Transaction ID (required)"
        required
        value={reference}
      />
    </div>
  );
}

/** What the till shows while it has no counter: still loading, or none set up for the user. */
export function NoCounter({ isLoading }: Readonly<{ isLoading: boolean }>) {
  if (isLoading) {
    return <Skeleton className="h-64 w-full" />;
  }

  return (
    <div className="rounded-card border border-dashed border-ds-border bg-ds-surface p-10 text-center">
      <Receipt className="mx-auto h-8 w-8 text-ds-muted" />
      <p className="mt-3 font-semibold text-ds-text">No counter to bill at</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ds-muted">
        A till bills at its POS device’s counter in each restaurant it serves. Ask an admin to set
        one up under POS &amp; payment machines, or pick another location in the header.
      </p>
    </div>
  );
}

function billIssuer(bill: PosBill) {
  const entity = bill.restaurant.legalEntity;

  return {
    address: bill.restaurant.gstAddress ?? entity?.entityAddress ?? bill.restaurant.address,
    gstNumber: bill.restaurant.gstNumber ?? entity?.gstNumber ?? null,
    name: bill.restaurant.legalName ?? entity?.entityName ?? bill.restaurant.restaurantName,
  };
}

function row(left: string, right: string, className = '') {
  return `<tr class="${className}"><td>${escapeHtml(left)}</td><td class="num">${escapeHtml(right)}</td></tr>`;
}

const siteTime = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
const siteDate = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
});

/** "Label: value" lines under the heading, as a thermal POS prints them, skipping empty ones. */
function facts(entries: Array<[string, string | null | undefined]>): string {
  const rows = entries
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([label, value]) => `<div>${escapeHtml(label)}: ${escapeHtml(value)}</div>`)
    .join('');

  return `<div class="facts">${rows}</div>`;
}

/** GST by rate, as CGST and SGST halves (every line's GST is an even number of paise). */
function gstByRate(bill: PosBill): Array<{ amount: number; rate: number }> {
  const rates = new Map<number, number>();

  for (const line of bill.lines) {
    if (line.gstAmount)
      rates.set(line.gstPercent, (rates.get(line.gstPercent) ?? 0) + line.gstAmount);
  }

  return [...rates].sort(([a], [b]) => a - b).map(([rate, amount]) => ({ amount, rate }));
}

/**
 * A UPI payment link for `amount` to the restaurant's UPI ID: scanned as a QR, any UPI app opens
 * with the payee, the amount and the invoice number filled in.
 */
export function upiPayLink({
  amount: value,
  payee,
  reference,
  upiId,
}: Readonly<{ amount: number; payee: string; reference?: string; upiId: string }>): string {
  const params = [
    ['pa', upiId],
    ['pn', payee],
    ['am', value.toFixed(2)],
    ['cu', 'INR'],
    ...(reference
      ? [
          ['tr', reference],
          ['tn', `Bill ${reference}`],
        ]
      : []),
  ];

  return `upi://pay?${params.map(([key, part]) => `${key}=${encodeURIComponent(part!)}`).join('&')}`;
}

/** The QR for a UPI payment link, as an image the till shows (the bill prints invoiceQrText). */
export function UpiQr({ link, size = 160 }: Readonly<{ link: string; size?: number }>) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void QRCode.toDataURL(link, { margin: 1, width: size * 2 }).then((url) => {
      if (current) setSrc(url);
    });

    return () => {
      current = false;
    };
  }, [link, size]);

  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- a data URL made on the page
    <img
      alt="UPI payment QR"
      className="rounded-control bg-white p-1"
      height={size}
      src={src}
      width={size}
    />
  ) : (
    <Skeleton style={{ height: size, width: size }} />
  );
}

const qrDate = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
});

/**
 * The invoice's QR: GST's dynamic QR for a B2C invoice, written as the previous POS printed it. A
 * UPI link to pay the total, whose note carries the invoice: supplier GSTIN, number, date, value,
 * item count, main HSN (the line of highest taxable value, as the e-invoice QR has it), the payee
 * and the GST split. With no UPI ID or bank account yet it is the invoice alone, as the old POS
 * printed Mohali's (MAXMOH/00130152): no upi:// link and no payee fields, so no app offers to pay.
 */
function invoiceQrText(bill: PosBill, issuer: ReturnType<typeof billIssuer>): string {
  // Spaces, commas, colons and "%" stay as they are, as on the old POS; only "&" and "#", which
  // would end a field early, are escaped.
  const field = (value: string) => value.replace(/[&#]/g, encodeURIComponent);
  const upiId = bill.restaurant.upiId?.trim() ?? '';
  const main = bill.lines.reduce<PosBillLine | undefined>(
    (top, line) => (!top || line.taxableAmount > top.taxableAmount ? line : top),
    undefined,
  );
  const note = [
    `GSTIN of Supplier:${issuer.gstNumber ?? ''}`,
    'GSTIN of Recipient:',
    `Invoice Number:${bill.billNumber}`,
    `Invoice Date:${qrDate.format(new Date(bill.placedAt))}`,
    `Invoice Value:${bill.grandTotal.toFixed(2)}`,
    `No. of Items:${bill.lines.length}`,
    `HSN Code:${main?.hsnCode ?? ''}`,
    'Unique Invoice Reference Number:',
    ...(upiId
      ? [
          `Supplier UPI ID:${upiId}`,
          `Payee's Bank A/C number:${bill.restaurant.accountNumber ?? ''}`,
          `Payee's Account IFSC:${bill.restaurant.ifscCode ?? ''}`,
        ]
      : []),
    ...gstByRate(bill).flatMap(({ amount, rate }) => [
      `SGST${rate / 2}%:${(amount / 2).toFixed(2)}`,
      `CGST${rate / 2}%:${(amount / 2).toFixed(2)}`,
    ]),
  ].join(',');
  // The payee's short name: "Max Super Speciality Hospital, Vaishali", without "(A Unit Of …)".
  const payee = issuer.name.replace(/\s*\([^)]*\)\s*$/, '');

  const invoice = `pn=${field(payee)}&tn=${field(note)}&am=${bill.grandTotal.toFixed(2)}&cu=INR&mode=01`;

  return upiId ? `upi://pay?pa=${field(upiId)}&${invoice}` : invoice;
}

/**
 * The customer's tax invoice, laid out as the previous POS printed it: GST's invoice QR to pay by,
 * issuer, invoice and order numbers, items with HSN/SAC (marked * when staff discount does not
 * apply to them), staff discount, then CGST and SGST by rate. A reprint is the same invoice.
 */
export async function printBill(bill: PosBill, copy?: number) {
  if (bill.isComplimentary) {
    printIhcSlip(bill, copy);
    return;
  }

  printHtml(bill.billNumber, await invoiceBody(bill, copy));
}

/**
 * On every print after the first, its number among the duplicates (the user, 2026-12-27). The
 * first print, and a copy no one counts (the guest's own on their phone), carry none.
 */
function duplicateMark(copy: number | undefined): string {
  return copy && copy > 1
    ? `<p class="c" style="margin-top:4px"><span class="tag">*** DUPLICATE ***</span><br><span class="b">Duplicate print ${copy - 1}</span></p>`
    : '';
}

/** Counts this print on the server and says which copy it is: 1 is the original. */
async function countPrint(bill: PosBill, kind: 'INVOICE' | 'KOT'): Promise<number> {
  try {
    return (await organizationApi.recordBillPrint(bill.id, kind)).data.copy;
  } catch {
    // Not counted (no network, say): a bill printed before still prints marked a duplicate.
    return (kind === 'INVOICE' ? (bill.invoicePrints ?? 0) : (bill.kotPrints ?? 0)) + 1;
  }
}

/** Prints a bill's invoice (or IHC slip), counted: after the first, marked DUPLICATE. */
export async function printBillCopy(bill: PosBill): Promise<void> {
  await printBill(bill, await countPrint(bill, 'INVOICE'));
}

/** Prints a bill's KOT, counted: after the first, marked DUPLICATE. */
export async function printKotCopy(bill: PosBill): Promise<void> {
  printKot(bill, await countPrint(bill, 'KOT'));
}

/** The tax invoice's printed body (printBill): also the QR guest's own copy on their phone. */
export async function invoiceBody(bill: PosBill, copy?: number): Promise<string> {
  const issuer = billIssuer(bill);
  const placed = new Date(bill.placedAt);
  // Error correction L, as the old POS's: a higher level packs ~470 characters too finely for 42 mm.
  // Drawn as SVG in the slip itself: an <img> is still loading when the print frame prints, and came
  // out an empty box.
  const qr =
    bill.grandTotal > 0
      ? await QRCode.toString(invoiceQrText(bill, issuer), {
          errorCorrectionLevel: 'L',
          margin: 1,
          type: 'svg',
        })
      : null;
  // Rate and price before staff discount, so the lines add up to the subtotal.
  const lines = bill.lines
    .map((line, index) => {
      const listPrice = line.taxableAmount + line.discountAmount;

      return `<tr><td>${index + 1}.</td><td><span class="name">${escapeHtml(line.itemName)}</span> x ${line.quantity}${line.note ? `<small>${escapeHtml(line.note)}</small>` : ''}</td><td class="code">${escapeHtml(line.hsnCode ?? '')}</td><td class="num">${formatMoney(listPrice / line.quantity)}</td><td class="num">${formatMoney(listPrice)}</td></tr>`;
    })
    .join('');
  const taxes = gstByRate(bill)
    .map(
      ({ amount, rate }) =>
        `${row(`CGST (${rate / 2}%)`, formatMoney(amount / 2), 'tax')}${row(`SGST (${rate / 2}%)`, formatMoney(amount / 2), 'tax')}`,
    )
    .join('');
  const separator = '<tr class="sep"><td colspan="2"></td></tr>';
  const rates = gstByRate(bill).map(({ rate }) => `${rate}%`);
  // UPI or card the cashier took by hand: no gateway or card machine of ours took the money.
  const manual =
    !bill.onlineProvider && (bill.paymentMode === 'UPI' || bill.paymentMode === 'CARD');
  const payment = bill.paymentMode
    ? `${paymentModeLabels[bill.paymentMode]}${manual ? ' (Manual)' : ''}`
    : null;
  return `
${qr ? `<div aria-hidden="true" class="qr">${qr}</div>` : ''}
<h1 class="title">TAX INVOICE</h1>
${duplicateMark(copy)}
${bill.status === 'CANCELLED' ? '<p class="c" style="margin-top:4px"><span class="tag">*** CANCELLED ***</span></p>' : ''}
<p class="issuer">${escapeHtml(issuer.name)}${issuer.address ? `, ${escapeHtml(issuer.address)}` : ''}
${issuer.gstNumber ? `<br><span class="b">GSTIN: ${escapeHtml(issuer.gstNumber)}</span>` : ''}${bill.restaurant.fssaiNumber ? `<br>FSSAI License: ${escapeHtml(bill.restaurant.fssaiNumber)}` : ''}
<span class="brand">${escapeHtml(bill.restaurant.restaurantName)}</span></p>
<hr>
<p class="ids">Invoice #${escapeHtml(bill.billNumber)}<br>Order #${escapeHtml(bill.orderNumber)}</p>
${facts([
  ['Time', siteTime.format(placed).toUpperCase()],
  ['Date', siteDate.format(placed)],
  ['UID', bill.cashierCode],
  ['KOT No', bill.kotNumber],
  ['Table', bill.tableName],
  [
    'Room',
    bill.roomNumber
      ? `${bill.roomNumber}${bill.bedNumber ? ` / Bed ${bill.bedNumber}` : ''}`
      : null,
  ],
  ['Mode of Payment', payment],
  ['Txn Id', bill.paymentReference],
  ['Place of Supply', bill.hospital.state],
])}
<hr>
<table class="items invoice-lines"><thead><tr><th>SN</th><th>ITEM x QTY</th><th>HSN/SAC</th><th class="num">RATE</th><th class="num">PRICE</th></tr></thead><tbody>${lines}</tbody></table>
<hr>
<table class="totals">
${row('SUBTOTAL', formatMoney(bill.subtotal), 'b')}
${bill.discountTotal ? `${row(`Staff discount (${bill.discountPercent ?? 0}%)`, `-${formatMoney(bill.discountTotal)}`)}${row('Taxable value', formatMoney(bill.subtotal - bill.discountTotal))}` : ''}
${taxes ? `${separator}${taxes}` : ''}
${rates.length ? row(`GST TOTAL (${rates.join(' + ')})`, formatMoney(bill.gstTotal), 'b') : ''}
${bill.roundOff ? row('Round off', formatMoney(bill.roundOff)) : ''}
${row('GRAND TOTAL', formatMoney(bill.grandTotal), 'grand')}
</table>
<p class="footer">Thanks &amp; Visit Again<br>Please mail us for feedback</p>
<p class="fine">This invoice is system-generated and does not require any signature.</p>`;
}

/**
 * A complimentary bill: the in-house consumption (IHC) slip, laid out as the user's own (Max
 * Dwarka, 2026-12-03). Who had what and for which department, in quantities: no prices or tax.
 */
function printIhcSlip(bill: PosBill, copy?: number) {
  const placed = new Date(bill.placedAt);
  const where = [bill.hospital.hospitalName, bill.hospital.address, bill.hospital.city]
    .filter(Boolean)
    .join(', ');
  const lines = bill.lines
    .map(
      (line, index) =>
        `<tr><td>${index + 1}.</td><td><span class="name">${escapeHtml(line.itemName)}</span>${line.note ? `<small>${escapeHtml(line.note)}</small>` : ''}</td><td class="num">${line.quantity}</td></tr>`,
    )
    .join('');
  const quantity = bill.lines.reduce((total, line) => total + line.quantity, 0);
  const body = `
<h1 class="title">INHOUSE CONSUMPTION SLIP</h1>
${duplicateMark(copy)}
${bill.status === 'CANCELLED' ? '<p class="c" style="margin-top:4px"><span class="tag">*** CANCELLED ***</span></p>' : ''}
<p class="issuer">${escapeHtml(where)}${bill.restaurant.fssaiNumber ? `<br>FSSAI License: ${escapeHtml(bill.restaurant.fssaiNumber)}` : ''}
<span class="brand">${escapeHtml(bill.restaurant.restaurantName)}</span></p>
<hr>
<p class="ids">Memo No. #${escapeHtml(bill.billNumber)}<br>Order #${escapeHtml(bill.orderNumber)}</p>
${facts([
  ['Time', siteTime.format(placed).toUpperCase()],
  ['Date', siteDate.format(placed)],
  ['UID & Name', [bill.cashierCode, bill.cashierName].filter(Boolean).join(' | ') || null],
  ['Table', bill.tableName],
  [
    'Room',
    bill.roomNumber
      ? `${bill.roomNumber}${bill.bedNumber ? ` / Bed ${bill.bedNumber}` : ''}`
      : null,
  ],
  ['Instruction', bill.instructions],
  ['Customer Name', bill.employee ? `${bill.employee.name} (Staff)` : bill.customerName],
  ['Department', bill.employee?.department],
])}
<hr>
<table class="items"><colgroup><col style="width:10%"><col style="width:70%"><col style="width:20%"></colgroup><thead><tr><th>SN</th><th>ITEM</th><th class="num">QTY</th></tr></thead><tbody>${lines}</tbody></table>
<hr>
<table class="totals">${row('TOTAL', String(quantity), 'b')}</table>
<p class="footer">Thanks &amp; Visit Again<br>Please mail us for feedback</p>
<p class="fine">This invoice is system-generated and does not require any signature.</p>`;

  printHtml(bill.billNumber, body);
}

/**
 * The order slip (KOT), laid out as the user's own (2026-12-24): the POS, the customer's order
 * number for pickup, what the kitchen makes, then the instructions typed at the counter.
 * Printed from a bill at the till, or from a kitchen printer's ticket (KitchenTicket).
 */
export function printKot(
  bill: KitchenTicket & { restaurant: { restaurantName: string } },
  copy?: number,
) {
  const placed = new Date(bill.placedAt);
  const lines = bill.lines
    .map(
      (line) =>
        `<p class="kot-line">${line.quantity} x ${escapeHtml(line.itemName)}${line.note ? `<span class="note">${escapeHtml(line.note)}</span>` : ''}</p>`,
    )
    .join('');
  const body = `
<div class="kot">
${duplicateMark(copy)}
<p class="pos">POS: ${escapeHtml(bill.restaurant.restaurantName)}</p>
<p class="order-no">Your Order No. is<strong>${escapeHtml(bill.orderNumber)}</strong></p>
${bill.tableName ? `<p class="service">Table: ${escapeHtml(bill.tableName)}</p>` : ''}
${bill.roomNumber ? `<p class="service">Room: ${escapeHtml(bill.roomNumber)}${bill.bedNumber ? ` / Bed ${escapeHtml(bill.bedNumber)}` : ''}</p>` : ''}
${facts([
  ['Time', siteTime.format(placed).toUpperCase()],
  ['Date', siteDate.format(placed)],
  ['KOT No', bill.kotNumber],
  ['Bill No', bill.billNumber],
  ['Operator ID', bill.cashierCode],
])}
<hr>${lines}
${bill.instructions ? `<p class="kot-note">Instructions: ${escapeHtml(bill.instructions)}</p>` : ''}
</div>`;

  printHtml(`Order ${bill.orderNumber}`, body);
}

// One at a time: a printer handed two at once can drop one.
const PRINT_GAP_MS = 1500;
let lastPrint = Promise.resolve();

/** After whatever is printing now. One slip that fails never holds back the next. */
function queuePrint(print: () => Promise<void> | void) {
  lastPrint = lastPrint
    .then(print)
    .catch((error: unknown) => console.error('Slip not printed', error))
    .then(() => new Promise((resolve) => setTimeout(resolve, PRINT_GAP_MS)));
}

/**
 * What a till prints by itself once an order is placed (the user, 2026-12-27; Pay later too): the
 * bill and then its KOT, per its POS device's Invoice print and KOT print switches. The kitchen's
 * own copy comes from the kitchen printer page.
 */
export function printPlaced(
  bill: PosBill,
  till: { printInvoice: boolean; printKot: boolean } | undefined,
) {
  if (till?.printInvoice) queuePrint(() => printBillCopy(bill));
  if (till?.printKot) queuePrint(() => printKotCopy(bill));
}

/**
 * A bill already printed is a duplicate from here on (the user, 2026-12-27): how many duplicate
 * invoices and KOTs have been printed for it.
 */
export function DuplicateCounts({
  bill,
}: Readonly<{ bill: Pick<PosBill, 'invoicePrints' | 'kotPrints'> }>) {
  const invoices = Math.max(0, (bill.invoicePrints ?? 0) - 1);
  const kots = Math.max(0, (bill.kotPrints ?? 0) - 1);

  if (!bill.invoicePrints && !bill.kotPrints) return null;

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-ds-status-pending-fg/40 bg-ds-status-pending-bg px-3 py-2 text-[13px] text-ds-status-pending-fg">
      <span className="font-bold uppercase tracking-wide">Duplicate</span>
      <span>
        Duplicate invoices printed: <b className="tabular-nums">{invoices}</b>
      </span>
      <span>
        Duplicate KOTs printed: <b className="tabular-nums">{kots}</b>
      </span>
    </div>
  );
}

export function BillSummary({ bill }: Readonly<{ bill: PosBill }>) {
  const facts: Array<[string, string | null]> = [
    ['Bill', bill.billNumber],
    ['Placed', formatDateTime(bill.placedAt)],
    ['Restaurant', bill.restaurant.restaurantName],
    ['Channel', channelLabels[bill.channel]],
    ['Table', bill.tableName],
    [
      'Room',
      bill.roomNumber
        ? `${bill.roomNumber}${bill.bedNumber ? ` / Bed ${bill.bedNumber}` : ''}`
        : null,
    ],
    ['Customer name', bill.customerName],
    ['Customer mobile', bill.customerMobile],
    ['Employee ID', bill.employeeCode],
    [
      'Cashier',
      bill.cashierName
        ? `${bill.cashierName}${bill.cashierCode ? ` (${bill.cashierCode})` : ''}`
        : null,
    ],
    ['KOT no', bill.kotNumber],
    [
      'Payment',
      bill.isComplimentary
        ? 'Complimentary'
        : `${bill.paymentMode ? paymentModeLabels[bill.paymentMode] : '-'}${bill.paymentReference ? ` · ${bill.paymentReference}` : ''}`,
    ],
    ['Complimentary reason', bill.complimentaryReason],
    ['Instructions', bill.instructions],
    [
      'Cancelled',
      bill.cancelledAt ? `${formatDateTime(bill.cancelledAt)} · ${bill.cancelReason ?? ''}` : null,
    ],
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip status={bill.status} />
        {bill.isComplimentary ? (
          <span className="rounded-full bg-ds-status-info-bg px-2.5 py-0.5 text-xs font-semibold text-ds-status-info-fg">
            Complimentary
          </span>
        ) : null}
        <span className="ml-auto font-mono text-sm text-ds-muted">Order {bill.orderNumber}</span>
      </div>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {facts
          .filter((fact): fact is [string, string] => Boolean(fact[1]))
          .map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs font-semibold text-ds-muted">{label}</dt>
              <dd className="mt-0.5 wrap-break-word text-sm font-medium text-ds-text">{value}</dd>
            </div>
          ))}
      </dl>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-ds-divider text-left text-xs text-ds-muted">
            <th className="py-2 font-semibold">Item</th>
            <th className="py-2 text-right font-semibold">Qty</th>
            <th className="py-2 text-right font-semibold">Rate</th>
            <th className="py-2 text-right font-semibold">GST</th>
            <th className="py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {bill.lines.map((line) => (
            <tr className="border-b border-ds-divider" key={line.id}>
              <td className="py-2 text-ds-text">
                {line.itemName}
                {line.note ? <p className="text-xs text-ds-muted">{line.note}</p> : null}
              </td>
              <td className="py-2 text-right tabular-nums">{line.quantity}</td>
              <td className="py-2 text-right tabular-nums">{formatMoney(line.unitPrice)}</td>
              <td className="py-2 text-right tabular-nums text-ds-muted">{line.gstPercent}%</td>
              <td className="py-2 text-right tabular-nums">{formatMoney(line.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <BillTotals
        discountPercent={bill.discountPercent}
        discountTotal={bill.discountTotal}
        grandTotal={bill.grandTotal}
        gstRates={gstByRate(bill).map(({ rate }) => rate)}
        gstTotal={bill.gstTotal}
        roundOff={bill.roundOff}
        subtotal={bill.subtotal}
      />
    </div>
  );
}

export function BillTotals({
  discountPercent,
  discountTotal = 0,
  grandTotal,
  gstRates = [],
  gstTotal,
  roundOff,
  subtotal,
}: Readonly<{
  discountPercent?: number | null;
  discountTotal?: number;
  grandTotal: number;
  /** The GST rates on the bill, shown as "GST total (5%)". */
  gstRates?: number[];
  gstTotal: number;
  roundOff: number;
  subtotal: number;
}>) {
  return (
    <dl className="space-y-1 text-sm">
      <div className="flex justify-between text-ds-text-3">
        <dt>Subtotal</dt>
        <dd className="tabular-nums">{formatMoney(subtotal)}</dd>
      </div>
      {discountTotal ? (
        <div className="flex justify-between text-ds-status-ok-fg">
          <dt>Staff discount{discountPercent ? ` (${discountPercent}%)` : ''}</dt>
          <dd className="tabular-nums">−{formatMoney(discountTotal)}</dd>
        </div>
      ) : null}
      <div className="flex justify-between text-ds-text-3">
        <dt>
          GST total
          {gstRates.length
            ? ` (${[...gstRates]
                .sort((a, b) => a - b)
                .map((rate) => `${rate}%`)
                .join(' + ')})`
            : ''}
        </dt>
        <dd className="tabular-nums">{formatMoney(gstTotal)}</dd>
      </div>
      {roundOff ? (
        <div className="flex justify-between text-ds-text-3">
          <dt>Round off</dt>
          <dd className="tabular-nums">{formatMoney(roundOff)}</dd>
        </div>
      ) : null}
      <div className="flex items-baseline justify-between border-t border-ds-border pt-2 text-base font-bold text-ds-text">
        <dt>Grand total</dt>
        <dd className="text-xl tabular-nums">{formatMoney(grandTotal)}</dd>
      </div>
    </dl>
  );
}

/** One bill in a side panel: view, reprint the bill or KOT, and (with the right) cancel it. */
export function PosBillPanel({
  billId,
  onClose,
}: Readonly<{ billId: string | null; onClose: () => void }>) {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const billQuery = useQuery({
    enabled: Boolean(billId),
    queryFn: async () => (await organizationApi.getPosBill(billId!)).data,
    queryKey: queryKeys.posBill(billId),
  });
  const cancel = useMutation({
    mutationFn: async () => (await organizationApi.cancelPosBill(billId!, reason.trim())).data,
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Could not cancel',
        variant: 'error',
      }),
    onSuccess: (bill) => {
      invalidatePosBillQueries(queryClient);
      setCancelling(false);
      setReason('');
      showToast({
        description: 'Its stock is back at the counter.',
        title: `${bill.billNumber} cancelled`,
        variant: 'success',
      });
    },
  });
  const bill = billQuery.data;
  // The panel's duplicate counts, after a print here.
  const refreshCounts = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.posBill(billId) });
  const canCancel = hasPermission('POS_ORDER_CANCEL') && bill && bill.status !== 'CANCELLED';

  useEffect(() => {
    setCancelling(false);
    setReason('');
  }, [billId]);

  return (
    <Modal
      description={bill?.restaurant.restaurantName}
      footer={
        bill ? (
          cancelling ? (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (reason.trim()) {
                  cancel.mutate();
                }
              }}
            >
              <div className="min-w-60 flex-1">
                <Field label="Why is it cancelled?" name="cancel-reason" required>
                  <Input
                    autoFocus
                    id="cancel-reason"
                    maxLength={200}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="e.g. Wrong item billed"
                    value={reason}
                  />
                </Field>
              </div>
              <Button onClick={() => setCancelling(false)} type="button" variant="outline">
                Keep bill
              </Button>
              <Button
                className="bg-ds-status-bad-fg hover:bg-ds-status-bad-fg/90"
                disabled={!reason.trim() || cancel.isPending}
                type="submit"
              >
                {cancel.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Ban className="h-4 w-4" />
                )}
                Cancel bill
              </Button>
            </form>
          ) : (
            <div className="flex flex-wrap gap-3">
              {/* Each print is ticked per operator (2026-12-07). */}
              {hasPermission('POS_PRINT_BILL') ? (
                <Button onClick={() => void printBillCopy(bill).then(refreshCounts)} type="button">
                  <Printer className="h-4 w-4" />
                  Print bill
                </Button>
              ) : null}
              {hasPermission('POS_PRINT_KOT') ? (
                <Button
                  onClick={() => void printKotCopy(bill).then(refreshCounts)}
                  type="button"
                  variant="outline"
                >
                  <Printer className="h-4 w-4" />
                  Print KOT
                </Button>
              ) : null}
              {canCancel ? (
                <Button
                  className={cn('ml-auto text-ds-status-bad-fg')}
                  onClick={() => setCancelling(true)}
                  type="button"
                  variant="outline"
                >
                  <Ban className="h-4 w-4" />
                  Cancel bill
                </Button>
              ) : null}
            </div>
          )
        ) : null
      }
      onClose={onClose}
      open={billId !== null}
      side
      title={bill ? `Bill ${bill.billNumber}` : 'Bill'}
    >
      {bill ? (
        <>
          <DuplicateCounts bill={bill} />
          <BillSummary bill={bill} />
        </>
      ) : billQuery.isError ? (
        <p className="text-sm text-ds-status-bad-fg">{getApiErrorMessage(billQuery.error)}</p>
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </Modal>
  );
}
