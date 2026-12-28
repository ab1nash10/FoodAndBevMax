'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, PackageCheck } from 'lucide-react';
import { useState } from 'react';
import type { Transfer } from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader, ListPager, StatusChip, tableStyles } from '@/components/design-system';
import { formatDateOnly, formatQuantity, plural } from '@/components/inventory/shared/utils';
import { useLocationNames } from '@/components/inventory/use-locations';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { QueryState } from '@/components/location-empty-states';
import {
  CounterPicker,
  formatDateTime,
  NoCounter,
  usePosCounter,
  useWaitingTransfers,
} from '@/components/point-of-sale/shared';
import { useToast } from '@/components/toast-provider';
import { Panel } from '@/components/ui';
import { Textarea } from '@/components/organization/shared/form-controls';
import { Modal, SegmentedControl } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { invalidateTransferQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

type ReceiveView = 'ACKNOWLEDGED' | 'PENDING_ACKNOWLEDGEMENT';

/**
 * Transfers sent to this counter, and leftovers sent to its restaurant: the ones waiting to be
 * checked in, and those already in. The only place stock is acknowledged (the user, 2026-12-23).
 */
export function ReceiveInventoryPageClient() {
  const { currentUser, hasPermission, roles } = useAuth();
  // Stock distributed to an operator is theirs alone to receive; a Super Admin sees it all.
  const forReceiverId = roles.includes('Super Admin') ? undefined : currentUser?.id;
  const locationName = useLocationNames(hasPermission);
  const { counter, counters, query: countersQuery, setCounterId } = usePosCounter();
  const { waitingAt } = useWaitingTransfers();
  const [view, setView] = useUrlParam<ReceiveView>('view', 'PENDING_ACKNOWLEDGEMENT', [
    'ACKNOWLEDGED',
    'PENDING_ACKNOWLEDGEMENT',
  ]);
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const [receiving, setReceiving] = useState<Transfer | null>(null);
  const [viewing, setViewing] = useState<Transfer | null>(null);
  // As the server: a cashier receives at the counter, restaurant staff another one's leftovers.
  const canReceive = (transfer: Transfer) =>
    hasPermission('TRANSFER_ACKNOWLEDGE') ||
    (transfer.destinationType === 'COUNTER' && hasPermission('COUNTER_STOCK_RECEIVE')) ||
    (transfer.sourceType === 'RESTAURANT' && hasPermission('RESTAURANT_TRANSFER_RECEIVE'));
  const counterId = counter?.id;

  const transfersQuery = useQuery({
    enabled: Boolean(counterId),
    queryFn: async () =>
      (
        await organizationApi.listTransfers({
          destinationId: [counter!.id, counter!.restaurantId],
          destinationType: ['COUNTER', 'RESTAURANT'],
          forReceiverId,
          limit,
          page,
          sortBy: 'transferDate',
          sortOrder: view === 'PENDING_ACKNOWLEDGEMENT' ? 'asc' : 'desc',
          status: view,
        })
      ).data,
    queryKey: queryKeys.transfers('counter', counterId, view, page, limit, forReceiverId),
  });
  const items = transfersQuery.data?.items ?? [];
  const meta = transfersQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={
          <CounterPicker
            counter={counter}
            counters={counters}
            onChange={(id) => {
              setCounterId(id);
              setPage(1);
            }}
            waitingAt={waitingAt}
          />
        }
        count={transfersQuery.data?.meta.total}
        description="Check in stock sent to this counter. Accept all of a transfer, or reject all of it and it goes back."
        title="Receive inventory"
      />
      {counter ? (
        <Panel aria-label="Transfers to this counter" className="overflow-hidden" role="region">
          <ListToolbar>
            <SegmentedControl<ReceiveView>
              className="flex-none! sm:w-72"
              label="Show"
              onChange={(value) => {
                setView(value);
                setPage(1);
              }}
              options={[
                { label: 'Waiting', value: 'PENDING_ACKNOWLEDGEMENT' },
                { label: 'Received', value: 'ACKNOWLEDGED' },
              ]}
              value={view}
            />
            <RefreshButton onClick={() => void transfersQuery.refetch()} />
          </ListToolbar>
          <div className="overflow-x-auto">
            <table className={cn(tableStyles.table, 'phone-cards sm:min-w-[1000px] table-fixed')}>
              <thead className={tableStyles.head}>
                <tr>
                  <th className={cn(tableStyles.th, 'w-[14%]')}>Reference no</th>
                  <th className={cn(tableStyles.th, 'w-[14%]')}>From</th>
                  <th className={cn(tableStyles.th, 'w-[20%]')}>Status</th>
                  <th className={cn(tableStyles.th, 'w-[12%]')}>Distributed by</th>
                  <th className={cn(tableStyles.th, 'w-[14%]')}>Distributed at</th>
                  <th className={cn(tableStyles.th, 'w-[26%]')} />
                </tr>
              </thead>
              <tbody>
                {items.length > 0 ? (
                  items.map((transfer) => (
                    <tr
                      className="border-t border-ds-divider"
                      data-record-id={transfer.id}
                      key={transfer.id}
                    >
                      <td className={tableStyles.td}>
                        <p className={cn('truncate font-mono', tableStyles.title)}>
                          {transfer.transferNumber}
                        </p>
                        <p className="truncate text-[12px] text-ds-muted">
                          {plural(transfer.lines.length, 'line')}
                        </p>
                      </td>
                      <td className={cn(tableStyles.td, 'truncate text-ds-text-2')}>
                        {locationName(transfer.sourceType, transfer.sourceId)}
                      </td>
                      <td className={tableStyles.td}>
                        {transfer.status === 'ACKNOWLEDGED' ? (
                          <span className="text-[12.5px] font-medium text-ds-status-ok-fg italic">
                            Acknowledged at{' '}
                            {formatDateTime(transfer.acknowledgedAt ?? transfer.updatedAt)}
                          </span>
                        ) : transfer.status === 'PENDING_ACKNOWLEDGEMENT' ? (
                          <span className="text-[12.5px] text-ds-status-pending-fg">
                            Waiting since {formatDateTime(transfer.transferDate)}
                          </span>
                        ) : (
                          <StatusChip status={transfer.status} />
                        )}
                      </td>
                      <td className={cn(tableStyles.td, 'truncate text-ds-text-2')}>
                        {transfer.createdByName ?? '—'}
                      </td>
                      <td className={cn(tableStyles.td, 'text-ds-text-3')}>
                        {formatDateTime(transfer.transferDate)}
                      </td>
                      <td className={cn(tableStyles.td, 'text-right')}>
                        <span className="flex justify-end gap-2">
                          <Button
                            onClick={() => setViewing(transfer)}
                            type="button"
                            variant="outline"
                          >
                            View items
                          </Button>
                          {transfer.status === 'PENDING_ACKNOWLEDGEMENT' && canReceive(transfer) ? (
                            <Button onClick={() => setReceiving(transfer)} type="button">
                              Receive
                            </Button>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <QueryState
                    atLocation={false}
                    colSpan={6}
                    error={transfersQuery.error}
                    hint={
                      view === 'PENDING_ACKNOWLEDGEMENT'
                        ? 'Nothing is on its way. Stock is sent to a counter from Store → Transfers.'
                        : 'Transfers this counter has checked in show here.'
                    }
                    isError={transfersQuery.isError}
                    isLoading={transfersQuery.isLoading}
                    label={
                      view === 'PENDING_ACKNOWLEDGEMENT'
                        ? 'transfers waiting'
                        : 'received transfers'
                    }
                  />
                )}
              </tbody>
            </table>
          </div>
          <ListPager
            onLimitChange={setLimit}
            limit={meta.limit}
            noun="transfer"
            onPageChange={setPage}
            page={meta.page}
            total={meta.total}
            totalPages={meta.totalPages}
          />
        </Panel>
      ) : (
        <NoCounter isLoading={countersQuery.isLoading} />
      )}
      <ReceivePanel
        onClose={() => setReceiving(null)}
        // Accepted: straight to what came in (the user, 2026-12-24).
        onReceived={() => {
          setView('ACKNOWLEDGED');
          setPage(1);
        }}
        transfer={receiving}
      />
      <ItemsPanel onClose={() => setViewing(null)} transfer={viewing} />
    </section>
  );
}

/** Read-only: what a transfer carried, and how much of it was accepted. */
function ItemsPanel({
  onClose,
  transfer,
}: Readonly<{ onClose: () => void; transfer: Transfer | null }>) {
  const isReceived = transfer?.status === 'ACKNOWLEDGED';

  return (
    <Modal
      description={transfer ? `Distributed ${formatDateTime(transfer.transferDate)}` : undefined}
      onClose={onClose}
      open={transfer !== null}
      side
      title={transfer ? `Items in ${transfer.transferNumber}` : 'Items'}
    >
      <table className={cn(tableStyles.table, 'table-fixed')}>
        <thead className={tableStyles.head}>
          <tr>
            <th className={cn(tableStyles.th, 'w-[40%] px-2')}>Item</th>
            <th className={cn(tableStyles.th, 'w-[20%] px-2 text-right')}>Sent</th>
            <th className={cn(tableStyles.th, 'w-[20%] px-2 text-right')}>Accepted</th>
            <th className={cn(tableStyles.th, 'w-[20%] px-2 text-right')}>Rejected</th>
          </tr>
        </thead>
        <tbody>
          {(transfer?.lines ?? []).map((line) => (
            <tr className="border-t border-ds-divider" key={line.id}>
              <td className={cn(tableStyles.td, 'px-2')}>
                <p className={cn('truncate', tableStyles.title)}>{line.item.itemName}</p>
                <p className="truncate text-xs text-ds-muted">
                  <span className="font-mono">{line.batchNumber ?? 'No batch'}</span>
                  {line.expiryDate ? ` · exp ${formatDateOnly(line.expiryDate)}` : null}
                </p>
                {line.rejectionReason ? (
                  <p className="text-xs text-ds-status-bad-fg">{line.rejectionReason}</p>
                ) : null}
              </td>
              <td className={cn(tableStyles.td, tableStyles.num, 'px-2 text-right')}>
                {formatQuantity(line.sentQty)}
              </td>
              <td
                className={cn(
                  tableStyles.td,
                  tableStyles.num,
                  'px-2 text-right',
                  isReceived ? 'text-ds-status-ok-fg' : 'text-ds-muted',
                )}
              >
                {isReceived ? formatQuantity(line.acceptedQty) : '—'}
              </td>
              <td
                className={cn(
                  tableStyles.td,
                  tableStyles.num,
                  'px-2 text-right',
                  line.rejectedQty > 0 ? 'text-ds-status-bad-fg' : 'text-ds-muted',
                )}
              >
                {isReceived ? formatQuantity(line.rejectedQty) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

/** What was sent, to accept whole or reject whole with a reason; nothing in between. */
function ReceivePanel({
  onClose,
  onReceived,
  transfer,
}: Readonly<{ onClose: () => void; onReceived: () => void; transfer: Transfer | null }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [isRejecting, setIsRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [triedReject, setTriedReject] = useState(false);
  const [openFor, setOpenFor] = useState<string | null>(null);

  // Start fresh each time a transfer is opened.
  if (openFor !== (transfer?.id ?? null)) {
    setOpenFor(transfer?.id ?? null);
    setIsRejecting(false);
    setReason('');
    setTriedReject(false);
  }

  const receive = useMutation({
    mutationFn: ({ accept }: { accept: boolean }) =>
      organizationApi.createTransferAcknowledgement({
        items: transfer!.lines.map((line) => ({
          acceptedQty: accept ? line.sentQty : 0,
          batchNumber: line.batchNumber ?? undefined,
          expiryDate: line.expiryDate ?? undefined,
          itemId: line.itemId,
          rejectedQty: accept ? 0 : line.sentQty,
          rejectionReason: accept ? undefined : reason.trim(),
          sentQty: line.sentQty,
          transferLineId: line.id,
        })),
        transferId: transfer!.id,
      }),
    onError: (error, { accept }) =>
      showToast({
        description: getApiErrorMessage(error),
        title: accept ? 'Stock was not received' : 'Stock was not rejected',
        variant: 'error',
      }),
    onSuccess: (_response, { accept }) => {
      invalidateTransferQueries(queryClient);
      showToast({
        description: accept
          ? `${transfer!.transferNumber} is now in stock.`
          : `All of ${transfer!.transferNumber} went back to where it came from.`,
        recordId: transfer!.id,
        title: accept ? 'Stock received' : 'Stock rejected',
        variant: 'success',
      });
      if (accept) onReceived();
      onClose();
    },
  });

  function reject() {
    setTriedReject(true);
    if (reason.trim()) receive.mutate({ accept: false });
  }

  const spinner = <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />;

  return (
    <Modal
      description={transfer ? `Sent ${formatDateTime(transfer.transferDate)}` : undefined}
      footer={
        <div className="flex flex-wrap gap-3">
          {isRejecting ? (
            <>
              <Button
                className="bg-[#d92d20] text-white shadow-none hover:bg-[#b42318]"
                disabled={receive.isPending}
                onClick={reject}
                type="button"
              >
                {receive.isPending ? spinner : null}
                Reject all and send back
              </Button>
              <Button
                disabled={receive.isPending}
                onClick={() => setIsRejecting(false)}
                type="button"
                variant="outline"
              >
                Back
              </Button>
            </>
          ) : (
            <>
              <Button
                disabled={receive.isPending}
                onClick={() => receive.mutate({ accept: true })}
                type="button"
              >
                {receive.isPending ? (
                  spinner
                ) : (
                  <PackageCheck aria-hidden="true" className="h-4 w-4" />
                )}
                Accept all
              </Button>
              <Button
                className="text-ds-status-bad-fg hover:text-ds-status-bad-fg"
                disabled={receive.isPending}
                onClick={() => setIsRejecting(true)}
                type="button"
                variant="outline"
              >
                Reject all
              </Button>
            </>
          )}
        </div>
      }
      onClose={onClose}
      open={transfer !== null}
      side
      title={transfer ? `Receive ${transfer.transferNumber}` : 'Receive'}
    >
      <ul className="divide-y divide-ds-divider">
        {(transfer?.lines ?? []).map((line) => (
          <li className="flex items-start justify-between gap-3 py-3.5" key={line.id}>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ds-text">{line.item.itemName}</p>
              <p className="truncate text-xs text-ds-muted">
                <span className="font-mono">{line.batchNumber ?? line.item.itemCode}</span>
                {line.expiryDate ? ` · exp ${formatDateOnly(line.expiryDate)}` : null}
              </p>
            </div>
            <span className="shrink-0 text-right text-xs text-ds-muted">
              Sent
              <span className="block font-mono text-sm font-semibold text-ds-text">
                {formatQuantity(line.sentQty)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {isRejecting ? (
        <label className="mt-3 flex flex-col gap-1.5 text-xs font-semibold text-ds-text-2">
          Why is it all sent back?
          <Textarea
            aria-describedby={triedReject && !reason.trim() ? 'reject-reason-error' : undefined}
            aria-invalid={triedReject && !reason.trim() ? true : undefined}
            autoFocus
            className="min-h-20 font-normal"
            maxLength={200}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. Damaged in transit"
            value={reason}
          />
          {triedReject && !reason.trim() ? (
            <span className="text-ds-status-bad-fg" id="reject-reason-error" role="alert">
              Say why it is sent back.
            </span>
          ) : null}
        </label>
      ) : (
        <p className="mt-3 text-xs text-ds-muted">
          Something missing or damaged? Reject the whole transfer, and the sender sends it again.
        </p>
      )}
    </Modal>
  );
}
