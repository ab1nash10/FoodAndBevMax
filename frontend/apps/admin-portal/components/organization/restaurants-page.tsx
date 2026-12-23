'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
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
import { useLocationContext } from '@/components/location-context';
import { useToast } from '@/components/toast-provider';
import { Badge, Panel } from '@/components/ui';
import { Toggle } from '@/components/ui-controls';
import { IfCanOpen } from '@/components/record-link';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { canOpenPath } from '@/lib/navigation';
import {
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';
import type { Restaurant, SortOrder } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { cn } from '@/lib/utils';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, BadgePercent, Pencil, Plus, QrCode, Utensils } from 'lucide-react';
import {
  ActiveFilterSelect,
  PageHeader,
  PaginationControls,
  QueryState,
  SearchInput,
} from '@/components/organization/shared/list-controls';
import { activeFilterToBoolean, formatDate } from '@/components/organization/shared/utils';
import {
  formatRestaurantLocationDisplay,
  freezeServicesMessage,
} from '@/components/organization/shared/locations';
import {
  getRestaurantStatusBadges,
  allowsOnlineOrdering,
  isRestaurantOpen,
} from '@/components/organization/shared/restaurants';
import { MenuQrDialog } from '@/components/organization/shared/menu-qr-dialog';
import { RestaurantEditPageClient } from '@/components/organization/restaurant-form-pages';
import { StaffDiscountPanel } from '@/components/organization/staff-discount-panel';
import type { ActiveFilter } from '@/components/organization/shared/types';
import { queryKeys } from '@/lib/query-keys';
import { QrZipButton } from '@/components/qr-zip-button';
import { fetchAllPages } from '@/components/csv-import-export';
import { fetchQrOrigin } from '@/lib/qr-order';
import { prefetchOnIntent, restaurantDetailQuery } from '@/lib/detail-queries';
import { useListLimit } from '@/lib/list-limit';

function RestaurantThumbnail({ restaurant }: Readonly<{ restaurant: Restaurant }>) {
  if (restaurant.thumbnailUrl) {
    return (
      <div
        aria-label={`${restaurant.restaurantName} thumbnail`}
        className="h-14 w-14 shrink-0 rounded-lg border border-ds-border bg-cover bg-center shadow-xs"
        role="img"
        // Quoted, so a stored value cannot break out of url(); prefixed, so an uploaded
        // /uploads/... path resolves under the routing prefix like the avatars do.
        style={{ backgroundImage: `url(${JSON.stringify(withBasePath(restaurant.thumbnailUrl))})` }}
      />
    );
  }

  return <RecordAvatar name={restaurant.restaurantName} />;
}

/** The address a restaurant's QR opens on a guest's phone. */
async function restaurantOrderUrl(origin: string, id: string): Promise<string> {
  const token = (await organizationApi.getRestaurantBoardLink(id)).data.boardToken;

  return `${origin}${withBasePath(`/order/${id}?token=${token}`)}`;
}

export function RestaurantsPageClient() {
  const router = useRouter();
  // The restaurant whose edit panel is open over the list (in place, like every other edit).
  const [editingId, setEditingId] = useState<string | null>(null);
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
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
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [onlineUpdatingId, setOnlineUpdatingId] = useState<string | null>(null);
  const [staffDiscountRestaurant, setStaffDiscountRestaurant] = useState<Restaurant | null>(null);
  const [qrRestaurant, setQrRestaurant] = useState<Restaurant | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());

  const restaurantsQuery = useQuery({
    queryFn: async () => {
      const response = await organizationApi.listRestaurants({
        hospitalId: scopedHospitalId,
        isActive: activeFilterToBoolean(activeFilter),
        limit,
        page,
        search,
        sortBy,
        sortOrder,
      });

      return response.data;
    },
    queryKey: queryKeys.restaurants({
      limit,
      activeFilter,
      page,
      scopedHospitalId,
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
          await organizationApi.listRestaurants({
            hospitalId: scopedHospitalId,
            isActive,
            limit: 0,
          })
        ).data.meta.total;
      return { all: await count() };
    },
    queryKey: queryKeys.restaurants('stats', scopedHospitalId ?? 'all'),
  });
  const stats = statsQuery.data;
  /** The restaurants' menu QR codes (pickup at the counter). */
  async function restaurantCodes(restaurants: Restaurant[]) {
    const origin = await fetchQrOrigin();

    return Promise.all(
      restaurants.map(async (restaurant) => ({
        subtitle: 'Scan to order',
        title: restaurant.restaurantName,
        url: await restaurantOrderUrl(origin, restaurant.id),
      })),
    );
  }

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setPage(1);
  });

  const onlineToggleMutation = useMutation({
    // The Online Ordering switch is the Online Orders option, not the Offline one.
    mutationFn: ({ id, nextIsOnline }: { id: string; nextIsOnline: boolean }) =>
      organizationApi.updateRestaurant(id, { isOnlineOrdersEnabled: nextIsOnline }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Online ordering was not updated',
        variant: 'error',
      });
    },
    onSettled() {
      setOnlineUpdatingId(null);
    },
    onSuccess(_, variables) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurants() });
      showToast({
        recordId: variables.id,
        title: variables.nextIsOnline ? 'Online ordering turned on' : 'Online ordering turned off',
        variant: 'success',
      });
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      // Offline means not active, so it follows this switch.
      organizationApi.updateRestaurant(id, { isActive, isOffline: !isActive }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Restaurant status was not updated',
        variant: 'error',
      });
    },
    onSuccess(_, variables) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurants() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOptions() });
      showToast({
        recordId: variables.id,
        title: variables.isActive ? 'Restaurant activated' : 'Restaurant deactivated',
        variant: 'success',
      });
    },
  });

  const hasFilters = Boolean(searchInput || activeFilter);

  function clearFilters() {
    setSearch('');
    setActiveFilter('');
    setPage(1);
  }

  async function toggleRestaurantStatus(restaurant: Restaurant) {
    const nextIsActive = !restaurant.isActive;
    const confirmed = await confirmStatusChange(confirm, {
      activate: nextIsActive,
      effect: freezeServicesMessage,
      name: restaurant.restaurantName,
    });

    if (!confirmed) {
      return;
    }

    statusMutation.mutate({ id: restaurant.id, isActive: nextIsActive });
  }

  const items = restaurantsQuery.data?.items ?? [];
  const meta = restaurantsQuery.data?.meta ?? {
    limit,
    page,
    total: 0,
    totalPages: 1,
  };
  const canEditRestaurant = (restaurant: Restaurant) =>
    canOpenPath(`/masters/restaurants/${restaurant.id}/edit`, hasPermission);
  const sortOptions = [
    { label: 'Created date', value: 'createdAt' },
    { label: 'Restaurant name', value: 'restaurantName' },
    { label: 'Restaurant code', value: 'restaurantCode' },
    { label: 'Status', value: 'isActive' },
  ];

  const handleOnlineToggle = async (restaurant: Restaurant) => {
    const nextIsOnline = !allowsOnlineOrdering(restaurant);
    const confirmed = await confirm(
      nextIsOnline
        ? {
            confirmLabel: 'Turn on',
            description: 'Customers can place online orders straight away.',
            title: `Turn on online ordering for ${restaurant.restaurantName}?`,
          }
        : {
            confirmLabel: 'Turn off',
            description: 'Customers can’t place online orders until it is turned on again.',
            title: `Turn off online ordering for ${restaurant.restaurantName}?`,
            tone: 'danger',
          },
    );

    if (!confirmed) return;
    setOnlineUpdatingId(restaurant.id);
    onlineToggleMutation.mutate({ id: restaurant.id, nextIsOnline });
  };

  return (
    <section className="space-y-5">
      <PageHeader
        count={stats?.all}
        action={
          <>
            <QrZipButton
              all={() =>
                fetchAllPages((qrPage) =>
                  organizationApi.listRestaurants({
                    hospitalId: scopedHospitalId,
                    isActive: activeFilterToBoolean(activeFilter),
                    limit: 100,
                    page: qrPage,
                    search,
                    sortBy,
                    sortOrder,
                  }),
                )
              }
              codes={restaurantCodes}
              ticked={items.filter((restaurant) => checked.has(restaurant.id))}
              zipName="restaurant-qr-codes"
            />
            <IfCanOpen href="/masters/restaurants/new">
              <Button asChild>
                <Link href="/masters/restaurants/new">
                  <Plus className="h-4 w-4" />
                  New restaurant
                </Link>
              </Button>
            </IfCanOpen>
          </>
        }
        icon={Utensils}
        subtitle="Manage restaurant profiles and ordering availability."
        title="Restaurants"
      />
      <Panel>
        <ListToolbar>
          <SearchInput
            label="Search restaurants"
            placeholder="Name, code, mobile, GST or FSSAI no."
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            value={searchInput}
          />
          <FiltersMenu activeCount={activeFilter ? 1 : 0}>
            <FilterField label="Status">
              <ActiveFilterSelect
                onChange={(value) => {
                  setActiveFilter(value);
                  setPage(1);
                }}
                value={activeFilter}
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
            options={sortOptions}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton onClick={() => void restaurantsQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <DataTable
          className="phone-cards min-w-215 table-fixed"
          columns={[
            {
              cell: (restaurant) => (
                <div className="flex min-w-0 items-center gap-3">
                  <RestaurantThumbnail restaurant={restaurant} />
                  <div className="min-w-0">
                    <p className={cn('truncate', tableStyles.title)}>{restaurant.restaurantName}</p>
                    <p className="mt-0.5 line-clamp-1 text-[13px] text-ds-muted">
                      {formatRestaurantLocationDisplay(restaurant.hospital)}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-ds-muted">
                      <span className={tableStyles.code}>{restaurant.restaurantCode}</span>
                      {' · Updated '}
                      {formatDate(restaurant.updatedAt)}
                    </p>
                  </div>
                </div>
              ),
              className: 'w-[34%]',
              header: 'Restaurant',
              key: 'restaurant',
              sort: 'restaurantName',
            },
            {
              cell: (restaurant) => {
                const isOpen = isRestaurantOpen(restaurant);
                const isOnline = allowsOnlineOrdering(restaurant);

                return (
                  // Both switches read the same way: the switch, then its state.
                  <div
                    className="flex items-center gap-2"
                    // A closed restaurant takes no online orders; its switch is locked off.
                    title={isOpen ? undefined : 'Activate the restaurant to change online ordering'}
                  >
                    <Toggle
                      ariaLabel={`${restaurant.restaurantName} online ordering`}
                      checked={isOnline}
                      disabled={
                        !canEditRestaurant(restaurant) ||
                        onlineUpdatingId === restaurant.id ||
                        !isOpen
                      }
                      onChange={() => void handleOnlineToggle(restaurant)}
                    />
                    <span
                      className={cn(
                        'text-xs font-bold',
                        isOnline ? 'text-ds-status-ok-fg' : 'text-ds-muted',
                      )}
                    >
                      {isOnline ? 'On' : 'Off'}
                    </span>
                  </div>
                );
              },
              className: 'w-[15%] whitespace-nowrap',
              header: 'Online ordering',
              key: 'online',
            },
            {
              cell: (restaurant) => (
                <div className="flex items-center gap-2">
                  <Toggle
                    ariaLabel={`${restaurant.restaurantName} restaurant availability`}
                    checked={restaurant.isActive}
                    disabled={!canEditRestaurant(restaurant) || statusMutation.isPending}
                    onChange={() => void toggleRestaurantStatus(restaurant)}
                  />
                  <span
                    className={cn(
                      'text-xs font-bold',
                      restaurant.isActive ? 'text-ds-status-ok-fg' : 'text-ds-muted',
                    )}
                  >
                    {restaurant.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
              ),
              className: 'w-[16%] whitespace-nowrap',
              header: 'Availability',
              key: 'availability',
              sort: 'isActive',
            },
            {
              cell: (restaurant) => {
                const statusBadges = getRestaurantStatusBadges(restaurant);

                return statusBadges.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {statusBadges.map((badge) => (
                      <Badge key={badge.label} variant={badge.variant}>
                        {badge.label}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-ds-muted">None set</span>
                );
              },
              className: 'w-[21%]',
              header: 'Restaurant status',
              key: 'status',
            },
            {
              cell: (restaurant) => {
                const ordersHref = `/masters/restaurants/${restaurant.id}/orders`;
                // The edit panel's data loads on intent (hover or focus on Edit).
                const prefetchDetail = prefetchOnIntent(() =>
                  queryClient.prefetchQuery(restaurantDetailQuery(restaurant.id)),
                );

                return (
                  <span className="flex justify-end gap-0.5">
                    {canEditRestaurant(restaurant) ? (
                      <RowAction
                        icon={Pencil}
                        label={`Edit ${restaurant.restaurantName}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setEditingId(restaurant.id);
                        }}
                        {...prefetchDetail}
                      />
                    ) : null}
                    {hasPermission('RESTAURANT_UPDATE') ? (
                      <RowAction
                        icon={QrCode}
                        label={`Menu and ordering QR for ${restaurant.restaurantName}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setQrRestaurant(restaurant);
                        }}
                      />
                    ) : null}
                    <RowAction
                      icon={BadgePercent}
                      label={`Staff discount for ${restaurant.restaurantName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setStaffDiscountRestaurant(restaurant);
                      }}
                      title="Staff discount"
                    />
                    {canOpenPath(ordersHref, hasPermission) ? (
                      // Activity: the restaurant's live orders and its TV board.
                      <RowAction
                        icon={Activity}
                        label={`Activity for ${restaurant.restaurantName}: orders and TV board`}
                        onClick={(event) => {
                          event.stopPropagation();
                          router.push(ordersHref);
                        }}
                      />
                    ) : null}
                  </span>
                );
              },
              cellClassName: 'pr-3',
              className: 'w-40',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={restaurantsQuery.error}
              isError={restaurantsQuery.isError}
              isLoading={restaurantsQuery.isLoading}
              label="restaurants"
            />
          )}
          rowKey={(restaurant) => restaurant.id}
          rows={items}
          selection={{
            checked,
            label: (restaurant) => restaurant.restaurantName,
            noun: 'restaurants',
            onChange: setChecked,
          }}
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
        <RestaurantEditPageClient onClose={() => setEditingId(null)} restaurantId={editingId} />
      ) : null}
      <StaffDiscountPanel
        onClose={() => setStaffDiscountRestaurant(null)}
        restaurant={staffDiscountRestaurant}
      />
      {qrRestaurant ? (
        <MenuQrDialog
          description="Anyone can scan this code to order on their own phone, pay by UPI and pick it up at the counter. For delivery to a room, patients scan the QR on their bed (Rooms & Tables)."
          fileName={`restaurant-${qrRestaurant.id}-menu-qr`}
          getUrl={(origin) => restaurantOrderUrl(origin, qrRestaurant.id)}
          id={qrRestaurant.id}
          linkNote="Anyone with this link can order from this restaurant, like scanning the QR."
          name={qrRestaurant.restaurantName}
          onClose={() => setQrRestaurant(null)}
          steps="Point a phone camera at the code. Guests add dishes, confirm a staff discount if they have one, pay by UPI and collect the order at the counter."
        />
      ) : null}
    </section>
  );
}
