'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type {
  InventoryLocationType,
  SortOrder,
  StockLedger,
  StockReferenceType,
  StockTransactionType,
} from '@aahar/api-client';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import {
  FilterField,
  FiltersMenu,
  ListToolbar,
  RefreshButton,
  SortControl,
} from '@/components/list-toolbar';
import { DataTable } from '@/components/data-table';
import { DateTimeCell, tableStyles } from '@/components/design-system';
import { useLocationContext } from '@/components/location-context';
import { Input, Panel, Select } from '@/components/ui';
import { RecordLink } from '@/components/record-link';
import { erpGrnHref, locationHref, recordHref } from '@/lib/navigation';
import { organizationApi } from '@/lib/api';
import { useOnScopeChange, useUrlNumberParam, useUrlSearchParam } from '@/lib/use-url-state';
import {
  HospitalSelect,
  PageHeader,
  PaginationControls,
  QueryState,
  SearchInput,
} from '@/components/inventory/shared/components';
import {
  formatDateOnly,
  formatEnum,
  useHospitals,
  useKitchens,
  useRestaurants,
  useStores,
} from '@/components/inventory/shared/utils';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

const stockLedgerLocationTypes: InventoryLocationType[] = [
  'STORE',
  'KITCHEN',
  'RESTAURANT',
  'COUNTER',
];

const stockReferenceTypes: StockReferenceType[] = [
  'GRN',
  'GRN_ENTRY',
  'KITCHEN_PRODUCTION',
  'TRANSFER',
  'TRANSFER_ACKNOWLEDGEMENT',
  'ORDER',
  'SHIFT',
];

const stockTransactionTypes: StockTransactionType[] = [
  'GRN_IN',
  'GRN_RETURN_OUT',
  'GRN_BATCH_FIX_OUT',
  'GRN_BATCH_FIX_IN',
  'KITCHEN_PRODUCTION_IN',
  'KITCHEN_TRANSFER_OUT',
  'RESTAURANT_TRANSFER_IN',
  'STORE_TO_RESTAURANT_OUT',
  'TRANSFER_REJECTED_RETURN_IN',
  'TRANSFER_RECALL_IN',
  'COUNTER_RECEIVE_IN',
  'SALE_OUT',
  'SALE_CANCEL_IN',
  'DISCARD_OUT',
  'RESTAURANT_TRANSFER_OUT',
  'RESTAURANT_RETURN_OUT',
  'STORE_RETURN_IN',
  'KITCHEN_RETURN_OUT',
  'KITCHEN_RETURN_IN',
];

// The filter's names, which have to tell every type apart.
const transactionLabels: Partial<Record<StockTransactionType, string>> = {
  COUNTER_RECEIVE_IN: 'Counter receipt',
  DISCARD_OUT: 'Discarded',
  GRN_BATCH_FIX_IN: 'GRN batch fixed (in)',
  GRN_BATCH_FIX_OUT: 'GRN batch fixed (out)',
  GRN_IN: 'GRN receipt',
  GRN_RETURN_OUT: 'GRN return to vendor',
  KITCHEN_PRODUCTION_IN: 'Kitchen production',
  KITCHEN_RETURN_IN: 'Handover return counted in',
  KITCHEN_RETURN_OUT: 'Returned to kitchen',
  KITCHEN_TRANSFER_OUT: 'Kitchen transfer out',
  RESTAURANT_TRANSFER_IN: 'Restaurant transfer in',
  RESTAURANT_RETURN_OUT: 'Returned to store',
  RESTAURANT_TRANSFER_OUT: 'Restaurant transfer out',
  SALE_CANCEL_IN: 'Sale cancelled',
  SALE_OUT: 'Sale',
  STORE_RETURN_IN: 'Return counted in',
  STORE_TO_RESTAURANT_OUT: 'Store transfer out',
  TRANSFER_REJECTED_RETURN_IN: 'Rejected transfer return',
  TRANSFER_RECALL_IN: 'Transfer recalled',
};

// The table's names, one line each: the Location column already says store, kitchen or restaurant.
const shortTransactionLabels: Partial<Record<StockTransactionType, string>> = {
  COUNTER_RECEIVE_IN: 'Received',
  DISCARD_OUT: 'Discarded',
  GRN_BATCH_FIX_IN: 'Batch fixed (in)',
  GRN_BATCH_FIX_OUT: 'Batch fixed (out)',
  GRN_RETURN_OUT: 'Returned to vendor',
  KITCHEN_PRODUCTION_IN: 'Production',
  KITCHEN_RETURN_IN: 'Returned from counter',
  KITCHEN_RETURN_OUT: 'Returned to kitchen',
  KITCHEN_TRANSFER_OUT: 'Transfer out',
  RESTAURANT_TRANSFER_IN: 'Transfer in',
  RESTAURANT_RETURN_OUT: 'Returned to store',
  RESTAURANT_TRANSFER_OUT: 'Transfer out',
  STORE_RETURN_IN: 'Return counted in',
  STORE_TO_RESTAURANT_OUT: 'Transfer out',
  TRANSFER_REJECTED_RETURN_IN: 'Returned',
  TRANSFER_RECALL_IN: 'Recalled',
};

const referenceLabels: Partial<Record<StockReferenceType, string>> = {
  GRN: 'GRN',
  GRN_ENTRY: 'ERP GRN',
  KITCHEN_PRODUCTION: 'Production',
  ORDER: 'Bill',
  TRANSFER: 'Transfer',
  TRANSFER_ACKNOWLEDGEMENT: 'Acknowledged',
};

// The page that opens a row's document (an acknowledgement comes as its transfer, a sale as
// its bill). A delivery GRN has no screen any more: its number shows without a link.
const referencePages: Partial<
  Record<NonNullable<StockLedger['referenceDocument']>['type'], string>
> = {
  KITCHEN_PRODUCTION: '/inventory/stock',
  ORDER: '/pos/history',
  TRANSFER: '/inventory/transfers',
};

function transactionLabel(type: StockTransactionType): string {
  return transactionLabels[type] ?? formatEnum(type);
}

function referenceLabel(type: StockReferenceType): string {
  return referenceLabels[type] ?? formatEnum(type);
}

/** The row's document number and where it opens (null: nowhere), or null with none. */
function referenceOf(ledger: StockLedger): { href: string | null; number: string } | null {
  const document = ledger.referenceDocument;

  if (document) {
    const page = referencePages[document.type];

    return { href: page ? recordHref(page, { id: document.id }) : null, number: document.number };
  }

  // An ERP GRN's rows name it only in their remarks ("ERP GRN <number>").
  const erpGrn =
    ledger.referenceType === 'GRN_ENTRY' ? /^ERP GRN (.+)$/.exec(ledger.remarks ?? '')?.[1] : null;

  return erpGrn ? { href: erpGrnHref(erpGrn), number: erpGrn } : null;
}

/** The document's number (GRN000002) linked to it; its kind when the record is gone. */
function ReferenceCell({ ledger }: Readonly<{ ledger: StockLedger }>) {
  const reference = referenceOf(ledger);

  return reference ? (
    <RecordLink className="font-mono text-[12.5px] text-ds-link" href={reference.href}>
      {reference.number}
    </RecordLink>
  ) : ledger.referenceType ? (
    referenceLabel(ledger.referenceType)
  ) : (
    '—'
  );
}

export function StockLedgersPageClient() {
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  // Queries and the URL wait for a pause in typing; the box updates at once.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [hospitalFilter, setHospitalFilter] = useState(scopedHospitalId ?? '');
  const [locationTypeFilter, setLocationTypeFilter] = useState<'' | InventoryLocationType>('');
  const [locationFilter, setLocationFilter] = useState('');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState<'' | StockTransactionType>('');
  const [referenceTypeFilter, setReferenceTypeFilter] = useState<'' | StockReferenceType>('');
  const [businessDateFilter, setBusinessDateFilter] = useState('');
  const [fromDateFilter, setFromDateFilter] = useState('');
  const [toDateFilter, setToDateFilter] = useState('');
  const [sortBy, setSortBy] = useState('transactionDateTime');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const hospitalsQuery = useHospitals();
  const storesQuery = useStores(hospitalFilter);
  const kitchensQuery = useKitchens(hospitalFilter);
  const restaurantsQuery = useRestaurants(hospitalFilter);

  useEffect(() => {
    setHospitalFilter(scopedHospitalId ?? '');
  }, [scopedHospitalId]);

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setLocationTypeFilter('');
    setLocationFilter('');
    setPage(1);
  });

  const locationOptions =
    locationTypeFilter === 'STORE'
      ? storesQuery.data?.map((store) => ({
          code: store.storeCode,
          id: store.id,
          name: store.storeName,
        }))
      : locationTypeFilter === 'KITCHEN'
        ? kitchensQuery.data?.map((kitchen) => ({
            code: kitchen.kitchenCode,
            id: kitchen.id,
            name: kitchen.kitchenName,
          }))
        : locationTypeFilter === 'RESTAURANT'
          ? restaurantsQuery.data?.map((restaurant) => ({
              code: restaurant.restaurantCode,
              id: restaurant.id,
              name: restaurant.restaurantName,
            }))
          : [];

  const ledgersQuery = useQuery({
    queryFn: async () => {
      const response = await organizationApi.listStockLedgers({
        businessDate: businessDateFilter || undefined,
        fromDate: fromDateFilter || undefined,
        hospitalId: hospitalFilter,
        limit,
        locationId: locationFilter,
        locationType: locationTypeFilter || undefined,
        page,
        referenceType: referenceTypeFilter || undefined,
        search,
        sortBy,
        sortOrder,
        toDate: toDateFilter || undefined,
        transactionType: transactionTypeFilter || undefined,
      });

      return response.data;
    },
    queryKey: queryKeys.stockLedgers(
      page,
      search,
      hospitalFilter,
      locationTypeFilter,
      locationFilter,
      transactionTypeFilter,
      referenceTypeFilter,
      businessDateFilter,
      fromDateFilter,
      toDateFilter,
      sortBy,
      sortOrder,
      limit,
    ),
  });

  // The strip's numbers: every entry at the location, then the documents that move stock most.
  const statsQuery = useQuery({
    queryFn: async () => {
      const { meta } = (
        await organizationApi.listStockLedgers({
          hospitalId: hospitalFilter,
          limit: 0,
        })
      ).data;
      return { all: meta.total };
    },
    queryKey: queryKeys.stockLedgers('stats', hospitalFilter),
  });
  const stats = statsQuery.data;
  const ledgers = ledgersQuery.data?.items ?? [];
  const meta = ledgersQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const hasFilters = Boolean(
    searchInput ||
    hospitalFilter !== (scopedHospitalId ?? '') ||
    locationTypeFilter ||
    locationFilter ||
    transactionTypeFilter ||
    referenceTypeFilter ||
    businessDateFilter ||
    fromDateFilter ||
    toDateFilter,
  );

  function clearFilters() {
    setSearch('');
    setHospitalFilter(scopedHospitalId ?? '');
    setLocationTypeFilter('');
    setLocationFilter('');
    setTransactionTypeFilter('');
    setReferenceTypeFilter('');
    setBusinessDateFilter('');
    setFromDateFilter('');
    setToDateFilter('');
    setPage(1);
  }

  return (
    <section className="space-y-4">
      <PageHeader
        count={stats?.all}
        subtitle="Read-only movement history across store, kitchen, restaurant and counter stock."
        title="Inventory ledger"
      />
      <Panel aria-label="Stock ledger" className="overflow-hidden" role="region">
        <ListToolbar>
          <SearchInput
            label="Search stock ledgers"
            placeholder="Item name or code, batch or location"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            value={searchInput}
          />
          <FiltersMenu
            activeCount={
              [
                hospitalFilter !== (scopedHospitalId ?? ''),
                locationTypeFilter,
                locationFilter,
                transactionTypeFilter,
                referenceTypeFilter,
                businessDateFilter,
                fromDateFilter,
                toDateFilter,
              ].filter(Boolean).length
            }
          >
            <FilterField label="Location">
              <HospitalSelect
                disabled={Boolean(scopedHospitalId)}
                hospitals={hospitalsQuery.data ?? []}
                onChange={(value) => {
                  setHospitalFilter(value);
                  setLocationFilter('');
                  setPage(1);
                }}
                value={hospitalFilter}
              />
            </FilterField>
            <FilterField label="Location type">
              <Select
                onChange={(event) => {
                  setLocationTypeFilter(event.target.value as '' | InventoryLocationType);
                  setLocationFilter('');
                  setPage(1);
                }}
                value={locationTypeFilter}
              >
                <option value="">All location types</option>
                {stockLedgerLocationTypes.map((locationType) => (
                  <option key={locationType} value={locationType}>
                    {formatEnum(locationType)}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Store / kitchen / restaurant">
              <Select
                disabled={!locationTypeFilter || !hospitalFilter}
                onChange={(event) => {
                  setLocationFilter(event.target.value);
                  setPage(1);
                }}
                value={locationFilter}
              >
                <option value="">All locations</option>
                {locationOptions?.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Transaction type">
              <Select
                onChange={(event) => {
                  setTransactionTypeFilter(event.target.value as '' | StockTransactionType);
                  setPage(1);
                }}
                value={transactionTypeFilter}
              >
                <option value="">All transaction types</option>
                {stockTransactionTypes.map((transactionType) => (
                  <option key={transactionType} value={transactionType}>
                    {transactionLabel(transactionType)}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Reference type">
              <Select
                onChange={(event) => {
                  setReferenceTypeFilter(event.target.value as '' | StockReferenceType);
                  setPage(1);
                }}
                value={referenceTypeFilter}
              >
                <option value="">All reference types</option>
                {stockReferenceTypes.map((referenceType) => (
                  <option key={referenceType} value={referenceType}>
                    {referenceLabel(referenceType)}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Business date">
              <Input
                onChange={(event) => {
                  setBusinessDateFilter(event.target.value);
                  setPage(1);
                }}
                type="date"
                value={businessDateFilter}
              />
            </FilterField>
            <FilterField label="From">
              <Input
                onChange={(event) => {
                  setFromDateFilter(event.target.value);
                  setPage(1);
                }}
                type="date"
                value={fromDateFilter}
              />
            </FilterField>
            <FilterField label="To">
              <Input
                onChange={(event) => {
                  setToDateFilter(event.target.value);
                  setPage(1);
                }}
                type="date"
                value={toDateFilter}
              />
            </FilterField>
          </FiltersMenu>
          <SortControl
            onOrderChange={(value) => {
              setSortOrder(value);
              setPage(1);
            }}
            onSortByChange={(value) => {
              setSortBy(value);
              setPage(1);
            }}
            options={[
              { label: 'Transaction date', value: 'transactionDateTime' },
              { label: 'Business date', value: 'businessDate' },
              { label: 'Created date', value: 'createdAt' },
            ]}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton onClick={() => void ledgersQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <DataTable
          className="phone-cards min-w-[1040px] table-fixed"
          columns={[
            {
              cell: (ledger) => (
                <>
                  <RecordLink
                    className={cn('block truncate', tableStyles.title)}
                    href={locationHref(
                      ledger.locationType,
                      ledger.location.code || ledger.location.name,
                    )}
                  >
                    {ledger.location.name}
                  </RecordLink>
                  <p className="truncate text-[12px] text-ds-muted">
                    {formatEnum(ledger.locationType)} ·{' '}
                    <span className="font-mono">{ledger.location.code ?? '—'}</span>
                  </p>
                </>
              ),
              className: 'w-[16%]',
              header: 'Location',
              key: 'location',
            },
            {
              cell: (ledger) => (
                <>
                  <RecordLink
                    className={cn('block truncate', tableStyles.title)}
                    href={recordHref('/masters/items', { id: ledger.item.id })}
                  >
                    {ledger.item.itemName}
                  </RecordLink>
                  <p className={cn('truncate', tableStyles.code)}>{ledger.item.itemCode}</p>
                </>
              ),
              className: 'w-[16%]',
              header: 'Item',
              key: 'item',
            },
            {
              cell: (ledger) => (
                <span
                  className="inline-flex min-h-6 max-w-full items-center rounded-full bg-ds-status-info-bg px-2.5 py-0.5 text-xs font-medium text-ds-status-info-fg"
                  title={transactionLabel(ledger.transactionType)}
                >
                  <span className="truncate">
                    {shortTransactionLabels[ledger.transactionType] ??
                      transactionLabel(ledger.transactionType)}
                  </span>
                </span>
              ),
              className: 'w-[13%]',
              header: 'Transaction',
              key: 'transaction',
            },
            {
              cell: (ledger) => <ReferenceCell ledger={ledger} />,
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[11%]',
              header: 'Reference',
              key: 'reference',
            },
            {
              align: 'end',
              cell: (ledger) => (
                <span
                  className={
                    ledger.qtyIn > 0 ? 'font-semibold text-ds-status-ok-fg' : 'text-ds-muted'
                  }
                >
                  {ledger.qtyIn.toFixed(3)}
                </span>
              ),
              cellClassName: tableStyles.num,
              className: 'w-[8%]',
              header: 'Qty in',
              key: 'qtyIn',
            },
            {
              align: 'end',
              cell: (ledger) => (
                <span
                  className={
                    ledger.qtyOut > 0 ? 'font-semibold text-ds-status-bad-fg' : 'text-ds-muted'
                  }
                >
                  {ledger.qtyOut.toFixed(3)}
                </span>
              ),
              cellClassName: tableStyles.num,
              className: 'w-[8%]',
              header: 'Qty out',
              key: 'qtyOut',
            },
            {
              align: 'end',
              cell: (ledger) => ledger.balanceAfter.toFixed(3),
              cellClassName: cn(tableStyles.num, 'font-semibold text-ds-text'),
              className: 'w-[8%]',
              header: 'Balance',
              key: 'balance',
            },
            {
              cell: (ledger) => ledger.batchNumber ?? '—',
              cellClassName: cn(tableStyles.code, 'truncate'),
              className: 'w-[8%]',
              header: 'Batch',
              key: 'batch',
            },
            {
              cell: (ledger) => (
                <DateTimeCell
                  // Only when it is not the transaction's own day, e.g. a backdated entry.
                  note={
                    formatDateOnly(ledger.businessDate) !==
                    formatDateOnly(ledger.transactionDateTime)
                      ? `business date ${formatDateOnly(ledger.businessDate)}`
                      : undefined
                  }
                  title={`Business date ${formatDateOnly(ledger.businessDate)}`}
                  value={ledger.transactionDateTime}
                />
              ),
              className: 'w-[12%]',
              header: 'Date',
              key: 'date',
              sort: 'transactionDateTime',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={ledgersQuery.error}
              isError={ledgersQuery.isError}
              isLoading={ledgersQuery.isLoading}
              hint="Every GRN, transfer and production posted here is recorded, or nothing matches the filters."
              label="stock ledgers"
            />
          )}
          rowKey={(ledger: StockLedger) => ledger.id}
          rows={ledgers}
          sort={{
            by: sortBy,
            onChange: (by, order) => {
              setSortBy(by);
              setSortOrder(order);
              setPage(1);
            },
            order: sortOrder,
          }}
        />
        <PaginationControls
          onLimitChange={setLimit}
          limit={meta.limit}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
    </section>
  );
}
