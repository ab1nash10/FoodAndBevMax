'use client';

import type { PosCounter } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, PackageMinus } from 'lucide-react';
import { useState } from 'react';
import { useConfirm } from '@/components/confirm-provider';
import { DataTable } from '@/components/data-table';
import { AppPageHeader, ListPager, tableStyles } from '@/components/design-system';
import { ReturnSheet } from '@/components/inventory/returns/return-sheet';
import {
  formatDateOnly,
  formatQuantity,
  plural,
  toDateOnlyValue,
  useStores,
} from '@/components/inventory/shared/utils';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { QueryState } from '@/components/location-empty-states';
import {
  CounterPicker,
  formatDateTime,
  NoCounter,
  usePosCounter,
} from '@/components/point-of-sale/shared';
import { useToast } from '@/components/toast-provider';
import { Input, Panel } from '@/components/ui';
import { FilterSearch, SegmentedControl } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { useListLimit } from '@/lib/list-limit';
import { invalidateTransferQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

type View = 'NEW' | 'SENT';

/**
 * POS → Return to store (the user, 2026-12-29): the operator sends this counter's MRP stock back,
 * batch by batch. It leaves the counter at once and waits for the store to review it (Store →
 * Return from store).
 */
export function TillReturnPageClient() {
  const { counter, counters, query, setCounterId } = usePosCounter();
  const [view, setView] = useUrlParam<View>('view', 'NEW', ['NEW', 'SENT']);
  const show = (
    <SegmentedControl<View>
      className="flex-none! sm:w-72"
      label="Show"
      onChange={setView}
      options={[
        { label: 'New return', value: 'NEW' },
        { label: 'Sent returns', value: 'SENT' },
      ]}
      value={view}
    />
  );

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={<CounterPicker counter={counter} counters={counters} onChange={setCounterId} />}
        description="Send MRP items back to the store. The store reviews what it gets."
        title="Return to store"
      />
      {!counter ? (
        <NoCounter isLoading={query.isLoading} />
      ) : view === 'NEW' ? (
        <NewReturn counter={counter} key={counter.id} onSent={() => setView('SENT')} show={show} />
      ) : (
        <SentReturns counter={counter} key={counter.id} show={show} />
      )}
    </section>
  );
}

function NewReturn({
  counter,
  onSent,
  show,
}: Readonly<{ counter: PosCounter; onSent: () => void; show: React.ReactNode }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  // The till's expired list links here with expired=1: every expired batch goes back in full.
  const [expired] = useUrlParam('expired');
  const [search, setSearch] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const stores = useStores(counter.hospitalId);
  const store =
    stores.data?.find((entry) => entry.storeName.trim().toLowerCase() === 'main store') ??
    (stores.data?.length === 1 ? stores.data[0] : undefined);
  // ponytail: first 100 batches, oldest expiry first; page it if a counter ever holds more.
  const stockQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listCounterStock({
          itemType: 'MRP',
          limit: 100,
          locationId: counter.id,
          sortBy: 'expiryDate',
          sortOrder: 'asc',
        })
      ).data.items.filter((stock) => stock.availableQty > 0),
    queryKey: queryKeys.counterStock('return', counter.id),
  });
  const rows = (stockQuery.data ?? []).map((stock) => {
    const raw =
      quantities[stock.id] ??
      (expired === '1' && stock.status === 'EXPIRED' ? String(stock.availableQty) : '');
    const quantity = Number(raw);
    const error =
      raw === ''
        ? null
        : !/^\d+(\.\d{1,3})?$/.test(raw.trim()) || quantity <= 0
          ? 'Enter a quantity above 0, or clear the box.'
          : quantity > stock.availableQty
            ? `Only ${formatQuantity(stock.availableQty)} of this batch here.`
            : null;
    return { error, quantity, raw, stock };
  });
  const needle = search.trim().toLowerCase();
  const shown = rows.filter(
    ({ stock }) =>
      !needle ||
      [stock.item.itemName, stock.item.itemCode, stock.batchNumber ?? ''].some((text) =>
        text.toLowerCase().includes(needle),
      ),
  );
  const picked = rows.filter((row) => row.raw !== '');
  const total = Number(picked.reduce((sum, row) => sum + (row.quantity || 0), 0).toFixed(3));
  const send = useMutation({
    mutationFn: async () => {
      const draft = (
        await organizationApi.createTransfer({
          destinationId: store!.id,
          destinationType: 'STORE',
          hospitalId: counter.hospitalId,
          items: picked.map(({ quantity, stock }) => ({
            batchNumber: stock.batchNumber ?? '',
            expiryDate: toDateOnlyValue(stock.expiryDate),
            itemId: stock.itemId,
            sentQty: quantity,
          })),
          sourceId: counter.id,
          sourceType: 'COUNTER',
          transferDate: new Date().toISOString(),
        })
      ).data;
      try {
        return (await organizationApi.dispatchTransfer(draft.id)).data;
      } catch (error) {
        // Nothing is left half sent: its stock is (back) at the counter, to send again.
        await organizationApi.cancelTransfer(draft.id).catch(() => undefined);
        throw error;
      }
    },
    onError(error) {
      invalidateTransferQueries(queryClient);
      showToast({
        description: getApiErrorMessage(error),
        title: 'Return was not sent',
        variant: 'error',
      });
    },
    onSuccess(sent) {
      invalidateTransferQueries(queryClient);
      showToast({
        description: `${sent.transferNumber} waits for the store to review it.`,
        title: 'Return sent to the store',
        variant: 'success',
      });
      onSent();
    },
  });
  const noStore = stores.isSuccess && !store;

  return (
    <Panel aria-label="MRP stock at this counter" className="overflow-hidden" role="region">
      <ListToolbar>
        <FilterSearch
          label="Search stock"
          onChange={setSearch}
          placeholder="Item or batch"
          value={search}
        />
        {show}
        <Button
          disabled={send.isPending || shown.length === 0}
          onClick={() =>
            setQuantities((current) => ({
              ...current,
              ...Object.fromEntries(
                shown.map(({ stock }) => [stock.id, String(stock.availableQty)]),
              ),
            }))
          }
          type="button"
          variant="outline"
        >
          Return all
        </Button>
        <RefreshButton onClick={() => void stockQuery.refetch()} />
      </ListToolbar>
      <DataTable
        className="sm:min-w-[720px]"
        columns={[
          {
            cell: ({ stock }) => (
              <>
                <span className={cn('block', tableStyles.title)}>{stock.item.itemName}</span>
                <span className={tableStyles.code}>{stock.item.itemCode}</span>
              </>
            ),
            header: 'Item',
            key: 'item',
          },
          {
            cell: ({ stock }) => stock.batchNumber ?? '-',
            cellClassName: 'font-mono text-[12.5px]',
            header: 'Batch',
            key: 'batch',
          },
          {
            cell: ({ stock }) => (
              <>
                {formatDateOnly(stock.expiryDate)}
                {stock.status === 'EXPIRED' ? (
                  <span className="block text-xs font-bold text-ds-status-bad-fg">Expired</span>
                ) : null}
              </>
            ),
            header: 'Expiry',
            key: 'expiry',
          },
          {
            align: 'end',
            cell: ({ stock }) => formatQuantity(stock.availableQty),
            cellClassName: tableStyles.num,
            header: 'In stock',
            key: 'stock',
          },
          {
            cell: ({ error, raw, stock }) => (
              <>
                <Input
                  aria-describedby={error ? `return-error-${stock.id}` : undefined}
                  aria-invalid={error ? true : undefined}
                  aria-label={`Return quantity of ${stock.item.itemName}, batch ${stock.batchNumber ?? 'none'}`}
                  className={cn('h-9 w-28', error && 'border-ds-status-bad-fg')}
                  disabled={send.isPending}
                  inputMode="decimal"
                  onChange={(event) =>
                    setQuantities((current) => ({ ...current, [stock.id]: event.target.value }))
                  }
                  placeholder="0"
                  value={raw}
                />
                {error ? (
                  <span
                    className="mt-1 block text-xs font-semibold text-ds-status-bad-fg"
                    id={`return-error-${stock.id}`}
                    role="alert"
                  >
                    {error}
                  </span>
                ) : null}
              </>
            ),
            header: 'Return quantity',
            key: 'quantity',
          },
        ]}
        placeholder={(colSpan) => (
          <QueryState
            atLocation={false}
            colSpan={colSpan}
            error={stockQuery.error}
            hint={needle ? 'Nothing here matches the search.' : 'This counter holds no MRP stock.'}
            isError={stockQuery.isError}
            isLoading={stockQuery.isLoading}
            label="MRP stock"
          />
        )}
        rowKey={({ stock }) => stock.id}
        rows={shown}
      />
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-ds-divider p-4">
        {stores.isError || noStore ? (
          <p className="mr-auto text-[13px] font-medium text-ds-status-bad-fg" role="alert">
            {noStore
              ? 'This location has no Main Store to return to.'
              : getApiErrorMessage(stores.error)}
          </p>
        ) : picked.length > 0 ? (
          <p className="mr-auto text-[13px] text-ds-text-2">
            {`${plural(picked.length, 'batch', 'batches')} · ${formatQuantity(total)} to return`}
          </p>
        ) : null}
        <Button
          disabled={
            send.isPending || !store || picked.length === 0 || picked.some((row) => row.error)
          }
          onClick={() => send.mutate()}
          type="button"
        >
          {send.isPending ? (
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          ) : (
            <PackageMinus aria-hidden="true" className="h-4 w-4" />
          )}
          Send to store
        </Button>
      </div>
    </Panel>
  );
}

function SentReturns({ counter, show }: Readonly<{ counter: PosCounter; show: React.ReactNode }>) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const [viewing, setViewing] = useState<string | null>(null);
  const returnsQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listTransfers({
          destinationType: 'STORE',
          hideCancelled: true,
          limit,
          page,
          sortBy: 'createdAt',
          sortOrder: 'desc',
          sourceId: counter.id,
          sourceType: 'COUNTER',
        })
      ).data,
    queryKey: queryKeys.transfers('till-returns', counter.id, page, limit),
  });
  const takeBack = useMutation({
    mutationFn: async (id: string) => (await organizationApi.cancelTransfer(id)).data,
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Return was not taken back',
        variant: 'error',
      }),
    onSettled: () => invalidateTransferQueries(queryClient),
    onSuccess: (transfer) =>
      showToast({
        description: `The stock of ${transfer.transferNumber} is back at this counter.`,
        title: 'Return taken back',
        variant: 'success',
      }),
  });
  const meta = returnsQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };

  return (
    <Panel aria-label="Returns sent to the store" className="overflow-hidden" role="region">
      <ReturnSheet id={viewing} onClose={() => setViewing(null)} />
      <ListToolbar>
        {show}
        <RefreshButton onClick={() => void returnsQuery.refetch()} />
      </ListToolbar>
      <DataTable
        className="sm:min-w-[820px]"
        columns={[
          {
            cell: (transfer) => (
              <span className={cn('whitespace-nowrap', tableStyles.num, tableStyles.title)}>
                {transfer.transferNumber}
              </span>
            ),
            header: 'Return number',
            key: 'number',
          },
          {
            cell: (transfer) =>
              transfer.status === 'ACKNOWLEDGED' ? (
                <span className="text-ds-status-ok-fg">
                  {`Reviewed ${formatDateTime(transfer.acknowledgedAt ?? transfer.updatedAt)}`}
                </span>
              ) : (
                <span className="text-ds-status-pending-fg">
                  {transfer.status === 'DRAFT' ? 'Not sent' : 'Waiting for the store'}
                </span>
              ),
            header: 'Status',
            key: 'status',
          },
          {
            cell: (transfer) =>
              `${plural(transfer.lines.length, 'batch', 'batches')} · ${formatQuantity(
                transfer.lines.reduce((sum, line) => sum + line.sentQty, 0),
              )}`,
            header: 'Quantity',
            key: 'quantity',
          },
          { cell: (transfer) => transfer.createdByName ?? '-', header: 'Sent by', key: 'by' },
          {
            cell: (transfer) => formatDateTime(transfer.transferDate),
            cellClassName: 'whitespace-nowrap',
            header: 'Sent at',
            key: 'sent',
          },
          {
            cell: (transfer) => (
              <span className="flex flex-wrap gap-2">
                <Button onClick={() => setViewing(transfer.id)} size="sm" variant="outline">
                  View return
                </Button>
                {transfer.status === 'ACKNOWLEDGED' ? null : (
                  <Button
                    disabled={takeBack.isPending}
                    onClick={() =>
                      void confirm({
                        confirmLabel: 'Take back',
                        description:
                          'The store has not reviewed it yet, so its stock comes back to this counter.',
                        title: `Take back ${transfer.transferNumber}?`,
                        tone: 'danger',
                      }).then((ok) => {
                        if (ok) takeBack.mutate(transfer.id);
                      })
                    }
                    size="sm"
                    variant="outline"
                  >
                    Take back
                  </Button>
                )}
              </span>
            ),
            header: 'Actions',
            key: 'actions',
          },
        ]}
        placeholder={(colSpan) => (
          <QueryState
            atLocation={false}
            colSpan={colSpan}
            error={returnsQuery.error}
            hint="What this counter sends back to the store shows here."
            isError={returnsQuery.isError}
            isLoading={returnsQuery.isLoading}
            label="sent returns"
          />
        )}
        rowKey={(transfer) => transfer.id}
        rows={returnsQuery.data?.items ?? []}
      />
      <ListPager
        limit={meta.limit}
        noun="return"
        onLimitChange={setLimit}
        onPageChange={setPage}
        page={meta.page}
        total={meta.total}
        totalPages={meta.totalPages}
      />
    </Panel>
  );
}
