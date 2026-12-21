'use client';

// Every record list's table: one look (tableStyles), headers that sort, ticks for bulk actions,
// loading rows shaped like the real ones. Clicking a row does nothing; its own buttons act.
//
//   <DataTable
//     className="min-w-[760px]" label="Items" rowKey={(item) => item.id} rows={items}
//     columns={[
//       { cell: (item) => item.itemName, className: 'min-w-56', header: 'Item', key: 'name', sort: 'itemName' },
//       { align: 'end', cell: (item) => item.prep, header: 'Prep time', key: 'prep' },
//       { cell: editButton, className: 'w-px', header: 'Actions', hideHeader: true, key: 'actions' },
//     ]}
//     sort={{ by: sortBy, order: sortOrder, onChange: (by, order) => setSort(`${by}:${order}`) }}
//     selection={{ checked, label: (item) => item.itemName, noun: 'items', onChange: setChecked }}
//   />

import type { SortOrder } from '@aahar/api-client';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { TableSkeletonRows, tableStyles } from '@/components/design-system';
import { sortChoices } from '@/lib/sort-choices';
import { cn } from '@/lib/utils';

export interface DataColumn<Row> {
  /** Right-aligned header and cells: numbers, amounts, quantities. */
  align?: 'end';
  cell: (row: Row) => ReactNode;
  /** The td's classes alone, e.g. `tableStyles.code`. */
  cellClassName?: string;
  /** The th and td's classes: width (`w-px`, `min-w-56`), `whitespace-nowrap`, `tableStyles.phoneHidden`. */
  className?: string;
  header: string;
  /** What the column means, on hover (the header gets a dotted underline). */
  headerHint?: string;
  /** Header for screen readers only (an actions column). */
  hideHeader?: boolean;
  key: string;
  /** The server sort field its header sorts by: one the list's Sort menu offers. */
  sort?: string;
  /** For a list that holds every row (no pages): its header sorts them here. */
  sortValue?: (row: Row) => number | string | null;
}

export interface DataTableSelection<Row> {
  checked: ReadonlySet<string>;
  /** The row's name in its checkbox's label: "Select <label>". */
  label: (row: Row) => string;
  /** "Select all <noun> on this page". */
  noun: string;
  onChange: (next: Set<string>) => void;
  /** Rows that may not be picked get a greyed-out checkbox; say why with `rowTitle`. */
  selectable?: (row: Row) => boolean;
}

interface Sorted {
  by: string;
  order: SortOrder;
}

const checkbox = 'h-4 w-4 accent-ds-primary';

export function DataTable<Row>({
  className,
  columns,
  label,
  loading = false,
  placeholder,
  rowClassName,
  rowKey,
  rowTitle,
  rows,
  selection,
  sort,
}: Readonly<{
  /** The table's own classes, mostly its min width (it scrolls sideways below it). */
  className?: string;
  columns: Array<DataColumn<Row>>;
  label?: string;
  loading?: boolean;
  /**
   * The body when there are no rows: the list's loading, error or empty row(s), e.g.
   * `(colSpan) => <QueryState colSpan={colSpan} … />`. Given the span of every column.
   */
  placeholder?: (colSpan: number) => ReactNode;
  rowClassName?: (row: Row) => string | false | undefined;
  /** A row's hover text, e.g. why it is locked. */
  rowTitle?: (row: Row) => string | undefined;
  rowKey: (row: Row) => string;
  rows: readonly Row[];
  selection?: DataTableSelection<Row>;
  /** A paged list's sort (its URL state): a header click asks for a new one. */
  sort?: Sorted & { onChange: (by: string, order: SortOrder) => void };
}>) {
  // A list holding every row sorts here instead, when its columns say how.
  const [localSort, setLocalSort] = useState<Sorted | null>(null);
  // Skeleton handoff: rows that replace the loading rows fade in (globals.css); cached rows don't.
  const [wasLoading, setWasLoading] = useState(loading);
  const [handoff, setHandoff] = useState(false);
  if (Boolean(loading) !== Boolean(wasLoading)) {
    setWasLoading(loading);
    if (!loading) setHandoff(true);
  }
  const current = sort ?? localSort;
  const shown = useMemo(() => {
    const column = sort ? undefined : columns.find((each) => each.key === localSort?.by);
    if (!column?.sortValue || !localSort) return rows;
    const value = column.sortValue;

    return [...rows].sort((a, b) => {
      const left = value(a);
      const right = value(b);
      // Blanks sort last either way.
      if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
      const order =
        typeof left === 'string' ? left.localeCompare(String(right)) : left - Number(right);

      return localSort.order === 'asc' ? order : -order;
    });
  }, [columns, localSort, rows, sort]);

  function sortBy(column: DataColumn<Row>) {
    if (sort && column.sort) {
      const first = sortChoices([{ label: column.header, value: column.sort }])[0]?.value;
      const order: SortOrder =
        sort.by === column.sort
          ? sort.order === 'asc'
            ? 'desc'
            : 'asc'
          : first?.endsWith(':desc')
            ? 'desc'
            : 'asc';
      sort.onChange(column.sort, order);
      return;
    }
    // Text starts A–Z, numbers high to low; the next click reverses.
    const sample = rows.map((row) => column.sortValue?.(row)).find((each) => each != null);
    setLocalSort((was) =>
      was?.by === column.key
        ? { by: column.key, order: was.order === 'asc' ? 'desc' : 'asc' }
        : { by: column.key, order: typeof sample === 'string' ? 'asc' : 'desc' },
    );
  }

  const pickable = selection
    ? shown.filter((row) => selection.selectable?.(row) ?? true).map(rowKey)
    : [];
  const pickedHere = pickable.filter((id) => selection?.checked.has(id)).length;
  const allPicked = pickable.length > 0 && pickedHere === pickable.length;

  function toggle(id: string) {
    if (!selection) return;
    const next = new Set(selection.checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selection.onChange(next);
  }

  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className={cn(tableStyles.table, className)}>
        <thead className={tableStyles.head}>
          <tr>
            {selection ? (
              <th className={cn(tableStyles.th, 'w-12 pr-0')}>
                <input
                  aria-label={`Select all ${selection.noun} on this page`}
                  checked={allPicked}
                  className={checkbox}
                  disabled={pickable.length === 0}
                  onChange={() => selection.onChange(allPicked ? new Set() : new Set(pickable))}
                  ref={(input) => {
                    if (input) input.indeterminate = pickedHere > 0 && !allPicked;
                  }}
                  type="checkbox"
                />
              </th>
            ) : null}
            {columns.map((column) => {
              const sortable = sort ? Boolean(column.sort) : Boolean(column.sortValue);
              const isSorted = sortable && current?.by === (sort ? column.sort : column.key);
              const Icon = isSorted
                ? current?.order === 'asc'
                  ? ArrowUp
                  : ArrowDown
                : ChevronsUpDown;
              const title = column.headerHint ? (
                <span className="cursor-help border-b border-dotted border-ds-muted">
                  {column.header}
                </span>
              ) : (
                column.header
              );

              return (
                <th
                  aria-sort={
                    sortable
                      ? isSorted
                        ? current?.order === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                      : undefined
                  }
                  className={cn(
                    tableStyles.th,
                    column.align === 'end' && 'text-right',
                    column.className,
                  )}
                  key={column.key}
                  title={column.headerHint}
                >
                  {column.hideHeader ? (
                    <span className="sr-only">{column.header}</span>
                  ) : sortable ? (
                    <button
                      className={cn(
                        'group/sort -mx-1 inline-flex items-center gap-1 rounded-sm px-1 transition-colors duration-150 hover:text-ds-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary',
                        isSorted && 'font-semibold text-ds-text',
                      )}
                      onClick={() => sortBy(column)}
                      type="button"
                    >
                      {title}
                      <Icon
                        aria-hidden="true"
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          !isSorted && 'opacity-40 group-hover/sort:opacity-100',
                        )}
                        strokeWidth={2}
                      />
                    </button>
                  ) : (
                    title
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className={handoff && !loading ? 'skeleton-handoff' : undefined}>
          {loading ? (
            <TableSkeletonRows
              cells={columns.slice(1).map((column) => column.className)}
              leading={Boolean(selection)}
            />
          ) : shown.length === 0 && placeholder ? (
            placeholder(columns.length + (selection ? 1 : 0))
          ) : (
            shown.map((row) => {
              const id = rowKey(row);
              const isPicked = selection?.checked.has(id) ?? false;

              return (
                <tr
                  className={cn(tableStyles.row, isPicked && 'bg-ds-selected', rowClassName?.(row))}
                  data-record-id={id}
                  key={id}
                  title={rowTitle?.(row)}
                >
                  {selection ? (
                    <td className={cn(tableStyles.td, 'pr-0')}>
                      <input
                        aria-label={`Select ${selection.label(row)}`}
                        checked={isPicked}
                        className={cn(checkbox, 'disabled:cursor-not-allowed disabled:opacity-40')}
                        disabled={!(selection.selectable?.(row) ?? true)}
                        onChange={() => toggle(id)}
                        type="checkbox"
                      />
                    </td>
                  ) : null}
                  {columns.map((column) => (
                    <td
                      className={cn(
                        tableStyles.td,
                        column.align === 'end' && 'text-right tabular-nums',
                        column.className,
                        column.cellClassName,
                      )}
                      key={column.key}
                    >
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
