import { screen, waitFor, within } from '@testing-library/react';
import type { GrnEntry, GrnEntryQuery, GrnEntryRow } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { grnEntriesApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { ErpGrnsPageClient } from './erp-grns-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  grnEntriesApi: {
    closeGrnEntry: vi.fn(),
    fillGrnRow: vi.fn(),
    getGrnSettings: vi.fn(),
    listGrnEntries: vi.fn(),
    runGrnEntry: vi.fn(),
    saveGrnSettings: vi.fn(),
    scanGrnBatch: vi.fn(),
    setGrnEntryRerun: vi.fn(),
  },
}));

const api = mockedApi(grnEntriesApi);

const row = (patch: Partial<GrnEntryRow>): GrnEntryRow => ({
  'Discount/Extra Charges': null,
  'HSN No': '1006',
  MRP: 60,
  'Tax Rate': '5%',
  'Total Value': 500,
  UOM: 'KG',
  'Unit Rate': 50,
  accepted_qty: 10,
  batch: 'B-1',
  date: '2026-11-18T09:00:00.000Z',
  expiry_date: '2099-06-30',
  flag: 0,
  grn_No: 'ERP-2',
  issued_by: 'Store HQ',
  item_name: 'Rice',
  location: 'PPG',
  part_item_code: 'RICE',
  pending_qty: 0,
  purchase_order: 'PO-5',
  rejected_qty: 0,
  rejection_reason: null,
  requisition: null,
  row_id: 'row-1',
  scanned_at: '2026-11-18T09:30:00.000Z',
  supplier: 'V-100',
  transaction_number: 'TX-2',
  transaction_qty: 10,
  ...patch,
});

/** Goods in: in the store the moment the ERP sent them. */
const done: GrnEntry = {
  grn_No: 'ERP-2',
  hospital_id: ppg.id,
  location: 'PPG',
  location_name: 'Patparganj',
  received_at: '2026-11-18T09:00:00.000Z',
  rerun_active: true,
  rows: [row({})],
  status: 'VERIFIED',
  store_code: 'MS',
  store_id: 'store-1',
  store_name: 'Main Store',
  to_scan: 0,
  totals: { accepted_qty: 10, pending_qty: 0, rejected_qty: 0, transaction_qty: 10 },
  transaction_number: 'TX-2',
  verified_at: '2026-11-18T09:00:00.000Z',
  verified_by: null,
};

/** A reverse: 4 taken from the store, 6 still out in the restaurants. */
const waiting: GrnEntry = {
  ...done,
  grn_No: 'ERP-1',
  rows: [
    row({
      accepted_qty: 4,
      flag: 1,
      grn_No: 'ERP-1',
      pending_qty: 6,
      row_id: 'row-2',
      scanned_at: null,
    }),
  ],
  status: 'PENDING',
  totals: { accepted_qty: 4, pending_qty: 6, rejected_qty: 0, transaction_qty: 10 },
  transaction_number: 'TX-1',
  verified_at: null,
};

const closed: GrnEntry = {
  ...waiting,
  grn_No: 'ERP-3',
  rows: [
    row({
      accepted_qty: 3,
      flag: 1,
      grn_No: 'ERP-3',
      rejected_qty: 2,
      rejection_reason: 'Sold at the café',
      row_id: 'row-3',
      scanned_at: null,
      transaction_qty: 5,
    }),
  ],
  status: 'CLOSED',
  totals: { accepted_qty: 3, pending_qty: 0, rejected_qty: 2, transaction_qty: 5 },
  verified_at: '2026-11-19T10:00:00.000Z',
  verified_by: { employeeCode: 'E1', name: 'Asha' },
};

/** Goods in the storeman has still to scan: B-1 waits, B-2 is scanned. */
const unscanned: GrnEntry = {
  ...done,
  grn_No: 'ERP-4',
  rows: [
    row({ grn_No: 'ERP-4', row_id: 'row-4', scanned_at: null }),
    row({ batch: 'B-2', grn_No: 'ERP-4', row_id: 'row-5' }),
  ],
  to_scan: 1,
  transaction_number: 'TX-4',
};

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/erp-grns');
  atLocation(ppg);
  signedIn(['GRN_VIEW', 'GRN_POST']);
  api.listGrnEntries.mockReturnValue(page([waiting, done, closed, unscanned]));
  api.scanGrnBatch.mockReturnValue(
    reply({ grn: unscanned, scanned: { already: false, batch: 'B-1', item_name: 'Rice' } }),
  );
  api.runGrnEntry.mockReturnValue(reply(waiting));
  api.setGrnEntryRerun.mockReturnValue(reply({ ...waiting, rerun_active: false }));
  api.closeGrnEntry.mockReturnValue(reply(closed));
});

const open = async (grnNumber: string) => {
  const screenUser = renderScreen(<ErpGrnsPageClient />);
  await screenUser.user.click(await screen.findByRole('button', { name: grnNumber }));
  return { panel: within(screen.getByRole('dialog', { name: `GRN ${grnNumber}` })), ...screenUser };
};

describe('ERP GRNs', () => {
  it('under Logs it is the ERP GRN log', async () => {
    at('/logs/erp-grns');
    renderScreen(<ErpGrnsPageClient log />);

    expect(await screen.findByRole('heading', { name: 'ERP GRN log' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'ERP-1' })).toBeInTheDocument();
  });

  it('lists each GRN with its type, store, supplier, quantity and status', async () => {
    renderScreen(<ErpGrnsPageClient />);

    const reverse = (await screen.findByRole('button', { name: 'ERP-1' })).closest('tr')!;
    expect(within(reverse).getByText('1 batch · GRN reverse')).toBeInTheDocument();
    expect(within(reverse).getByText('Main Store')).toBeInTheDocument();
    expect(within(reverse).getByText('V-100')).toBeInTheDocument();
    expect(within(reverse).getByText('6 waiting')).toBeInTheDocument();
    expect(within(reverse).getByText('Pending')).toBeInTheDocument();

    const goodsIn = screen.getByRole('button', { name: 'ERP-2' }).closest('tr')!;
    expect(within(goodsIn).getByText('1 batch · GRN')).toBeInTheDocument();
    expect(within(goodsIn).getByText('Success')).toBeInTheDocument();
    expect(
      within(screen.getByRole('button', { name: 'ERP-3' }).closest('tr')!).getByText('Closed'),
    ).toBeInTheDocument();
    expect(api.listGrnEntries).toHaveBeenCalledWith(
      expect.objectContaining({ hospitalId: ppg.id, page: 1 }),
    );
  });

  it('opens a GRN a link names, even when it is on another page of the list', async () => {
    const older: GrnEntry = { ...waiting, grn_No: 'ERP-0' };
    api.listGrnEntries.mockImplementation(((query: GrnEntryQuery) =>
      page(query.search === 'ERP-0' ? [older] : [waiting, done, closed])) as never);
    at('/inventory/erp-grns', 'grn=ERP-0');
    renderScreen(<ErpGrnsPageClient />);

    expect(await screen.findByRole('dialog', { name: 'GRN ERP-0' })).toBeInTheDocument();
    expect(api.listGrnEntries).toHaveBeenCalledWith({ hospitalId: ppg.id, search: 'ERP-0' });
  });

  it('says so when the ERP has sent nothing', async () => {
    api.listGrnEntries.mockReturnValue(page([]));
    renderScreen(<ErpGrnsPageClient />);

    expect(await screen.findByText('No GRNs from the ERP')).toBeInTheDocument();
  });

  it('shows why the list did not load', async () => {
    api.listGrnEntries.mockRejectedValue(new Error('ERP link is down'));
    renderScreen(<ErpGrnsPageClient />);

    expect(await screen.findByRole('alert')).toHaveTextContent('ERP link is down');
  });

  it('searches by GRN number and filters by status', async () => {
    const { user } = renderScreen(<ErpGrnsPageClient />);
    await screen.findByRole('button', { name: 'ERP-1' });

    await user.type(screen.getByRole('searchbox', { name: 'Search ERP GRNs' }), 'ERP-9');
    await waitFor(() =>
      expect(api.listGrnEntries).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'ERP-9' }),
      ),
    );

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'PENDING');
    await waitFor(() =>
      expect(api.listGrnEntries).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'ERP-9', status: 'PENDING' }),
      ),
    );
  });

  it('shows goods in as added to the store, with nothing for the store to do', async () => {
    const { panel } = await open('ERP-2');

    expect(panel.getByText(/Added to the store/)).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Close reverse' })).toBeNull();
  });

  it('shows what a reverse has taken and what still waits, and runs it on request', async () => {
    const { panel, user } = await open('ERP-1');

    expect(panel.getByText('Waiting')).toBeInTheDocument();
    expect(within(panel.getByRole('listitem', { name: 'Batch B-1' })).getByText('6')).toBeVisible();
    expect(panel.getByText(/runs again by itself/i)).toBeInTheDocument();
    // The three ways it gets settled, and the hold meanwhile.
    const settle = panel.getByRole('list', { name: 'How it gets settled' });
    expect(settle).toHaveTextContent(/returns it to the Main Store/);
    expect(settle).toHaveTextContent(/goods in \(flag 0\) of the difference/);
    expect(settle).toHaveTextContent(/close it with a reason/);
    expect(panel.getByText(/cannot be sold at this location's counters/)).toBeInTheDocument();

    await user.click(panel.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(api.runGrnEntry).toHaveBeenCalledWith('ERP-1'));
    expect(await screen.findByText('6 still waiting for stock')).toBeInTheDocument();
  });

  it('says when a run finishes the reverse', async () => {
    api.runGrnEntry.mockReturnValue(reply({ ...waiting, status: 'VERIFIED' }) as never);
    const { panel, user } = await open('ERP-1');

    await user.click(panel.getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText('GRN ERP-1 is done')).toBeInTheDocument();
  });

  it('pauses and resumes the automatic rerun', async () => {
    const { panel, user } = await open('ERP-1');
    // The list reloads after the change, now with the rerun paused.
    api.listGrnEntries.mockReturnValue(page([{ ...waiting, rerun_active: false }, done, closed]));

    await user.click(panel.getByRole('button', { name: 'Pause automatic rerun' }));
    await waitFor(() => expect(api.setGrnEntryRerun).toHaveBeenCalledWith('ERP-1', false));
    expect(await screen.findByText('Automatic rerun paused')).toBeInTheDocument();

    const resume = await panel.findByRole('button', { name: 'Resume automatic rerun' });
    expect(panel.getByText(/is paused/)).toBeInTheDocument();
    await user.click(resume);
    await waitFor(() => expect(api.setGrnEntryRerun).toHaveBeenLastCalledWith('ERP-1', true));
  });

  it('closes a reverse that cannot finish, only with one of the reasons (Other needs a note)', async () => {
    const { panel, user } = await open('ERP-1');

    await user.click(panel.getByRole('button', { name: 'Close reverse' }));
    const confirmClose = panel.getByRole('button', { name: 'Close it' });
    expect(confirmClose).toBeDisabled();

    const reason = panel.getByRole('combobox', { name: 'Reason for closing' });
    expect(
      within(reason)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Pick a reason',
      'Sold or used',
      'Wasted or damaged',
      'ERP entry was wrong',
      'Stock count was wrong',
      'Other',
    ]);
    await user.selectOptions(reason, 'OTHER');
    expect(confirmClose).toBeDisabled();
    await user.selectOptions(reason, 'SOLD');
    await user.type(panel.getByRole('textbox', { name: 'Note' }), 'At the café');
    await user.click(confirmClose);
    await waitFor(() =>
      expect(api.closeGrnEntry).toHaveBeenCalledWith('ERP-1', 'SOLD', 'At the café'),
    );
    expect(await screen.findByText('GRN ERP-1 closed')).toBeInTheDocument();
  });

  it('shows why running failed', async () => {
    api.runGrnEntry.mockRejectedValue(new Error('GRN ERP-1 has nothing waiting'));
    const { panel, user } = await open('ERP-1');

    await user.click(panel.getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText('GRN ERP-1 has nothing waiting')).toBeInTheDocument();
  });

  it('shows a waiting reverse without the actions to someone who may not post GRNs', async () => {
    signedIn(['GRN_VIEW']);
    const { panel } = await open('ERP-1');

    expect(panel.queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Close reverse' })).toBeNull();
  });

  it('works as the ERP transaction log: transaction number, rerun state, date filters', async () => {
    api.listGrnEntries.mockReturnValue(page([{ ...waiting, rerun_active: false }, done]));
    const { user } = renderScreen(<ErpGrnsPageClient />);

    const reverse = (await screen.findByRole('button', { name: 'ERP-1' })).closest('tr')!;
    expect(within(reverse).getByText('TX-1')).toBeInTheDocument();
    expect(within(reverse).getByText('Rerun paused')).toBeInTheDocument();
    const goodsIn = screen.getByRole('button', { name: 'ERP-2' }).closest('tr')!;
    expect(within(goodsIn).queryByText(/Rerun/)).toBeNull();

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.type(screen.getByLabelText('Received from'), '2026-11-01');
    await user.type(screen.getByLabelText('Received to'), '2026-11-30');
    await waitFor(() =>
      expect(api.listGrnEntries).toHaveBeenLastCalledWith(
        expect.objectContaining({ receivedFrom: '2026-11-01', receivedTo: '2026-11-30' }),
      ),
    );
    expect(screen.getByRole('searchbox', { name: 'Search ERP GRNs' })).toHaveAttribute(
      'placeholder',
      'GRN or transaction number',
    );
  });

  it('counts the batches of a delivery the storeman has still to scan', async () => {
    renderScreen(<ErpGrnsPageClient />);

    const row = (await screen.findByRole('button', { name: 'ERP-4' })).closest('tr')!;
    expect(within(row).getByText('1 to scan')).toBeInTheDocument();
    const scanned = screen.getByRole('button', { name: 'ERP-2' }).closest('tr')!;
    expect(within(scanned).queryByText(/to scan/)).toBeNull();
  });

  it('marks each batch coming in as scanned or not', async () => {
    const { panel } = await open('ERP-4');

    expect(
      within(panel.getByRole('listitem', { name: 'Batch B-1' })).getByText('Not scanned'),
    ).toBeVisible();
    expect(
      within(panel.getByRole('listitem', { name: 'Batch B-2' })).getByText('Scanned'),
    ).toBeVisible();
    expect(panel.getByText(/cannot leave the store/)).toBeInTheDocument();
  });

  it('ticks a batch off with the barcode gun: the code it types, then Enter', async () => {
    const { panel, user } = await open('ERP-4');
    const box = panel.getByRole('textbox', { name: 'Scan a batch' });

    expect(box).toHaveFocus();
    await user.type(box, ']C101089012345678901710B-1{Enter}');
    await waitFor(() =>
      expect(api.scanGrnBatch).toHaveBeenCalledWith(
        'ERP-4',
        ']C101089012345678901710B-1',
        undefined,
      ),
    );
    expect(await panel.findByRole('status')).toHaveTextContent('Batch B-1 of Rice scanned in.');
    // Ready for the next pack.
    expect(box).toHaveValue('');
  });

  it('says when a batch was scanned before', async () => {
    api.scanGrnBatch.mockReturnValue(
      reply({ grn: unscanned, scanned: { already: true, batch: 'B-2', item_name: 'Rice' } }),
    );
    const { panel, user } = await open('ERP-4');

    await user.type(panel.getByRole('textbox', { name: 'Scan a batch' }), 'b-2{Enter}');
    expect(await panel.findByRole('status')).toHaveTextContent(
      'Batch B-2 of Rice was already scanned in.',
    );
  });

  it('asks which item when the batch number is on more than one, then scans that one', async () => {
    api.scanGrnBatch.mockReturnValueOnce(
      reply({
        choices: [
          { itemId: 'item-dal', itemName: 'Dal' },
          { itemId: 'item-rice', itemName: 'Rice' },
        ],
        grn: unscanned,
      }),
    );
    const { panel, user } = await open('ERP-4');

    await user.type(panel.getByRole('textbox', { name: 'Scan a batch' }), 'B-1{Enter}');
    const choices = await panel.findByRole('group', { name: 'Which item is it?' });
    await user.click(within(choices).getByRole('button', { name: 'Rice' }));
    await waitFor(() =>
      expect(api.scanGrnBatch).toHaveBeenLastCalledWith('ERP-4', 'B-1', 'item-rice'),
    );
    expect(await panel.findByRole('status')).toHaveTextContent('Batch B-1 of Rice scanned in.');
    expect(panel.queryByRole('group', { name: 'Which item is it?' })).toBeNull();
  });

  it('shows why a scan was refused', async () => {
    api.scanGrnBatch.mockRejectedValue(
      new Error(
        'Batch X-9 is not on GRN ERP-4. Ask the ERP team to correct the GRN, or scan the right pack.',
      ),
    );
    const { panel, user } = await open('ERP-4');

    await user.type(panel.getByRole('textbox', { name: 'Scan a batch' }), 'X-9{Enter}');
    expect(await panel.findByRole('alert')).toHaveTextContent('Batch X-9 is not on GRN ERP-4.');
  });

  it('has no scan box for a reverse, or for someone who may not post GRNs', async () => {
    const reverse = await open('ERP-1');
    expect(reverse.panel.queryByRole('textbox', { name: 'Scan a batch' })).toBeNull();
    reverse.unmount();

    signedIn(['GRN_VIEW']);
    const { panel } = await open('ERP-4');
    expect(panel.queryByRole('textbox', { name: 'Scan a batch' })).toBeNull();
    expect(panel.getByText('Not scanned')).toBeInTheDocument();
  });

  it('shows what a closed reverse wrote off, why and by whom', async () => {
    const { panel } = await open('ERP-3');

    expect(panel.getByText('Sold at the café')).toBeInTheDocument();
    expect(panel.getByText(/by Asha$/)).toBeInTheDocument();
  });

  describe('what the ERP left out (2026-12-09)', () => {
    /** Goods in sent with only its location, item, quantity and GRN number. */
    const bare: GrnEntry = {
      ...unscanned,
      grn_No: 'ERP-5',
      rows: [
        row({
          'HSN No': null,
          MRP: null,
          batch: '*',
          expiry_date: null,
          grn_No: 'ERP-5',
          issued_by: null,
          purchase_order: null,
          row_id: 'row-6',
          scanned_at: null,
          supplier: null,
        }),
      ],
      transaction_number: 'TX-5',
    };

    it('the store fills in a batch’s blanks; what the ERP sent stays as sent', async () => {
      api.listGrnEntries.mockReturnValue(page([bare]));
      api.fillGrnRow.mockReturnValue(reply(bare));
      const { panel, user } = await open('ERP-5');

      const card = within(panel.getByRole('listitem', { name: 'Batch *' }));
      await user.click(card.getByRole('button', { name: 'Fill in' }));
      const form = within(card.getByRole('form', { name: 'Fill in batch *' }));
      // Only the blanks: the unit rate came from the ERP.
      expect(form.queryByLabelText('Unit rate')).not.toBeInTheDocument();
      await user.type(form.getByLabelText('Batch'), 'B-9');
      await user.type(form.getByLabelText('Expiry date'), '2027-01-31');
      await user.type(form.getByLabelText('MRP'), '70');
      await user.click(form.getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(api.fillGrnRow).toHaveBeenCalledWith('ERP-5', 'row-6', {
          MRP: 70,
          batch: 'B-9',
          expiry_date: '2027-01-31',
        }),
      );
      expect(await screen.findByText('Batch * saved')).toBeInTheDocument();
    });

    it('offers no fill-in when nothing is blank', async () => {
      api.listGrnEntries.mockReturnValue(
        page([{ ...done, rows: [row({ 'Discount/Extra Charges': 0, requisition: 'R-1' })] }]),
      );
      const { panel } = await open('ERP-2');
      expect(panel.queryByRole('button', { name: 'Fill in' })).not.toBeInTheDocument();
    });

    it('offers no fill-in to someone who may not post GRNs', async () => {
      signedIn(['GRN_VIEW']);
      api.listGrnEntries.mockReturnValue(page([bare]));
      const { panel } = await open('ERP-5');
      expect(panel.queryByRole('button', { name: 'Fill in' })).not.toBeInTheDocument();
    });

    it('a Super Admin chooses the fields the ERP must send', async () => {
      signedIn(['GRN_VIEW'], ['Super Admin']);
      api.getGrnSettings.mockReturnValue(reply({ requiredFields: ['batch'] }));
      api.saveGrnSettings.mockReturnValue(reply({ requiredFields: ['batch', 'expiry_date'] }));
      const { user } = renderScreen(<ErpGrnsPageClient />);

      await user.click(await screen.findByRole('button', { name: 'Required fields' }));
      const panel = within(screen.getByRole('dialog', { name: 'Required GRN fields' }));
      // The four stock needs are always required.
      const itemCode = await panel.findByRole('checkbox', { name: 'Item code' });
      expect(itemCode).toBeChecked();
      expect(itemCode).toBeDisabled();
      expect(panel.getByRole('checkbox', { name: 'Batch' })).toBeChecked();
      expect(panel.getByRole('checkbox', { name: 'Expiry date' })).toHaveAccessibleDescription(
        'Left out: No expiry',
      );
      await user.click(panel.getByRole('checkbox', { name: 'Expiry date' }));
      await user.click(panel.getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(api.saveGrnSettings).toHaveBeenCalledWith(['batch', 'expiry_date']),
      );
      expect(await screen.findByText('Required fields saved')).toBeInTheDocument();
    });

    it('shows no required-fields setting to anyone but a Super Admin', async () => {
      renderScreen(<ErpGrnsPageClient />);
      await screen.findByRole('button', { name: 'ERP-2' });
      expect(screen.queryByRole('button', { name: 'Required fields' })).not.toBeInTheDocument();
    });
  });
});
