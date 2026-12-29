import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { printShiftHandover } from '@/lib/inventory-prints';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { CounterShiftsPageClient } from './counter-shifts-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/inventory-prints', () => ({ printShiftHandover: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    approveShiftHandover: vi.fn(),
    getShiftHandover: vi.fn(),
    listCounterShifts: vi.fn(),
    listCounters: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

// The user's old app (2026-12-17): an open shift, and one handed over (so reviewed) by its operator.
const open = {
  canDownload: false,
  reviewNeeded: false,
  closedAt: null,
  counterId: 'c-2',
  id: 's-2',
  openedAt: '2026-11-03T05:39:00.000Z',
  operatorId: 'u-2',
  operatorName: 'Asha Rani',
  restaurantName: 'Test 2',
  reviewedAt: null,
  reviewedByName: null,
  shiftNumber: 'SHIFT-031126-0485',
};
const ended = {
  canDownload: true,
  reviewNeeded: false,
  closedAt: '2026-10-26T07:44:00.000Z',
  counterId: 'c-1',
  id: 's-1',
  openedAt: '2026-10-26T07:42:00.000Z',
  operatorId: 'u-1',
  operatorName: 'Vaibhav Singh',
  restaurantName: 'Test 1',
  reviewedAt: '2026-10-26T07:44:00.000Z',
  reviewedByName: 'Vaibhav Singh',
  shiftNumber: 'SHIFT-261026-0465',
};
const handover = {
  ...ended,
  rows: [
    {
      closing: 49,
      itemId: 'i-1',
      itemName: 'Samosa',
      left: 40,
      onlineSale: 0,
      posSale: 1,
      received: 50,
      returned: 40,
      totalSale: 1,
      wastage: 9,
    },
  ],
  sessions: [
    {
      endsAt: '2026-10-26T07:44:00.000Z',
      operatorName: 'Vaibhav Singh',
      startsAt: '2026-10-26T07:42:00.000Z',
    },
  ],
};

// Closed for the day (the user, 2026-12-29): its handover waits for a supervisor.
const closed = {
  ...ended,
  canDownload: false,
  id: 's-3',
  reviewNeeded: true,
  reviewedAt: null,
  reviewedByName: null,
  shiftNumber: 'SHIFT-291226-0600',
};
const waiting = { ...handover, ...closed };

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/counter-shifts?from=2026-09-10&to=2026-12-17');
  atLocation(ppg);
  signedIn(['STOCK_VIEW']);
  api.listCounterShifts.mockReturnValue(reply([open, ended]));
  api.getShiftHandover.mockReturnValue(reply(handover));
  api.listCounters.mockReturnValue(reply({ items: [], meta: {} }) as never);
});

const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('counter shifts', () => {
  it('lists shifts by number, reviewed once ended, with handover buttons on ended ones', async () => {
    renderScreen(<CounterShiftsPageClient />);

    const endedRow = (await screen.findByText('SHIFT-261026-0465')).closest('tr')!;
    expect(api.listCounterShifts).toHaveBeenCalledWith({
      counterId: undefined,
      from: '2026-09-10',
      hospitalId: ppg.id,
      to: '2026-12-17',
    });
    expect(within(endedRow).getByLabelText('Reviewed')).toBeInTheDocument();
    expect(cells(endedRow).slice(2, 5)).toEqual([
      'Test 1',
      '26 Oct 2026, 01:12 pm',
      '26 Oct 2026, 01:14 pm',
    ]);
    expect(within(endedRow).getByRole('button', { name: 'View handover' })).toBeInTheDocument();

    const openRow = screen.getByText('SHIFT-031126-0485').closest('tr')!;
    expect(within(openRow).getByLabelText('Not reviewed')).toBeInTheDocument();
    expect(cells(openRow)[4]).toBe('-');
    expect(
      within(openRow).getByRole('button', { name: 'View login sessions' }),
    ).toBeInTheDocument();
    expect(within(openRow).queryByRole('button', { name: 'View handover' })).toBeNull();
  });

  it('shows the handover sheet as the old app, and downloads it', async () => {
    const { user } = renderScreen(<CounterShiftsPageClient />);

    const row = (await screen.findByText('SHIFT-261026-0465')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'View handover' }));

    const sheet = await screen.findByRole('dialog', {
      name: 'Shift handover - #SHIFT-261026-0465',
    });
    expect(api.getShiftHandover).toHaveBeenCalledWith('s-1');
    expect(
      within(sheet)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      'Item name',
      'Received',
      'POS sale',
      'Online sale',
      'Total sale',
      'Closing',
      'Wastage',
      'Transfer',
    ]);
    expect(cells(within(sheet).getByText('Samosa').closest('tr')!)).toEqual([
      'Samosa',
      '50',
      '1',
      '0',
      '1',
      '49',
      '9',
      '40',
    ]);
    expect(within(sheet).getByText('Mon, 26 Oct 2026, 01:14 pm')).toBeInTheDocument();
    expect(within(sheet).getAllByText('Vaibhav Singh').length).toBeGreaterThan(0);

    await user.click(within(sheet).getByRole('button', { name: 'Download handover' }));
    expect(printShiftHandover).toHaveBeenCalledWith(handover);
  });

  it('reviews a shift closed for the day: wastage edited, approved, then downloaded', async () => {
    signedIn(['STOCK_VIEW', 'POS_DAY_CLOSE']);
    api.listCounterShifts.mockReturnValue(reply([closed, ended]));
    api.getShiftHandover.mockReturnValue(reply(waiting));
    const approved = {
      ...waiting,
      canDownload: true,
      reviewedAt: '2026-12-29T15:00:00.000Z',
      reviewedByName: 'Sonal Supervisor',
      rows: [{ ...waiting.rows[0]!, left: 0, returned: 37, wastage: 12 }],
    };
    api.approveShiftHandover.mockImplementation(() => {
      api.getShiftHandover.mockReturnValue(reply(approved));
      return reply(approved);
    });
    const { user } = renderScreen(<CounterShiftsPageClient />);

    const row = (await screen.findByText('SHIFT-291226-0600')).closest('tr')!;
    expect(within(row).getByLabelText('Not reviewed')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Download handover' })).toBeDisabled();
    await user.click(within(row).getByRole('button', { name: 'Review handover' }));

    const sheet = await screen.findByRole('dialog', {
      name: 'Review handover - #SHIFT-291226-0600',
    });
    expect(within(sheet).getByRole('columnheader', { name: 'Return' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Download handover' })).toBeNull();
    // Only the wastage can be edited, from what was already written off to all that is left.
    const wastage = within(sheet).getByRole('textbox', { name: 'Wastage of Samosa' });
    expect(within(sheet).getAllByRole('textbox')).toEqual([wastage]);
    const approve = within(sheet).getByRole('button', { name: 'Approve handover' });
    for (const wrong of ['8', '50', 'x', '']) {
      await user.clear(wastage);
      if (wrong) await user.type(wastage, wrong);
      expect(approve).toBeDisabled();
    }
    expect(within(sheet).getByRole('alert')).toHaveTextContent(
      'Wastage of Samosa must be from 9 to 49.',
    );
    await user.clear(wastage);
    await user.type(wastage, '12');
    // The return follows it: 49 closing less 12.
    expect(cells(within(sheet).getByText('Samosa').closest('tr')!).at(-1)).toBe('37');

    await user.click(approve);
    expect(api.approveShiftHandover).toHaveBeenCalledWith('s-3', [{ itemId: 'i-1', wastage: 12 }]);
    const download = await within(sheet).findByRole('button', { name: 'Download handover' });
    expect(download).toBeEnabled();
    expect(within(sheet).queryByRole('textbox')).toBeNull();
    expect(within(sheet).getByText('Sonal Supervisor')).toBeInTheDocument();
    await user.click(download);
    expect(printShiftHandover).toHaveBeenCalledWith(approved);
  });

  it('only lets others view a handover waiting for its review', async () => {
    api.listCounterShifts.mockReturnValue(reply([closed]));
    api.getShiftHandover.mockReturnValue(reply(waiting));
    const { user } = renderScreen(<CounterShiftsPageClient />);

    const row = (await screen.findByText('SHIFT-291226-0600')).closest('tr')!;
    expect(within(row).queryByRole('button', { name: 'Review handover' })).toBeNull();
    await user.click(within(row).getByRole('button', { name: 'View handover' }));
    const sheet = await screen.findByRole('dialog', {
      name: 'Shift handover - #SHIFT-291226-0600',
    });
    expect(within(sheet).queryByRole('textbox')).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Download handover' })).toBeDisabled();
  });

  it('keeps a handed-over shift’s download off until its day is reviewed', async () => {
    api.listCounterShifts.mockReturnValue(reply([{ ...ended, canDownload: false }]));
    renderScreen(<CounterShiftsPageClient />);

    const row = (await screen.findByText('SHIFT-261026-0465')).closest('tr')!;
    const download = within(row).getByRole('button', { name: 'Download handover' });
    expect(download).toBeDisabled();
    expect(download.parentElement).toHaveAttribute(
      'title',
      'Available once the day’s handover is reviewed',
    );
  });

  it("shows the operator's sign-in sessions in the shift", async () => {
    const { user } = renderScreen(<CounterShiftsPageClient />);

    const row = (await screen.findByText('SHIFT-261026-0465')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'View login sessions' }));

    const panel = await screen.findByRole('dialog', { name: 'Shift sessions' });
    expect(cells(within(panel).getByText('Vaibhav Singh').closest('tr')!)).toEqual([
      'Vaibhav Singh',
      '26 Oct 2026, 01:12 pm',
      '26 Oct 2026, 01:14 pm',
    ]);
  });

  it('finds a shift by its number, restaurant or operator', async () => {
    const { user } = renderScreen(<CounterShiftsPageClient />);

    await screen.findByText('SHIFT-261026-0465');
    await user.type(screen.getByRole('searchbox'), '0485');
    await waitFor(() => expect(screen.queryByText('SHIFT-261026-0465')).toBeNull());
    expect(screen.getByText('SHIFT-031126-0485')).toBeInTheDocument();
  });

  it('says so when no shift opened in the days picked', async () => {
    api.listCounterShifts.mockReturnValue(reply([]));
    renderScreen(<CounterShiftsPageClient />);
    expect(await screen.findByText(/No shifts/i)).toBeInTheDocument();
  });
});
