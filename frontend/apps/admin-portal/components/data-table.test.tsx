import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type DataColumn } from './data-table';

interface Dish {
  id: string;
  name: string;
  prep: number | null;
}

const dishes: Dish[] = [
  { id: 'd1', name: 'Poha', prep: 10 },
  { id: 'd2', name: 'Idli', prep: null },
  { id: 'd3', name: 'Upma', prep: 20 },
];

const columns: Array<DataColumn<Dish>> = [
  { cell: (dish) => dish.name, header: 'Dish', key: 'name', sort: 'itemName' },
  { align: 'end', cell: (dish) => dish.prep ?? '–', header: 'Prep time', key: 'prep' },
  {
    cell: (dish) => <button type="button">Edit {dish.name}</button>,
    header: 'Actions',
    hideHeader: true,
    key: 'actions',
  },
];

const names = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent);

describe('the shared list table', () => {
  it('shows a header per column and a row per record, each row marked with its record', () => {
    render(<DataTable columns={columns} label="Dishes" rowKey={(dish) => dish.id} rows={dishes} />);

    const table = screen.getByRole('table', { name: 'Dishes' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Dish', 'Prep time', 'Actions']);
    expect(names()).toEqual(['Poha', 'Idli', 'Upma']);
    expect(table.querySelector('[data-record-id="d3"]')).toHaveTextContent('Upma');
    // The actions column's title is for screen readers only.
    expect(screen.getByText('Actions')).toHaveClass('sr-only');
  });

  it('sorts a paged list through the list’s own sort: a header click asks, the list fetches', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <DataTable
        columns={columns}
        rowKey={(dish) => dish.id}
        rows={dishes}
        sort={{ by: 'createdAt', onChange, order: 'desc' }}
      />,
    );

    // Only a column with a sort field sorts; nothing is sorted by a shown column yet.
    expect(screen.getByRole('columnheader', { name: /Dish/ })).toHaveAttribute('aria-sort', 'none');
    expect(screen.getByRole('columnheader', { name: 'Prep time' })).not.toHaveAttribute(
      'aria-sort',
    );
    expect(screen.queryByRole('button', { name: /Prep time/ })).toBeNull();

    // A name sorts A–Z first, like the Sort menu's first choice for it.
    await userEvent.click(screen.getByRole('button', { name: /Dish/ }));
    expect(onChange).toHaveBeenLastCalledWith('itemName', 'asc');

    rerender(
      <DataTable
        columns={columns}
        rowKey={(dish) => dish.id}
        rows={dishes}
        sort={{ by: 'itemName', onChange, order: 'asc' }}
      />,
    );
    expect(screen.getByRole('columnheader', { name: /Dish/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    await userEvent.click(screen.getByRole('button', { name: /Dish/ }));
    expect(onChange).toHaveBeenLastCalledWith('itemName', 'desc');
  });

  it('sorts a list that holds every row by itself, blanks last either way', async () => {
    const local: Array<DataColumn<Dish>> = [
      { cell: (dish) => dish.name, header: 'Dish', key: 'name', sortValue: (dish) => dish.name },
      {
        cell: (dish) => dish.prep ?? '–',
        header: 'Prep time',
        key: 'prep',
        sortValue: (dish) => dish.prep,
      },
    ];
    render(<DataTable columns={local} rowKey={(dish) => dish.id} rows={dishes} />);

    await userEvent.click(screen.getByRole('button', { name: /Dish/ }));
    expect(names()).toEqual(['Idli', 'Poha', 'Upma']);
    await userEvent.click(screen.getByRole('button', { name: /Dish/ }));
    expect(names()).toEqual(['Upma', 'Poha', 'Idli']);

    // Numbers start high to low.
    await userEvent.click(screen.getByRole('button', { name: /Prep time/ }));
    expect(screen.getByRole('columnheader', { name: /Prep time/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    expect(names()).toEqual(['Upma', 'Poha', 'Idli']);
    await userEvent.click(screen.getByRole('button', { name: /Prep time/ }));
    expect(names()).toEqual(['Poha', 'Upma', 'Idli']);
  });

  it('ticks rows for a bulk action: one at a time, or every one on the page that may be picked', async () => {
    function Picking() {
      const [checked, setChecked] = useState<Set<string>>(new Set());

      return (
        <>
          <DataTable
            columns={columns}
            rowKey={(dish) => dish.id}
            // Why a row is locked, on hover.
            rowTitle={(dish) => (dish.id === 'd2' ? 'Idli is off the menu' : undefined)}
            rows={dishes}
            selection={{
              checked,
              label: (dish) => dish.name,
              noun: 'dishes',
              onChange: setChecked,
              // Idli may not be picked: its checkbox is greyed out and select-all leaves it out.
              selectable: (dish) => dish.id !== 'd2',
            }}
          />
          <output>{[...checked].join(',')}</output>
        </>
      );
    }
    render(<Picking />);

    const idli = screen.getByRole('checkbox', { name: 'Select Idli' });
    expect(idli).toBeDisabled();
    expect(idli.closest('tr')).toHaveAttribute('title', 'Idli is off the menu');
    expect(screen.getByRole('checkbox', { name: 'Select Poha' }).closest('tr')).not.toHaveAttribute(
      'title',
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Poha' }));
    expect(screen.getByRole('status')).toHaveTextContent('d1');
    expect(screen.getByRole('checkbox', { name: 'Select Poha' }).closest('tr')).toHaveClass(
      'bg-ds-selected',
    );

    const all = screen.getByRole('checkbox', { name: 'Select all dishes on this page' });
    expect(all).toBePartiallyChecked();
    await userEvent.click(all);
    expect(screen.getByRole('status')).toHaveTextContent('d1,d3');
    expect(all).toBeChecked();
    await userEvent.click(all);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('explains a header on hover when the column needs it', () => {
    render(
      <DataTable
        columns={[
          {
            cell: (dish) => dish.name,
            header: 'Available now',
            headerHint: 'Can it be ordered right now?',
            key: 'available',
          },
        ]}
        rowKey={(dish) => dish.id}
        rows={dishes}
      />,
    );

    const header = screen.getByRole('columnheader', { name: 'Available now' });
    expect(header).toHaveAttribute('title', 'Can it be ordered right now?');
    expect(within(header).getByText('Available now')).toHaveClass('border-dotted');
  });

  it('keeps its header while loading, with placeholder rows instead of records', () => {
    render(<DataTable columns={columns} loading rowKey={(dish) => dish.id} rows={[]} />);

    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
    expect(screen.queryByText('Poha')).toBeNull();
    expect(document.querySelectorAll('tbody tr[aria-hidden="true"]').length).toBeGreaterThan(0);
  });

  it('shows the list’s own loading, error or empty row under the header when it has no rows', () => {
    const empty = (colSpan: number) => (
      <tr>
        <td colSpan={colSpan}>No dishes yet</td>
      </tr>
    );
    const { rerender } = render(
      <DataTable
        columns={columns}
        placeholder={empty}
        rowKey={(dish) => dish.id}
        rows={[]}
        selection={{
          checked: new Set(),
          label: (dish) => dish.name,
          noun: 'dishes',
          onChange: () => undefined,
        }}
      />,
    );

    // It spans every column, the checkbox one included.
    expect(screen.getByRole('cell', { name: 'No dishes yet' })).toHaveAttribute('colspan', '4');
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);

    rerender(
      <DataTable columns={columns} placeholder={empty} rowKey={(dish) => dish.id} rows={dishes} />,
    );
    expect(screen.queryByText('No dishes yet')).toBeNull();
  });
});

describe('skeleton handoff (2026-12-20)', () => {
  it('fades the rows in only when they replace the loading rows', () => {
    const { container, rerender } = render(
      <DataTable columns={columns} loading rowKey={(dish) => dish.id} rows={[]} />,
    );
    expect(container.querySelector('tbody.skeleton-handoff')).toBeNull();

    rerender(<DataTable columns={columns} rowKey={(dish) => dish.id} rows={dishes} />);
    expect(container.querySelector('tbody.skeleton-handoff')).not.toBeNull();
  });

  it('shows cached rows straight away, with no fade', () => {
    const { container } = render(
      <DataTable columns={columns} rowKey={(dish) => dish.id} rows={dishes} />,
    );
    expect(container.querySelector('tbody.skeleton-handoff')).toBeNull();
  });
});
