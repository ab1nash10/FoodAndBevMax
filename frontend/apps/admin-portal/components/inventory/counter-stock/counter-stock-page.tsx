'use client';

import type { StockBalanceStatus } from '@aahar/api-client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  ListPager,
  RecordAvatar,
  StatusChip,
  tableStyles,
} from '@/components/design-system';
import {
  DiscardBatchButton,
  DiscardStockDialog,
  type DiscardableBatch,
} from '@/components/inventory/discard-stock-dialog';
import { useCounterOptions } from '@/components/inventory/distribute/distribute-stock-page';
import { formatDateOnly, formatEnum, stockStatuses } from '@/components/inventory/shared/utils';
import { HospitalSelect } from '@/components/kitchen/shared/components';
import { useHospitals } from '@/components/kitchen/shared/utils';
import { FilterField, FiltersMenu, ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { QueryState } from '@/components/location-empty-states';
import { Panel, Select } from '@/components/ui';
import { FilterSearch } from '@/components/ui-controls';
import { organizationApi } from '@/lib/api';
import { useListLimit } from '@/lib/list-limit';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

type ItemTypeChoice = '' | 'MRP' | 'READYMADE';

/**
 * Restaurant → Counter stock (the user, 2026-12-17): what every counter at a location holds, the
 * ready-made stock distributed to it and its MRP batches, each counter named by its restaurant.
 * The till's own POS → Counter stock shows one counter; this is the store's view of them all.
 */
export function CounterStockPageClient() {
  const { scopedHospitalId } = useLocationContext();
  const [hospitalId, setHospitalId] = useState(scopedHospitalId ?? '');
  const [counterId, setCounterId] = useState('');
  const [itemType, setItemType] = useState<ItemTypeChoice>('');
  const [status, setStatus] = useState<'' | StockBalanceStatus>('');
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const [discarding, setDiscarding] = useState<DiscardableBatch | null>(null);
  const hospitals = useHospitals();
  const counters = useCounterOptions(hospitalId);
  const restaurantOf = (id: string) =>
    counters.data?.find((counter) => counter.id === id)?.name ?? '';

  useEffect(() => {
    setHospitalId(scopedHospitalId ?? '');
    setCounterId('');
  }, [scopedHospitalId]);

  const stockQuery = useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () =>
      (
        await organizationApi.listCounterStock({
          hospitalId,
          itemType: itemType || undefined,
          limit,
          locationId: counterId || undefined,
          page,
          search,
          sortBy: 'lastUpdatedOn',
          sortOrder: 'desc',
          status: status || undefined,
        })
      ).data,
    queryKey: queryKeys.counterStock(
      'inventory',
      hospitalId,
      counterId,
      itemType,
      status,
      search,
      page,
      limit,
    ),
  });
  const rows = stockQuery.data?.items ?? [];
  const meta = stockQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const filtered = [counterId, itemType, status].filter(Boolean).length;
  const reset = (apply: () => void) => {
    apply();
    setPage(1);
  };

  return (
    <section className="space-y-4">
      <DiscardStockDialog batch={discarding} onClose={() => setDiscarding(null)} />
      <AppPageHeader
        action={
          scopedHospitalId ? undefined : (
            <HospitalSelect
              hospitals={hospitals.data ?? []}
              onChange={(value) =>
                reset(() => {
                  setHospitalId(value);
                  setCounterId('');
                })
              }
              value={hospitalId}
            />
          )
        }
        count={stockQuery.data?.meta.total}
        description="What each restaurant's counter holds: ready-made stock distributed to it and its MRP batches."
        title="Counter stock"
      />
      <Panel className="overflow-hidden">
        <ListToolbar>
          <FilterSearch
            label="Search counter stock"
            onChange={(value) => reset(() => setSearch(value))}
            placeholder="Item name or code, or batch"
            value={searchInput}
          />
          <FiltersMenu activeCount={filtered}>
            <FilterField label="Restaurant">
              <Select
                onChange={(event) => reset(() => setCounterId(event.target.value))}
                value={counterId}
              >
                <option value="">All restaurants</option>
                {(counters.data ?? []).map((counter) => (
                  <option key={counter.id} value={counter.id}>
                    {counter.name}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Item type">
              <Select
                onChange={(event) => reset(() => setItemType(event.target.value as ItemTypeChoice))}
                value={itemType}
              >
                <option value="">All items</option>
                <option value="READYMADE">Ready-made</option>
                <option value="MRP">MRP</option>
              </Select>
            </FilterField>
            <FilterField label="Status">
              <Select
                onChange={(event) =>
                  reset(() => setStatus(event.target.value as '' | StockBalanceStatus))
                }
                value={status}
              >
                <option value="">All statuses</option>
                {stockStatuses.map((value) => (
                  <option key={value} value={value}>
                    {formatEnum(value)}
                  </option>
                ))}
              </Select>
            </FilterField>
          </FiltersMenu>
          <RefreshButton onClick={() => void stockQuery.refetch()} />
          <ClearFiltersButton
            active={Boolean(filtered || searchInput)}
            onClear={() =>
              reset(() => {
                setCounterId('');
                setItemType('');
                setStatus('');
                setSearch('');
              })
            }
          />
        </ListToolbar>
        <DataTable
          className="table-fixed sm:min-w-[880px]"
          columns={[
            {
              cell: (line) => (
                <span className={cn('block truncate', tableStyles.title)}>
                  {restaurantOf(line.location.id)}
                </span>
              ),
              className: cn(tableStyles.phoneHidden, 'w-[20%]'),
              header: 'Restaurant',
              key: 'restaurant',
            },
            {
              cell: (line) => (
                <span className="flex items-start gap-3">
                  <RecordAvatar foodType={line.item.type} name={line.item.itemName} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block break-words sm:truncate', tableStyles.title)}>
                      {line.item.itemName}
                    </span>
                    <p className={cn('truncate', tableStyles.code)}>{line.item.itemCode}</p>
                  </span>
                </span>
              ),
              className: 'sm:w-[28%]',
              header: 'Item',
              key: 'item',
            },
            {
              cell: (line) =>
                line.batchNumber
                  ? `${line.batchNumber}${line.expiryDate ? ` · exp ${formatDateOnly(line.expiryDate)}` : ''}`
                  : formatDateOnly(line.businessDate),
              cellClassName: 'text-ds-text-3',
              className: cn(tableStyles.phoneHidden, 'w-[18%]'),
              header: 'Batch or day',
              key: 'batch',
            },
            {
              align: 'end',
              cell: (line) => String(Number(line.availableQty.toFixed(3))),
              cellClassName: cn(tableStyles.num, 'text-ds-text'),
              className: 'w-24 sm:w-[10%]',
              header: 'Available',
              key: 'available',
            },
            {
              cell: (line) => (
                <>
                  <StatusChip status={line.status} />
                  <span className="mt-1 block">
                    <DiscardBatchButton
                      batch={{
                        availableQty: line.availableQty,
                        batchNumber: line.batchNumber,
                        expiryDate: line.expiryDate,
                        itemName: line.item.itemName,
                        locationName: restaurantOf(line.location.id),
                        stockBalanceId: line.id,
                      }}
                      onDiscard={setDiscarding}
                    />
                  </span>
                </>
              ),
              className: 'w-[120px] sm:w-[12%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (line) => <DateTimeCell value={line.updatedAt} />,
              className: cn(tableStyles.phoneHidden, 'w-[12%]'),
              header: 'Updated',
              key: 'updated',
            },
          ]}
          placeholder={() => (
            <QueryState
              colSpan={6}
              error={stockQuery.error}
              hint="Stock arrives when an operator receives it, or nothing matches the filters."
              isError={stockQuery.isError}
              isLoading={stockQuery.isLoading}
              label="counter stock"
            />
          )}
          rowKey={(line) => line.id}
          rows={rows}
        />
        <ListPager
          limit={meta.limit}
          noun="stock line"
          onLimitChange={setLimit}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
    </section>
  );
}
