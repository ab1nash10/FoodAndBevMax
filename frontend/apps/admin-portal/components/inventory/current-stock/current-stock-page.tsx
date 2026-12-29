'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  RecordAvatar,
  StatusChip,
  tableStyles,
} from '@/components/design-system';
import { HospitalSelect } from '@/components/kitchen/shared/components';
import { useHospitals } from '@/components/kitchen/shared/utils';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { QueryState } from '@/components/location-empty-states';
import { Panel } from '@/components/ui';
import { FilterSearch, FilterSelect } from '@/components/ui-controls';
import { organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

/**
 * Kitchen → Current stock (the user, 2026-12-29): what every restaurant holds now of each
 * ready-made item, or the one restaurant chosen. Loaded whole, so choosing is instant.
 */
export function CurrentStockPageClient() {
  const { scopedHospitalId } = useLocationContext();
  const [hospitalId, setHospitalId] = useState(scopedHospitalId ?? '');
  const [restaurantId, setRestaurantId] = useUrlParam('restaurant');
  const [stock, setStock] = useUrlParam<'' | 'in' | 'out'>('stock', '', ['in', 'out']);
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const hospitals = useHospitals();

  useEffect(() => setHospitalId(scopedHospitalId ?? ''), [scopedHospitalId]);

  const query = useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () => (await organizationApi.listRestaurantReadymadeStock({ hospitalId })).data,
    // A counter's stock: refreshed as sales and transfers move it.
    queryKey: queryKeys.counterStock('readymade', hospitalId),
  });
  const restaurants = query.data?.restaurants ?? [];
  // One of another location (the location was changed) counts as none chosen.
  const chosen = restaurants.some((restaurant) => restaurant.id === restaurantId)
    ? restaurantId
    : '';
  const needle = search.trim().toLowerCase();
  const rows = (query.data?.items ?? []).filter(
    (line) =>
      (!chosen || line.restaurantId === chosen) &&
      (!stock || line.quantity > 0 === (stock === 'in')) &&
      (!needle || `${line.itemName} ${line.itemCode}`.toLowerCase().includes(needle)),
  );

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={
          scopedHospitalId ? undefined : (
            <HospitalSelect
              hospitals={hospitals.data ?? []}
              onChange={setHospitalId}
              value={hospitalId}
            />
          )
        }
        count={query.data ? rows.length : undefined}
        description="What each restaurant holds now of every ready-made item."
        title="Current stock"
      />
      <Panel className="overflow-hidden">
        <ListToolbar>
          <FilterSearch
            label="Search current stock"
            onChange={setSearch}
            placeholder="Item name or code"
            value={searchInput}
          />
          <FilterSelect label="Restaurant" onChange={setRestaurantId} value={chosen}>
            <option value="">All restaurants</option>
            {restaurants.map((restaurant) => (
              <option key={restaurant.id} value={restaurant.id}>
                {restaurant.name}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            label="Stock"
            onChange={(value) => setStock(value as typeof stock)}
            value={stock}
          >
            <option value="">All items</option>
            <option value="in">In stock</option>
            <option value="out">Out of stock</option>
          </FilterSelect>
          <RefreshButton onClick={() => void query.refetch()} />
          <ClearFiltersButton
            active={Boolean(chosen || stock || searchInput)}
            onClear={() => {
              setRestaurantId('');
              setStock('');
              setSearch('');
            }}
          />
        </ListToolbar>
        <DataTable
          className="table-fixed sm:min-w-[760px]"
          columns={[
            {
              cell: (line) => (
                <span className="flex items-start gap-3">
                  <RecordAvatar foodType={line.type} name={line.itemName} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block break-words sm:truncate', tableStyles.title)}>
                      {line.itemName}
                    </span>
                    <span className={cn('block truncate', tableStyles.code)}>{line.itemCode}</span>
                  </span>
                </span>
              ),
              className: 'sm:w-[34%]',
              header: 'Item',
              key: 'item',
              sortValue: (line) => line.itemName,
            },
            {
              cell: (line) => line.restaurantName,
              className: 'sm:w-[26%]',
              header: 'Restaurant',
              key: 'restaurant',
              sortValue: (line) => line.restaurantName,
            },
            {
              align: 'end',
              cell: (line) => String(line.quantity),
              cellClassName: cn(tableStyles.num, 'text-ds-text'),
              className: 'w-24 sm:w-[12%]',
              header: 'In stock',
              key: 'quantity',
              sortValue: (line) => line.quantity,
            },
            {
              cell: (line) => (
                <StatusChip status={line.quantity > 0 ? 'AVAILABLE' : 'OUT_OF_STOCK'} />
              ),
              className: cn(tableStyles.phoneHidden, 'w-[14%]'),
              header: 'Status',
              key: 'status',
            },
            {
              cell: (line) =>
                line.lastUpdatedOn ? <DateTimeCell value={line.lastUpdatedOn} /> : '-',
              className: cn(tableStyles.phoneHidden, 'w-[14%]'),
              header: 'Updated',
              key: 'updated',
              sortValue: (line) => line.lastUpdatedOn,
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={query.error}
              hint="Readymade items on a restaurant's menu show here. Live items are made to order, so they hold no stock."
              isError={query.isError}
              isLoading={query.isLoading}
              label="current stock"
            />
          )}
          rowKey={(line) => `${line.restaurantId}:${line.itemId}`}
          rows={rows}
        />
      </Panel>
    </section>
  );
}
