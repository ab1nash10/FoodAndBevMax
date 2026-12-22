'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, FileText, Link2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  EmptyState,
  ListPager,
  RecordAvatar,
  StatusChip,
  tableStyles,
} from '@/components/design-system';
import { SearchInput } from '@/components/inventory/shared/components';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { Panel } from '@/components/ui';
import { getApiErrorMessage, grnEntriesApi } from '@/lib/api';
import { erpGrnHref, recordHref } from '@/lib/navigation';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam, useUrlSearchParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

/**
 * EAM sends its own item codes on GRNs (FNB01720 for a Coke can); F&B maps each to one of its
 * items the first time it comes, making a new item for a code it never had (the user,
 * 2026-12-22). This lists every mapping, newest first.
 */
/** EAM's code, then F&B's; once, with a tick, when EAM sent F&B's own. */
function CodeMapping({ row }: Readonly<{ row: { erpCode: string; itemCode: string } }>) {
  return row.erpCode === row.itemCode ? (
    <span className="flex flex-wrap items-center gap-2">
      <CodePill code={row.itemCode} owner="F&B" />
      <span className="inline-flex items-center gap-1 text-[12px] font-medium whitespace-nowrap text-ds-status-good-fg">
        <Check aria-hidden="true" className="h-3.5 w-3.5" />
        Same in EAM
      </span>
    </span>
  ) : (
    <span className="flex flex-wrap items-center gap-1.5">
      <CodePill code={row.erpCode} owner="EAM" />
      <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-ds-muted" />
      <span className="sr-only">is</span>
      <CodePill code={row.itemCode} owner="F&B" />
    </span>
  );
}

/** A code as a two-part pill: who it belongs to (EAM or F&B), then the code itself. */
function CodePill({ code, owner }: Readonly<{ code: string; owner: 'EAM' | 'F&B' }>) {
  const fnb = owner === 'F&B';

  return (
    <span
      className={cn(
        'inline-flex h-7 items-stretch overflow-hidden rounded-full text-[12px] whitespace-nowrap ring-1 ring-inset',
        fnb ? 'bg-ds-selected ring-ds-primary/25' : 'bg-ds-subtle ring-ds-border',
      )}
    >
      <span
        className={cn(
          'grid place-items-center px-2 text-[10px] font-bold tracking-[0.08em]',
          fnb ? 'bg-ds-primary text-white' : 'bg-ds-text-2/10 text-ds-text-2',
        )}
      >
        {owner}
      </span>
      <code
        className={cn(
          'grid place-items-center px-2.5 font-mono',
          fnb ? 'text-ds-link' : 'text-ds-text',
        )}
      >
        {code}
      </code>
    </span>
  );
}

export function EamItemCodesPage() {
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useState(25);
  const filters = { limit, page, search: search || undefined };
  const query = useQuery({
    queryFn: async () => (await grnEntriesApi.listErpItemCodes(filters)).data,
    queryKey: queryKeys.grnEntries('item-codes', filters),
  });
  const codes = query.data?.items ?? [];

  return (
    <section className="space-y-4">
      <AppPageHeader
        count={query.data?.meta.total}
        description="Each item code EAM sends on a GRN, and the F&B item it stands for. A code is mapped the first time a GRN brings it; one F&B never had becomes a new item in the location's Main Store."
        eyebrow="Store"
        title="EAM item codes"
      />

      <Panel aria-label="EAM item codes" className="overflow-hidden" role="region">
        <ListToolbar>
          <SearchInput
            label="Search EAM item codes"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            placeholder="EAM code, F&B code or item name"
            value={searchInput}
          />
          <RefreshButton onClick={() => void query.refetch()} />
        </ListToolbar>
        <DataTable
          className="min-w-[980px] table-fixed"
          columns={[
            {
              cell: (row) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={row.itemName} />
                  <span className="min-w-0">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <Link
                        className="truncate text-[14px] font-semibold text-ds-text hover:text-ds-link hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary"
                        href={recordHref('/masters/items', { id: row.itemId })}
                      >
                        {row.itemName}
                      </Link>
                      {row.itemCreated ? (
                        <span className="inline-flex h-5.5 items-center gap-1 rounded-full bg-ds-primary/10 px-2 text-[11px] font-semibold whitespace-nowrap text-ds-link">
                          <Sparkles aria-hidden="true" className="h-3 w-3" />
                          New item
                        </span>
                      ) : null}
                      {row.itemIsActive ? null : <StatusChip label="Inactive" status="INACTIVE" />}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-ds-muted">
                      {row.itemCreated ? 'Made from its first EAM GRN' : 'Existing F&B item'}
                    </span>
                  </span>
                </span>
              ),
              header: 'Item',
              key: 'item',
            },
            {
              // EAM's code, then F&B's; once when EAM sent F&B's own.
              cell: (row) => <CodeMapping row={row} />,
              className: 'w-[360px]',
              header: 'EAM code → F&B code',
              key: 'codes',
            },
            {
              cell: (row) =>
                row.grnNumber ? (
                  <Link
                    className="group/grn inline-flex max-w-full items-center gap-2 rounded-control text-ds-link focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary"
                    href={erpGrnHref(row.grnNumber)}
                  >
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ds-subtle text-ds-muted transition-colors group-hover/grn:bg-ds-selected group-hover/grn:text-ds-link">
                      <FileText aria-hidden="true" className="h-3.5 w-3.5" />
                    </span>
                    <span className="truncate font-mono text-[12.5px] group-hover/grn:underline">
                      {row.grnNumber}
                    </span>
                  </Link>
                ) : (
                  <span className="text-ds-muted">—</span>
                ),
              className: cn(tableStyles.phoneHidden, 'w-[230px]'),
              header: 'First GRN',
              key: 'grn',
            },
            {
              cell: (row) => <DateTimeCell value={row.createdAt} />,
              className: cn(tableStyles.phoneHidden, 'w-[132px]'),
              header: 'Mapped',
              key: 'mapped',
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
                      search
                        ? 'Try another code or name.'
                        : 'A code is listed here the first time a GRN brings it.'
                    }
                    icon={Link2}
                    title="No EAM item codes"
                  />
                </td>
              </tr>
            )
          }
          rowKey={(row) => row.erpCode}
          rows={codes}
        />
        {query.data ? (
          <ListPager
            limit={limit}
            noun="codes"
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
    </section>
  );
}
