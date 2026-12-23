import { screen, waitFor, within } from '@testing-library/react';
import type { StockBalance, Transfer } from '@aahar/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/test/next-navigation';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { NewTransferPanel } from './new-transfer-panel';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/components/inventory/test-location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    createTransfer: vi.fn(),
    dispatchTransfer: vi.fn(),
    listCounters: vi.fn(),
    listKitchens: vi.fn(),
    listRestaurants: vi.fn(),
    listRestaurantStock: vi.fn(),
    listStockBalances: vi.fn(),
    listStores: vi.fn(),
    listTransferReceivers: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);
const onClose = vi.fn<(transferId?: string) => void>();

// The route is checked for UUIDs, as the server does.
const hospitalId = '11111111-1111-4111-8111-111111111111';
const storeId = '22222222-2222-4222-8222-222222222222';
const cafeteriaId = '33333333-3333-4333-8333-333333333333';
// The Cafeteria's counter: what its till sells from.
const counterId = '44444444-4444-4444-8444-444444444444';
const counter = (id: string, posDeviceName: string) => ({
  id,
  posDeviceName,
  restaurant: { id: cafeteriaId, restaurantName: 'Cafeteria' },
  restaurantId: cafeteriaId,
});
const location = { ...ppg, id: hospitalId };

const batch = (patch: Partial<StockBalance>): StockBalance =>
  ({
    availableQty: 6,
    batchNumber: 'R-OLD',
    businessDate: null,
    expiryDate: '2099-01-10',
    id: 'sb-old',
    item: { id: 'item-rice', itemCode: 'RICE', itemName: 'Rice', type: 'VEG' },
    itemId: 'item-rice',
    status: 'AVAILABLE',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  }) as StockBalance;

// Rice in two batches: the one expiring first goes first (FEFO).
const riceStock = [
  batch({ availableQty: 10, batchNumber: 'R-NEW', expiryDate: '2099-06-30', id: 'sb-new' }),
  batch({}),
];

beforeEach(() => {
  vi.clearAllMocks();
  at('/inventory/transfers/new');
  atLocation(location, [location]);
  signedIn(['TRANSFER_VIEW', 'TRANSFER_CREATE']);
  api.listStores.mockReturnValue(page([{ id: storeId, storeName: 'Main Store' }]) as never);
  api.listKitchens.mockReturnValue(page([]));
  api.listRestaurants.mockReturnValue(
    page([{ id: cafeteriaId, restaurantName: 'Cafeteria' }]) as never,
  );
  api.listStockBalances.mockReturnValue(page(riceStock));
  api.listTransferReceivers.mockReturnValue(
    reply([{ employeeCode: 'E1', id: 'user-ravi', name: 'Ravi Kumar' }]),
  );
  onClose.mockClear();
  api.listCounters.mockReturnValue(page([counter(counterId, 'Till 1')]) as never);
  api.createTransfer.mockReturnValue(
    reply({ id: 'tr-9', status: 'DRAFT', transferNumber: 'TR-009' } as Transfer),
  );
  api.dispatchTransfer.mockReturnValue(
    reply({
      id: 'tr-9',
      status: 'PENDING_ACKNOWLEDGEMENT',
      transferNumber: 'TR-009',
    } as Transfer),
  );
});

const open = () =>
  renderScreen(<NewTransferPanel hospitalId={hospitalId} onClose={onClose} open />);
const from = () => screen.getByRole('combobox', { name: /^From/ });
const restaurant = () => screen.getByRole('combobox', { name: /^To/ });
const rice = () => screen.findByRole('spinbutton', { name: 'Rice quantity' });
const send = () => screen.getByRole('button', { name: 'Send transfer' });

describe('a new transfer', () => {
  it('picks the only store and restaurant, and lists what the store has', async () => {
    open();

    await rice();
    expect(from()).toHaveValue(`STORE:${storeId}`);
    expect(restaurant()).toHaveValue(counterId);
    expect(screen.getByText(/^16 in stock · first expires/)).toBeInTheDocument();
    expect(api.listStockBalances).toHaveBeenCalledWith(
      expect.objectContaining({ locationId: storeId, locationType: 'STORE' }),
    );
  });

  it('sends the earliest expiry first, to anyone at the counter', async () => {
    const { user } = open();
    await user.type(await rice(), '8');
    await user.click(send());

    await waitFor(() => expect(api.dispatchTransfer).toHaveBeenCalledWith('tr-9'));
    expect(api.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: counterId,
        destinationType: 'COUNTER',
        hospitalId,
        items: [
          { batchNumber: 'R-OLD', expiryDate: '2099-01-10', itemId: 'item-rice', sentQty: 6 },
          { batchNumber: 'R-NEW', expiryDate: '2099-06-30', itemId: 'item-rice', sentQty: 2 },
        ],
        sourceId: storeId,
        sourceType: 'STORE',
      }),
    );
    expect(api.createTransfer.mock.calls[0]![0]).not.toHaveProperty('receiverId');
    expect(await screen.findByText('Sent TR-009')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledWith();
  });

  it('can name the one operator who receives it', async () => {
    const { user } = open();
    await user.type(await rice(), '1');
    await user.selectOptions(
      screen.getByRole('combobox', { name: /^Operator/ }),
      await screen.findByRole('option', { name: 'Ravi Kumar' }),
    );
    await user.click(send());

    await waitFor(() =>
      expect(api.createTransfer).toHaveBeenCalledWith(
        expect.objectContaining({ receiverId: 'user-ravi' }),
      ),
    );
  });

  it('names the person making it, when they may receive there, until changed', async () => {
    api.listTransferReceivers.mockReturnValue(
      reply([
        { employeeCode: 'E1', id: 'user-ravi', name: 'Ravi Kumar' },
        { employeeCode: 'E2', id: 'user-1', name: 'Test Admin' },
      ]),
    );
    const { user } = open();
    const operator = screen.getByRole('combobox', { name: /^Operator/ });
    await waitFor(() => expect(operator).toHaveValue('user-1'));

    await user.selectOptions(operator, 'Anyone at the counter');
    expect(operator).toHaveValue('');
  });

  it('sends from the batch chosen instead, up to what that batch holds', async () => {
    const { user } = open();
    await user.type(await rice(), '14');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Batch for Rice' }), 'sb-new');
    expect(await rice()).toHaveValue(10);
    await user.click(send());

    await waitFor(() => expect(api.createTransfer).toHaveBeenCalled());
    expect(api.createTransfer.mock.calls[0]![0].items).toEqual([
      expect.objectContaining({ batchNumber: 'R-NEW', sentQty: 10 }),
    ]);
  });

  it('never takes more than the store holds', async () => {
    const { user } = open();
    await user.type(await rice(), '20');

    expect(await rice()).toHaveValue(16);
  });

  it('leaves out batches not scanned in yet or expired, and says so', async () => {
    api.listStockBalances.mockReturnValue(
      page([
        riceStock[0]!,
        batch({ awaitingScan: true }),
        batch({ batchNumber: 'R-BAD', id: 'sb-bad', status: 'EXPIRED' }),
      ]),
    );
    open();

    await rice();
    expect(screen.getByText(/^10 in stock/)).toBeInTheDocument();
    expect(screen.getByText(/1 batch is not scanned in yet/)).toBeInTheDocument();
    expect(screen.getByText(/1 batch has expired/)).toBeInTheDocument();
  });

  it('asks for a restaurant and a quantity', async () => {
    api.listCounters.mockReturnValue(
      page([counter(counterId, 'Till 1'), counter('c2', 'Till 2')]) as never,
    );
    const { user } = open();
    await rice();

    await user.click(send());
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the restaurant.');
    // Two tills of one restaurant are told apart by the till.
    await user.selectOptions(restaurant(), 'Cafeteria · Till 1');
    await user.click(send());
    expect(screen.getByRole('alert')).toHaveTextContent('Set a quantity for at least one item.');
    expect(api.createTransfer).not.toHaveBeenCalled();
  });

  it('opens the saved draft and says why when it could not be sent', async () => {
    api.dispatchTransfer.mockRejectedValue(new Error('Rice ran out at Main Store'));
    const { user } = open();
    await user.type(await rice(), '2');
    await user.click(send());

    expect(await screen.findByText('Saved as a draft, not sent')).toBeInTheDocument();
    expect(screen.getByText('TR-009: Rice ran out at Main Store')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledWith('tr-9');
  });

  it('stays open and says why when it was not saved', async () => {
    api.createTransfer.mockRejectedValue(new Error('Cafeteria is closed'));
    const { user } = open();
    await user.type(await rice(), '2');
    await user.click(send());

    expect(await screen.findByRole('alert')).toHaveTextContent('Cafeteria is closed');
    expect(onClose).not.toHaveBeenCalled();
  });

  it("passes a restaurant's leftovers to another restaurant, with no store or operator", async () => {
    signedIn(['RESTAURANT_TRANSFER_SEND']);
    const lounge = '55555555-5555-4555-8555-555555555555';
    api.listRestaurants.mockReturnValue(
      page([
        { id: cafeteriaId, restaurantName: 'Cafeteria' },
        { id: lounge, restaurantName: 'Lounge' },
      ]) as never,
    );
    api.listRestaurantStock.mockReturnValue(
      page([batch({ batchNumber: null, businessDate: '2026-12-22', expiryDate: null })]),
    );
    const { user } = open();
    await user.selectOptions(
      from(),
      await within(from()).findByRole('option', { name: 'Cafeteria' }),
    );
    expect(api.listStores).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox', { name: /^Operator/ })).toBeNull();
    // Only the other restaurant is left to send to.
    expect(restaurant()).toHaveValue(lounge);
    await user.type(await rice(), '3');
    await user.click(send());

    await waitFor(() =>
      expect(api.createTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          businessDate: '2026-12-22',
          destinationId: lounge,
          destinationType: 'RESTAURANT',
          items: [{ itemId: 'item-rice', sentQty: 3 }],
          sourceType: 'RESTAURANT',
        }),
      ),
    );
  });

  it('starts from the restaurant and quantities in a Send from store link', async () => {
    api.listCounters.mockReturnValue(
      page([
        {
          ...counter('c-other', 'Till 9'),
          restaurant: { id: 'r-other', restaurantName: 'Lounge' },
          restaurantId: 'r-other',
        },
        counter(counterId, 'Till 1'),
      ]) as never,
    );
    renderScreen(
      <NewTransferPanel
        hospitalId={hospitalId}
        onClose={onClose}
        open
        prefill={{
          destination: { id: cafeteriaId, type: 'RESTAURANT' },
          hospitalId,
          items: [
            { itemId: 'item-rice', qty: 5 },
            { itemId: 'item-gone', qty: 2 },
          ],
        }}
      />,
    );

    expect(await rice()).toHaveValue(5);
    // Named by the restaurant: its counter takes the stock.
    expect(restaurant()).toHaveValue(counterId);
    expect(screen.getByText(/1 item asked for is not in this store/)).toBeInTheDocument();
  });
});
