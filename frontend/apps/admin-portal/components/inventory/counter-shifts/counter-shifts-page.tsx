'use client';

import type { CounterShiftListItem, ShiftHandover } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import { AppPageHeader, ListPager, tableStyles } from '@/components/design-system';
import { useCounterOptions } from '@/components/inventory/distribute/distribute-stock-page';
import { HospitalSelect } from '@/components/kitchen/shared/components';
import { useHospitals } from '@/components/kitchen/shared/utils';
import { FilterField, FiltersMenu, ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { QueryState } from '@/components/location-empty-states';
import { useToast } from '@/components/toast-provider';
import { Input, Panel, Select } from '@/components/ui';
import { FilterSearch, Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { printShiftHandover } from '@/lib/inventory-prints';
import { useListLimit } from '@/lib/list-limit';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

const indiaDay = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
const india = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', ...options });
const stamp = india({
  day: '2-digit',
  hour: '2-digit',
  hour12: true,
  minute: '2-digit',
  month: 'short',
  year: 'numeric',
});
const longStamp = india({
  day: '2-digit',
  hour: '2-digit',
  hour12: true,
  minute: '2-digit',
  month: 'short',
  weekday: 'short',
  year: 'numeric',
});
const dayOnly = india({ day: '2-digit', month: '2-digit', year: 'numeric' });
const when = (value: string | null) => (value ? stamp.format(new Date(value)) : '-');
const qty = (value: number) => String(Number(value.toFixed(3)));

/** The old sheet's columns, in its order. */
export const handoverColumns: Array<[string, (row: ShiftHandover['rows'][number]) => number]> = [
  ['Received', (row) => row.received],
  ['POS sale', (row) => row.posSale],
  ['Online sale', (row) => row.onlineSale],
  ['Total sale', (row) => row.totalSale],
  ['Closing', (row) => row.closing],
  ['Wastage', (row) => row.wastage],
  ['Return', (row) => row.returned],
];

/** One shift's handover sheet and sessions: every button of a shift reads this one request. */
const handoverQuery = (id: string) => ({
  queryFn: async () => (await organizationApi.getShiftHandover(id)).data,
  queryKey: queryKeys.stockLedgers('counter-shift', id),
});

function useHandover(id: string | null) {
  return useQuery({ ...handoverQuery(id ?? ''), enabled: Boolean(id) });
}

function HandoverSheet({ id, onClose }: Readonly<{ id: string | null; onClose: () => void }>) {
  const handover = useHandover(id);
  const sheet = handover.data;

  return (
    <Modal
      footer={
        <Button disabled={!sheet} onClick={() => sheet && printShiftHandover(sheet)}>
          <Download aria-hidden="true" className="h-4 w-4" />
          Download handover
        </Button>
      }
      onClose={onClose}
      open={Boolean(id)}
      title={sheet ? `Shift handover - #${sheet.shiftNumber}` : 'Shift handover'}
    >
      {sheet ? (
        <div className="space-y-5">
          <div className="overflow-x-auto">
            <table className={cn(tableStyles.table, 'min-w-[640px] border border-ds-border')}>
              <tbody>
                <tr className="bg-ds-subtle font-semibold text-ds-text">
                  <td className={tableStyles.td}>{sheet.restaurantName}</td>
                  <td className={tableStyles.td} colSpan={2}>
                    #{sheet.shiftNumber}
                  </td>
                  <td className={tableStyles.td} colSpan={2}>
                    {dayOnly.format(new Date(sheet.openedAt))}
                  </td>
                  <td className={tableStyles.td} colSpan={3}>
                    {sheet.operatorName ?? '-'}
                  </td>
                </tr>
              </tbody>
              <thead className={tableStyles.head}>
                <tr>
                  <th className={tableStyles.th}>Item name</th>
                  {handoverColumns.map(([label]) => (
                    <th className={cn(tableStyles.th, 'text-right')} key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.length === 0 ? (
                  <tr>
                    <td className={cn(tableStyles.td, 'text-ds-muted')} colSpan={8}>
                      No stock moved in this shift.
                    </td>
                  </tr>
                ) : (
                  sheet.rows.map((row) => (
                    <tr className={tableStyles.row} key={row.itemId}>
                      <td className={cn(tableStyles.td, tableStyles.title)}>{row.itemName}</td>
                      {handoverColumns.map(([label, value]) => (
                        <td
                          className={cn(tableStyles.td, tableStyles.num, 'text-right')}
                          key={label}
                        >
                          {qty(value(row))}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex justify-between gap-4 text-[13px]">
            <div>
              <p className="text-ds-muted">Reviewed at</p>
              <p className="font-semibold text-ds-text">
                {sheet.reviewedAt
                  ? longStamp.format(new Date(sheet.reviewedAt))
                  : 'Not reviewed yet'}
              </p>
            </div>
            <div className="text-right">
              <p className="text-ds-muted">Reviewed by</p>
              <p className="font-semibold text-ds-text">{sheet.reviewedByName ?? '-'}</p>
            </div>
          </div>
        </div>
      ) : (
        <table className="w-full">
          <tbody>
            <QueryState
              colSpan={1}
              error={handover.error}
              isError={handover.isError}
              isLoading={handover.isLoading}
              label="handover"
            />
          </tbody>
        </table>
      )}
    </Modal>
  );
}

function SessionsPanel({ id, onClose }: Readonly<{ id: string | null; onClose: () => void }>) {
  const handover = useHandover(id);

  return (
    <Modal onClose={onClose} open={Boolean(id)} side title="Shift sessions">
      <DataTable
        columns={[
          {
            cell: (session) => (
              <span className={tableStyles.title}>{session.operatorName ?? '-'}</span>
            ),
            header: 'Operator',
            key: 'operator',
          },
          { cell: (session) => when(session.startsAt), header: 'Starts at', key: 'starts' },
          { cell: (session) => when(session.endsAt), header: 'Ends at', key: 'ends' },
        ]}
        placeholder={() => (
          <QueryState
            colSpan={3}
            error={handover.error}
            hint="No sign-in recorded in this shift."
            isError={handover.isError}
            isLoading={handover.isLoading}
            label="sessions"
          />
        )}
        rowKey={(session) => session.startsAt}
        rows={handover.data?.sessions ?? []}
      />
    </Modal>
  );
}

/**
 * Restaurant → Counter shifts, as the user's old app (2026-12-17): every shift by its number, whether
 * its operator reviewed the handover (they do as they end it), its login sessions, and its handover
 * sheet to view or download.
 */
export function CounterShiftsPageClient() {
  const { scopedHospitalId } = useLocationContext();
  const [hospitalId, setHospitalId] = useState(scopedHospitalId ?? '');
  const today = indiaDay(new Date());
  const [from, setFrom] = useUrlParam('from', indiaDay(new Date(Date.now() - 30 * 86_400_000)));
  const [to, setTo] = useUrlParam('to', today);
  const [counterId, setCounterId] = useUrlParam('counter');
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage, 25);
  const [viewing, setViewing] = useState<string | null>(null);
  const [sessionsOf, setSessionsOf] = useState<string | null>(null);
  const hospitals = useHospitals();
  const counters = useCounterOptions(hospitalId);

  useEffect(() => setHospitalId(scopedHospitalId ?? ''), [scopedHospitalId]);

  const shiftsQuery = useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () =>
      (
        await organizationApi.listCounterShifts({
          counterId: counterId || undefined,
          from,
          hospitalId,
          to,
        })
      ).data,
    queryKey: queryKeys.stockLedgers('counter-shifts', hospitalId, from, to, counterId),
  });
  const needle = search.trim().toLowerCase();
  const matching = (shiftsQuery.data ?? []).filter(
    (shift) =>
      !needle ||
      [shift.shiftNumber, shift.restaurantName, shift.operatorName ?? ''].some((text) =>
        text.toLowerCase().includes(needle),
      ),
  );
  const totalPages = Math.max(1, Math.ceil(matching.length / limit));
  const rows = matching.slice((page - 1) * limit, page * limit);
  const reset = (apply: () => void) => {
    apply();
    setPage(1);
  };

  return (
    <section className="space-y-4">
      <HandoverSheet id={viewing} onClose={() => setViewing(null)} />
      <SessionsPanel id={sessionsOf} onClose={() => setSessionsOf(null)} />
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
        count={shiftsQuery.data?.length}
        description="Every counter shift, its login sessions and its stock handover."
        title="Counter shifts"
      />
      <Panel className="overflow-hidden">
        <ListToolbar>
          <FilterSearch
            label="Search counter shifts"
            onChange={(value) => reset(() => setSearch(value))}
            placeholder="Shift number, restaurant or operator"
            value={searchInput}
          />
          <Input
            aria-label="From"
            className="h-10 w-auto"
            max={to}
            onChange={(event) => reset(() => setFrom(event.target.value || today))}
            type="date"
            value={from}
          />
          <Input
            aria-label="To"
            className="h-10 w-auto"
            max={today}
            min={from}
            onChange={(event) => reset(() => setTo(event.target.value || today))}
            type="date"
            value={to}
          />
          <FiltersMenu activeCount={counterId ? 1 : 0}>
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
          </FiltersMenu>
          <RefreshButton onClick={() => void shiftsQuery.refetch()} />
          <ClearFiltersButton
            active={Boolean(counterId || searchInput)}
            onClear={() =>
              reset(() => {
                setCounterId('');
                setSearch('');
              })
            }
          />
        </ListToolbar>
        <DataTable<CounterShiftListItem>
          className="sm:min-w-[900px]"
          columns={[
            {
              cell: (shift) => (
                <span className={cn('whitespace-nowrap', tableStyles.title)}>
                  {shift.shiftNumber}
                </span>
              ),
              header: 'Shift number',
              key: 'number',
              sortValue: (shift) => shift.openedAt,
            },
            {
              cell: (shift) =>
                shift.reviewedAt ? (
                  <CheckCircle2
                    aria-label="Reviewed"
                    className="h-5 w-5 text-ds-success"
                    role="img"
                  />
                ) : (
                  <XCircle
                    aria-label="Not reviewed"
                    className="h-5 w-5 text-ds-danger"
                    role="img"
                  />
                ),
              className: 'w-24',
              header: 'Reviewed',
              key: 'reviewed',
            },
            {
              cell: (shift) => shift.restaurantName,
              header: 'Restaurant',
              key: 'restaurant',
              sortValue: (shift) => shift.restaurantName,
            },
            {
              cell: (shift) => when(shift.openedAt),
              cellClassName: 'whitespace-nowrap',
              header: 'Starts at',
              key: 'starts',
              sortValue: (shift) => shift.openedAt,
            },
            {
              cell: (shift) => when(shift.closedAt),
              cellClassName: 'whitespace-nowrap',
              header: 'Ends at',
              key: 'ends',
              sortValue: (shift) => shift.closedAt,
            },
            {
              cell: (shift) => (
                <span className="flex flex-wrap gap-2">
                  <Button onClick={() => setSessionsOf(shift.id)} size="sm" variant="outline">
                    View login sessions
                  </Button>
                  {shift.closedAt ? (
                    <>
                      <Button onClick={() => setViewing(shift.id)} size="sm" variant="outline">
                        View handover
                      </Button>
                      <DownloadButton id={shift.id} />
                    </>
                  ) : null}
                </span>
              ),
              header: 'Actions',
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={shiftsQuery.error}
              hint="No shift opened in these days, or nothing matches the search."
              isError={shiftsQuery.isError}
              isLoading={shiftsQuery.isLoading}
              label="shifts"
            />
          )}
          rowKey={(shift) => shift.id}
          rows={rows}
        />
        <ListPager
          limit={limit}
          noun="shift"
          onLimitChange={setLimit}
          onPageChange={setPage}
          page={page}
          total={matching.length}
          totalPages={totalPages}
        />
      </Panel>
    </section>
  );
}

/** Downloads a shift's handover sheet straight from the list (fetched on the click). */
function DownloadButton({ id }: Readonly<{ id: string }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      printShiftHandover(await queryClient.fetchQuery(handoverQuery(id)));
    } catch (error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'The handover could not be loaded',
        variant: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button disabled={busy} onClick={() => void download()} size="sm">
      Download handover
    </Button>
  );
}
