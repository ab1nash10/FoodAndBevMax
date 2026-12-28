'use client';

import { Button } from '@aahar/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type {
  OrderChannel,
  OrderStatus,
  PaymentMode,
  PosBillListQuery,
  PosBillSummary,
  SortOrder,
} from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { CollectPaymentDialog } from '@/components/point-of-sale/collect-payment-dialog';
import { ComplimentaryRequests } from '@/components/point-of-sale/complimentary-requests';
import { useToast } from '@/components/toast-provider';
import { AppPageHeader, ListPager, RowAction, tableStyles } from '@/components/design-system';
import {
  FilterField,
  FiltersMenu,
  ListToolbar,
  RefreshButton,
  SortControl,
} from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { DataTable } from '@/components/data-table';
import { QueryState } from '@/components/location-empty-states';
import {
  PosBillPanel,
  counterLabel,
  formatMoney,
  paymentModeLabels,
  printBillCopy,
  todayInIndia,
  usePosCounter,
} from '@/components/point-of-sale/shared';
import { WeekStrip } from '@/components/point-of-sale/week-strip';
import { Input, Panel, Select } from '@/components/ui';
import { FilterSearch } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { statusPresentation } from '@/lib/status';
import {
  setUrlParams,
  useHrefWith,
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import { useListLimit } from '@/lib/list-limit';

const billStatuses: OrderStatus[] = ['PLACED', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED'];
const channels: OrderChannel[] = ['COUNTER', 'ROOM', 'TABLE'];
const paymentModes: PaymentMode[] = ['CARD', 'UPI', 'CASH', 'OTHER', 'PAY_LATER'];
// The payment filter's own choice: Pay later bills no till has collected yet.
const DUE = 'DUE';
const paymentChoices = [...paymentModes, DUE] as const;
const sortFields = ['placedAt', 'billNumber', 'grandTotal'] as const;

const placedDate = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeZone: 'Asia/Kolkata',
});
const placedTime = new Intl.DateTimeFormat('en-IN', {
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});
// Business days are plain YYYY-MM-DD dates, read at UTC midnight so no zone shifts them.
const businessDay = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });
const formatBusinessDay = (day: string) => businessDay.format(new Date(`${day}T00:00:00Z`));

/** Bill history, or (with `complimentary`) only the complimentary bills, for admins to review. */
/**
 * POS → Complimentary: the meals sent for approval, then (with Order history ticked) the
 * complimentary bills. Without Order history, only the meals sent for approval.
 */
export function ComplimentaryPageClient() {
  const { hasPermission } = useAuth();

  if (hasPermission('POS_ORDER_HISTORY')) return <BillHistoryPageClient complimentary />;

  return (
    <section className="space-y-4">
      <AppPageHeader
        description="Complimentary meals sent for approval, and what became of them in the last day."
        title="Complimentary"
      />
      <ComplimentaryRequests />
    </section>
  );
}

export function BillHistoryPageClient({ complimentary = false }: { complimentary?: boolean }) {
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();
  const { counters } = usePosCounter();
  const today = todayInIndia();
  const [billId] = useUrlParam('id');
  const hrefWith = useHrefWith();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  // Queries and the URL wait for a pause in typing; the box updates at once.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [from, setFrom] = useUrlParam('from', today);
  const [to, setTo] = useUrlParam('to', today);
  const [counterFilter, setCounterFilter] = useUrlParam('counter');
  const [channelFilter, setChannelFilter] = useUrlParam<'' | OrderChannel>('channel', '', channels);
  const [paymentFilter, setPaymentFilter] = useUrlParam<'' | PaymentMode | typeof DUE>(
    'payment',
    '',
    paymentChoices,
  );
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  // The Pay later bill whose payment is being collected at this till.
  const [collecting, setCollecting] = useState<PosBillSummary | null>(null);
  const [statusFilter, setStatusFilter] = useUrlParam<'' | OrderStatus>('view', '', billStatuses);
  const [sortBy, setSortBy] = useUrlParam<(typeof sortFields)[number]>(
    'sortBy',
    'placedAt',
    sortFields,
  );
  const [sortOrder, setSortOrder] = useUrlParam<SortOrder>('sort', 'desc', ['asc', 'desc']);
  /** The row's Print: the list has only a summary, so the whole bill is fetched (and kept for
   * its panel), then printed as the panel's Print bill does. */
  async function printFromRow(id: string) {
    try {
      const bill = await queryClient.fetchQuery({
        queryFn: async () => (await organizationApi.getPosBill(id)).data,
        queryKey: queryKeys.posBill(id),
      });
      await printBillCopy(bill);
    } catch (error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Could not print',
        variant: 'error',
      });
    }
  }
  // Complimentary bills carry no payment mode, so that filter has no place on their page.
  const payment = complimentary ? '' : paymentFilter;

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setCounterFilter('');
    setPage(1);
  });

  // Everything but the status, which the stat strip splits by.
  const baseQuery: PosBillListQuery = {
    channel: channelFilter || undefined,
    counterId: counterFilter,
    from,
    hospitalId: scopedHospitalId,
    isComplimentary: complimentary || undefined,
    paymentDue: payment === DUE || undefined,
    paymentMode: payment && payment !== DUE ? payment : undefined,
    search,
    to,
  };
  const filterKey = [
    complimentary,
    scopedHospitalId,
    counterFilter,
    from,
    to,
    channelFilter,
    payment,
    search,
  ] as const;

  const billsQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listPosBills({
          ...baseQuery,
          limit,
          page,
          sortBy,
          sortOrder,
          status: statusFilter || undefined,
        })
      ).data,
    queryKey: queryKeys.posBills(...filterKey, statusFilter, page, sortBy, sortOrder, limit),
  });

  const statsQuery = useQuery({
    queryFn: async () => {
      const { meta } = (await organizationApi.listPosBills({ ...baseQuery, limit: 0 })).data;

      return { all: meta.total };
    },
    queryKey: queryKeys.posBills('stats', ...filterKey),
  });

  const stats = statsQuery.data;
  const bills = billsQuery.data?.items ?? [];
  const meta = billsQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const isRange = from !== to;
  const activeFilterCount = [isRange, counterFilter, channelFilter, payment, statusFilter].filter(
    Boolean,
  ).length;
  const hasFilters = Boolean(searchInput || from !== today || to !== today || activeFilterCount);

  function clearFilters() {
    setSearch('');
    setFrom(today);
    setTo(today);
    setCounterFilter('');
    setChannelFilter('');
    setPaymentFilter('');
    setStatusFilter('');
    setPage(1);
  }

  return (
    <section className="space-y-4">
      <AppPageHeader
        count={stats?.all}
        description={
          complimentary
            ? 'Bills given free of charge. Admins review each one here with the reason it was given.'
            : 'Every bill raised at the counters, by business day.'
        }
        title={complimentary ? 'Complimentary' : 'Bill history'}
      />
      {complimentary ? <ComplimentaryRequests /> : null}
      <Panel className="overflow-hidden">
        <ListToolbar>
          <FilterSearch
            label="Search bills"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            placeholder="Invoice or order no., mobile, employee ID or room"
            value={searchInput}
          />
          <FiltersMenu activeCount={activeFilterCount}>
            <FilterField label="From date">
              <Input
                max={to}
                onChange={(event) => {
                  setFrom(event.target.value || today);
                  setPage(1);
                }}
                type="date"
                value={from}
              />
            </FilterField>
            <FilterField label="To date">
              <Input
                max={today}
                min={from}
                onChange={(event) => {
                  setTo(event.target.value || today);
                  setPage(1);
                }}
                type="date"
                value={to}
              />
            </FilterField>
            <FilterField label="Restaurant">
              <Select
                onChange={(event) => {
                  setCounterFilter(event.target.value);
                  setPage(1);
                }}
                value={counterFilter}
              >
                <option value="">All restaurants</option>
                {counters.map((counter) => (
                  <option key={counter.id} value={counter.id}>
                    {counterLabel(counter)}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Channel">
              <Select
                onChange={(event) => {
                  setChannelFilter(event.target.value as '' | OrderChannel);
                  setPage(1);
                }}
                value={channelFilter}
              >
                <option value="">All channels</option>
                <option value="COUNTER">Counter</option>
                <option value="ROOM">Room</option>
                <option value="TABLE">Table</option>
              </Select>
            </FilterField>
            {complimentary ? null : (
              <FilterField label="Payment mode">
                <Select
                  onChange={(event) => {
                    setPaymentFilter(event.target.value as '' | PaymentMode | typeof DUE);
                    setPage(1);
                  }}
                  value={paymentFilter}
                >
                  <option value="">All payment modes</option>
                  {paymentModes.map((mode) => (
                    <option key={mode} value={mode}>
                      {paymentModeLabels[mode]}
                    </option>
                  ))}
                  <option value={DUE}>Pay later, due</option>
                </Select>
              </FilterField>
            )}
            <FilterField label="Status">
              <Select
                onChange={(event) => {
                  setStatusFilter(event.target.value as '' | OrderStatus);
                  setPage(1);
                }}
                value={statusFilter}
              >
                <option value="">All statuses</option>
                {billStatuses.map((status) => (
                  <option key={status} value={status}>
                    {statusPresentation(status).label}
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
              setSortBy(value as (typeof sortFields)[number]);
              setPage(1);
            }}
            options={[
              { label: 'Placed', value: 'placedAt' },
              { label: 'Bill no', value: 'billNumber' },
              { label: 'Amount', value: 'grandTotal' },
            ]}
            order={sortOrder}
            sortBy={sortBy}
          />
          <RefreshButton
            onClick={() => {
              void billsQuery.refetch();
              void statsQuery.refetch();
            }}
          />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <div className="flex flex-wrap items-center justify-end gap-2 border-b border-ds-divider px-3 py-2">
          {isRange ? (
            <p className="mr-auto text-[12.5px] text-ds-text-3">
              {formatBusinessDay(from)} – {formatBusinessDay(to)}
            </p>
          ) : null}
          <WeekStrip
            anchor={to}
            onSelect={(day) => {
              setFrom(day);
              setTo(day);
              setPage(1);
            }}
            today={today}
            value={isRange ? null : from}
          />
        </div>
        {/* What a reviewer scans for; the rest (instructions, subtotal, GST, lines) is in the
            bill's panel, which its number opens. Complimentary bills have no payment mode, so
            their page shows the reason in that place. */}
        <DataTable
          className="phone-cards min-w-208 table-fixed"
          columns={[
            {
              cell: (bill) => (
                <>
                  <Link
                    className={cn(
                      tableStyles.num,
                      'block truncate rounded-sm text-[13px] font-semibold text-ds-text hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary',
                    )}
                    href={hrefWith({ id: bill.id })}
                    prefetch={false}
                  >
                    {bill.billNumber}
                  </Link>
                  <p className={cn('truncate', tableStyles.code)}>
                    {[
                      bill.orderNumber,
                      bill.roomNumber ? `Room ${bill.roomNumber}` : null,
                      bill.tableName ? `Table ${bill.tableName}` : null,
                      bill.customerName,
                      bill.customerMobile,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </>
              ),
              className: 'w-48',
              header: 'Bill',
              key: 'bill',
              sort: 'billNumber',
            },
            {
              cell: (bill) => {
                const placedAt = new Date(bill.placedAt);

                return (
                  <>
                    <p className="whitespace-nowrap text-ds-text-2">
                      {placedDate.format(placedAt)}
                    </p>
                    <p className="whitespace-nowrap text-[12px] text-ds-muted">
                      {placedTime.format(placedAt)}
                    </p>
                  </>
                );
              },
              className: 'w-32',
              header: 'Placed',
              key: 'placed',
              sort: 'placedAt',
            },
            {
              cell: (bill) => (
                <p className="truncate text-ds-text-2">{bill.restaurant.restaurantName}</p>
              ),
              header: 'Restaurant',
              key: 'counter',
            },
            {
              cell: (bill) => {
                const itemList = bill.items
                  .map((item) => `${item.quantity} × ${item.name}`)
                  .join(', ');

                return (
                  <>
                    <p className="text-ds-text">
                      {bill.itemCount === 1 ? '1 item' : `${bill.itemCount} items`}
                    </p>
                    <p className="truncate text-[12px] text-ds-muted" title={itemList || undefined}>
                      {itemList || '–'}
                    </p>
                  </>
                );
              },
              header: 'Items',
              key: 'items',
            },
            {
              align: 'end',
              cell: (bill) => (
                <>
                  <p
                    className={cn(
                      tableStyles.num,
                      bill.status === 'CANCELLED' ? 'text-ds-muted line-through' : 'text-ds-text',
                    )}
                  >
                    {formatMoney(bill.grandTotal)}
                  </p>
                  {/* No Status column (the user, 2026-12-27): only a cancelled bill says so. */}
                  {bill.status === 'CANCELLED' ? (
                    <p className="text-[12px] text-ds-status-bad-fg">Cancelled</p>
                  ) : null}
                  {bill.discountTotal ? (
                    <p className={cn('text-[12px] text-ds-muted', tableStyles.num)}>
                      −{formatMoney(bill.discountTotal)}
                      {bill.discountPercent ? ` · ${bill.discountPercent}%` : null}
                    </p>
                  ) : null}
                </>
              ),
              className: 'w-36',
              header: 'Total',
              key: 'total',
              sort: 'grandTotal',
            },
            complimentary
              ? {
                  cell: (bill) => (
                    <p className="line-clamp-2" title={bill.complimentaryReason ?? undefined}>
                      {bill.complimentaryReason || '–'}
                    </p>
                  ),
                  cellClassName: 'text-ds-text-2',
                  header: 'Reason',
                  key: 'reason',
                }
              : {
                  cell: (bill) => (
                    <>
                      <p className="truncate">
                        {bill.isComplimentary
                          ? 'Complimentary'
                          : bill.paymentMode
                            ? paymentModeLabels[bill.paymentMode]
                            : '–'}
                      </p>
                      {bill.paymentReference ? (
                        <p
                          className={cn('truncate', tableStyles.code)}
                          title={bill.paymentReference}
                        >
                          {bill.paymentReference}
                        </p>
                      ) : null}
                      {/* A Pay later room bill: due until a till collects it. */}
                      {bill.paymentMode === 'PAY_LATER' && bill.status !== 'CANCELLED' ? (
                        bill.collectedMode ? (
                          <p className="truncate text-[12px] text-ds-status-ok-fg">
                            Collected · {paymentModeLabels[bill.collectedMode]}
                          </p>
                        ) : (
                          <>
                            <p className="text-[12px] font-semibold text-ds-status-pending-fg">
                              Due
                            </p>
                            {hasPermission('POS_ORDER_CREATE') ? (
                              <Button
                                className="mt-1"
                                onClick={() => setCollecting(bill)}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                Collect payment
                              </Button>
                            ) : null}
                          </>
                        )
                      ) : null}
                    </>
                  ),
                  cellClassName: 'text-ds-text-3',
                  className: 'w-28',
                  header: 'Payment',
                  key: 'payment',
                },
            {
              // Printing is ticked per operator (2026-12-07).
              cell: (bill) =>
                hasPermission('POS_PRINT_BILL') ? (
                  <RowAction
                    icon={Printer}
                    label={`Print bill ${bill.billNumber}`}
                    onClick={() => void printFromRow(bill.id)}
                  />
                ) : null,
              className: 'w-12',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={billsQuery.error}
              hint={
                complimentary
                  ? 'Complimentary bills arrive when a till gives a meal free, or nothing matches the filters.'
                  : 'Bills arrive as the counters bill, or nothing matches the filters.'
              }
              isError={billsQuery.isError}
              isLoading={billsQuery.isLoading}
              label={complimentary ? 'complimentary bills' : 'bills'}
            />
          )}
          rowKey={(bill) => bill.id}
          rows={bills}
          sort={{
            by: sortBy,
            onChange: (by, order) => {
              setSortBy(by as (typeof sortFields)[number]);
              setSortOrder(order);
              setPage(1);
            },
            order: sortOrder,
          }}
        />
        <ListPager
          onLimitChange={setLimit}
          limit={meta.limit}
          noun="bill"
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
      <PosBillPanel billId={billId || null} onClose={() => setUrlParams({ id: null })} />
      {collecting ? (
        <CollectPaymentDialog
          bill={collecting}
          onClose={() => setCollecting(null)}
          onCollected={() => {
            setCollecting(null);
            showToast({
              title: `Payment collected for ${collecting.billNumber}`,
              variant: 'success',
            });
            void queryClient.invalidateQueries({ queryKey: queryKeys.posBills() });
          }}
        />
      ) : null}
    </section>
  );
}
