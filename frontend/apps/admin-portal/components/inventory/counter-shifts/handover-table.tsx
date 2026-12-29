'use client';

import type { ShiftHandover } from '@aahar/api-client';
import { tableStyles } from '@/components/design-system';
import { Input } from '@/components/ui';
import { organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';

type Row = ShiftHandover['rows'][number];

const dayOnly = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
});
const qty = (value: number) => String(Number(value.toFixed(3)));

/** One shift's handover sheet and sessions: every button of a shift reads this one request. */
export const handoverQuery = (id: string) => ({
  queryFn: async () => (await organizationApi.getShiftHandover(id)).data,
  queryKey: queryKeys.stockLedgers('counter-shift', id),
});

/** The wastage typed for an item: at least what was written off already, at most what is left. */
export function wastageOf(row: Row, typed: string | undefined): number | null {
  if (typed === undefined) return row.wastage;
  const value = Number(typed);
  const valid =
    /^\d+(\.\d{1,3})?$/.test(typed.trim()) &&
    value >= row.wastage &&
    value <= Number((row.wastage + row.left).toFixed(3));
  return valid ? value : null;
}

const columns: Array<[string, (row: Row) => number]> = [
  ['Received', (row) => row.received],
  ['POS sale', (row) => row.posSale],
  ['Online sale', (row) => row.onlineSale],
  ['Total sale', (row) => row.totalSale],
  ['Closing', (row) => row.closing],
];

/**
 * The shift handover sheet, as the user's old app. The last column is Transfer when the stock goes
 * to the next shift, Return when it goes back to the kitchen (closed for the day). With
 * `onWastage`, the wastage is typed in and the return follows it.
 */
export function HandoverTable({
  lastColumn,
  onWastage,
  sheet,
  typed = {},
}: Readonly<{
  lastColumn: 'Return' | 'Transfer';
  onWastage?: (itemId: string, value: string) => void;
  sheet: ShiftHandover;
  typed?: Readonly<Record<string, string>>;
}>) {
  const cell = cn(tableStyles.td, tableStyles.num, 'text-right');

  return (
    <div className="overflow-x-auto">
      <table className={cn(tableStyles.table, 'min-w-[640px] border border-ds-border')}>
        <thead className={tableStyles.head}>
          <tr className="bg-ds-subtle text-left text-[13px] font-semibold text-ds-text normal-case">
            <td className={tableStyles.td}>{sheet.restaurantName}</td>
            <td className={cn(tableStyles.td, 'whitespace-nowrap')} colSpan={2}>
              #{sheet.shiftNumber}
            </td>
            <td className={tableStyles.td} colSpan={2}>
              {dayOnly.format(new Date(sheet.openedAt))}
            </td>
            <td className={tableStyles.td} colSpan={3}>
              {sheet.operatorName ?? '-'}
            </td>
          </tr>
          <tr>
            <th className={tableStyles.th}>Item name</th>
            {[...columns.map(([label]) => label), 'Wastage', lastColumn].map((label) => (
              <th className={cn(tableStyles.th, 'text-right')} key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.length === 0 ? (
            <tr>
              <td className={cn(tableStyles.td, 'text-ds-muted')} colSpan={8}>
                No ready-made items in this shift.
              </td>
            </tr>
          ) : (
            sheet.rows.map((row) => {
              const wastage = wastageOf(row, typed[row.itemId]);
              return (
                <tr className={tableStyles.row} key={row.itemId}>
                  <td className={cn(tableStyles.td, tableStyles.title)}>{row.itemName}</td>
                  {columns.map(([label, value]) => (
                    <td className={cell} key={label}>
                      {qty(value(row))}
                    </td>
                  ))}
                  <td className={cell}>
                    {onWastage ? (
                      <Input
                        aria-invalid={wastage === null}
                        aria-label={`Wastage of ${row.itemName}`}
                        className="ml-auto h-8 w-20 text-right"
                        inputMode="decimal"
                        onChange={(event) => onWastage(row.itemId, event.target.value)}
                        value={typed[row.itemId] ?? qty(row.wastage)}
                      />
                    ) : (
                      qty(row.wastage)
                    )}
                  </td>
                  <td className={cell}>
                    {wastage === null ? '-' : qty(row.returned - (wastage - row.wastage))}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
