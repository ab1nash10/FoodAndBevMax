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
import { invalidateKitchenQueries } from '@/lib/query-invalidation';
import { useAuth } from '@/components/auth-provider';
import { useLocationContext, useMyLocations } from '@/components/location-context';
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
import type { Kitchen, SortOrder } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChefHat, MonitorPlay, Pencil, Plus } from 'lucide-react';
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
import type { ActiveFilter } from '@/components/organization/shared/types';
import { CsvImportExport, fetchAllPages } from '@/components/csv-import-export';
import {
  kitchenColumns,
  startKitchenImport,
  siteMatching,
} from '@/components/organization/import-export';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

export function KitchensPageClient() {
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('KITCHEN_UPDATE');
  const canSeeBoard = hasPermission('ORDER_VIEW');
  const [editingKitchen, setEditingKitchen] = useState<Kitchen | null>(null);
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
  const hospitalOptionsQuery = useMyLocations();

  useEffect(() => {
    setHospitalFilter(scopedHospitalId ?? '');
  }, [scopedHospitalId]);

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setPage(1);
  });

  const kitchensQuery = useQuery({
    queryFn: async () => {
      const response = await organizationApi.listKitchens({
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
    queryKey: queryKeys.kitchens({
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
          await organizationApi.listKitchens({
            hospitalId: scopedHospitalId ?? undefined,
            isActive,
            limit: 0,
          })
        ).data.meta.total;
      return { all: await count() };
    },
    queryKey: queryKeys.kitchens('stats', scopedHospitalId ?? 'all'),
  });
  const stats = statsQuery.data;

  const editMutation = useMutation({
    mutationFn: ({ id, isActive, name }: { id: string; isActive: boolean; name: string }) =>
      organizationApi.updateKitchen(id, { isActive, kitchenName: name }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Kitchen was not updated',
        variant: 'error',
      });
    },
    onSuccess(_, variables) {
      invalidateKitchenQueries(queryClient);
      showToast({ recordId: variables.id, title: 'Kitchen updated', variant: 'success' });
      setEditingKitchen(null);
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      organizationApi.updateKitchen(id, { isActive }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Kitchen status was not updated',
        variant: 'error',
      });
    },
    onSettled() {
      setStatusUpdatingId(null);
    },
    onSuccess(_, variables) {
      invalidateKitchenQueries(queryClient);
      showToast({
        recordId: variables.id,
        title: variables.isActive ? 'Kitchen activated' : 'Kitchen deactivated',
        variant: 'success',
      });
    },
  });

  const items = kitchensQuery.data?.items ?? [];
  const meta = kitchensQuery.data?.meta ?? {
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

  async function toggleKitchenStatus(kitchen: Kitchen) {
    const nextIsActive = !kitchen.isActive;

    if (nextIsActive && !kitchen.hospital.isActive) {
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
      name: kitchen.kitchenName,
    });

    if (!confirmed) {
      return;
    }

    setStatusUpdatingId(kitchen.id);
    statusMutation.mutate({ id: kitchen.id, isActive: nextIsActive });
  }

  return (
    <section className="space-y-5">
      <PageHeader
        count={stats?.all}
        action={
          <>
            <CsvImportExport
              columns={kitchenColumns}
              exportRows={() =>
                fetchAllPages((exportPage) =>
                  organizationApi.listKitchens({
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
              filename="kitchens"
              matching={siteMatching('kitchen')}
              noun="kitchens"
              onImported={() => {
                void queryClient.invalidateQueries({ queryKey: queryKeys.kitchens() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.kitchenOptions() });
              }}
              startImport={
                hasPermission('KITCHEN_CREATE')
                  ? () => startKitchenImport(organizationApi)
                  : undefined
              }
            />
            <IfCanOpen href="/masters/kitchens/new">
              <Button asChild>
                <Link href="/masters/kitchens/new">
                  <Plus className="h-4 w-4" />
                  New kitchen
                </Link>
              </Button>
            </IfCanOpen>
          </>
        }
        icon={ChefHat}
        subtitle="Manage production kitchens for location food service."
        title="Kitchens"
      />
      <Panel>
        <ListToolbar>
          <SearchInput
            label="Search kitchens"
            placeholder="Kitchen name, code or location"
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
              { label: 'Name', value: 'kitchenName' },
            ]}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton onClick={() => void kitchensQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <DataTable
          className="phone-cards min-w-160 table-fixed"
          columns={[
            {
              cell: (kitchen) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={kitchen.kitchenName} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn('truncate', tableStyles.title)}>{kitchen.kitchenName}</span>
                    <span className={cn('truncate', tableStyles.code)}>{kitchen.kitchenCode}</span>
                  </span>
                </span>
              ),
              className: 'w-[32%]',
              header: 'Kitchen',
              key: 'kitchen',
              sort: 'kitchenName',
            },
            {
              cell: (kitchen) => getLocationDisplayName(kitchen.hospital),
              cellClassName: 'text-ds-text-2',
              className: 'w-[28%]',
              header: 'Location',
              key: 'location',
            },
            {
              cell: (kitchen) => (
                <StatusToggleCell
                  disabled={
                    !canEdit || (statusMutation.isPending && statusUpdatingId === kitchen.id)
                  }
                  isActive={kitchen.isActive}
                  onToggle={() => void toggleKitchenStatus(kitchen)}
                  showFrozenMessage={!kitchen.hospital.isActive}
                />
              ),
              className: 'w-[22%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (kitchen) => <DateTimeCell value={kitchen.updatedAt} />,
              className: 'w-[14%]',
              header: 'Updated',
              key: 'updated',
              sort: 'updatedAt',
            },
            {
              cell: (kitchen) => (
                <span className="flex items-center justify-end gap-2">
                  {canSeeBoard ? (
                    <Button asChild size="sm" variant="outline">
                      <Link
                        aria-label={`Kitchen board for ${kitchen.kitchenName}`}
                        href={`/kitchen-board/${kitchen.id}`}
                        target="_blank"
                      >
                        <MonitorPlay aria-hidden="true" className="h-4 w-4" strokeWidth={1.8} />
                        Kitchen board
                      </Link>
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${kitchen.kitchenName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setEditingKitchen(kitchen);
                      }}
                    />
                  ) : null}
                </span>
              ),
              cellClassName: 'pr-3',
              className: canSeeBoard ? 'w-56' : 'w-14',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={kitchensQuery.error}
              isError={kitchensQuery.isError}
              isLoading={kitchensQuery.isLoading}
              label="kitchens"
            />
          )}
          rowKey={(kitchen) => kitchen.id}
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
        location={editingKitchen ? getLocationDisplayName(editingKitchen.hospital) : ''}
        nameLabel="Kitchen name"
        onClose={() => setEditingKitchen(null)}
        onSave={(values) =>
          editingKitchen && editMutation.mutate({ id: editingKitchen.id, ...values })
        }
        record={
          editingKitchen
            ? { isActive: editingKitchen.isActive, name: editingKitchen.kitchenName }
            : null
        }
        title="Edit kitchen"
      />
    </section>
  );
}
