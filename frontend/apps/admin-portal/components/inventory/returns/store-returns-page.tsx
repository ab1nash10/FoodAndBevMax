'use client';

import type { Transfer } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { DataTable } from '@/components/data-table';
import { AppPageHeader, ListPager, tableStyles } from '@/components/design-system';
import { QueryState } from '@/components/inventory/shared/components';
import { formatQuantity, plural } from '@/components/inventory/shared/utils';
import { useLocationNames } from '@/components/inventory/use-locations';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { formatDateTime } from '@/components/point-of-sale/shared';
import { Panel } from '@/components/ui';
import { FilterSearch, SegmentedControl } from '@/components/ui-controls';
import { organizationApi } from '@/lib/api';
import { prefetchOnIntent, transferDetailQuery } from '@/lib/detail-queries';
import { useListLimit } from '@/lib/list-limit';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import { ReturnSheet } from './return-sheet';

type ReturnsView = 'ACKNOWLEDGED' | 'PENDING_ACKNOWLEDGEMENT';

const sentTotal = (transfer: Transfer) =>
  transfer.lines.reduce((total, line) => total + line.sentQty, 0);

/**
 * Store → Return from store (the user, 2026-12-29, was Count returns): the MRP stock tills sent
 * back, each reviewed on a sheet like Counter shifts'.
 */
export function StoreReturnsPageClient() {
  const { scopedHospitalId } = useLocationContext();
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const locationName = useLocationNames(hasPermission);
  const [view, setView] = useUrlParam<ReturnsView>('view', 'PENDING_ACKNOWLEDGEMENT', [
    'ACKNOWLEDGED',
    'PENDING_ACKNOWLEDGEMENT',
  ]);
  // The dashboard's queue links straight to one return.
  const [openId, setOpenId] = useUrlParam('id');
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage, 25);
  const isWaiting = view === 'PENDING_ACKNOWLEDGEMENT';
  const returnsQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listTransfers({
          destinationType: 'STORE',
          hospitalId: scopedHospitalId,
          limit,
          page,
          search: search.trim() || undefined,
          sortBy: 'createdAt',
          sortOrder: isWaiting ? 'asc' : 'desc',
          status: view,
        })
      ).data,
    queryKey: queryKeys.transfers(
      'store-returns',
      scopedHospitalId ?? 'all',
      view,
      search,
      page,
      limit,
    ),
  });
  const meta = returnsQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };

  return (
    <section className="space-y-4">
      <ReturnSheet canReview id={openId || null} onClose={() => setOpenId('')} />
      <AppPageHeader
        count={returnsQuery.data?.meta.total}
        description="MRP stock the tills sent back to the store, reviewed here."
        title="Return from store"
      />
      <Panel aria-label="Returns to the store" className="overflow-hidden" role="region">
        <ListToolbar>
          <FilterSearch
            label="Search returns"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            placeholder="Return number or item"
            value={searchInput}
          />
          <SegmentedControl<ReturnsView>
            className="flex-none! sm:w-72"
            label="Show"
            onChange={(value) => {
              setView(value);
              setPage(1);
            }}
            options={[
              { label: 'To review', value: 'PENDING_ACKNOWLEDGEMENT' },
              { label: 'Reviewed', value: 'ACKNOWLEDGED' },
            ]}
            value={view}
          />
          <RefreshButton onClick={() => void returnsQuery.refetch()} />
        </ListToolbar>
        <DataTable<Transfer>
          className="sm:min-w-[900px]"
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
                transfer.acknowledgedAt ? (
                  <CheckCircle2
                    aria-label="Reviewed"
                    className="h-5 w-5 text-ds-status-ok-fg"
                    role="img"
                  />
                ) : (
                  <XCircle
                    aria-label="Not reviewed"
                    className="h-5 w-5 text-ds-status-bad-fg"
                    role="img"
                  />
                ),
              className: 'w-24',
              header: 'Reviewed',
              key: 'reviewed',
            },
            {
              cell: (transfer) => locationName(transfer.sourceType, transfer.sourceId),
              header: 'From',
              key: 'from',
            },
            {
              cell: (transfer) =>
                `${plural(transfer.lines.length, 'batch', 'batches')} · ${formatQuantity(sentTotal(transfer))}`,
              header: 'Quantity',
              key: 'quantity',
            },
            {
              cell: (transfer) => transfer.createdByName ?? '-',
              header: 'Sent by',
              key: 'by',
            },
            {
              cell: (transfer) => formatDateTime(transfer.transferDate),
              cellClassName: 'whitespace-nowrap',
              header: 'Sent at',
              key: 'sent',
            },
            {
              cell: (transfer) =>
                transfer.acknowledgedAt ? formatDateTime(transfer.acknowledgedAt) : '-',
              cellClassName: 'whitespace-nowrap',
              header: 'Reviewed at',
              key: 'reviewedAt',
            },
            {
              cell: (transfer) => (
                <Button
                  aria-label={`${isWaiting ? 'Review' : 'View'} return ${transfer.transferNumber}`}
                  onClick={() => setOpenId(transfer.id)}
                  size="sm"
                  variant={isWaiting ? 'default' : 'outline'}
                  {...prefetchOnIntent(() =>
                    queryClient.prefetchQuery(transferDetailQuery(transfer.id)),
                  )}
                >
                  {isWaiting ? 'Review return' : 'View return'}
                </Button>
              ),
              header: 'Actions',
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={returnsQuery.error}
              hint={
                isWaiting
                  ? 'A return sent from a till (POS → Return to store) shows here until it is reviewed.'
                  : 'Returns the store has reviewed show here.'
              }
              isError={returnsQuery.isError}
              isLoading={returnsQuery.isLoading}
              label={isWaiting ? 'returns to review' : 'reviewed returns'}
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
    </section>
  );
}
