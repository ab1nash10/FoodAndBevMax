'use client';

import type { TransferLine } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { tableStyles } from '@/components/design-system';
import { formatDateOnly } from '@/components/inventory/shared/utils';
import { QueryState } from '@/components/location-empty-states';
import { useToast } from '@/components/toast-provider';
import { Input } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { transferDetailQuery } from '@/lib/detail-queries';
import { printStoreReturn } from '@/lib/inventory-prints';
import { invalidateTransferQueries } from '@/lib/query-invalidation';
import { cn } from '@/lib/utils';

const stamp = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  hour: '2-digit',
  hour12: true,
  minute: '2-digit',
  month: 'short',
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
});
const round = (value: number) => Number(value.toFixed(3));

/** The wastage typed for a batch: none by default, at most what was sent back. Null: not valid. */
export function wastageOf(line: TransferLine, typed: string | undefined): number | null {
  if (typed === undefined) return line.wastedQty;
  const value = Number(typed);

  return /^\d+(\.\d{1,3})?$/.test(typed.trim()) && value <= line.sentQty ? value : null;
}

/**
 * A till's return to the store, on the Counter shifts sheet for its MRP items (the user,
 * 2026-12-29). With `canReview`, a waiting one takes the wastage of each batch and is approved:
 * the wastage is written off and the rest goes into the store's stock.
 */
export function ReturnSheet({
  canReview = false,
  id,
  onClose,
}: Readonly<{ canReview?: boolean; id: string | null; onClose: () => void }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const query = useQuery({ ...transferDetailQuery(id ?? ''), enabled: Boolean(id) });
  const transfer = id ? query.data : undefined;
  const isWaiting = transfer?.status === 'PENDING_ACKNOWLEDGEMENT';
  const isReviewed = transfer?.status === 'ACKNOWLEDGED';
  const reviewing = canReview && isWaiting;
  const sheet = new Map(transfer?.returnSheet?.rows.map((row) => [row.lineId, row]));
  const lines = (transfer?.lines ?? []).map((line) => ({
    line,
    wastage: wastageOf(line, typed[line.id]),
  }));
  const wrong = lines.find((entry) => entry.wastage === null)?.line;
  const close = () => {
    setTyped({});
    onClose();
  };
  const approve = useMutation({
    mutationFn: () =>
      organizationApi.createTransferAcknowledgement({
        items: lines.map(({ line, wastage }) => ({
          acceptedQty: line.sentQty,
          rejectedQty: 0,
          transferLineId: line.id,
          wastedQty: wastage ?? 0,
        })),
        transferId: transfer!.id,
      }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Return was not approved',
        variant: 'error',
      });
      // It may have been taken back, or reviewed by someone else: show it as it is now.
      void query.refetch();
    },
    onSuccess() {
      invalidateTransferQueries(queryClient);
      setTyped({});
      showToast({
        description: `${transfer!.transferNumber} is in the store’s stock, less its wastage.`,
        title: 'Return approved',
        variant: 'success',
      });
    },
  });
  const cell = cn(tableStyles.td, tableStyles.num, 'text-right');

  return (
    <Modal
      footer={
        reviewing ? (
          <Button disabled={approve.isPending || Boolean(wrong)} onClick={() => approve.mutate()}>
            {approve.isPending ? (
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
            )}
            Approve return
          </Button>
        ) : (
          <span title={isReviewed ? undefined : 'Available once the store has reviewed it'}>
            <Button disabled={!isReviewed} onClick={() => transfer && printStoreReturn(transfer)}>
              <Download aria-hidden="true" className="h-4 w-4" />
              Download return
            </Button>
          </span>
        )
      }
      onClose={close}
      open={Boolean(id)}
      title={
        transfer
          ? `${reviewing ? 'Review return' : 'Return to store'} - #${transfer.transferNumber}`
          : 'Return to store'
      }
    >
      {transfer ? (
        <div className="space-y-5">
          <div className="overflow-x-auto">
            <table
              className={cn(
                tableStyles.table, // Nine columns in the dialog's width, so Wastage is never scrolled out of sight.
                'min-w-[600px] border border-ds-border [&_td]:px-2 [&_th]:px-2',
              )}
            >
              <thead className={tableStyles.head}>
                <tr className="bg-ds-subtle text-left text-[13px] font-semibold text-ds-text normal-case">
                  <td className={tableStyles.td}>{transfer.returnSheet?.restaurantName ?? '-'}</td>
                  <td className={cn(tableStyles.td, 'whitespace-nowrap')} colSpan={3}>
                    {stamp.format(new Date(transfer.transferDate))}
                  </td>
                  <td className={tableStyles.td} colSpan={5}>
                    {transfer.createdByName ?? '-'}
                  </td>
                </tr>
                <tr>
                  <th className={tableStyles.th}>Item name</th>
                  {[
                    'Received',
                    'POS sale',
                    'Online sale',
                    'Total sale',
                    'Closing',
                    'Sent back',
                    'Wastage',
                    'To store',
                  ].map((label) => (
                    <th className={cn(tableStyles.th, 'text-right')} key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map(({ line, wastage }) => {
                  const row = sheet.get(line.id);
                  const kept = isReviewed ? line.acceptedQty : line.sentQty;
                  return (
                    <tr className={tableStyles.row} key={line.id}>
                      <td className={tableStyles.td}>
                        <span className={cn('block', tableStyles.title)}>{line.item.itemName}</span>
                        <span className="block text-xs text-ds-muted">
                          <span className="font-mono">{line.batchNumber ?? 'No batch'}</span>
                          {line.expiryDate ? ` · exp ${formatDateOnly(line.expiryDate)}` : null}
                        </span>
                      </td>
                      {[
                        row?.received,
                        row?.posSale,
                        row?.onlineSale,
                        row ? row.posSale + row.onlineSale : undefined,
                        row?.closing,
                        line.sentQty,
                      ].map((value, index) => (
                        <td className={cell} key={index}>
                          {value === undefined ? '-' : round(value)}
                        </td>
                      ))}
                      <td className={cell}>
                        {reviewing ? (
                          <Input
                            aria-invalid={wastage === null}
                            aria-label={`Wastage of ${line.item.itemName}, batch ${line.batchNumber ?? 'none'}`}
                            className="ml-auto h-8 w-16 text-right"
                            disabled={approve.isPending}
                            inputMode="decimal"
                            onChange={(event) =>
                              setTyped((current) => ({ ...current, [line.id]: event.target.value }))
                            }
                            value={typed[line.id] ?? '0'}
                          />
                        ) : isReviewed ? (
                          round(line.wastedQty)
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className={cell}>
                        {wastage === null || !(reviewing || isReviewed)
                          ? '-'
                          : round(kept - wastage)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {reviewing && wrong ? (
            <p className="text-[13px] font-medium text-ds-status-bad-fg" role="alert">
              {`Wastage of ${wrong.item.itemName} must be from 0 to ${round(wrong.sentQty)}.`}
            </p>
          ) : null}
          {reviewing ? (
            <p className="text-[13px] text-ds-muted">
              Approving writes the wastage off and puts the rest into the store’s stock.
            </p>
          ) : null}
          <div className="flex justify-between gap-4 text-[13px]">
            <div>
              <p className="text-ds-muted">Reviewed at</p>
              <p className="font-semibold text-ds-text">
                {transfer.acknowledgedAt
                  ? stamp.format(new Date(transfer.acknowledgedAt))
                  : 'Not reviewed yet'}
              </p>
            </div>
            <div className="text-right">
              <p className="text-ds-muted">Reviewed by</p>
              <p className="font-semibold text-ds-text">
                {transfer.returnSheet?.reviewedByName ?? '-'}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <table className="w-full">
          <tbody>
            <QueryState
              atLocation={false}
              colSpan={1}
              error={query.error}
              isError={query.isError}
              isLoading={query.isLoading}
              label="return"
            />
          </tbody>
        </table>
      )}
    </Modal>
  );
}
