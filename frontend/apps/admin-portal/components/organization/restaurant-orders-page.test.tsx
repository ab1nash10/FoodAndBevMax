import type { Restaurant, RestaurantOrder } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { RestaurantOrdersPageClient } from './restaurant-orders-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
type Client = typeof ApiModule.organizationApi;

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  getRestaurant: vi.fn<Client['getRestaurant']>(),
  getRestaurantBoardLink: vi.fn<Client['getRestaurantBoardLink']>(),
  getRestaurantKitchenPrinterLink: vi.fn<Client['getRestaurantKitchenPrinterLink']>(),
  listCounters: vi.fn<Client['listCounters']>(),
  listOrderStewards: vi.fn<Client['listOrderStewards']>(),
  listRestaurantOrders: vi.fn<Client['listRestaurantOrders']>(),
  listStewardMachines: vi.fn<Client['listStewardMachines']>(),
  setOrderSteward: vi.fn<Client['setOrderSteward']>(),
  setRestaurantOrderStatus: vi.fn<Client['setRestaurantOrderStatus']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const order = (overrides: Partial<RestaurantOrder> = {}): RestaurantOrder => ({
  bedNumber: null,
  billNumber: 'PPG/25-26/000123',
  channel: null,
  id: 'o1',
  instructions: 'Less spicy',
  items: [{ name: 'Veg Thali', quantity: 2 }],
  orderNumber: '101',
  placedAt: new Date().toISOString(),
  readyAt: null,
  roomNumber: null,
  source: 'QR',
  status: 'PLACED',
  tableName: null,
  ...overrides,
});
const roomOrder = order({
  bedNumber: 'b',
  channel: 'ROOM',
  id: 'o2',
  orderNumber: '102',
  roomNumber: '2220',
  status: 'READY',
});

const all = ['ORDER_VIEW', 'ORDER_UPDATE', 'ORDER_STEWARD_ASSIGN', 'RESTAURANT_UPDATE'];

beforeEach(() => {
  vi.clearAllMocks();
  signedIn(all);
  api.getRestaurant.mockImplementation(() =>
    reply({ id: 'rest-1', kioskCounterId: null, restaurantName: 'Cafe Max' } as Restaurant),
  );
  api.getRestaurantBoardLink.mockImplementation(() => reply({ boardToken: 'tok-1' }));
  api.getRestaurantKitchenPrinterLink.mockImplementation(() => reply({ token: 'kp-1' }));
  api.listCounters.mockImplementation(() => page([]));
  api.listOrderStewards.mockImplementation(() =>
    reply([{ employeeCode: 'E100', id: 'st1', name: 'Ravi Kumar' }]),
  );
  api.listStewardMachines.mockImplementation(() =>
    reply([
      { id: 'm1', name: 'Ward EDC 1' },
      { id: 'm2', name: 'Ward EDC 2' },
    ]),
  );
});

/** The TV board, kiosk, kitchen printer and order key: one side panel off the page header. */
async function openScreens(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(await screen.findByRole('button', { name: 'Screens & links' }));

  return within(await screen.findByRole('dialog', { name: 'Screens & links' }));
}

/** A room order billed Pay later at the till, its payment still to be taken. */
const payLater = { ...roomOrder, collectedAt: null, paymentMode: 'PAY_LATER' as const };

describe("a restaurant's live orders", () => {
  it('shows each order in its column with its items, notes and room', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([order(), roomOrder]));
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const active = (await screen.findByRole('heading', { name: /Active/ })).closest(
      'div',
    ) as HTMLElement;
    expect(within(active).getByText('101')).toBeInTheDocument();
    expect(within(active).getByText('Veg Thali')).toBeInTheDocument();
    expect(within(active).getByText('Less spicy')).toBeInTheDocument();
    expect(within(active).getByText('QR')).toBeInTheDocument();

    const ready = screen
      .getByRole('heading', { name: /Ready \/ delivery/ })
      .closest('div') as HTMLElement;
    expect(within(ready).getByText('Room 2220 · Bed b')).toBeInTheDocument();
    expect(screen.getByText('Cafe Max')).toBeInTheDocument();
  });

  // The old app's card tags (the user, 2026-12-21): paid or not, how, and late past its dishes' time.
  it('tags each card paid and how, and Delayed once past its ready-by time', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const later = new Date(Date.now() + 600_000).toISOString();
    api.listRestaurantOrders.mockImplementation(() =>
      reply([
        order({ paymentMode: 'UPI', readyBy: past }),
        order({ id: 'o3', orderNumber: '103', paymentMode: 'CASH', readyBy: later, source: 'POS' }),
        { ...payLater, id: 'o4', orderNumber: '104' },
        order({ id: 'o5', orderNumber: '105', paymentMode: null }),
      ]),
    );
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const card = async (number: string) =>
      within((await screen.findByText(number)).closest('li') as HTMLElement);
    const qr = await card('101');
    expect(qr.getByText('Paid')).toBeInTheDocument();
    expect(qr.getByText('UPI (online)')).toBeInTheDocument();
    expect(qr.getByText('Delayed')).toBeInTheDocument();

    const till = await card('103');
    expect(till.getByText('Paid')).toBeInTheDocument();
    expect(till.getByText('Cash')).toBeInTheDocument();
    expect(till.queryByText('Delayed')).not.toBeInTheDocument();

    const due = await card('104');
    expect(due.getByText('Not paid')).toBeInTheDocument();
    expect(due.queryByText('Paid')).not.toBeInTheDocument();
    // Ready already: never late.
    expect(due.queryByText('Delayed')).not.toBeInTheDocument();

    // Sent by another system with no payment on it: no tag to guess.
    const other = await card('105');
    expect(other.queryByText('Paid')).not.toBeInTheDocument();
    expect(other.queryByText('Not paid')).not.toBeInTheDocument();
  });

  it('says there are no open orders, or why they failed to load', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([]));
    const first = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);
    expect(await screen.findByText('No open orders at Cafe Max')).toBeInTheDocument();
    first.unmount();

    api.listRestaurantOrders.mockRejectedValue(new Error('Orders could not be loaded'));
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);
    expect(await screen.findByText('Orders could not be loaded')).toBeInTheDocument();
  });

  it('sends a new order to the kitchen', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([order()]));
    api.setRestaurantOrderStatus.mockImplementation(() => reply(order({ status: 'PREPARING' })));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    await user.click(await screen.findByRole('button', { name: 'Send to kitchen' }));

    await waitFor(() =>
      expect(api.setRestaurantOrderStatus).toHaveBeenCalledWith('o1', 'PREPARING'),
    );
  });

  it('cancels an app order once confirmed, but leaves counter bills to Bill history', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([order(), order({ id: 'o3', orderNumber: '103', source: 'COUNTER' })]),
    );
    api.setRestaurantOrderStatus.mockImplementation(() => reply(order({ status: 'CANCELLED' })));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    // One Cancel: the counter bill has none.
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Cancel order 101?' })).getByRole('button', {
        name: 'Cancel order',
      }),
    );

    await waitFor(() =>
      expect(api.setRestaurantOrderStatus).toHaveBeenCalledWith('o1', 'CANCELLED'),
    );
  });

  // The old app's Cancel Order & Refund on a ready order (the user, 2026-12-21); its payment then
  // waits on Refunds owed for an admin's Refund.
  it('cancels a ready order too, beside Not ready', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([roomOrder]));
    api.setRestaurantOrderStatus.mockImplementation(() =>
      reply({ ...roomOrder, status: 'CANCELLED' }),
    );
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(await screen.findByRole('button', { name: /Not ready/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Cancel order 102?' })).getByRole('button', {
        name: 'Cancel order',
      }),
    );

    await waitFor(() =>
      expect(api.setRestaurantOrderStatus).toHaveBeenCalledWith('o2', 'CANCELLED'),
    );
  });

  it('names the table of a dine-in order, and any staff member marks it served', async () => {
    const tableOrder = order({
      channel: 'TABLE',
      id: 'o3',
      orderNumber: '103',
      status: 'READY',
      tableName: 'Window 2',
    });
    api.listRestaurantOrders.mockImplementation(() => reply([tableOrder]));
    api.setRestaurantOrderStatus.mockImplementation(() =>
      reply({ ...tableOrder, status: 'COLLECTED' }),
    );
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(await screen.findByText('Table Window 2')).toBeInTheDocument();
    expect(screen.getByText('Table')).toBeInTheDocument();
    // No steward to choose: whoever is on the floor takes it over.
    expect(screen.queryByRole('combobox', { name: /Steward/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Served' }));

    await waitFor(() =>
      expect(api.setRestaurantOrderStatus).toHaveBeenCalledWith('o3', 'COLLECTED'),
    );
  });

  it('gives a room order to a steward once it is in the kitchen, not while it waits in Active', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([
        { ...roomOrder, id: 'o5', orderNumber: '105', status: 'PLACED' },
        { ...roomOrder, id: 'o6', orderNumber: '106', status: 'PREPARING' },
      ]),
    );
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(
      await screen.findByRole('combobox', { name: 'Steward for order 106' }),
    ).toBeInTheDocument();
    expect(screen.getByText('105')).toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Steward for order 105' }),
    ).not.toBeInTheDocument();
  });

  it('holds a room delivery until a steward is chosen', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([roomOrder]));
    api.setOrderSteward.mockImplementation(() => reply(roomOrder));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(await screen.findByRole('button', { name: 'Delivered' })).toBeDisabled();
    expect(
      screen.getByText('Choose a steward first: they take it to the room.'),
    ).toBeInTheDocument();

    const steward = screen.getByRole('combobox', { name: 'Steward for order 102' });
    await screen.findByRole('option', { name: 'Ravi Kumar (E100)' });
    await user.selectOptions(steward, 'st1');

    await waitFor(() => expect(api.setOrderSteward).toHaveBeenCalledWith('o2', 'st1'));
    // Paid when billed: no machine to take, and none is asked for.
    expect(api.listStewardMachines).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox', { name: /Pine Labs machine/ })).not.toBeInTheDocument();
  });

  it('gives a Pay later room bill to its steward with the Pine Labs machine they collect it on', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([payLater]));
    api.setOrderSteward.mockImplementation(() => reply(payLater));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const machine = await screen.findByRole('combobox', {
      name: 'Pine Labs machine for order 102',
    });
    await screen.findByRole('option', { name: 'Ward EDC 2' });
    // The machine first: the steward collects the bill on it at the bed.
    const steward = screen.getByRole('combobox', { name: 'Steward for order 102' });
    expect(steward).toBeDisabled();
    expect(
      screen.getByText('Pick the Pine Labs machine first: the steward collects the bill on it.'),
    ).toBeInTheDocument();

    await user.selectOptions(machine, 'm2');
    expect(api.setOrderSteward).not.toHaveBeenCalled();
    await user.selectOptions(steward, 'st1');

    await waitFor(() => expect(api.setOrderSteward).toHaveBeenCalledWith('o2', 'st1', 'm2'));
  });

  it('holds a Pay later room bill given with a machine from Delivered until it is paid', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([{ ...payLater, stewardId: 'st1', stewardMachineId: 'm1', stewardName: 'Ravi Kumar' }]),
    );
    api.setOrderSteward.mockImplementation(() => reply(payLater));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(await screen.findByRole('button', { name: 'Delivered' })).toBeDisabled();
    expect(
      screen.getByText(
        'Not paid yet: the steward collects it on their Pine Labs machine, or the till collects it.',
      ),
    ).toBeInTheDocument();

    // The steward took another machine: it is saved at once, with the same steward.
    const machine = await screen.findByRole('combobox', {
      name: 'Pine Labs machine for order 102',
    });
    await screen.findByRole('option', { name: 'Ward EDC 2' });
    expect(machine).toHaveValue('m1');
    await user.selectOptions(machine, 'm2');

    await waitFor(() => expect(api.setOrderSteward).toHaveBeenCalledWith('o2', 'st1', 'm2'));
  });

  it('opens Delivered once a Pay later bill is collected (at the bed or the till), asking no machine', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([
        {
          ...payLater,
          collectedAt: new Date().toISOString(),
          stewardId: 'st1',
          stewardMachineId: 'm1',
        },
      ]),
    );
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(await screen.findByRole('button', { name: 'Delivered' })).toBeEnabled();
    expect(screen.queryByRole('combobox', { name: /Pine Labs machine/ })).not.toBeInTheDocument();
  });

  it('gives a Pay later bill to a steward as before where the location has no Pine Labs machine', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([payLater]));
    api.listStewardMachines.mockImplementation(() => reply([]));
    api.setOrderSteward.mockImplementation(() => reply(payLater));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const steward = await screen.findByRole('combobox', { name: 'Steward for order 102' });
    await waitFor(() => expect(api.listStewardMachines).toHaveBeenCalledWith('rest-1'));
    await screen.findByRole('option', { name: 'Ravi Kumar (E100)' });
    await waitFor(() => expect(steward).toBeEnabled());
    expect(screen.queryByRole('combobox', { name: /Pine Labs machine/ })).not.toBeInTheDocument();
    await user.selectOptions(steward, 'st1');

    await waitFor(() => expect(api.setOrderSteward).toHaveBeenCalledWith('o2', 'st1'));
  });

  it('says why a steward could not deliver an order, until it is given to a steward again', async () => {
    api.listRestaurantOrders.mockImplementation(() =>
      reply([{ ...roomOrder, undeliveredReason: 'Patient discharged' }]),
    );
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    expect(
      await screen.findByText(
        'Couldn’t deliver: Patient discharged. Give it to a steward again or cancel it.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the board to those who may only view orders, without controls', async () => {
    signedIn(['ORDER_VIEW']);
    api.listRestaurantOrders.mockImplementation(() =>
      reply([order(), { ...roomOrder, stewardId: 'st1', stewardName: 'Ravi Kumar' }]),
    );
    renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    await screen.findByText('101');
    expect(screen.queryByRole('button', { name: 'Send to kitchen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Screens & links' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Kiosk orders are billed at')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Steward for order/ })).not.toBeInTheDocument();
    expect(screen.getByText('Ravi Kumar')).toBeInTheDocument();
    expect(api.listOrderStewards).not.toHaveBeenCalled();
  });

  it('keeps the page to the orders: the TV board, kiosk, kitchen printer and order key sit in one panel', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([order()]));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    await screen.findByText('101');
    expect(screen.queryByRole('button', { name: /Open/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Kiosk orders are billed at')).not.toBeInTheDocument();
    // Asked only once the panel opens: the orders screen loads nothing more.
    expect(api.getRestaurantBoardLink).not.toHaveBeenCalled();
    expect(api.getRestaurantKitchenPrinterLink).not.toHaveBeenCalled();

    const panel = await openScreens(user);
    const tv = within(panel.getByRole('region', { name: 'TV board' }));
    const kiosk = within(panel.getByRole('region', { name: 'Kiosk' }));
    const printer = within(panel.getByRole('region', { name: 'Kitchen printer' }));

    await waitFor(() => expect(tv.getByRole('button', { name: 'Open' })).toBeEnabled());
    expect(tv.getByRole('button', { name: 'New link' })).toBeInTheDocument();
    expect(kiosk.getByRole('button', { name: 'Open' })).toBeEnabled();
    expect(kiosk.getByLabelText('Kiosk orders are billed at')).toBeInTheDocument();
    await waitFor(() => expect(printer.getByRole('button', { name: 'Open' })).toBeEnabled());
    expect(
      within(panel.getByRole('region', { name: 'Order key' })).getByRole('button', {
        name: 'Order key for Cafe Max',
      }),
    ).toBeInTheDocument();

    await user.click(kiosk.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toMatch(/\/kiosk\/rest-1\?token=tok-1$/);
    expect(await screen.findByText('Kiosk link copied')).toBeInTheDocument();
  });

  it('makes a new TV and kiosk link once confirmed', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([]));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const tv = within((await openScreens(user)).getByRole('region', { name: 'TV board' }));
    const newLink = tv.getByRole('button', { name: 'New link' });
    await waitFor(() => expect(newLink).toBeEnabled());
    await user.click(newLink);
    await user.click(screen.getByRole('button', { name: 'Make new link' }));

    await waitFor(() => expect(api.getRestaurantBoardLink).toHaveBeenCalledWith('rest-1', true));
    expect(await screen.findByText('New TV link ready')).toBeInTheDocument();
  });

  it('copies the kitchen printer link, its own secret, for the computer by the kitchen printer', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([]));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const printer = within(
      (await openScreens(user)).getByRole('region', { name: 'Kitchen printer' }),
    );
    const copy = printer.getByRole('button', { name: 'Copy link' });
    await waitFor(() => expect(copy).toBeEnabled());
    await user.click(copy);

    expect(await navigator.clipboard.readText()).toMatch(/\/kitchen-printer\/rest-1\?token=kp-1$/);
    expect(await screen.findByText('Kitchen printer link copied')).toBeInTheDocument();
  });

  it('makes a new kitchen printer link once confirmed', async () => {
    api.listRestaurantOrders.mockImplementation(() => reply([]));
    const { user } = renderScreen(<RestaurantOrdersPageClient restaurantId="rest-1" />);

    const printer = within(
      (await openScreens(user)).getByRole('region', { name: 'Kitchen printer' }),
    );
    const renew = printer.getByRole('button', { name: 'New link' });
    await waitFor(() => expect(renew).toBeEnabled());
    await user.click(renew);
    await user.click(screen.getByRole('button', { name: 'Make new link' }));

    await waitFor(() =>
      expect(api.getRestaurantKitchenPrinterLink).toHaveBeenCalledWith('rest-1', true),
    );
    expect(await screen.findByText('New kitchen printer link ready')).toBeInTheDocument();
  });
});
