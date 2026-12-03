'use client';

import Link from 'next/link';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import { confirmStatusChange, useConfirm } from '@/components/confirm-provider';
import {
  FilterField,
  FiltersMenu,
  ListToolbar,
  RefreshButton,
  SortControl,
} from '@/components/list-toolbar';
import { useAuth } from '@/components/auth-provider';
import { useLocationContext } from '@/components/location-context';
import { DateTimeCell, RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
import { EditMasterDialog } from '@/components/organization/shared/edit-master-dialog';
import { useToast } from '@/components/toast-provider';
import { Panel, Select } from '@/components/ui';
import {
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';
import { IfCanOpen } from '@/components/record-link';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import type { SortOrder, Store as StoreRecord } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Store } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ActiveFilterSelect,
  PageHeader,
  PaginationControls,
  QueryState,
  SearchInput,
  StatusToggleCell,
} from '@/components/organization/shared/list-controls';
import { activeFilterToBoolean } from '@/components/organization/shared/utils';
import {
  formatLocationOption,
  freezeServicesMessage,
  getLocationDisplayName,
  inactiveLocationMessage,
} from '@/components/organization/shared/locations';
import { useHospitalOptions } from '@/components/organization/shared/hooks';
import type { ActiveFilter } from '@/components/organization/shared/types';
import { CsvImportExport, fetchAllPages } from '@/components/csv-import-export';
import {
  storeColumns,
  startStoreImport,
  siteMatching,
} from '@/components/organization/import-export';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

export function StoresPageClient() {
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('STORE_UPDATE');
  const [editingStore, setEditingStore] = useState<StoreRecord | null>(null);
  const { showToast } = useToast();
  const confirm = useConfirm();
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  // Queries and the URL wait for a pause in typing; the box updates at once.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [activeFilter, setActiveFilter] = useUrlParam<ActiveFilter>('status', '', [
    'active',
    'inactive',
  ]);
  const [hospitalFilter, setHospitalFilter] = useState(scopedHospitalId ?? '');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const hospitalOptionsQuery = useHospitalOptions();

  useEffect(() => {
    setHospitalFilter(scopedHospitalId ?? '');
  }, [scopedHospitalId]);

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setPage(1);
  });

  const storesQuery = useQuery({
    queryFn: async () => {
      const response = await organizationApi.listStores({
        hospitalId: hospitalFilter || undefined,
        isActive: activeFilterToBoolean(activeFilter),
        limit,
        page,
        search,
        sortBy,
        sortOrder,
      });

      return response.data;
    },
    queryKey: queryKeys.stores({
      limit,
      activeFilter,
      hospitalFilter,
      page,
      search,
      sortBy,
      sortOrder,
    }),
  });

  // Under the list's own key, so whatever refreshes the list refreshes these counts too.
  const statsQuery = useQuery({
    queryFn: async () => {
      const count = async (isActive?: boolean) =>
        (
          await organizationApi.listStores({
            hospitalId: scopedHospitalId ?? undefined,
            isActive,
            limit: 0,
          })
        ).data.meta.total;
      return { all: await count() };
    },
    queryKey: queryKeys.stores('stats', scopedHospitalId ?? 'all'),
  });
  const stats = statsQuery.data;

  const editMutation = useMutation({
    mutationFn: ({ id, isActive, name }: { id: string; isActive: boolean; name: string }) =>
      organizationApi.updateStore(id, { isActive, storeName: name }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Store was not updated',
        variant: 'error',
      });
    },
    onSuccess(_, variables) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.stores() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.storeOptions() });
      showToast({ recordId: variables.id, title: 'Store updated', variant: 'success' });
      setEditingStore(null);
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      organizationApi.updateStore(id, { isActive }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Store status was not updated',
        variant: 'error',
      });
    },
    onSettled() {
      setStatusUpdatingId(null);
    },
    onSuccess(_, variables) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.stores() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.storeOptions() });
      showToast({
        recordId: variables.id,
        title: variables.isActive ? 'Store activated' : 'Store deactivated',
        variant: 'success',
      });
    },
  });

  const items = storesQuery.data?.items ?? [];
  const meta = storesQuery.data?.meta ?? {
    limit,
    page,
    total: 0,
    totalPages: 1,
  };

  const hasFilters = Boolean(
    searchInput || activeFilter || hospitalFilter !== (scopedHospitalId ?? ''),
  );

  function clearFilters() {
    setSearch('');
    setActiveFilter('');
    setHospitalFilter(scopedHospitalId ?? '');
    setPage(1);
  }

  async function toggleStoreStatus(store: StoreRecord) {
    const nextIsActive = !store.isActive;

    if (nextIsActive && !store.hospital.isActive) {
      showToast({
        description: inactiveLocationMessage,
        title: 'Location is inactive',
        variant: 'info',
      });
      return;
    }

    const confirmed = await confirmStatusChange(confirm, {
      activate: nextIsActive,
      effect: freezeServicesMessage,
      name: store.storeName,
    });

    if (!confirmed) {
      return;
    }

    setStatusUpdatingId(store.id);
    statusMutation.mutate({ id: store.id, isActive: nextIsActive });
  }

  return (
    <section className="space-y-5">
      <PageHeader
        count={stats?.all}
        action={
          <>
            <CsvImportExport
              columns={storeColumns}
              exportRows={() =>
                fetchAllPages((exportPage) =>
                  organizationApi.listStores({
                    hospitalId: hospitalFilter || undefined,
                    isActive: activeFilterToBoolean(activeFilter),
                    limit: 100,
                    page: exportPage,
                    search,
                    sortBy,
                    sortOrder,
                  }),
                )
              }
              filename="stores"
              matching={siteMatching('store')}
              noun="stores"
              onImported={() => {
                void queryClient.invalidateQueries({ queryKey: queryKeys.stores() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.storeOptions() });
              }}
              startImport={
                hasPermission('STORE_CREATE') ? () => startStoreImport(organizationApi) : undefined
              }
            />
            <IfCanOpen href="/masters/stores/new">
              <Button asChild>
                <Link href="/masters/stores/new">
                  <Plus className="h-4 w-4" />
                  New store
                </Link>
              </Button>
            </IfCanOpen>
          </>
        }
        icon={Store}
        subtitle="Manage F&B stores linked to locations."
        title="Stores"
      />
      <Panel>
        <ListToolbar>
          <SearchInput
            label="Search stores"
            placeholder="Store name, code, type or location"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            value={searchInput}
          />
          <FiltersMenu
            activeCount={
              [activeFilter, hospitalFilter !== (scopedHospitalId ?? '')].filter(Boolean).length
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
            <FilterField label="Location">
              <Select
                disabled={hospitalOptionsQuery.isLoading || Boolean(scopedHospitalId)}
                onChange={(event) => {
                  setHospitalFilter(event.target.value);
                  setPage(1);
                }}
                value={hospitalFilter}
              >
                <option value="">All locations</option>
                {hospitalOptionsQuery.data?.map((hospital) => (
                  <option key={hospital.id} value={hospital.id}>
                    {formatLocationOption(hospital)}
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
              { label: 'Name', value: 'storeName' },
            ]}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton onClick={() => void storesQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <DataTable
          className="phone-cards min-w-160 table-fixed"
          columns={[
            {
              cell: (store) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={store.storeName} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn('truncate', tableStyles.title)}>{store.storeName}</span>
                    <span className={cn('truncate', tableStyles.code)}>{store.storeCode}</span>
                  </span>
                </span>
              ),
              className: 'w-[32%]',
              header: 'Store/F&B',
              key: 'store',
              sort: 'storeName',
            },
            {
              cell: (store) => getLocationDisplayName(store.hospital),
              cellClassName: 'text-ds-text-2',
              className: 'w-[28%]',
              header: 'Location',
              key: 'location',
            },
            {
              cell: (store) => (
                <StatusToggleCell
                  disabled={!canEdit || (statusMutation.isPending && statusUpdatingId === store.id)}
                  isActive={store.isActive}
                  onToggle={() => void toggleStoreStatus(store)}
                  showFrozenMessage={!store.hospital.isActive}
                />
              ),
              className: 'w-[22%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (store) => <DateTimeCell value={store.updatedAt} />,
              className: 'w-[14%]',
              header: 'Updated',
              key: 'updated',
              sort: 'updatedAt',
            },
            {
              cell: (store) => (
                <span className="flex justify-end">
                  {canEdit ? (
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${store.storeName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setEditingStore(store);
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
              error={storesQuery.error}
              isError={storesQuery.isError}
              isLoading={storesQuery.isLoading}
              label="stores"
            />
          )}
          rowKey={(store) => store.id}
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
      <EditMasterDialog
        isPending={editMutation.isPending}
        location={editingStore ? getLocationDisplayName(editingStore.hospital) : ''}
        nameLabel="Store name"
        onClose={() => setEditingStore(null)}
        onSave={(values) => editingStore && editMutation.mutate({ id: editingStore.id, ...values })}
        record={
          editingStore ? { isActive: editingStore.isActive, name: editingStore.storeName } : null
        }
        title="Edit store"
      />
    </section>
  );
}
