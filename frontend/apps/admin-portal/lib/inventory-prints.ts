import type { ShiftHandover, Transfer } from '@aahar/api-client';
import { escapeHtml, printHtml } from './print';

/** An A4 sheet, ruled like the old app's memo and handover. */
const sheetCss = `
@page { size: A4; margin: 14mm; }
body { font-size: 12px; line-height: 1.35; }
h1 { margin-bottom: 14px; font-size: 14px; font-weight: 800; text-align: center; text-decoration: underline; }
.grid { margin-bottom: 18px; }
.grid td, .grid th { border: 1px solid #000; padding: 7px 8px; }
.grid th { font-weight: 800; }
.grid .num { text-align: right; }
.grid tr { break-inside: avoid; }
.sign { display: flex; justify-content: space-between; margin-top: 28px; }
.sign p + p { margin-top: 4px; }
`;

const india = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', ...options });
const dateTime = india({
  day: '2-digit',
  hour: '2-digit',
  hour12: true,
  minute: '2-digit',
  month: 'short',
  year: 'numeric',
});
const dayOnly = india({ day: '2-digit', month: '2-digit', year: 'numeric' });
const at = (value: string) => dateTime.format(new Date(value));
const e = (value: string | null | undefined) => escapeHtml(value ?? '-');
const qty = (value: number) => String(Number(value.toFixed(3)));

export interface DistributionMemo {
  createdByName: string | null;
  items: Array<{ itemName: string; quantity: number }>;
  receiverName: string | null;
  restaurantName: string;
  shift: { name: string | null; openedAt: string; openedByName: string | null } | null;
  transferDate: string;
  transferNumber: string;
}

export function distributionMemoHtml(memo: DistributionMemo): string {
  const shift = memo.shift
    ? [memo.shift.name, memo.shift.openedByName, `opened ${at(memo.shift.openedAt)}`]
        .filter(Boolean)
        .join(' · ')
    : 'Not open yet';
  const fact = (label: string, value: string) =>
    `<tr><td style="width:62%">${label}</td><td class="b">${e(value)}</td></tr>`;

  return `<h1>INVENTORY DISTRIBUTION MEMO</h1>
<table class="grid">
${fact('Distribution reference number', memo.transferNumber)}
${fact('Distributed for (counter/restaurant)', memo.restaurantName)}
${fact('Shift', shift)}
${fact('Distributed to (operator)', memo.receiverName ?? '-')}
${fact('Distributed by', memo.createdByName ?? '-')}
${fact('Distributed at', at(memo.transferDate))}
</table>
<table class="grid"><thead><tr><th style="width:58%">ITEM NAME</th><th>QUANTITY</th></tr></thead><tbody>
${memo.items.map((item) => `<tr><td>${e(item.itemName)}</td><td>${qty(item.quantity)}</td></tr>`).join('')}
</tbody></table>`;
}

const longDateTime = india({
  day: '2-digit',
  hour: '2-digit',
  hour12: true,
  minute: '2-digit',
  month: 'short',
  weekday: 'short',
  year: 'numeric',
});

/**
 * The old app's handover sheet (the user's SHIFT-261026-0465.pdf, 2026-12-17). The last column is
 * Return for a shift closed for the day, Transfer for one handed to the next shift (2026-12-29).
 */
export function shiftHandoverHtml(report: ShiftHandover): string {
  const columns = [
    'Item Name',
    'Received',
    'POS Sale',
    'Online Sale',
    'Total Sale',
    'Closing',
    'Wastage',
    report.reviewNeeded ? 'Return' : 'Transfer',
  ];
  const rows = report.rows
    .map(
      (row) =>
        `<tr><td>${e(row.itemName)}</td>${[
          row.received,
          row.posSale,
          row.onlineSale,
          row.totalSale,
          row.closing,
          row.wastage,
          row.returned,
        ]
          .map((value) => `<td>${qty(value)}</td>`)
          .join('')}</tr>`,
    )
    .join('');

  return `<h1>SHIFT HANDOVER</h1>
<table class="grid"><tr>
<td>${e(report.restaurantName)}</td>
<td colspan="3">#${e(report.shiftNumber)}</td>
<td colspan="2">${dayOnly.format(new Date(report.openedAt))}</td>
<td colspan="2">${e(report.operatorName)}</td>
</tr>
<tr>${columns.map((c) => `<th>${c}</th>`).join('')}</tr>
${rows || `<tr><td colspan="${columns.length}">No ready-made items in this shift.</td></tr>`}</table>
<div class="sign">
<div><p>Reviewed At</p><p class="b">${report.reviewedAt ? e(longDateTime.format(new Date(report.reviewedAt))) : 'Not reviewed yet'}</p></div>
<div style="text-align:right"><p>Reviewed By</p><p class="b">${e(report.reviewedByName)}</p></div>
</div>`;
}

/** A reviewed return to the store, on the handover's sheet: its MRP items batch by batch. */
export function storeReturnHtml(transfer: Transfer): string {
  const sheet = new Map(transfer.returnSheet?.rows.map((row) => [row.lineId, row]));
  const columns = [
    'Item Name',
    'Received',
    'POS Sale',
    'Online Sale',
    'Total Sale',
    'Closing',
    'Sent Back',
    'Wastage',
    'To Store',
  ];
  const rows = transfer.lines
    .map((line) => {
      const row = sheet.get(line.id);
      const cells = [
        row?.received ?? 0,
        row?.posSale ?? 0,
        row?.onlineSale ?? 0,
        (row?.posSale ?? 0) + (row?.onlineSale ?? 0),
        row?.closing ?? 0,
        line.sentQty,
        line.wastedQty,
        line.acceptedQty - line.wastedQty,
      ];
      const batch = `Batch ${e(line.batchNumber)}${line.expiryDate ? `, exp ${dayOnly.format(new Date(line.expiryDate))}` : ''}`;
      return `<tr><td>${e(line.item.itemName)}<br>${batch}</td>${cells.map((value) => `<td>${qty(value)}</td>`).join('')}</tr>`;
    })
    .join('');

  return `<h1>RETURN TO STORE</h1>
<table class="grid"><tr>
<td>${e(transfer.returnSheet?.restaurantName)}</td>
<td colspan="3">#${e(transfer.transferNumber)}</td>
<td colspan="2">${dayOnly.format(new Date(transfer.transferDate))}</td>
<td colspan="3">${e(transfer.createdByName)}</td>
</tr>
<tr>${columns.map((c) => `<th>${c}</th>`).join('')}</tr>
${rows}</table>
<div class="sign">
<div><p>Reviewed At</p><p class="b">${transfer.acknowledgedAt ? e(longDateTime.format(new Date(transfer.acknowledgedAt))) : 'Not reviewed yet'}</p></div>
<div style="text-align:right"><p>Reviewed By</p><p class="b">${e(transfer.returnSheet?.reviewedByName)}</p></div>
</div>`;
}

export const printStoreReturn = (transfer: Transfer) =>
  printHtml(transfer.transferNumber, storeReturnHtml(transfer), sheetCss);

export const printDistributionMemo = (memo: DistributionMemo) =>
  printHtml(`Distribution memo ${memo.transferNumber}`, distributionMemoHtml(memo), sheetCss);

// Titled by its number, so Save as PDF names the file as the old app did (SHIFT-261026-0465.pdf).
export const printShiftHandover = (report: ShiftHandover) =>
  printHtml(report.shiftNumber, shiftHandoverHtml(report), sheetCss);
