'use client';

import Link from 'next/link';
import { useAuth } from '@/components/auth-provider';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import { confirmStatusChange, useConfirm } from '@/components/confirm-provider';
import { DateTimeCell, RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
import {
  FilterField,
  FiltersMenu,
  ListToolbar,
  RefreshButton,
  SortControl,
} from '@/components/list-toolbar';
import { HospitalLocationsPageClient } from '@/components/organization/hospital-locations-page';
import { useToast } from '@/components/toast-provider';
import { Panel, Select } from '@/components/ui';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { IfCanOpen } from '@/components/record-link';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { INDIAN_STATES, getCitiesForState } from '@/lib/india-locations';
import { canOpenPath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import type { Hospital as HospitalRecord, SortOrder } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Pencil, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ActiveFilterSelect,
  PageHeader,
  PaginationControls,
  QueryState,
  SearchInput,
  StatusToggleCell,
} from '@/components/organization/shared/list-controls';
import { activeFilterToBoolean, nullableText } from '@/components/organization/shared/utils';
import {
  freezeServicesMessage,
  getLocationCode,
  getLocationDisplayName,
  getLocationPostalCode,
  getLocationTitle,
} from '@/components/organization/shared/locations';
import { onlinePaymentOptions } from '@/components/organization/shared/locations';
import { useLegalEntityNames } from '@/components/organization/shared/hooks';
import type { ActiveFilter, OnlinePaymentFilter } from '@/components/organization/shared/types';
import { CsvImportExport, fetchAllPages } from '@/components/csv-import-export';
import {
  locationColumns,
  startLocationImport,
  locationMatching,
} from '@/components/organization/import-export';
import { queryKeys } from '@/lib/query-keys';
import { useListLimit } from '@/lib/list-limit';

export function HospitalsPageClient() {
  // The location whose edit panel is open over the list (in place, like every other edit).
  const [editingId, setEditingId] = useState<string | null>(null);
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  // Queries and the URL wait for a pause in typing; the box updates at once.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [activeFilter, setActiveFilter] = useUrlParam<ActiveFilter>('status', '', [
    'active',
    'inactive',
  ]);
  const [stateFilter, setStateFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [onlinePaymentFilter, setOnlinePaymentFilter] = useState<OnlinePaymentFilter>('');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const cityOptions = getCitiesForState(stateFilter);

  useEffect(() => {
    if (cityFilter && cityOptions.length > 0 && !cityOptions.includes(cityFilter)) {
      setCityFilter('');
    }
  }, [cityFilter, cityOptions]);

  const entityNamesQuery = useLegalEntityNames();
  const locationsQuery = useQuery({
    queryFn: async () => {
      const response = await organizationApi.listHospitals({
        city: cityFilter || undefined,
        isActive: activeFilterToBoolean(activeFilter),
        limit,
        onlinePaymentOption: onlinePaymentFilter || undefined,
        page,
        search,
        sortBy,
        sortOrder,
        state: stateFilter || undefined,
      });

      return response.data;
    },
    queryKey: queryKeys.hospitals({
      limit,
      activeFilter,
      cityFilter,
      onlinePaymentFilter,
      page,
      search,
      sortBy,
      sortOrder,
      stateFilter,
    }),
  });

  // Under the list's own key, so whatever refreshes the list refreshes these counts too.
  const statsQuery = useQuery({
    queryFn: async () => {
      const count = async (isActive?: boolean) =>
        (await organizationApi.listHospitals({ isActive, limit: 0 })).data.meta.total;
      return { all: await count() };
    },
    queryKey: queryKeys.hospitals('stats'),
  });
  const stats = statsQuery.data;

  const statusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      organizationApi.updateHospital(id, { isActive }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Location status was not updated',
        variant: 'error',
      });
    },
    onSettled() {
      setStatusUpdatingId(null);
    },
    onSuccess(_, variables) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.hospitals() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.hospitalOptions() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myAccess() });
      showToast({
        recordId: variables.id,
        title: variables.isActive ? 'Location activated' : 'Location deactivated',
        variant: 'success',
      });
    },
  });

  const items = locationsQuery.data?.items ?? [];
  const entityOf = (location: HospitalRecord) =>
    location.legalEntityId ? entityNamesQuery.data?.get(location.legalEntityId) : undefined;
  // Named by its entity's Location column, as the Legal Entities list shows it.
  const locationTitle = (location: HospitalRecord) =>
    entityOf(location)?.locationName ?? getLocationTitle(location);
  const meta = locationsQuery.data?.meta ?? {
    limit,
    page,
    total: 0,
    totalPages: 1,
  };

  const hasFilters = Boolean(
    searchInput || activeFilter || stateFilter || cityFilter || onlinePaymentFilter,
  );

  function clearFilters() {
    setSearch('');
    setActiveFilter('');
    setStateFilter('');
    setCityFilter('');
    setOnlinePaymentFilter('');
    setPage(1);
  }

  async function toggleLocationStatus(location: HospitalRecord) {
    const nextIsActive = !location.isActive;
    const confirmed = await confirmStatusChange(confirm, {
      activate: nextIsActive,
      effect: freezeServicesMessage,
      name: getLocationTitle(location),
    });

    if (!confirmed) {
      return;
    }

    setStatusUpdatingId(location.id);
    statusMutation.mutate({ id: location.id, isActive: nextIsActive });
  }

  return (
    <section className="space-y-5">
      <PageHeader
        count={stats?.all}
        action={
          <>
            <CsvImportExport
              columns={locationColumns(entityNamesQuery.data)}
              exportRows={() =>
                fetchAllPages((exportPage) =>
                  organizationApi.listHospitals({
                    city: cityFilter || undefined,
                    isActive: activeFilterToBoolean(activeFilter),
                    limit: 100,
                    onlinePaymentOption: onlinePaymentFilter || undefined,
                    page: exportPage,
                    search,
                    sortBy,
                    sortOrder,
                    state: stateFilter || undefined,
                  }),
                )
              }
              filename="locations"
              matching={locationMatching}
              noun="locations"
              onImported={() => {
                void queryClient.invalidateQueries({ queryKey: queryKeys.hospitals() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.hospitalOptions() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.myAccess() });
              }}
              startImport={
                hasPermission('HOSPITAL_CREATE')
                  ? () => startLocationImport(organizationApi)
                  : undefined
              }
            />
            <IfCanOpen href="/masters/locations/new">
              <Button asChild>
                <Link href="/masters/locations/new">
                  <Plus className="h-4 w-4" />
                  New location
                </Link>
              </Button>
            </IfCanOpen>
          </>
        }
        icon={MapPin}
        subtitle="Manage operating locations for food and cafeteria services."
        title="Locations"
      />
      <Panel>
        <ListToolbar>
          <SearchInput
            label="Search locations"
            placeholder="Name, code, city or bill prefix"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            value={searchInput}
          />
          <FiltersMenu
            activeCount={
              [activeFilter, stateFilter, cityFilter, onlinePaymentFilter].filter(Boolean).length
            }
          >
            <FilterField label="Status">
              <ActiveFilterSelect
                onChange={(value) => {
                  setActiveFilter(value);
                  setPage(1);
                }}
                value={activeFilter}
              />
            </FilterField>
            <FilterField label="State">
              <Select
                onChange={(event) => {
                  setStateFilter(event.target.value);
                  setPage(1);
                }}
                value={stateFilter}
              >
                <option value="">All states</option>
                {INDIAN_STATES.map((state) => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="City">
              <Select
                disabled={!stateFilter}
                onChange={(event) => {
                  setCityFilter(event.target.value);
                  setPage(1);
                }}
                value={cityFilter}
              >
                <option value="">All cities</option>
                {cityOptions.map((city) => (
                  <option key={city} value={city}>
                    {city}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Online payment">
              <Select
                onChange={(event) => {
                  setOnlinePaymentFilter(event.target.value as OnlinePaymentFilter);
                  setPage(1);
                }}
                value={onlinePaymentFilter}
              >
                <option value="">All payment options</option>
                {onlinePaymentOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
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
              { label: 'Created date', value: 'createdAt' },
              { label: 'Updated date', value: 'updatedAt' },
              { label: 'Name', value: 'title' },
            ]}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton onClick={() => void locationsQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <DataTable
          className="phone-cards min-w-215 table-fixed"
          columns={[
            {
              cell: (location) => {
                const title = locationTitle(location);
                const displayName = getLocationDisplayName(location);

                return (
                  <span className="flex min-w-0 items-center gap-3">
                    <RecordAvatar name={title} />
                    <span className="min-w-0">
                      <p className={cn('truncate', tableStyles.title)}>{title}</p>
                      <p className="truncate text-xs text-ds-muted">
                        <span className={tableStyles.code}>{getLocationCode(location)}</span>
                        {displayName === title ? null : ` · ${displayName}`}
                      </p>
                    </span>
                  </span>
                );
              },
              className: 'w-[22%]',
              header: 'Location',
              key: 'location',
              sort: 'title',
            },
            {
              cell: (location) => {
                const entity = entityOf(location);

                return entity ? (
                  <p
                    className="line-clamp-2 text-ds-text-2"
                    title={`${entity.entityName} · ${entity.gstNumber}`}
                  >
                    {entity.entityName}
                  </p>
                ) : (
                  <span className="text-ds-text-3">Not set</span>
                );
              },
              className: 'w-[20%]',
              header: 'Entity',
              key: 'entity',
            },
            {
              cell: (location) => {
                const place = [location.city, location.state].filter(Boolean).join(', ');

                return (
                  <>
                    <p
                      className="line-clamp-1 text-ds-text-2"
                      title={location.address ?? undefined}
                    >
                      {nullableText(location.address)}
                    </p>
                    <p className="line-clamp-1 text-xs text-ds-muted">
                      {[place, getLocationPostalCode(location)].filter(Boolean).join(' ') ||
                        nullableText(null)}
                    </p>
                  </>
                );
              },
              className: 'w-[21%]',
              header: 'Address',
              key: 'address',
            },
            {
              cell: (location) =>
                onlinePaymentOptions.find((option) => option.value === location.onlinePaymentOption)
                  ?.label ?? 'None',
              cellClassName: 'text-ds-text-2',
              className: 'w-[10%]',
              header: 'Online payment',
              key: 'payment',
            },
            {
              cell: (location) => (
                <StatusToggleCell
                  disabled={
                    !hasPermission('HOSPITAL_UPDATE') ||
                    (statusMutation.isPending && statusUpdatingId === location.id)
                  }
                  isActive={location.isActive}
                  onToggle={() => void toggleLocationStatus(location)}
                  showFrozenMessage={!location.isActive}
                />
              ),
              className: 'w-[14%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (location) => <DateTimeCell value={location.updatedAt} />,
              className: 'w-[9%]',
              header: 'Updated',
              key: 'updated',
              sort: 'updatedAt',
            },
            {
              cell: (location) => (
                <span className="flex justify-end">
                  {canOpenPath(`/masters/locations/${location.id}/edit`, hasPermission) ? (
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${locationTitle(location)}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setEditingId(location.id);
                      }}
                    />
                  ) : null}
                </span>
              ),
              cellClassName: 'pr-3',
              className: 'w-14',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={locationsQuery.error}
              isError={locationsQuery.isError}
              isLoading={locationsQuery.isLoading}
              atLocation={false}
              label="locations"
            />
          )}
          rowKey={(location) => location.id}
          rows={items}
          sort={{
            by: sortBy,
            onChange: (field, order) => {
              setSortBy(field);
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
      {editingId ? (
        <HospitalLocationsPageClient hospitalId={editingId} onClose={() => setEditingId(null)} />
      ) : null}
    </section>
  );
}
