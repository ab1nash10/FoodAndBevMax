import { screen, waitFor, within } from '@testing-library/react';
import type { ErpItemCode } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { grnEntriesApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { EamItemCodesPage } from './eam-item-codes-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  grnEntriesApi: { listErpItemCodes: vi.fn() },
}));

const api = mockedApi(grnEntriesApi);

const coke: ErpItemCode = {
  createdAt: '2026-12-22T10:00:00.000Z',
  erpCode: 'FNB01720',
  grnNumber: 'GRN-41',
  itemCode: 'ITM0004',
  itemCreated: false,
  itemId: 'item-coke',
  itemIsActive: true,
  itemName: 'Coke',
};
const coconut: ErpItemCode = {
  ...coke,
  erpCode: 'FNB09001',
  grnNumber: 'GRN-42',
  itemCode: 'ITM0071',
  itemCreated: true,
  itemId: 'item-coconut',
  itemName: 'Coconut Water 1 Liter',
};

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/eam-item-codes');
  atLocation(ppg);
  signedIn(['GRN_VIEW']);
  api.listErpItemCodes.mockReturnValue(page([coconut, coke]));
});

// The user, 2026-12-22: which F&B item code each EAM item code sent on a GRN is mapped to.
describe('EAM item codes', () => {
  it('shows each EAM code beside the F&B item it is mapped to, and which ones F&B made', async () => {
    renderScreen(<EamItemCodesPage />);

    const row = (text: string) => within(screen.getByText(text).closest('tr')!);
    await screen.findByText('FNB01720');
    // EAM's code, then where it goes.
    expect(row('FNB01720').getByText('ITM0004')).toBeInTheDocument();
    expect(row('FNB01720').getByRole('link', { name: 'Coke' })).toHaveAttribute(
      'href',
      '/masters/items?id=item-coke',
    );
    expect(row('FNB01720').queryByText('New item')).toBeNull();
    expect(row('FNB09001').getByText('New item')).toBeInTheDocument();
    expect(row('FNB09001').getByRole('link', { name: 'GRN-42' })).toHaveAttribute(
      'href',
      '/inventory/erp-grns?grn=GRN-42',
    );
  });

  it('shows a code EAM sent as F&B has it once, as the same code', async () => {
    api.listErpItemCodes.mockReturnValue(page([{ ...coke, erpCode: 'ITM0004', grnNumber: null }]));
    renderScreen(<EamItemCodesPage />);

    const row = within((await screen.findByText('ITM0004')).closest('tr')!);
    expect(row.getAllByText('ITM0004')).toHaveLength(1);
    expect(row.getByText('Same in EAM')).toBeInTheDocument();
    expect(row.getByText('—')).toBeInTheDocument();
  });

  it('searches by either code or the name', async () => {
    const { user } = renderScreen(<EamItemCodesPage />);
    await screen.findByText('FNB01720');

    await user.type(screen.getByRole('searchbox', { name: 'Search EAM item codes' }), 'coke');

    await waitFor(() =>
      expect(api.listErpItemCodes).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'coke' }),
      ),
    );
  });
});
