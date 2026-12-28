'use client';

import {
  DiscardBatchButton,
  DiscardStockDialog,
  type DiscardableBatch,
} from '@/components/inventory/discard-stock-dialog';
import { useState } from 'react';
import { Button } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft } from 'lucide-react';
import Link from 'next/link';
import type { StockBalanceStatus } from '@aahar/api-client';
import {
  AppPageHeader,
  ListPager,
  RecordAvatar,
  StatusChip,
  tableStyles,
} from '@/components/design-system';
import {
  formatDateOnly,
  formatEnum,
  formatQuantity,
  plural,
  stockStatuses,
} from '@/components/inventory/shared/utils';
import { Chip, levelChip } from '@/components/inventory/stock-levels/parts';
import { sendFromStoreHref } from '@/components/inventory/transfers/transfer-prefill';
import { FilterField, FiltersMenu, ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { DataTable } from '@/components/data-table';
import { QueryState } from '@/components/location-empty-states';
import {
  CounterPicker,
  formatDateTime,
  NoCounter,
  todayInIndia,
  usePosCounter,
} from '@/components/point-of-sale/shared';
import { IfCanOpen } from '@/components/record-link';
import { Input, Panel, Select } from '@/components/ui';
import { FilterSearch, SegmentedControl } from '@/components/ui-controls';
import { organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

type StockTab = 'movements' | 'stock' | 'summary';

const movementLabels: Record<string, string> = {
  COUNTER_RECEIVE_IN: 'Received',
  DISCARD_OUT: 'Discarded',
  SALE_CANCEL_IN: 'Bill cancelled',
  SALE_OUT: 'Sold',
};

function formatQty(value: number): string {
  return value ? value.toFixed(3) : '—';
}

/** Per item for a day: stock added, consumed and available; plus batches and every movement. */
export function CounterStockPageClient() {
  const [discarding, setDiscarding] = useState<DiscardableBatch | null>(null);
  const { counter, counters, query: countersQuery, setCounterId } = usePosCounter();
  const today = todayInIndia();
  const [tab, setTab] = useUrlParam<StockTab>('tab', 'summary', ['movements', 'stock', 'summary']);
  const [date, setDate] = useUrlParam('date', today);
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [statusFilter, setStatusFilter] = useUrlParam<'' | StockBalanceStatus>(
    'status',
    '',
    stockStatuses,
  );
  const counterId = counter?.id;

  const stockQuery = useQuery({
    enabled: Boolean(counterId) && tab === 'stock',
    queryFn: async () =>
      (
        await organizationApi.listCounterStock({
          limit,
          locationId: counterId,
          page,
          search,
          status: statusFilter || undefined,
        })
      ).data,
    queryKey: queryKeys.counterStock(counterId, page, search, statusFilter, limit),
  });
  const ledgerQuery = useQuery({
    enabled: Boolean(counterId) && tab === 'movements',
    queryFn: async () =>
      (
        await organizationApi.listCounterStockLedgers({
          limit,
          locationId: counterId,
          page,
          search,
          sortBy: 'transactionDateTime',
          sortOrder: 'desc',
        })
      ).data,
    queryKey: queryKeys.counterStock('ledger', counterId, page, search, limit),
  });
  const summaryQuery = useQuery({
    enabled: Boolean(counterId) && tab === 'summary',
    queryFn: async () => (await organizationApi.getPosStockSummary(counterId!, date)).data,
    queryKey: queryKeys.counterStock('summary', counterId, date),
  });
  // Store items running low or out here, by Stock levels' days-of-cover rule.
  const levelsQuery = useQuery({
    enabled: Boolean(counterId),
    queryFn: async () =>
      (await organizationApi.listCounterStockLevels({ locationId: counterId })).data,
    queryKey: queryKeys.counterStock('levels', counterId),
  });
  const coverDays = levelsQuery.data?.lowCoverDays ?? 3;
  const lowLevels = (levelsQuery.data?.items ?? []).filter((level) => level.level !== 'OK');
  const lowByItem = new Map(lowLevels.map((level) => [level.itemId, level]));
  const active = tab === 'summary' ? summaryQuery : tab === 'stock' ? stockQuery : ledgerQuery;
  const listData = tab === 'stock' ? stockQuery.data : ledgerQuery.data;
  const meta = listData?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const summaryItems = summaryQuery.data?.items ?? [];
  const needle = search.trim().toLowerCase();
  const summaryRows = needle
    ? summaryItems.filter(
        (item) =>
          item.itemName.toLowerCase().includes(needle) ||
          item.itemCode.toLowerCase().includes(needle),
      )
    : summaryItems;

  return (
    <section className="space-y-4">
      <DiscardStockDialog batch={discarding} onClose={() => setDiscarding(null)} />
      <AppPageHeader
        action={
          <CounterPicker
            counter={counter}
            counters={counters}
            onChange={(id) => {
              setCounterId(id);
              setPage(1);
            }}
          />
        }
        count={tab === 'summary' ? summaryQuery.data?.items.length : listData?.meta.total}
        description="Stock received at this counter from transfers, less what it has sold."
        title="Counter stock"
      />
      {counter ? (
        <Panel aria-label="Counter stock" className="overflow-hidden" role="region">
          <ListToolbar>
            <SegmentedControl<StockTab>
              className="flex-none! shrink-0 sm:w-96"
              label="Show"
              onChange={(value) => {
                setTab(value);
                setPage(1);
              }}
              options={[
                { label: 'Summary', value: 'summary' },
                { label: 'Batches', value: 'stock' },
                { label: 'Movements', value: 'movements' },
              ]}
              value={tab}
            />
            {tab === 'summary' ? (
              <Input
                aria-label="Business date"
                className="h-10 w-auto"
                max={today}
                onChange={(event) => setDate(event.target.value || today)}
                type="date"
                value={date}
              />
            ) : null}
            <FilterSearch
              label="Search counter stock"
              onChange={(value) => {
                setSearch(value);
                setPage(1);
              }}
              placeholder="Item name or code"
              value={searchInput}
            />
            {tab === 'stock' ? (
              <FiltersMenu activeCount={statusFilter ? 1 : 0}>
                <FilterField label="Status">
                  <Select
                    onChange={(event) => {
                      setStatusFilter(event.target.value as '' | StockBalanceStatus);
                      setPage(1);
                    }}
                    value={statusFilter}
                  >
                    <option value="">All statuses</option>
                    {stockStatuses.map((status) => (
                      <option key={status} value={status}>
                        {formatEnum(status)}
                      </option>
                    ))}
                  </Select>
                </FilterField>
              </FiltersMenu>
            ) : null}
            <RefreshButton onClick={() => void active.refetch()} />
          </ListToolbar>
          {lowLevels.length > 0 ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-ds-divider bg-ds-status-pending-bg/40 px-5 py-2.5">
              <span className="mr-auto text-[13px] text-ds-status-pending-fg">
                <span className="font-semibold">
                  {plural(lowLevels.length, 'item')} running low or out.
                </span>{' '}
                A transfer from the store tops each up to {plural(coverDays, 'day')} of its usual
                sales.
              </span>
              <IfCanOpen href="/inventory/transfers/new">
                <Button asChild size="sm" variant="outline">
                  <Link href={sendFromStoreHref('COUNTER', lowLevels, coverDays)}>
                    <ArrowRightLeft aria-hidden="true" className="h-4 w-4" strokeWidth={1.8} />
                    Send all from store
                  </Link>
                </Button>
              </IfCanOpen>
            </div>
          ) : null}
          {tab === 'summary' ? (
            // Every item of the day is loaded, so its headers sort here.
            <DataTable
              className="phone-cards min-w-180 table-fixed"
              columns={[
                {
                  cell: (item) => {
                    const low = lowByItem.get(item.itemId);

                    return (
                      <span className="flex items-start gap-3">
                        <RecordAvatar name={item.itemName} />
                        <span className="min-w-0 flex-1">
                          <p className={cn('truncate', tableStyles.title)}>{item.itemName}</p>
                          <p className={cn('truncate', tableStyles.code)}>{item.itemCode}</p>
                          {low ? (
                            <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                              <Chip className={levelChip[low.level].className}>
                                {levelChip[low.level].label}
                              </Chip>
                              <IfCanOpen href="/inventory/transfers/new">
                                <Link
                                  className="text-xs font-semibold text-ds-link hover:underline"
                                  href={sendFromStoreHref('COUNTER', [low], coverDays)}
                                >
                                  Send from store
                                </Link>
                              </IfCanOpen>
                            </span>
                          ) : null}
                        </span>
                      </span>
                    );
                  },
                  className: 'w-[40%]',
                  header: 'Item',
                  key: 'item',
                  sortValue: (item) => item.itemName,
                },
                {
                  align: 'end',
                  cell: (item) => (
                    <span className={item.received ? 'text-ds-status-ok-fg' : 'text-ds-muted'}>
                      {formatQuantity(item.received)}
                    </span>
                  ),
                  cellClassName: tableStyles.num,
                  className: 'w-[20%]',
                  header: 'Stock added',
                  key: 'received',
                  sortValue: (item) => item.received,
                },
                {
                  align: 'end',
                  cell: (item) => (
                    <span className={item.consumed ? 'text-ds-text' : 'text-ds-muted'}>
                      {formatQuantity(item.consumed)}
                    </span>
                  ),
                  cellClassName: tableStyles.num,
                  className: 'w-[20%]',
                  header: 'Stock consumed',
                  key: 'consumed',
                  sortValue: (item) => item.consumed,
                },
                {
                  align: 'end',
                  cell: (item) =>
                    !item.isTracked && item.available === 0 ? (
                      <span className="text-[12.5px] text-ds-muted">Not tracked</span>
                    ) : (
                      <span
                        className={cn(
                          tableStyles.num,
                          'font-semibold',
                          item.available ? 'text-ds-text' : 'text-ds-status-bad-fg',
                        )}
                      >
                        {formatQuantity(item.available)}
                      </span>
                    ),
                  className: 'w-[20%]',
                  header: 'Available stock',
                  key: 'available',
                  // An item not tracked here sorts with the blanks.
                  sortValue: (item) =>
                    !item.isTracked && item.available === 0 ? null : item.available,
                },
              ]}
              placeholder={(colSpan) => (
                <QueryState
                  atLocation={false}
                  colSpan={colSpan}
                  error={summaryQuery.error}
                  hint="Items reach a counter from Item & menu, or nothing matches the search."
                  isError={summaryQuery.isError}
                  isLoading={summaryQuery.isLoading}
                  label="counter stock"
                />
              )}
              rowKey={(item) => item.itemId}
              rows={summaryRows}
            />
          ) : tab === 'stock' ? (
            <DataTable
              className="phone-cards min-w-180 table-fixed"
              columns={[
                {
                  cell: (stock) => (
                    <span className="flex items-start gap-3">
                      <RecordAvatar foodType={stock.item.type} name={stock.item.itemName} />
                      <span className="min-w-0 flex-1">
                        <p className={cn('truncate', tableStyles.title)}>{stock.item.itemName}</p>
                        <p className={cn('truncate', tableStyles.code)}>{stock.item.itemCode}</p>
                      </span>
                    </span>
                  ),
                  className: 'w-[34%]',
                  header: 'Item',
                  key: 'item',
                },
                {
                  cell: (stock) => stock.batchNumber ?? 'No batch',
                  cellClassName: cn(tableStyles.code, 'truncate'),
                  className: 'w-[18%]',
                  header: 'Batch',
                  key: 'batch',
                },
                {
                  cell: (stock) => formatDateOnly(stock.expiryDate),
                  cellClassName: 'whitespace-nowrap text-ds-muted',
                  className: 'w-[16%]',
                  header: 'Expiry',
                  key: 'expiry',
                },
                {
                  align: 'end',
                  cell: (stock) => stock.availableQty.toFixed(3),
                  cellClassName: cn(tableStyles.num, 'font-semibold text-ds-text'),
                  className: 'w-[14%]',
                  header: 'Available',
                  key: 'available',
                },
                {
                  cell: (stock) => (
                    <>
                      <StatusChip status={stock.status} />
                      <span className="mt-1 block">
                        <DiscardBatchButton
                          batch={{
                            availableQty: stock.availableQty,
                            batchNumber: stock.batchNumber,
                            expiryDate: stock.expiryDate,
                            itemName: stock.item.itemName,
                            locationName: stock.location.name,
                            stockBalanceId: stock.id,
                          }}
                          onDiscard={setDiscarding}
                        />
                      </span>
                    </>
                  ),
                  className: 'w-[18%]',
                  header: 'Status',
                  key: 'status',
                },
              ]}
              placeholder={(colSpan) => (
                <QueryState
                  atLocation={false}
                  colSpan={colSpan}
                  error={stockQuery.error}
                  hint="Stock arrives when the counter receives a transfer, or nothing matches the filters."
                  isError={stockQuery.isError}
                  isLoading={stockQuery.isLoading}
                  label="counter stock"
                />
              )}
              rowKey={(stock) => stock.id}
              rows={stockQuery.data?.items ?? []}
            />
          ) : (
            <DataTable
              className="phone-cards min-w-200 table-fixed"
              columns={[
                {
                  cell: (entry) => formatDateTime(entry.transactionDateTime),
                  cellClassName: 'text-ds-text-3',
                  className: 'w-[19%]',
                  header: 'When',
                  key: 'when',
                },
                {
                  cell: (entry) => (
                    <>
                      <p className={cn('truncate', tableStyles.title)}>{entry.item.itemName}</p>
                      <p className={cn('truncate', tableStyles.code)}>
                        {entry.batchNumber ?? entry.item.itemCode}
                      </p>
                    </>
                  ),
                  className: 'w-[29%]',
                  header: 'Item',
                  key: 'item',
                },
                {
                  cell: (entry) =>
                    movementLabels[entry.transactionType] ?? formatEnum(entry.transactionType),
                  cellClassName: 'text-ds-text-2',
                  className: 'w-[16%]',
                  header: 'Movement',
                  key: 'movement',
                },
                {
                  align: 'end',
                  cell: (entry) => formatQty(entry.qtyIn),
                  cellClassName: cn(tableStyles.num, 'text-ds-status-ok-fg'),
                  className: 'w-[12%]',
                  header: 'In',
                  key: 'in',
                },
                {
                  align: 'end',
                  cell: (entry) => formatQty(entry.qtyOut),
                  cellClassName: cn(tableStyles.num, 'text-ds-status-bad-fg'),
                  className: 'w-[12%]',
                  header: 'Out',
                  key: 'out',
                },
                {
                  align: 'end',
                  cell: (entry) => entry.balanceAfter.toFixed(3),
                  cellClassName: cn(tableStyles.num, 'font-semibold text-ds-text'),
                  className: 'w-[12%]',
                  header: 'Balance',
                  key: 'balance',
                },
              ]}
              placeholder={(colSpan) => (
                <QueryState
                  atLocation={false}
                  colSpan={colSpan}
                  error={ledgerQuery.error}
                  hint="Receiving a transfer, billing and cancelling a bill each record a movement."
                  isError={ledgerQuery.isError}
                  isLoading={ledgerQuery.isLoading}
                  label="stock movements"
                />
              )}
              rowKey={(entry) => entry.id}
              rows={ledgerQuery.data?.items ?? []}
            />
          )}
          {tab === 'summary' ? null : (
            <ListPager
              onLimitChange={setLimit}
              limit={meta.limit}
              noun={tab === 'stock' ? 'stock line' : 'movement'}
              onPageChange={setPage}
              page={meta.page}
              total={meta.total}
              totalPages={meta.totalPages}
            />
          )}
        </Panel>
      ) : (
        <NoCounter isLoading={countersQuery.isLoading} />
      )}
    </section>
  );
}
