import { ApiClientError, type KitchenTicket } from '@aahar/api-client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import type * as ApiModule from '@/lib/api';
import { KitchenPrinter } from './kitchen-printer';

type Client = typeof ApiModule.publicOrganizationApi;

const api = vi.hoisted(() => ({
  getKitchenTickets: vi.fn<Client['getKitchenTickets']>(),
}));
const printKot = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  publicOrganizationApi: api,
}));
vi.mock('@/components/point-of-sale/shared', () => ({ printKot }));

const ticket = (orderNumber: string, patch: Partial<KitchenTicket> = {}): KitchenTicket => ({
  bedNumber: null,
  billNumber: `PPG/26-27/00${orderNumber}`,
  cashierCode: 'E100',
  counter: { counterName: 'Till 1' },
  id: `order-${orderNumber}`,
  instructions: null,
  kotNumber: `C1/261204/${orderNumber}`,
  lines: [{ itemName: 'Veg thali', note: null, quantity: 2 }],
  orderNumber,
  placedAt: '2026-12-04T06:30:00.000Z',
  roomNumber: null,
  tableName: null,
  ...patch,
});

let tickets: KitchenTicket[];

beforeEach(() => {
  localStorage.clear();
  printKot.mockReset();
  tickets = [];
  api.getKitchenTickets.mockReset();
  api.getKitchenTickets.mockImplementation(() =>
    reply({ restaurantName: 'Ppg Main Restaurant', tickets }),
  );
});

const rowOf = (orderNumber: string) =>
  screen.getByRole('listitem', { name: `Order ${orderNumber}` });

describe('the kitchen printer', () => {
  it("prints each new order's KOT once by itself; orders from before it opened wait for a tap", async () => {
    tickets = [ticket('0001')];
    const { queryClient, user } = renderScreen(
      <KitchenPrinter restaurantId="rest-1" token="printer-secret" />,
    );

    expect(await screen.findByText('Ppg Main Restaurant')).toBeInTheDocument();
    expect(api.getKitchenTickets).toHaveBeenCalledWith('rest-1', 'printer-secret');
    expect(within(rowOf('0001')).getByText('Not printed')).toBeInTheDocument();
    expect(rowOf('0001')).not.toHaveTextContent('Till 1');
    expect(printKot).not.toHaveBeenCalled();

    // The next refresh brings a new order: it prints on its own, once.
    tickets = [ticket('0001'), ticket('0002', { roomNumber: '204' })];
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(printKot).toHaveBeenCalledTimes(1));
    expect(printKot).toHaveBeenCalledWith(expect.objectContaining({ orderNumber: '0002' }));
    expect(within(rowOf('0002')).getByText('Printed')).toBeInTheDocument();
    await act(() => queryClient.refetchQueries());
    expect(printKot).toHaveBeenCalledTimes(1);

    // The one from before prints when asked.
    await user.click(within(rowOf('0001')).getByRole('button', { name: 'Print' }));
    expect(printKot).toHaveBeenLastCalledWith(expect.objectContaining({ orderNumber: '0001' }));
    expect(within(rowOf('0001')).getByText('Printed')).toBeInTheDocument();
  });

  it('remembers what it printed: opened again, it never prints a KOT twice', async () => {
    const first = renderScreen(<KitchenPrinter restaurantId="rest-1" token="printer-secret" />);
    await screen.findByText('Ppg Main Restaurant');
    tickets = [ticket('0003')];
    await act(() => first.queryClient.refetchQueries());
    await waitFor(() => expect(printKot).toHaveBeenCalledTimes(1));
    first.unmount();

    renderScreen(<KitchenPrinter restaurantId="rest-1" token="printer-secret" />);

    expect(await screen.findByText('Ppg Main Restaurant')).toBeInTheDocument();
    expect(within(rowOf('0003')).getByText('Printed')).toBeInTheDocument();
    expect(printKot).toHaveBeenCalledTimes(1);
  });

  it('prints a test KOT to check the printer', async () => {
    const { user } = renderScreen(<KitchenPrinter restaurantId="rest-1" token="printer-secret" />);
    await screen.findByText('Ppg Main Restaurant');

    await user.click(screen.getByRole('button', { name: 'Print a test KOT' }));

    expect(printKot).toHaveBeenCalledWith(
      expect.objectContaining({
        counter: { counterName: 'Ppg Main Restaurant' },
        orderNumber: 'TEST',
      }),
    );
  });

  it('a link that no longer works says where to get the new one', async () => {
    api.getKitchenTickets.mockRejectedValue(new ApiClientError(404, 'Not found'));
    renderScreen(<KitchenPrinter restaurantId="rest-1" token="old-secret" />);

    expect(
      await screen.findByText('This kitchen printer link no longer works'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Restaurants → Activity/)).toBeInTheDocument();
  });
});
