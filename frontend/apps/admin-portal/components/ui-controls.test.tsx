import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { router } from '@/test/next-navigation';
import {
  BulkActionBar,
  DetailPanel,
  DetailsModal,
  FilterSearch,
  FilterTabs,
  FormPanel,
  Modal,
  MultiSelectDropdown,
  parseTime,
  PasswordInput,
  QuantityStepper,
  SavedViewTabs,
  SegmentedControl,
  TimeSelect,
  timeLabel,
  Toggle,
} from './ui-controls';

vi.mock('next/navigation', () => import('@/test/next-navigation'));

beforeEach(() => vi.clearAllMocks());

describe('the modal', () => {
  it('opens as a labelled dialog with focus inside, and closes from its button, Esc or outside', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <button type="button">Open</button>
        <Modal
          description="Change the item."
          footer={<button type="button">Save</button>}
          onClose={onClose}
          open
          title="Edit item"
        >
          <input aria-label="Name" />
        </Modal>
      </>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Edit item' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(dialog).toHaveTextContent('Change the item.');

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('stays open when Esc only closes a list inside it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal onClose={onClose} open title="Edit item">
        <TimeSelect aria-label="From" onChange={() => {}} value="07:00" />
      </Modal>,
    );
    // In the app React listens on the document, beside the dialog, so a handled Esc still
    // reaches it; what keeps it open is the handled mark, checked here directly.
    const handled = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    });
    handled.preventDefault();
    document.dispatchEvent(handled);
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('combobox', { name: 'From' }));
    const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' });
    act(() => {
      screen.getByRole('combobox', { name: 'From' }).dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows nothing while closed', () => {
    render(
      <Modal onClose={vi.fn()} open={false} title="Edit item">
        body
      </Modal>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('lets Esc close only the dialog on top', async () => {
    const user = userEvent.setup();
    const under = vi.fn();
    const over = vi.fn();
    render(
      <>
        <Modal onClose={under} open title="Bills">
          bills
        </Modal>
        <Modal onClose={over} open title="Discard?">
          sure?
        </Modal>
      </>,
    );

    await user.keyboard('{Escape}');

    expect(over).toHaveBeenCalled();
    expect(under).not.toHaveBeenCalled();
  });

  it('keeps Tab inside the dialog', async () => {
    const user = userEvent.setup();
    // jsdom lays nothing out; a shown control has client rects.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    render(
      <>
        <button type="button">Outside</button>
        <Modal
          footer={<button type="button">Save</button>}
          onClose={vi.fn()}
          open
          title="Edit item"
        >
          <input aria-label="Name" />
        </Modal>
      </>,
    );

    screen.getByRole('button', { name: 'Save' }).focus();
    await user.tab();

    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    vi.restoreAllMocks();
  });
});

describe('a form panel', () => {
  it('goes back to its list when closed', async () => {
    const user = userEvent.setup();
    render(
      <FormPanel backHref="/masters/items" subtitle="A new item." title="Create item">
        form
      </FormPanel>,
    );

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(router.push).toHaveBeenCalledWith('/masters/items');
  });
});

describe('the details pop-up', () => {
  it('lists each label with its value', () => {
    render(
      <DetailsModal
        onClose={vi.fn()}
        rows={[
          ['Code', 'ITM0001'],
          ['Status', 'Active'],
        ]}
        title="Veg Thali"
      />,
    );

    const dialog = within(screen.getByRole('dialog', { name: 'Veg Thali' }));
    expect(dialog.getByText('Code').nextElementSibling).toHaveTextContent('ITM0001');
  });
});

describe('the list search', () => {
  it('jumps to the search box on "/", outside any field', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Other field" />
        <FilterSearch label="Search items" onChange={vi.fn()} value="" />
      </>,
    );

    await user.keyboard('/');
    expect(screen.getByRole('searchbox', { name: 'Search items' })).toHaveFocus();

    // Typed in another field, "/" stays a character.
    await user.click(screen.getByRole('textbox', { name: 'Other field' }));
    await user.keyboard('/');
    expect(screen.getByRole('textbox', { name: 'Other field' })).toHaveValue('/');
  });

  it('reports what is typed and lets Esc leave the box', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FilterSearch label="Search items" onChange={onChange} value="" />);

    await user.type(screen.getByRole('searchbox'), 'd');
    expect(onChange).toHaveBeenCalledWith('d');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('searchbox')).not.toHaveFocus();
  });

  it('clears what was typed in one click, then waits in the box for more', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<FilterSearch label="Search items" onChange={onChange} value="" />);

    // Nothing typed: nothing to clear.
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    rerender(<FilterSearch label="Search items" onChange={onChange} value="coffee" />);
    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(onChange).toHaveBeenLastCalledWith('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });
});

describe('the password box', () => {
  it('shows and hides what was typed', async () => {
    const user = userEvent.setup();
    render(<PasswordInput aria-label="Password" defaultValue="secret1" />);

    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });
});

describe('the time picker', () => {
  function Picker({ after, start = '' }: Readonly<{ after?: string; start?: string }>) {
    const [time, setTime] = useState(start);

    return (
      <>
        <TimeSelect after={after} aria-label="Time" onChange={setTime} value={time} />
        <output>{time}</output>
      </>
    );
  }

  it('reads times the way people say them', () => {
    expect(['00:15', '07:00', '12:30', '23:45'].map(timeLabel)).toEqual([
      '12:15 am',
      '7:00 am',
      '12:30 pm',
      '11:45 pm',
    ]);
  });

  it('understands times typed many ways', () => {
    const typed = ['9', '9:10', '9.10pm', '0910', '2110', '9 pm', '12 am', '12:30 PM', '7:05 a.m.'];

    expect(typed.map((text) => parseTime(text))).toEqual([
      '09:00',
      '09:10',
      '21:10',
      '09:10',
      '21:10',
      '21:00',
      '00:00',
      '12:30',
      '07:05',
    ]);
    expect(['', 'soon', '25:00', '9:75', '13 pm', '9:1'].map((text) => parseTime(text))).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('reads an end time with no am or pm as the first one after the start', () => {
    expect(parseTime('3', '12:00')).toBe('15:00');
    expect(parseTime('11', '22:00')).toBe('23:00');
    expect(parseTime('2', '22:00')).toBe('02:00');
    expect(parseTime('7', '07:00')).toBe('19:00');
    // A leading zero is the 24-hour clock.
    expect(parseTime('07:00', '12:00')).toBe('07:00');
  });

  it('takes a custom time typed in, and shows it back as people say it', async () => {
    const user = userEvent.setup();
    render(<Picker />);

    await user.type(screen.getByRole('combobox', { name: 'Time' }), '9:10 pm');
    await user.tab();

    expect(screen.getByRole('status')).toHaveTextContent('21:10');
    expect(screen.getByRole('combobox', { name: 'Time' })).toHaveValue('9:10 pm');
  });

  it('lists every 15 minutes to pick from, by mouse or arrow keys', async () => {
    const user = userEvent.setup();
    render(<Picker start="07:00" />);
    const box = screen.getByRole('combobox', { name: 'Time' });

    await user.click(box);
    expect(screen.getAllByRole('option')).toHaveLength(96);
    await user.click(screen.getByRole('option', { name: '7:15 am' }));
    expect(screen.getByRole('status')).toHaveTextContent('07:15');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.click(box);
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('07:45');
  });

  it('starts an end time just after the start, saying how long and when it runs overnight', async () => {
    const user = userEvent.setup();
    render(<Picker after="22:00" />);

    await user.click(screen.getByRole('combobox', { name: 'Time' }));
    const options = screen.getAllByRole('option').map((option) => option.textContent);

    expect(options[0]).toBe('10:15 pm (15 min)');
    expect(options).toContain('6:30 am next day (8 h 30 min)');
    expect(options).not.toContain('10:00 pm');
  });

  it('keeps a saved time that is off the 15-minute list', async () => {
    const user = userEvent.setup();
    render(<Picker start="09:12" />);
    const box = screen.getByRole('combobox', { name: 'Time' });

    expect(box).toHaveValue('9:12 am');
    await user.click(box);
    expect(screen.getByRole('option', { name: '9:12 am' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

describe('the switch', () => {
  it('flips on a click, and not while disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Toggle ariaLabel="Active" checked={false} onChange={onChange} />);

    await user.click(screen.getByRole('switch', { name: 'Active' }));
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<Toggle ariaLabel="Active" checked disabled onChange={onChange} />);
    await user.click(screen.getByRole('switch'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('is named by its visible label, and clicking the label flips it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Toggle checked={false} label="KOT Print" onChange={onChange} />);

    expect(screen.getByRole('switch', { name: 'KOT Print' })).toBeInTheDocument();
    await user.click(screen.getByText('KOT Print'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe('the quantity stepper', () => {
  function Stepper(props: { max?: number; min?: number; step?: number; start?: string }) {
    const [value, setValue] = useState(props.start ?? '1');
    return (
      <QuantityStepper
        label="Quantity"
        max={props.max}
        min={props.min}
        onChange={setValue}
        step={props.step}
        value={value}
      />
    );
  }

  it('steps up and down within its limits', async () => {
    const user = userEvent.setup();
    render(<Stepper max={2} min={1} />);

    expect(screen.getByRole('button', { name: 'Decrease Quantity' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Increase Quantity' }));
    expect(screen.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue(2);
    expect(screen.getByRole('button', { name: 'Increase Quantity' })).toBeDisabled();
  });

  it('keeps a typed decimal, held to the limits when the box is left', async () => {
    const user = userEvent.setup();
    render(<Stepper max={5} step={0.5} />);
    const box = screen.getByRole('spinbutton', { name: 'Quantity' });

    await user.clear(box);
    await user.type(box, '2.25');
    expect(box).toHaveValue(2.25);
    await user.clear(box);
    await user.type(box, '9');
    await user.tab();
    expect(box).toHaveValue(5);
  });
});

describe('choosers', () => {
  it('a segmented control marks the choice and skips a disabled one', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SegmentedControl
        label="Food type"
        onChange={onChange}
        options={[
          { label: 'Veg', value: 'VEG' },
          { disabled: true, label: 'Egg', title: 'Not served here', value: 'EGG' },
        ]}
        value="VEG"
      />,
    );

    expect(screen.getByRole('button', { name: 'Veg' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Egg' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('filter tabs show counts and report the pick', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FilterTabs
        label="Status"
        onChange={onChange}
        options={[
          { count: 4, label: 'Draft', value: 'DRAFT' },
          { count: 2, label: 'Posted', value: 'POSTED' },
        ]}
        value="DRAFT"
      />,
    );

    await user.click(screen.getByRole('button', { name: /^Posted\s*2$/ }));
    expect(onChange).toHaveBeenCalledWith('POSTED');
  });

  it('saved view tabs move with the arrow, Home and End keys', async () => {
    const user = userEvent.setup();
    function Views() {
      const [value, setValue] = useState('all');
      return (
        <SavedViewTabs
          label="Views"
          onChange={setValue}
          value={value}
          views={[
            { count: 9, label: 'All', value: 'all' },
            { label: 'Draft', value: 'draft' },
            { label: 'Posted', value: 'posted' },
          ]}
        />
      );
    }
    render(<Views />);

    screen.getByRole('tab', { name: /All/ }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Posted' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: /All/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Draft' })).toHaveAttribute('aria-selected', 'true');
  });

  it('a multi-select lists what is picked and adds or removes a choice', async () => {
    const user = userEvent.setup();
    function Days() {
      const [value, setValue] = useState<string[]>(['MONDAY']);
      return (
        <MultiSelectDropdown
          id="days"
          onChange={setValue}
          options={[
            { label: 'Monday', value: 'MONDAY' },
            { label: 'Tuesday', value: 'TUESDAY' },
          ]}
          placeholder="Every day"
          value={value}
        />
      );
    }
    render(<Days />);

    await user.click(screen.getByRole('button', { name: 'Monday' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tuesday' }));
    expect(screen.getByRole('button', { name: 'Monday, Tuesday' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Monday' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tuesday' }));
    expect(screen.getByRole('button', { name: 'Every day' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    // The user, 2026-12-14: every dropdown can be searched.
    await user.click(screen.getByRole('button', { name: 'Every day' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search options' }), 'tue');
    expect(screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent)).toEqual(
      ['Tuesday'],
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search options' }), 'x');
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  // The user, 2026-12-22: a Done button ends the list, so picking several is plainly finished.
  it('a multi-select closes from its Done button, keeping what was picked', async () => {
    const user = userEvent.setup();
    function Days() {
      const [value, setValue] = useState<string[]>([]);
      return (
        <MultiSelectDropdown
          id="days"
          onChange={setValue}
          options={[
            { label: 'Monday', value: 'MONDAY' },
            { label: 'Tuesday', value: 'TUESDAY' },
          ]}
          placeholder="Every day"
          value={value}
        />
      );
    }
    render(<Days />);

    await user.click(screen.getByRole('button', { name: 'Every day' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tuesday' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tuesday' })).toHaveFocus();
  });
});

describe('list panels', () => {
  it('the bulk bar counts the selection and clears it', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(<BulkActionBar count={3} onClear={onClear} />);

    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent('3 selected');
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('the detail panel closes from its button or Esc', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <DetailPanel
        label="Transfer details"
        meta="From Main Store"
        onClose={onClose}
        title="TRF0042"
      >
        <button type="button">Inside</button>
      </DetailPanel>,
    );

    await user.click(screen.getByRole('button', { name: 'Close details' }));
    await user.click(screen.getByRole('button', { name: 'Inside' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('complementary', { name: 'Transfer details' })).toHaveTextContent(
      'From Main Store',
    );
  });
});
