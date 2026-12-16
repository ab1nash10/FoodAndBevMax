import { screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SelectSearch } from '@/components/select-search';
import { Select } from '@/components/ui';
import { renderScreen } from '@/test/harness';

// The user, 2026-12-14: every dropdown in the project can be searched. One listener for the
// whole app turns any <select> it opens into a searchable list; the select keeps its value.
function Ward({ onChange = vi.fn<(value: string) => void>() }) {
  const [value, setValue] = useState('');

  return (
    <>
      <SelectSearch />
      <label htmlFor="ward">Ward</label>
      <Select
        id="ward"
        onChange={(event) => {
          setValue(event.target.value);
          onChange(event.target.value);
        }}
        value={value}
      >
        <option value="">Pick a ward</option>
        <option value="a">Cardiac care</option>
        <option value="b">Day care</option>
        <option disabled value="c">
          Closed ward
        </option>
        <optgroup label="Other">
          <option value="d">Neuro ward</option>
        </optgroup>
      </Select>
    </>
  );
}

const list = () => screen.getByRole('listbox');
const shown = () =>
  within(list())
    .queryAllByRole('option')
    .map((option) => option.textContent);

describe('dropdown search', () => {
  it('opens the options with a search box, narrows them as typed and picks with Enter', async () => {
    const onChange = vi.fn<(value: string) => void>();
    const { user } = renderScreen(<Ward onChange={onChange} />);

    await user.click(screen.getByLabelText('Ward'));
    const search = screen.getByRole('combobox', { name: 'Search options' });
    expect(search).toHaveFocus();
    expect(shown()).toEqual([
      'Pick a ward',
      'Cardiac care',
      'Day care',
      'Closed ward',
      'Neuro ward',
    ]);
    // The dropdown's own options count too: look in the list only.
    expect(within(list()).getByRole('group', { name: 'Other' })).toBeInTheDocument();

    // Any order of words, any case.
    await user.type(search, 'CARE');
    expect(shown()).toEqual(['Cardiac care', 'Day care']);
    await user.keyboard('{ArrowDown}{Enter}');

    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByLabelText('Ward')).toHaveValue('b');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByLabelText('Ward')).toHaveFocus();
  });

  it('picks with the mouse, skips a switched-off option and says when nothing matches', async () => {
    const onChange = vi.fn<(value: string) => void>();
    const { user } = renderScreen(<Ward onChange={onChange} />);

    await user.click(screen.getByLabelText('Ward'));
    await user.click(within(list()).getByRole('option', { name: 'Closed ward' }));
    expect(onChange).not.toHaveBeenCalled();

    await user.type(screen.getByRole('combobox', { name: 'Search options' }), 'ward neuro');
    expect(shown()).toEqual(['Neuro ward']);
    await user.click(within(list()).getByRole('option', { name: 'Neuro ward' }));
    expect(onChange).toHaveBeenCalledWith('d');

    await user.click(screen.getByLabelText('Ward'));
    await user.type(screen.getByRole('combobox', { name: 'Search options' }), 'icu');
    expect(shown()).toEqual([]);
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  // The list sits beside the select, inside the label around both. A click in it must not reach
  // the label: that clicks the select, and the browser opened its own list after a pick.
  it('picks with the mouse inside a label without clicking the dropdown again', async () => {
    const onChange = vi.fn<(value: string) => void>();
    const { user } = renderScreen(
      <>
        <SelectSearch />
        <label>
          Restaurant
          <Select defaultValue="" onChange={(event) => onChange(event.target.value)}>
            <option value="">Select restaurant</option>
            <option value="smart">Smart Main Restaurant</option>
          </Select>
        </label>
      </>,
    );
    const select = screen.getByLabelText('Restaurant');
    const clicks = vi.fn();

    await user.click(select);
    select.addEventListener('click', clicks);
    await user.click(within(list()).getByRole('option', { name: 'Smart Main Restaurant' }));

    expect(onChange).toHaveBeenCalledWith('smart');
    expect(clicks).not.toHaveBeenCalled();
  });

  it('opens with Enter, Space, Alt+Down or F4, as the browser list does', async () => {
    const { user } = renderScreen(<Ward />);

    for (const key of ['{Enter}', ' ', '{Alt>}{ArrowDown}{/Alt}', '{F4}']) {
      screen.getByLabelText('Ward').focus();
      await user.keyboard(key);
      expect(screen.getByRole('combobox', { name: 'Search options' })).toHaveFocus();
      await user.keyboard('{Escape}');
    }
  });

  it('starts the search with a letter typed on the dropdown', async () => {
    const { user } = renderScreen(<Ward />);

    screen.getByLabelText('Ward').focus();
    await user.keyboard('n');

    expect(screen.getByRole('combobox', { name: 'Search options' })).toHaveValue('n');
    expect(shown()).toEqual(['Neuro ward']);
  });

  it('closes on Escape without a change, and keeps the Escape from the dialog around it', async () => {
    const onChange = vi.fn<(value: string) => void>();
    const { user } = renderScreen(<Ward onChange={onChange} />);
    const escapes: boolean[] = [];
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') escapes.push(event.defaultPrevented);
    });

    await user.click(screen.getByLabelText('Ward'));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    // In the app React listens on the document, so a dialog there sees it, already handled.
    expect(escapes).not.toContain(false);
    expect(screen.getByLabelText('Ward')).toHaveFocus();
  });

  it('leaves a switched-off dropdown shut', async () => {
    const { user } = renderScreen(
      <>
        <SelectSearch />
        <Select aria-label="Shift" disabled>
          <option>Morning</option>
        </Select>
      </>,
    );

    await user.click(screen.getByLabelText('Shift'));

    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
