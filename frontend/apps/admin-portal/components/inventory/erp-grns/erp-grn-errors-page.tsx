'use client';

import type { GrnRefusal, GrnRefusalQuery } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { FileWarning, Wrench } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  EmptyState,
  ListPager,
  tableStyles,
} from '@/components/design-system';
import { SearchInput } from '@/components/inventory/shared/components';
import { FilterField, FiltersMenu, ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { Input, Panel } from '@/components/ui';
import { getApiErrorMessage, grnEntriesApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import { FixRefusalPanel } from './erp-grn-edits';

// A GRN refused while the list is open shows up within this.
const REFRESH_MS = 15_000;
// Rows of a refused GRN shown in its line; the rest are counted.
const ROWS_SHOWN = 3;
const numberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });

/** One row the ERP sent: item, batch, and goods in or a return, with its quantity. */
const rowLine = (row: GrnRefusal['rows'][number]) =>
  `${String(row.part_item_code ?? '—')} · ${String(row.batch ?? '*')} · ${Number(row.flag) === 1 ? 'return' : 'in'} ${row.transaction_qty == null ? '—' : numberFormat.format(Number(row.transaction_qty))}`;

/**
 * GRNs the ERP sent that F&B refused, newest first: nothing was saved and no stock moved. Each
 * shows every reason and what it asked for, for the store team to take up with the ERP.
 */
export function ErpGrnErrorsPage() {
  const { hasPermission } = useAuth();
  const canFix = hasPermission('GRN_POST');
  const [fixing, setFixing] = useState<GrnRefusal | null>(null);
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [page, setPage] = useUrlNumberParam('page');
  const [receivedFrom, setReceivedFrom] = useUrlParam('from');
  const [receivedTo, setReceivedTo] = useUrlParam('to');
  const [limit, setLimit] = useState(25);
  const filters: GrnRefusalQuery = {
    hospitalId: scopedHospitalId,
    limit,
    page,
    receivedFrom: receivedFrom || undefined,
    receivedTo: receivedTo || undefined,
    search: search || undefined,
  };
  const query = useQuery({
    enabled: !isLoadingLocations,
    queryFn: async () => (await grnEntriesApi.listGrnRefusals(filters)).data,
    queryKey: queryKeys.grnEntries('refusals', filters),
    refetchInterval: REFRESH_MS,
  });
  const refusals = query.data?.items ?? [];
  const activeFilters = [search, receivedFrom, receivedTo].filter(Boolean).length;

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => setPage(1));

  return (
    <section className="space-y-4">
      <AppPageHeader
        description="GRNs the ERP sent that F&B refused, with why. Nothing of these was saved and no stock moved until the store team fixed and received one."
        eyebrow="Logs"
        title="ERP GRN errors"
      />

      <Panel aria-label="Refused GRNs" className="overflow-hidden" role="region">
        <ListToolbar>
          <SearchInput
            label="Search ERP GRN errors"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            placeholder="GRN number"
            value={searchInput}
          />
          <FiltersMenu activeCount={[receivedFrom, receivedTo].filter(Boolean).length}>
            <FilterField label="Received from">
              <Input
                max={receivedTo || undefined}
                onChange={(event) => {
                  setReceivedFrom(event.target.value);
                  setPage(1);
                }}
                type="date"
                value={receivedFrom}
              />
            </FilterField>
            <FilterField label="Received to">
              <Input
                min={receivedFrom || undefined}
                onChange={(event) => {
                  setReceivedTo(event.target.value);
                  setPage(1);
                }}
                type="date"
                value={receivedTo}
              />
            </FilterField>
          </FiltersMenu>
          <RefreshButton onClick={() => void query.refetch()} />
          <ClearFiltersButton
            active={activeFilters > 0}
            onClear={() => {
              setSearch('');
              setReceivedFrom('');
              setReceivedTo('');
              setPage(1);
            }}
          />
        </ListToolbar>
        <DataTable
          className="table-fixed"
          columns={[
            {
              cell: (refusal) => (
                <>
                  <span className="block truncate font-semibold text-ds-text">
                    {refusal.grn_No}
                  </span>
                  <span className="block truncate text-[12px] text-ds-muted">
                    {refusal.location_name ?? refusal.location}
                  </span>
                </>
              ),
              className: 'w-[170px]',
              header: 'GRN No',
              key: 'grn',
            },
            {
              cell: (refusal) => (
                <ul className="space-y-1 text-ds-status-bad-fg">
                  {refusal.errors.map((error, index) => (
                    <li key={index}>{error}</li>
                  ))}
                </ul>
              ),
              header: 'Why it was refused',
              key: 'why',
            },
            {
              cell: (refusal) => (
                <>
                  <ul className={cn('space-y-0.5 text-[12.5px]', tableStyles.code)}>
                    {refusal.rows.slice(0, ROWS_SHOWN).map((row, index) => (
                      <li key={index}>{rowLine(row)}</li>
                    ))}
                  </ul>
                  {refusal.rows.length > ROWS_SHOWN ? (
                    <span className="block text-[12px] text-ds-muted">
                      +{refusal.rows.length - ROWS_SHOWN} more
                    </span>
                  ) : null}
                </>
              ),
              className: tableStyles.phoneHidden,
              header: 'What it asked for',
              key: 'asked',
            },
            {
              cell: (refusal) => <DateTimeCell value={refusal.received_at} />,
              className: cn(tableStyles.phoneHidden, 'w-[132px]'),
              header: 'Received',
              key: 'received',
            },
            {
              cell: (refusal) =>
                refusal.transaction_number ? (
                  <span className="block text-[12.5px] text-ds-status-ok-fg">
                    Received{refusal.fixed_by ? ` by ${refusal.fixed_by}` : ''}
                  </span>
                ) : canFix ? (
                  <Button
                    aria-label={`Fix and receive GRN ${refusal.grn_No}`}
                    onClick={() => setFixing(refusal)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Wrench aria-hidden="true" className="h-4 w-4" />
                    Fix and receive
                  </Button>
                ) : null,
              className: 'w-[170px]',
              header: 'Fixed',
              key: 'fix',
            },
          ]}
          loading={query.isPending}
          placeholder={(colSpan) =>
            query.isError ? (
              <tr>
                <td className="p-6 text-sm text-ds-status-bad-fg" colSpan={colSpan} role="alert">
                  {getApiErrorMessage(query.error)}
                </td>
              </tr>
            ) : (
              <tr>
                <td className="p-4" colSpan={colSpan}>
                  <EmptyState
                    description={
                      activeFilters
                        ? 'Try other filters.'
                        : 'A GRN F&B cannot take is listed here, with why.'
                    }
                    icon={FileWarning}
                    title="No refused GRNs"
                  />
                </td>
              </tr>
            )
          }
          rowKey={(refusal) => refusal.id}
          rows={refusals}
        />
        {query.data ? (
          <ListPager
            limit={limit}
            noun="refused GRNs"
            onLimitChange={(value) => {
              setLimit(value);
              setPage(1);
            }}
            onPageChange={setPage}
            page={page}
            total={query.data.meta.total}
            totalPages={Math.max(1, query.data.meta.totalPages)}
          />
        ) : null}
      </Panel>
      {fixing ? <FixRefusalPanel onClose={() => setFixing(null)} refusal={fixing} /> : null}
    </section>
  );
}
