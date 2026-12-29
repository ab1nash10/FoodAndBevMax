import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { printDistributionMemo } from '@/lib/inventory-prints';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { DistributeStockPageClient } from './distribute-stock-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/inventory-prints', () => ({ printDistributionMemo: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    createTransfer: vi.fn(),
    dispatchTransfer: vi.fn(),
    getTransfer: vi.fn(),
    listCounters: vi.fn(),
    listKitchenStock: vi.fn(),
    listTransferReceivers: vi.fn(),
    listTransfers: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

const sent = {
  createdByName: 'Vaibhav Singh',
  destinationId: 'c-1',
  destinationType: 'COUNTER',
  id: 't-1',
  lines: [{ item: { itemName: 'Samosa' }, sentQty: 5 }],
  receiverName: 'Shankar Saw',
  status: 'PENDING_ACKNOWLEDGEMENT',
  transferDate: '2026-12-08T12:37:00.000Z',
  transferNumber: 'TRF0070',
};

const mainKitchen = { id: 'k-1', name: 'Main Kitchen' };
const stockLine = (
  itemId: string,
  itemName: string,
  availableQty: number,
  location = mainKitchen,
) => ({
  availableQty,
  id: `ks-${itemId}`,
  item: { id: itemId, itemCode: itemId, itemName, type: 'VEG' },
  location,
  locationId: location.id,
});

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/distribute');
  atLocation(ppg);
  signedIn(['KITCHEN_TRANSFER_CREATE', 'KITCHEN_TRANSFER_DISPATCH', 'KITCHEN_TRANSFER_VIEW']);
  api.listTransfers.mockReturnValue(page([sent]) as never);
  api.listCounters.mockReturnValue(
    page([{ id: 'c-1', restaurant: { restaurantName: 'Test 1' }, restaurantId: 'r-1' }]) as never,
  );
  api.listTransferReceivers.mockReturnValue(
    reply([{ employeeCode: 'E1', id: 'u-1', name: 'Shankar Saw' }]),
  );
  api.listKitchenStock.mockReturnValue(
    page([
      stockLine('i-1', 'Samosa', 3),
      stockLine('i-1', 'Samosa', 2),
      stockLine('i-2', 'Veg Sandwich', 4),
    ]) as never,
  );
});

describe('distribute stock', () => {
  it('lists each distribution with its restaurant and operator, and prints its memo', async () => {
    api.getTransfer.mockReturnValue(
      reply({
        ...sent,
        shift: { name: null, openedAt: '2026-12-08T12:30:00.000Z', openedByName: 'Shankar Saw' },
      }) as never,
    );
    const { user } = renderScreen(<DistributeStockPageClient />);

    const row = (await screen.findByText('TRF0070')).closest('tr')!;
    expect(within(row).getByText('Shankar Saw')).toBeInTheDocument();
    expect(await within(row).findByText('Test 1')).toBeInTheDocument();
    expect(api.listTransfers).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationType: 'COUNTER',
        hospitalId: ppg.id,
        sourceType: 'KITCHEN',
      }),
    );

    await user.click(within(row).getByRole('button', { name: 'Print memo TRF0070' }));
    await waitFor(() =>
      expect(printDistributionMemo).toHaveBeenCalledWith(
        expect.objectContaining({
          items: [{ itemName: 'Samosa', quantity: 5 }],
          receiverName: 'Shankar Saw',
          restaurantName: 'Test 1',
          transferNumber: 'TRF0070',
        }),
      ),
    );
  });

  it("sends today's stock to a counter for the chosen operator, no more than is in stock", async () => {
    api.createTransfer.mockReturnValue(
      reply({ id: 't-9', receiverName: 'Shankar Saw', transferNumber: 'TRF0071' }) as never,
    );
    api.dispatchTransfer.mockReturnValue(reply({ id: 't-9' }) as never);
    const { user } = renderScreen(<DistributeStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Distribute stock' }));
    const panel = screen.getByRole('dialog', { name: 'Distribute stock' });
    // Its operators are the location's POS operators.
    await waitFor(() => expect(api.listTransferReceivers).toHaveBeenCalledWith(ppg.id, 'COUNTER'));
    await user.selectOptions(
      within(panel).getByRole('combobox', { name: /Operator/ }),
      await within(panel).findByRole('option', { name: 'Shankar Saw' }),
    );
    await user.selectOptions(
      within(panel).getByRole('combobox', { name: /Restaurant/ }),
      within(panel).getByRole('option', { name: 'Test 1' }),
    );
    // Two rows of Samosa make 5 in stock: + stops there.
    expect(await within(panel).findByText('5 in stock')).toBeInTheDocument();
    const samosa = within(panel).getByRole('spinbutton', { name: 'Samosa quantity' });
    await user.clear(samosa);
    await user.type(samosa, '9');
    expect(samosa).toHaveValue(5);
    expect(within(panel).getByRole('button', { name: 'One more Samosa' })).toBeDisabled();
    await user.click(within(panel).getByRole('button', { name: 'Distribute stock' }));

    await waitFor(() => expect(api.dispatchTransfer).toHaveBeenCalledWith('t-9'));
    expect(api.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: 'c-1',
        destinationType: 'COUNTER',
        hospitalId: ppg.id,
        items: [{ itemId: 'i-1', sentQty: 5 }],
        receiverId: 'u-1',
        sourceId: 'k-1',
        sourceType: 'KITCHEN',
      }),
    );
  });

  // The user, 2026-12-29: Chicken Thali was in the Counter Kitchen's stock and was not offered.
  describe('with stock in two kitchens', () => {
    const counterKitchen = { id: 'k-2', name: 'Counter Kitchen' };

    const fillPanel = async () => {
      const { user } = renderScreen(<DistributeStockPageClient />);
      await user.click(await screen.findByRole('button', { name: 'Distribute stock' }));
      const panel = within(screen.getByRole('dialog', { name: 'Distribute stock' }));
      await user.selectOptions(
        panel.getByRole('combobox', { name: /Operator/ }),
        await panel.findByRole('option', { name: 'Shankar Saw' }),
      );
      await user.selectOptions(
        panel.getByRole('combobox', { name: /Restaurant/ }),
        panel.getByRole('option', { name: 'Test 1' }),
      );
      await user.click(
        await panel.findByRole('button', { name: 'One more Chicken Thali, Counter Kitchen' }),
      );
      await user.click(panel.getByRole('button', { name: 'One more Pakora, Main Kitchen' }));
      await user.click(panel.getByRole('button', { name: 'Distribute stock' }));
      return { panel, user };
    };

    beforeEach(() => {
      api.listKitchenStock.mockReturnValue(
        page([
          stockLine('i-1', 'Pakora', 11),
          stockLine('i-2', 'Chicken Thali', 19, counterKitchen),
        ]) as never,
      );
      api.createTransfer.mockImplementation(((body: { sourceId: string }) =>
        reply({
          id: `t-${body.sourceId}`,
          receiverName: 'Shankar Saw',
          transferNumber: `TRF-${body.sourceId}`,
        })) as never);
    });

    it("offers every kitchen's items and sends each kitchen's from that kitchen", async () => {
      api.dispatchTransfer.mockReturnValue(reply({}) as never);
      await fillPanel();

      await waitFor(() => expect(api.dispatchTransfer).toHaveBeenCalledTimes(2));
      expect(api.listKitchenStock).toHaveBeenCalledWith(
        expect.objectContaining({ hospitalId: ppg.id, itemType: 'READYMADE' }),
      );
      expect(api.createTransfer.mock.calls.map(([body]) => [body.sourceId, body.items])).toEqual([
        ['k-2', [{ itemId: 'i-2', sentQty: 1 }]],
        ['k-1', [{ itemId: 'i-1', sentQty: 1 }]],
      ]);
    });

    it('does not send the first kitchen again when the second one failed', async () => {
      api.dispatchTransfer
        .mockReturnValueOnce(reply({}) as never)
        .mockRejectedValueOnce(new Error('No connection'))
        .mockReturnValue(reply({}) as never);
      const { panel, user } = await fillPanel();

      expect(await panel.findByRole('alert')).toBeInTheDocument();
      expect(
        panel.getByRole('spinbutton', { name: 'Chicken Thali, Counter Kitchen quantity' }),
      ).toHaveValue(0);
      await user.click(panel.getByRole('button', { name: 'Distribute stock' }));

      await waitFor(() => expect(api.dispatchTransfer).toHaveBeenCalledTimes(3));
      expect(api.createTransfer.mock.calls.map(([body]) => body.sourceId)).toEqual([
        'k-2',
        'k-1',
        'k-1',
      ]);
    });
  });

  // The user, 2026-12-17: one login may be an admin and a POS operator too; they come chosen.
  it('picks the signed-in user as the operator when they are one of its operators', async () => {
    api.listTransferReceivers.mockReturnValue(
      reply([
        { employeeCode: 'E1', id: 'u-1', name: 'Shankar Saw' },
        { employeeCode: 'E2', id: 'user-1', name: 'Test Admin' },
      ]),
    );
    const { user } = renderScreen(<DistributeStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Distribute stock' }));
    const operator = within(screen.getByRole('dialog', { name: 'Distribute stock' })).getByRole(
      'combobox',
      { name: /Operator/ },
    );
    await waitFor(() => expect(operator).toHaveValue('user-1'));
    // Still theirs to change.
    await user.selectOptions(operator, 'u-1');
    expect(operator).toHaveValue('u-1');
  });

  // The user, 2026-12-29: nothing shows until a restaurant is chosen, then its own items.
  it("shows no items until a restaurant is chosen, then that restaurant's", async () => {
    api.listCounters.mockReturnValue(
      page([
        { id: 'c-1', restaurant: { restaurantName: 'Test 1' }, restaurantId: 'r-1' },
        { id: 'c-2', restaurant: { restaurantName: 'Test 2' }, restaurantId: 'r-2' },
      ]) as never,
    );
    api.listKitchenStock.mockImplementation(((query: { menuRestaurantId: string }) =>
      page([
        stockLine('i-1', 'Samosa', 3),
        ...(query.menuRestaurantId === 'r-2' ? [stockLine('i-2', 'Veg Sandwich', 4)] : []),
      ])) as never);
    const { user } = renderScreen(<DistributeStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Distribute stock' }));
    const panel = within(screen.getByRole('dialog', { name: 'Distribute stock' }));
    const restaurant = panel.getByRole('combobox', { name: /Restaurant/ });
    await panel.findByRole('option', { name: 'Test 2' });
    expect(panel.getByText('Choose the restaurant to see its items.')).toBeInTheDocument();
    expect(api.listKitchenStock).not.toHaveBeenCalled();

    await user.selectOptions(restaurant, 'c-2');
    expect(await panel.findByText('Veg Sandwich')).toBeInTheDocument();
    await user.click(panel.getByRole('button', { name: 'One more Samosa' }));

    // Another restaurant: its items, counted afresh.
    await user.selectOptions(restaurant, 'c-1');
    await waitFor(() => expect(panel.queryByText('Veg Sandwich')).toBeNull());
    expect(await panel.findByRole('spinbutton', { name: 'Samosa quantity' })).toHaveValue(0);
  });

  it('asks for the operator first', async () => {
    const { user } = renderScreen(<DistributeStockPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Distribute stock' }));
    const panel = screen.getByRole('dialog', { name: 'Distribute stock' });
    await user.click(within(panel).getByRole('button', { name: 'Distribute stock' }));

    expect(await within(panel).findByRole('alert')).toHaveTextContent('Choose the operator.');
    expect(api.createTransfer).not.toHaveBeenCalled();
  });

  it('is not offered to those who may only view', async () => {
    signedIn(['KITCHEN_TRANSFER_VIEW']);
    renderScreen(<DistributeStockPageClient />);
    await screen.findByText('TRF0070');
    expect(screen.queryByRole('button', { name: 'Distribute stock' })).toBeNull();
  });
});
