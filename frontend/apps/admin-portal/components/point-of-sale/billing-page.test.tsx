import {
  ApiClientError,
  type OnlinePayment,
  type PosBill,
  type PosCounter,
  type PosMenuItem,
  type PosShift,
} from '@aahar/api-client';
import { act, screen, within, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { BillingPageClient } from './billing-page';
import { printPlaced } from './shared';
import type * as ApiModule from '@/lib/api';
import type * as SharedModule from './shared';

// What a placed order prints is shared.test.ts's; here, that the till hands it the bill and its switches.
vi.mock('./shared', async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  printPlaced: vi.fn(),
}));

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/test/location'));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
// jsdom has no canvas: the UPI QR is stood in for by a fixed picture.
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,QR')) },
}));
type Client = typeof ApiModule.organizationApi;
// An operator with the usual ticks: counter orders and both prints (Operators screen, 2026-12-07).
const tillAccess = ['POS_SHIFT_MANAGE', 'POS_COUNTER_ORDER', 'POS_PRINT_BILL', 'POS_PRINT_KOT'];

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  cancelOnlinePayment: vi.fn<Client['cancelOnlinePayment']>(),
  checkOnlinePayment: vi.fn<Client['checkOnlinePayment']>(),
  createPosBill: vi.fn<Client['createPosBill']>(),
  discardPosPack: vi.fn<Client['discardPosPack']>(),
  endPosShift: vi.fn<Client['endPosShift']>(),
  getCardMachine: vi.fn<Client['getCardMachine']>(),
  getPosMenu: vi.fn<Client['getPosMenu']>(),
  listPosBeds: vi.fn<Client['listPosBeds']>(),
  listOnlinePaymentProviders: vi.fn<Client['listOnlinePaymentProviders']>(),
  listPosCounters: vi.fn<Client['listPosCounters']>(),
  lookupPosEmployee: vi.fn<Client['lookupPosEmployee']>(),
  openPosShift: vi.fn<Client['openPosShift']>(),
  posWhoAmI: vi.fn<Client['posWhoAmI']>(),
  sendStaffDiscountOtp: vi.fn<Client['sendStaffDiscountOtp']>(),
  listComplimentaryApprovers: vi.fn<Client['listComplimentaryApprovers']>(),
  sendApproverOtp: vi.fn<Client['sendApproverOtp']>(),
  verifyApproverOtp: vi.fn<Client['verifyApproverOtp']>(),
  startOnlinePayment: vi.fn<Client['startOnlinePayment']>(),
  verifyStaffDiscountOtp: vi.fn<Client['verifyStaffDiscountOtp']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const shift: PosShift = {
  closedAt: null,
  closedByName: null,
  counterId: 'counter-1',
  countedCash: null,
  expectedCash: null,
  handoverStock: null,
  id: 'shift-1',
  name: null,
  note: null,
  openedAt: '2026-11-19T03:30:00.000Z',
  openedBy: 'user-1',
  openedByName: 'Asha',
  openingCash: 500,
  status: 'OPEN',
  summary: null,
  takenOverFromId: null,
};

const counter = (patch: Partial<PosCounter> = {}): PosCounter => ({
  counterCode: 'C1',
  counterName: 'Counter 1',
  hospital: {
    billPrefix: null,
    gstApplicable: true,
    hospitalCode: 'PPG',
    hospitalName: 'Patparganj',
    id: 'h-ppg',
    scanToSell: true,
  },
  hospitalId: 'h-ppg',
  id: 'counter-1',
  restaurant: {
    id: 'r1',
    inRoomDiningEnabled: true,
    legalName: null,
    restaurantCode: 'R1',
    restaurantName: 'Cafe Max',
    upiId: null,
  },
  restaurantId: 'r1',
  shift: { dayClosed: false, elsewhere: null, handover: null, open: shift },
  ...patch,
});

const item = (patch: Partial<PosMenuItem>): PosMenuItem => ({
  availableTimes: [],
  category: { categoryName: 'Snacks', id: 'c1', sortOrder: 1 },
  daysOfWeek: [],
  foodType: 'VEG',
  gstPercent: 5,
  id: 'm1',
  isAvailable: true,
  isDiscountable: true,
  isGstInclusive: false,
  isOnSale: true,
  itemCode: 'VS01',
  itemId: 'i1',
  itemName: 'Veg Sandwich',
  itemType: 'READYMADE',
  menuItemCode: 'M-VS01',
  preparationTimeMinutes: 10,
  price: 100,
  stock: null,
  ...patch,
});

const sandwich = item({});
const chai = item({
  category: { categoryName: 'Beverages', id: 'c2', sortOrder: 2 },
  id: 'm2',
  itemCode: 'CH01',
  itemName: 'Masala Chai',
  menuItemCode: 'M-CH01',
  price: 20,
  stock: 2,
});
const omelette = item({
  foodType: 'EGGETARIAN',
  id: 'm3',
  isAvailable: false,
  itemCode: 'OM01',
  itemName: 'Omelette',
  menuItemCode: 'M-OM01',
  price: 60,
});
const thali = item({
  id: 'm4',
  itemCode: 'TH01',
  itemName: 'Thali',
  menuItemCode: 'M-TH01',
  price: null,
});

const savedBill = (patch: Partial<PosBill> = {}) =>
  ({
    billNumber: 'PPG/2026/0042',
    grandTotal: 210,
    isComplimentary: false,
    orderNumber: '0042',
    paymentMode: 'CASH',
    roomNumber: null,
    ...patch,
  }) as PosBill;

beforeEach(() => {
  vi.clearAllMocks();
  signedIn([...tillAccess]);
  api.listPosCounters.mockImplementation(() => reply([counter()]));
  api.getPosMenu.mockImplementation(() =>
    reply({ counter: counter(), items: [sandwich, chai, omelette, thali] }),
  );
  api.listPosBeds.mockImplementation(() => reply([]));
  api.listOnlinePaymentProviders.mockImplementation(() => reply([]));
  api.getCardMachine.mockImplementation(() => reply(null));
  api.createPosBill.mockImplementation(() => reply(savedBill()));
});

type User = ReturnType<typeof renderScreen>['user'];

async function openAllItems(user: User) {
  await user.click(await screen.findByRole('button', { name: 'All items (4)' }));
}

/** The customer's fields sit under Customer details, open by default (the user, 2026-12-28). */
async function openDetails(user: User) {
  const fold = screen.getByRole('button', { name: /^Customer details/ });
  if (fold.getAttribute('aria-expanded') === 'false') await user.click(fold);
}

async function addTwoSandwiches(user: User) {
  await openAllItems(user);
  await user.click(screen.getByRole('button', { name: 'Add Veg Sandwich' }));
  await user.click(screen.getByRole('button', { name: 'Add Veg Sandwich' }));
}

const totalRow = (label: string | RegExp) => screen.getByText(label).parentElement;
const complete = (user: User) => user.click(screen.getByRole('button', { name: 'Complete order' }));

const paidOnline: OnlinePayment = {
  amount: 210,
  id: 'pay-1',
  machineReference: null,
  paidReference: 'pay_123',
  paymentMode: 'UPI',
  paymentUrl: 'https://rzp.io/l/abc',
  provider: 'PINELABS',
  status: 'PAID',
};

/** Two sandwiches by UPI on the machine; the guest pays at once and the bill is sent. */
async function payOnline(user: User) {
  api.getCardMachine.mockImplementation(() => reply({ name: 'Till 1 card machine' }));
  api.startOnlinePayment.mockImplementation(() => reply({ ...paidOnline, status: 'PENDING' }));
  api.checkOnlinePayment.mockImplementation(() => reply(paidOnline));
  await addTwoSandwiches(user);
  // Picking UPI sends it: no Complete order to press.
  await user.click(screen.getByRole('button', { name: 'UPI' }));
}

const priceChanged = new ApiClientError(
  409,
  '₹210.00 was paid, but the bill now comes to ₹220.00. Put the bill back as it was, or take the difference another way.',
);

describe('the till before billing', () => {
  it('says so when the user has no access to the till’s counter', async () => {
    api.listPosCounters.mockImplementation(() => reply([]));
    renderScreen(<BillingPageClient />);

    expect(
      await screen.findByText(
        'You don’t have access to this till’s counter. Ask an admin to give you access to its location.',
      ),
    ).toBeInTheDocument();
  });

  it('shows why the till’s counters could not be read', async () => {
    api.listPosCounters.mockRejectedValue(new ApiClientError(404, 'This computer is no till.'));
    renderScreen(<BillingPageClient />);

    expect(await screen.findByText('This computer is no till.')).toBeInTheDocument();
  });

  it('opens the shift itself, with ₹0 in the till (the user, 2026-12-23)', async () => {
    api.listPosCounters.mockImplementation(() =>
      reply([counter({ shift: { dayClosed: false, handover: null, open: null } })]),
    );
    api.openPosShift.mockImplementation(() => reply(shift));
    renderScreen(<BillingPageClient />);

    await waitFor(() => expect(api.openPosShift).toHaveBeenCalledWith('counter-1', 0));
    expect(api.openPosShift).toHaveBeenCalledTimes(1);
  });

  it('opens the shift itself on a till of two counters too, at the counter shown', async () => {
    const closed = { dayClosed: false, handover: null, open: null };
    api.listPosCounters.mockImplementation(() =>
      reply([counter({ shift: closed }), counter({ id: 'counter-2', shift: closed })]),
    );
    api.openPosShift.mockImplementation(() => reply(shift));
    renderScreen(<BillingPageClient />);

    await waitFor(() => expect(api.openPosShift).toHaveBeenCalledTimes(1));
    expect(api.openPosShift).toHaveBeenCalledWith(expect.stringMatching(/^counter-[12]$/), 0);
  });

  it('takes over a handover by itself, with the cash it left (the user, 2026-12-29)', async () => {
    const handover = { ...shift, countedCash: null, expectedCash: 640, status: 'HANDED_OVER' };
    api.listPosCounters.mockImplementation(() =>
      reply([counter({ shift: { dayClosed: false, handover, open: null } as never })]),
    );
    api.openPosShift.mockImplementation(() => reply(shift));
    renderScreen(<BillingPageClient />);

    await waitFor(() => expect(api.openPosShift).toHaveBeenCalledWith('counter-1', 640));
    expect(api.openPosShift).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Cash in the till')).not.toBeInTheDocument();
  });

  it('opens by itself on a closed day too, saying the bills go on tomorrow', async () => {
    api.listPosCounters.mockImplementation(() =>
      reply([counter({ shift: { dayClosed: true, handover: null, open: null } })]),
    );
    api.openPosShift.mockImplementation(() => reply(shift));
    renderScreen(<BillingPageClient />);

    expect(await screen.findByText(/bills from this shift go on tomorrow/)).toBeInTheDocument();
    expect(api.openPosShift).toHaveBeenCalledWith('counter-1', 0);
  });

  it('does not open again behind someone who has just ended the shift to log out', async () => {
    api.openPosShift.mockImplementation(() => reply(shift));
    const { queryClient } = renderScreen(<BillingPageClient />);
    await screen.findByRole('button', { name: 'Complete order' });

    const handover = { ...shift, countedCash: null, expectedCash: 640, status: 'HANDED_OVER' };
    api.listPosCounters.mockImplementation(() =>
      reply([counter({ shift: { dayClosed: false, handover, open: null } as never })]),
    );
    await act(() => queryClient.invalidateQueries());

    expect(
      await screen.findByRole('button', { name: 'Take over and open shift' }),
    ).toBeInTheDocument();
    expect(api.openPosShift).not.toHaveBeenCalled();
  });
});

describe('the till menu', () => {
  it('opens straight on every item, the categories chips above in the order set (2026-12-28)', async () => {
    const { user } = renderScreen(<BillingPageClient />);

    expect(await screen.findByRole('button', { name: 'Add Veg Sandwich' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All items (4)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Beverages (1)' }));
    expect(screen.queryByRole('button', { name: 'Add Veg Sandwich' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Beverages (1)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'All items (4)' }));
    expect(screen.getByRole('button', { name: 'Add Veg Sandwich' })).toBeInTheDocument();

    const tiles = within(screen.getByRole('list', { name: 'Categories' }));
    expect(tiles.getAllByRole('button').map((tile) => tile.textContent)).toEqual([
      'All items (4)',
      'Snacks (3)',
      'Beverages (1)',
    ]);
    expect(api.getPosMenu).toHaveBeenCalledWith('counter-1', 'COUNTER');
  });

  it('says why an item cannot be added: sold out, no price, or the stock left', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    const tile = (name: string) => screen.getByText(name).closest('li')!;
    expect(tile('Omelette')).toHaveTextContent('Sold out');
    expect(within(tile('Omelette')).getByRole('button', { name: 'Add Omelette' })).toBeDisabled();
    expect(tile('Thali')).toHaveTextContent('No price');
    expect(within(tile('Thali')).getByRole('button', { name: 'Add Thali' })).toBeDisabled();
    expect(tile('Masala Chai')).toHaveTextContent('2 left');
  });

  it('says kitchen items wait for the last shift’s handover review', async () => {
    api.getPosMenu.mockImplementation(() =>
      reply({
        counter: counter(),
        handoverWaiting: true,
        items: [{ ...sandwich, isOnSale: false }, chai, omelette, thali],
      }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    expect(screen.getByText(/the last shift’s handover is waiting for its review/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add Veg Sandwich' })).toBeDisabled();
  });

  it('says when the stock left is on hold for a return to the vendor', async () => {
    api.getPosMenu.mockImplementation(() =>
      reply({
        counter: counter(),
        items: [sandwich, { ...chai, held: 3, stock: 0 }, omelette, thali],
      }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    const tile = screen.getByText('Masala Chai').closest('li')!;
    expect(tile).toHaveTextContent('On hold for return');
    await user.click(within(tile).getByRole('button', { name: 'Add Masala Chai' }));
    expect(await screen.findByText('Masala Chai is out of stock.')).toBeInTheDocument();
    expect(
      within(tile).queryByRole('button', { name: /Type how many Masala Chai/ }),
    ).not.toBeInTheDocument();
  });

  it('stops at the stock the counter has, and says so when one more is tapped', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    const tile = screen.getByText('Masala Chai').closest('li')!;
    // What is left, in a bubble on the card's top left corner.
    expect(tile.firstElementChild).toHaveTextContent('2 left');
    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));
    expect(tile.firstElementChild).toHaveTextContent('1 left');
    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));
    expect(tile.firstElementChild).toHaveTextContent('0 left');
    expect(tile).toHaveTextContent('Out of stock');

    await user.click(within(tile).getByRole('button', { name: 'Add Masala Chai' }));
    expect(
      await screen.findByText("Only 2 Masala Chai available. You can't add more."),
    ).toBeInTheDocument();
    expect(
      within(tile).getByRole('button', { name: 'Type how many Masala Chai (now 2)' }),
    ).toBeInTheDocument();
  });

  it('shows no stock bubble on an item the counter keeps no stock of', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    expect(screen.getByText('Veg Sandwich').closest('li')).not.toHaveTextContent(/\d+ left/);
  });

  it('marks a discountable item’s card, and no other (the user, 2026-12-24)', async () => {
    api.getPosMenu.mockImplementation(() =>
      reply({ counter: counter(), items: [sandwich, { ...chai, isDiscountable: false }] }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await user.click(await screen.findByRole('button', { name: 'All items (2)' }));

    expect(screen.getByText('Veg Sandwich').closest('li')).toHaveTextContent('Discountable');
    expect(screen.getByText('Masala Chai').closest('li')).not.toHaveTextContent('Discountable');
  });

  it('hides a food type switched off', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);

    await user.click(screen.getByRole('switch', { name: 'Show Egg' }));

    expect(screen.queryByText('Omelette')).not.toBeInTheDocument();
    expect(screen.getByText('Veg Sandwich')).toBeInTheDocument();
  });

  it('adds the item whose code is typed (or scanned) and Enter', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    const search = await screen.findByPlaceholderText('Search food items or code');

    await user.type(search, 'ch01{Enter}');

    expect(search).toHaveValue('');
    expect(
      within(screen.getByRole('list', { name: 'Items on the bill' })).getByText('1 × Masala Chai'),
    ).toBeInTheDocument();
  });

  it('clears the search in one click, back to the menu', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    const search = await screen.findByPlaceholderText('Search food items or code');

    await user.type(search, 'coffee');
    expect(await screen.findByText(/Results for/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.queryByText(/Results for/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('says when a typed code matches nothing, or an item that cannot be sold', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    const search = await screen.findByPlaceholderText('Search food items or code');

    await user.type(search, 'xyz{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('Nothing matches “xyz”.');

    await user.clear(search);
    await user.type(search, 'om01{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('Omelette: sold out.');
  });
});

/** Bottled water, MRP: sold by the batch scanned off the pack. */
const water = item({
  batches: [
    { batchNumber: 'W-OLD', expired: true, expiryDate: '2026-11-01', held: false, qty: 4 },
    { batchNumber: 'W-1', expired: false, expiryDate: '2027-03-31', held: false, qty: 2 },
    { batchNumber: 'W-HOLD', expired: false, expiryDate: '2027-05-31', held: true, qty: 3 },
  ],
  category: { categoryName: 'Beverages', id: 'c2', sortOrder: 2 },
  id: 'm5',
  itemCode: 'WA01',
  itemName: 'Mineral Water',
  itemType: 'MRP',
  menuItemCode: 'M-WA01',
  price: 20,
  stock: 2,
});
/** A GS1 barcode as the gun types it: product, expiry (YYMMDD), then the batch. */
const gs1 = (batch: string, yymmdd: string) => `]C1010890123456789017${yymmdd}10${batch}`;

describe('MRP items sell by the batch scanned off the pack', () => {
  beforeEach(() => {
    api.getPosMenu.mockImplementation(() =>
      reply({ counter: counter(), items: [sandwich, chai, water] }),
    );
  });

  // Packs are scanned seconds apart; within half a second it is the gun reading one twice.
  let clock = 0;
  const realNow = Date.now;
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock);
  });
  afterEach(() => vi.mocked(Date.now).mockRestore());
  const scan = async (user: User, code: string) => {
    clock += 1000;
    await scanAgain(user, code);
  };
  const scanAgain = async (user: User, code: string) => {
    const search = await screen.findByRole('textbox', { name: 'Search the menu' });
    await user.type(search, `${code}{Enter}`);
  };
  const billLines = () => within(screen.getByRole('list', { name: 'Items on the bill' }));

  it('shows an MRP item as one to scan, and asks for its pack when it is tapped', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await user.click(await screen.findByRole('button', { name: 'All items (3)' }));

    const tile = screen.getByRole('button', { name: 'Scan Mineral Water' });
    expect(tile).toHaveTextContent('SCAN');
    expect(screen.queryByRole('button', { name: 'Add Mineral Water' })).toBeNull();
    await user.click(tile);

    expect(screen.getByRole('status')).toHaveTextContent('Scan the pack to add Mineral Water.');
    expect(screen.queryByRole('list', { name: 'Items on the bill' })).toBeNull();
  });

  it('adds the scanned batch, takes more of it only while it lasts, and bills by it', async () => {
    const { user } = renderScreen(<BillingPageClient />);

    await scan(user, gs1('W-1', '270331'));
    expect(billLines().getByText(/1 × Mineral Water/)).toHaveTextContent('Batch W-1');
    expect(screen.getByRole('textbox', { name: 'Search the menu' })).toHaveValue('');

    await scan(user, gs1('W-1', '270331'));
    expect(billLines().getByText(/2 × Mineral Water/)).toBeInTheDocument();
    // W-1 has 2: a third pack of it is refused.
    await scan(user, gs1('W-1', '270331'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only 2 of Mineral Water batch W-1 left at this counter.',
    );

    await complete(user);
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [
          {
            batchNumber: 'W-1',
            expiryDate: '2027-03-31',
            menuId: 'm5',
            note: undefined,
            quantity: 2,
          },
        ],
      }),
    );
  });

  describe('taking a scanned pack off the bill (the user, 2026-12-28)', () => {
    const twoBatches = item({
      ...water,
      batches: [
        { batchNumber: 'A-1', expired: false, expiryDate: '2027-03-31', held: false, qty: 9 },
        { batchNumber: 'B-1', expired: false, expiryDate: '2027-06-30', held: false, qty: 9 },
      ],
      stock: 18,
    });
    const packA = gs1('A-1', '270331');
    const packB = gs1('B-1', '270630');
    const popup = () => screen.getByRole('dialog', { name: 'Return Mineral Water' });
    const giveBack = (user: User, code: string) => {
      clock += 1000;
      return user.type(within(popup()).getByLabelText('Returned pack'), `${code}{Enter}`);
    };

    /** 2 of batch A, then 3 of batch B, on the bill. */
    async function fiveOnTheBill() {
      api.getPosMenu.mockImplementation(() =>
        reply({ counter: counter(), items: [sandwich, chai, twoBatches] }),
      );
      const { user } = renderScreen(<BillingPageClient />);
      for (const pack of [packA, packA, packB, packB, packB]) await scan(user, pack);
      return user;
    }

    it('− asks for the pack, and takes it off its own batch, not the last scanned', async () => {
      const user = await fiveOnTheBill();

      await user.click(screen.getByRole('button', { name: 'One less Mineral Water' }));
      // Nothing comes off until the pack is scanned; the popup says what the bill holds.
      expect(popup()).toHaveTextContent('Batch A-1');
      expect(popup()).toHaveTextContent('2 on the bill');
      expect(popup()).toHaveTextContent('3 on the bill');
      await giveBack(user, packA);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(billLines().getByText(/1 × Mineral Water/)).toHaveTextContent('Batch A-1');
      expect(billLines().getByText(/3 × Mineral Water/)).toHaveTextContent('Batch B-1');

      await complete(user);
      expect(api.createPosBill).toHaveBeenCalledWith(
        expect.objectContaining({
          lines: [
            expect.objectContaining({ batchNumber: 'A-1', quantity: 1 }),
            expect.objectContaining({ batchNumber: 'B-1', quantity: 3 }),
          ],
        }),
      );
    });

    it('a lower number typed asks for that many packs, of any batch on the bill', async () => {
      const user = await fiveOnTheBill();

      await user.click(screen.getByRole('button', { name: 'Type how many Mineral Water (now 5)' }));
      await user.clear(screen.getByLabelText('Quantity'));
      await user.type(screen.getByLabelText('Quantity'), '2{Enter}');
      expect(popup()).toHaveTextContent('Scan 3 packs');
      await giveBack(user, packB);
      expect(popup()).toHaveTextContent('Scan 2 packs');
      await giveBack(user, packA);
      // Typed by hand where the barcode will not read.
      await giveBack(user, 'a-1');

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(billLines().getAllByText(/× Mineral Water/)).toHaveLength(1);
      expect(billLines().getByText(/2 × Mineral Water/)).toHaveTextContent('Batch B-1');
    });

    it('takes the scan wherever the focus is in the popup', async () => {
      const user = await fiveOnTheBill();
      await user.click(screen.getByRole('button', { name: 'One less Mineral Water' }));

      clock += 1000;
      act(() => within(popup()).getByRole('button', { name: 'Cancel' }).focus());
      await user.keyboard('b-1{Enter}');

      // Batch B-1's 3 are 2 now, as A-1's are.
      expect(billLines().getAllByText(/2 × Mineral Water/)).toHaveLength(2);
    });

    it('a damaged pack is written off before it leaves the bill, and stays on it if that fails', async () => {
      const user = await fiveOnTheBill();
      api.discardPosPack.mockRejectedValueOnce(new ApiClientError(409, 'Not enough stock'));
      await user.click(screen.getByRole('button', { name: 'One less Mineral Water' }));

      await user.click(within(popup()).getByRole('checkbox'));
      await giveBack(user, packA);
      expect(await screen.findByText('Not enough stock')).toBeInTheDocument();
      expect(billLines().getByText(/2 × Mineral Water/)).toBeInTheDocument();

      api.discardPosPack.mockImplementation(() => reply(null as never));
      await user.click(within(popup()).getByRole('checkbox'));
      await giveBack(user, packA);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(api.discardPosPack).toHaveBeenLastCalledWith({
        batchNumber: 'A-1',
        counterId: 'counter-1',
        expiryDate: '2027-03-31',
        itemId: 'i1',
      });
      expect(billLines().getByText(/1 × Mineral Water/)).toHaveTextContent('Batch A-1');
    });

    it('refuses a pack that is not on the bill; closed, the bill stays as it was', async () => {
      const user = await fiveOnTheBill();

      await user.click(screen.getAllByRole('button', { name: 'Remove Mineral Water' })[0]!);
      expect(popup()).toHaveTextContent('Scan 2 packs');
      await giveBack(user, gs1('C-9', '270331'));
      expect(within(popup()).getByRole('alert')).toHaveTextContent(
        'Batch C-9 of Mineral Water is not on this bill.',
      );
      // The batch number, but another expiry: another pack.
      await giveBack(user, gs1('A-1', '280331'));
      expect(within(popup()).getByRole('alert')).toHaveTextContent('expiry');
      await user.click(within(popup()).getByRole('button', { name: 'Cancel' }));

      expect(billLines().getByText(/2 × Mineral Water/)).toBeInTheDocument();
      expect(billLines().getByText(/3 × Mineral Water/)).toBeInTheDocument();
    });
  });

  it('a pack the gun reads twice at once counts once, on the bill and after a return', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await scan(user, gs1('W-1', '270331'));
    vi.mocked(Date.now).mockReturnValue(realNow() + clock);
    await scanAgain(user, gs1('W-1', '270331'));
    await scanAgain(user, gs1('W-1', '270331'));

    expect(billLines().getByText(/1 × Mineral Water/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('counted once');

    vi.mocked(Date.now).mockReturnValue(realNow() + clock + 5000);
    await user.click(screen.getByRole('button', { name: 'One less Mineral Water' }));
    await user.type(screen.getByLabelText('Returned pack'), `${gs1('W-1', '270331')}{Enter}`);
    // The second read lands on the till, which must not sell the pack again.
    await scanAgain(user, gs1('W-1', '270331'));
    expect(screen.queryByRole('list', { name: 'Items on the bill' })).toBeNull();
  });

  describe('a scan that does not say which pack (the user, 2026-12-28)', () => {
    const batch = (batchNumber: string, expiryDate: string) => ({
      batchNumber,
      expired: false,
      expiryDate,
      held: false,
      qty: 5,
    });
    const cola = item({
      ...water,
      batches: [batch('L-7', '2027-03-31'), batch('L-8', '2027-06-30')],
      id: 'm6',
      itemCode: 'CO01',
      itemId: 'i6',
      itemName: 'Cola',
      menuItemCode: 'M-CO01',
      stock: 10,
    });
    const juice = item({
      ...cola,
      batches: [batch('L-7', '2027-03-31')],
      id: 'm7',
      itemCode: 'JU01',
      itemId: 'i7',
      itemName: 'Juice',
      menuItemCode: 'M-JU01',
      stock: 5,
    });
    const sells = (...items: PosMenuItem[]) =>
      api.getPosMenu.mockImplementation(() => reply({ counter: counter(), items }));
    const dialog = () => within(screen.getByRole('dialog', { name: 'Which pack is it?' }));

    it('two items of one batch number: the cashier says which', async () => {
      sells(cola, juice);
      const { user } = renderScreen(<BillingPageClient />);

      await scan(user, gs1('L-7', '270331'));
      expect(dialog().getAllByRole('listitem')).toHaveLength(2);
      // The gun's second read, a bare Enter, chooses nothing.
      await user.keyboard('{Enter}');
      expect(screen.queryByRole('list', { name: 'Items on the bill' })).toBeNull();
      await user.click(dialog().getByRole('button', { name: /^Cola/ }));
      expect(billLines().getByText(/1 × Cola/)).toHaveTextContent('Batch L-7');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('a retail barcode says what to do, and leaves the box ready', async () => {
      sells(cola, juice);
      const { user } = renderScreen(<BillingPageClient />);

      await scan(user, '4006381333931');
      expect(screen.getByRole('status')).toHaveTextContent('type the batch number');
      expect(screen.getByRole('textbox', { name: 'Search the menu' })).toHaveValue('');
    });
  });

  it('takes the batch number typed by hand when a barcode will not read', async () => {
    const { user } = renderScreen(<BillingPageClient />);

    await scan(user, 'w-1');

    expect(billLines().getByText(/1 × Mineral Water/)).toHaveTextContent('Batch W-1');
  });

  it('refuses an expired batch, one on hold, and one not at this counter, saying why', async () => {
    const { user } = renderScreen(<BillingPageClient />);

    await scan(user, gs1('W-OLD', '261101'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Mineral Water batch W-OLD expired on 01/11/2026: do not sell it; return it to the store.',
    );
    await user.clear(screen.getByRole('textbox', { name: 'Search the menu' }));
    await scan(user, 'W-HOLD');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Mineral Water batch W-HOLD is on hold for a return to the vendor: do not sell it.',
    );
    await user.clear(screen.getByRole('textbox', { name: 'Search the menu' }));
    await scan(user, gs1('NOPE', '270331'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Batch NOPE is not at this counter: sell only what is on its shelf.',
    );
    expect(screen.queryByRole('list', { name: 'Items on the bill' })).toBeNull();
  });

  it('taps MRP items like any other where the location does not scan to sell', async () => {
    const byHand = counter({ hospital: { ...counter().hospital, scanToSell: false } });
    api.listPosCounters.mockImplementation(() => reply([byHand]));
    api.getPosMenu.mockImplementation(() =>
      reply({ counter: byHand, items: [sandwich, chai, water] }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await user.click(await screen.findByRole('button', { name: 'All items (3)' }));

    expect(screen.queryByRole('button', { name: 'Scan Mineral Water' })).toBeNull();
    const add = screen.getByRole('button', { name: 'Add Mineral Water' });
    expect(add).toHaveTextContent('ADD');
    await user.click(add);
    // A pack scanned anyway still finds its item, on the same line.
    await scan(user, gs1('W-1', '270331'));
    expect(billLines().getByText(/2 × Mineral Water/)).not.toHaveTextContent('Batch');

    // The server picks the batch, so the bill names none.
    await complete(user);
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ lines: [{ menuId: 'm5', note: undefined, quantity: 2 }] }),
    );
  });

  it('lists the expired batches, with the way to return them to the store', async () => {
    signedIn([...tillAccess, 'RESTAURANT_TRANSFER_SEND']);
    renderScreen(<BillingPageClient />);

    const expired = await screen.findByRole('region', { name: 'Expired at this counter' });
    expect(expired).toHaveTextContent('Mineral Water batch W-OLD (4)');
    expect(within(expired).getByRole('link', { name: 'Return to store' })).toHaveAttribute(
      'href',
      '/pos/return?expired=1',
    );
  });

  it('shows the expired batches without the link to a cashier who cannot send stock', async () => {
    renderScreen(<BillingPageClient />);

    const expired = await screen.findByRole('region', { name: 'Expired at this counter' });
    expect(within(expired).queryByRole('link')).toBeNull();
  });
});

describe('the bill', () => {
  it('adds up the items: subtotal, GST and the grand total', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    expect(
      within(screen.getByRole('list', { name: 'Items on the bill' })).getByText('2 × Veg Sandwich'),
    ).toBeInTheDocument();
    expect(totalRow('Subtotal')).toHaveTextContent('₹200.00');
    expect(totalRow('GST total (5%)')).toHaveTextContent('₹10.00');
    expect(totalRow('Grand total')).toHaveTextContent('₹210.00');
    expect(screen.getByText('Total (2 items)')).toBeInTheDocument();
  });

  it('takes a typed quantity, within what one line may hold', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await openAllItems(user);
    await user.click(screen.getByRole('button', { name: 'Add Veg Sandwich' }));

    await user.click(screen.getByRole('button', { name: 'Type how many Veg Sandwich (now 1)' }));
    const dialog = screen.getByRole('dialog', { name: 'How many Veg Sandwich?' });
    const box = within(dialog).getByLabelText('Quantity');
    await user.clear(box);
    await user.type(box, '1000');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('At most 999 at a time.');
    expect(within(dialog).getByRole('button', { name: 'Set quantity' })).toBeDisabled();

    await user.clear(box);
    await user.type(box, '5');
    await user.click(within(dialog).getByRole('button', { name: 'Set quantity' }));

    expect(screen.getByText('5 × Veg Sandwich')).toBeInTheDocument();
    expect(totalRow('Grand total')).toHaveTextContent('₹525.00');
  });

  it('works out the change from the cash handed over', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);
    const cash = within(screen.getByRole('group', { name: 'Cash received' }));

    expect(screen.getByText('Pending').nextElementSibling).toHaveTextContent('₹210.00');
    await user.click(cash.getByRole('button', { name: '₹500' }));

    expect(screen.getByText('Received').nextElementSibling).toHaveTextContent('₹500.00');
    expect(screen.getByText('Change').nextElementSibling).toHaveTextContent('₹290.00');
  });

  it('lists what is missing instead of completing', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });

    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Add at least one item.');

    await addTwoSandwiches(user);
    await openDetails(user);
    await user.type(screen.getByLabelText('Customer mobile'), '12345');
    await complete(user);

    expect(screen.getByRole('alert')).toHaveTextContent('Customer mobile must be 10 digits.');
    expect(api.createPosBill).not.toHaveBeenCalled();
  });

  it('completes a cash bill with the right lines and customer, then shows its numbers', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await user.click(screen.getByRole('button', { name: /2 × Veg Sandwich/ }));
    await user.type(screen.getByLabelText('Note for Veg Sandwich'), 'No onion');
    await openDetails(user);
    await user.type(screen.getByLabelText('Customer name'), 'Ravi');
    await user.type(screen.getByLabelText('Customer mobile'), '98765 43210');
    await complete(user);

    expect(api.createPosBill).toHaveBeenCalledWith({
      bedNumber: undefined,
      channel: 'COUNTER',
      clientOrderId: expect.any(String) as string,
      complimentaryReason: undefined,
      counterId: 'counter-1',
      customerMobile: '9876543210',
      customerName: 'Ravi',
      employeeCode: undefined,
      instructions: undefined,
      isComplimentary: false,
      lines: [{ menuId: 'm1', note: 'No onion', quantity: 2 }],
      paymentMode: 'CASH',
      paymentReference: undefined,
      roomNumber: undefined,
    });
    const done = await screen.findByRole('dialog', { name: 'Bill completed' });
    expect(done).toHaveTextContent('PPG/2026/0042');
    expect(done).toHaveTextContent('₹210.00');
    expect(done).toHaveTextContent('Paid by Cash');
    expect(done).toHaveTextContent('Order number 0042');
    // The till is ready for the next bill.
    expect(screen.getByText('No items yet. Tap ADD on the menu.')).toBeInTheDocument();
  });

  it('prints a completed bill by itself as its till’s POS device is set to', async () => {
    api.posWhoAmI.mockImplementation(() =>
      reply({
        allowed: true,
        hospitalIds: ['h-ppg'],
        printInvoice: false,
        printKot: true,
        restaurants: ['Cafe Max'],
        till: 'PPG Till 1',
      }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await complete(user);

    await screen.findByRole('dialog', { name: 'Bill completed' });
    expect(printPlaced).toHaveBeenCalledTimes(1);
    expect(printPlaced).toHaveBeenCalledWith(
      savedBill(),
      expect.objectContaining({ printInvoice: false, printKot: true }),
    );
  });

  it('keeps the bill and says why when the server refuses it', async () => {
    api.createPosBill.mockRejectedValue(new ApiClientError(409, 'Veg Sandwich is out of stock.'));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await complete(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Veg Sandwich is out of stock.');
    expect(screen.getByText('2 × Veg Sandwich')).toBeInTheDocument();
  });

  it('keeps a bill on the till when the server cannot be reached', async () => {
    api.createPosBill.mockRejectedValue(new ApiClientError(0, 'Failed to fetch'));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await complete(user);

    expect(await screen.findByText('Bill saved, not sent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 waiting to send' })).toBeInTheDocument();
    expect(screen.getByText('No items yet. Tap ADD on the menu.')).toBeInTheDocument();
    // Whose it is: only they send it, so it lands in their shift.
    expect(
      JSON.parse(window.localStorage.getItem('aahar.pos.unsent-bills.counter-1') ?? '[]'),
    ).toMatchObject([{ cashierId: 'user-1', cashierName: 'Test Admin' }]);
  });

  it('keeps the guest’s online payment when the bill is refused, and bills it on the next Complete', async () => {
    api.createPosBill.mockRejectedValueOnce(priceChanged);
    const { user } = renderScreen(<BillingPageClient />);
    await payOnline(user);

    expect(await screen.findByText(/was paid, but the bill now comes to/)).toBeInTheDocument();
    expect(screen.getByText(/already received/)).toHaveTextContent(
      '₹210.00 already received through Pine Labs (pay_123). Complete order bills it; the guest does not pay again.',
    );
    await complete(user);

    expect(await screen.findByRole('dialog', { name: 'Bill completed' })).toBeInTheDocument();
    expect(api.startOnlinePayment).toHaveBeenCalledTimes(1);
    expect(api.createPosBill).toHaveBeenCalledTimes(2);
    expect(api.createPosBill).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onlinePaymentId: 'pay-1',
        paymentMode: 'UPI',
        paymentReference: 'pay_123',
      }),
    );
    expect(screen.queryByText(/already received/)).not.toBeInTheDocument();
  });

  it('gives up a kept online payment only after a check, and leaves a note to refund it', async () => {
    api.createPosBill.mockRejectedValue(priceChanged);
    const { user } = renderScreen(<BillingPageClient />);
    await payOnline(user);

    await user.click(await screen.findByRole('button', { name: 'Abandon payment' }));
    const check = screen.getByRole('dialog', { name: 'Abandon the ₹210.00 payment?' });
    await user.click(within(check).getByRole('button', { name: 'Abandon payment' }));

    expect(screen.queryByText(/already received/)).not.toBeInTheDocument();
    const note = screen.getByText(/refund the guest/);
    expect(note).toHaveTextContent(
      '₹210.00 paid through Pine Labs (pay_123) was not billed: refund the guest.',
    );
    await user.click(screen.getByRole('button', { name: 'Refunded' }));
    expect(screen.queryByText(/refund the guest/)).not.toBeInTheDocument();
  });

  // A reload (or a sign-out and back) must not forget the guest has paid.
  it('brings a kept online payment back after the till reloads, and bills it', async () => {
    api.createPosBill.mockRejectedValueOnce(priceChanged);
    const first = renderScreen(<BillingPageClient />);
    await payOnline(first.user);
    await screen.findByText(/already received/);
    first.unmount();

    const { user } = renderScreen(<BillingPageClient />);
    expect(await screen.findByText(/already received/)).toHaveTextContent(
      '₹210.00 already received through Pine Labs (pay_123).',
    );
    await addTwoSandwiches(user);
    await complete(user);

    expect(await screen.findByRole('dialog', { name: 'Bill completed' })).toBeInTheDocument();
    expect(api.startOnlinePayment).toHaveBeenCalledTimes(1);
    expect(api.createPosBill).toHaveBeenLastCalledWith(
      expect.objectContaining({ onlinePaymentId: 'pay-1' }),
    );
    expect(window.localStorage.getItem('aahar.pos.held-payment.counter-1')).toBeNull();
  });

  it('leaves another cashier’s kept payment for them, never on this cashier’s bill', async () => {
    window.localStorage.setItem(
      'aahar.pos.held-payment.counter-1',
      JSON.stringify([{ cashierId: 'user-2', cashierName: 'Ravi', payment: paidOnline }]),
    );
    const { user } = renderScreen(<BillingPageClient />);

    expect(await screen.findByText(/waits for Ravi/)).toHaveTextContent(
      '₹210.00 received through Pine Labs (pay_123) waits for Ravi to sign in on this till and bill it.',
    );
    expect(screen.queryByRole('button', { name: 'Abandon payment' })).not.toBeInTheDocument();
    await addTwoSandwiches(user);
    await complete(user);

    await vi.waitFor(() => expect(api.createPosBill).toHaveBeenCalled());
    const sent = api.createPosBill.mock.calls[0]![0];
    expect(sent.paymentMode).toBe('CASH');
    expect(sent).not.toHaveProperty('onlinePaymentId');
  });

  const staffEmployee = () =>
    api.lookupPosEmployee.mockImplementation(() =>
      reply({
        department: null,
        discountName: null,
        discountPercent: 10,
        employeeCode: 'E100',
        employeeName: 'Neha Sharma',
        employmentType: 'ON_ROLL',
      }),
    );

  it('applies the staff discount once the employee reads out the code sent to their mobile', async () => {
    staffEmployee();
    api.sendStaffDiscountOtp.mockImplementation(() =>
      reply({ otpId: 'otp-1', sentTo: '******3210' }),
    );
    api.verifyStaffDiscountOtp.mockImplementation(() => reply({ employeeToken: 'token-1' }));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await openDetails(user);

    await user.type(screen.getByLabelText('Employee ID'), 'E100');

    expect(await screen.findByText('Neha Sharma')).toBeInTheDocument();
    expect(screen.getByText('Neha Sharma').parentElement).toHaveTextContent(
      'Neha Sharma · On roll · 10% staff discount',
    );
    expect(api.lookupPosEmployee).toHaveBeenCalledWith('counter-1', 'E100');
    // A typed ID alone takes nothing off.
    expect(screen.queryByText('Staff discount (10%)')).not.toBeInTheDocument();
    expect(totalRow('Grand total')).toHaveTextContent('₹210.00');

    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(api.sendStaffDiscountOtp).toHaveBeenCalledWith('counter-1', 'E100');
    expect(await screen.findByText('Code sent to ******3210.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Code from the employee'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(api.verifyStaffDiscountOtp).toHaveBeenCalledWith('counter-1', 'otp-1', '123456');
    expect(await screen.findByText('Staff discount confirmed.')).toBeInTheDocument();
    expect(totalRow('Staff discount (10%)')).toHaveTextContent('−₹20.00');
    expect(totalRow('Grand total')).toHaveTextContent('₹189.00');

    await complete(user);
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ employeeCode: 'E100', employeeToken: 'token-1' }),
    );
  });

  it('will not bill a staff discount the employee has not confirmed', async () => {
    staffEmployee();
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await openDetails(user);

    await user.type(screen.getByLabelText('Employee ID'), 'E100');
    expect(await screen.findByText('Neha Sharma')).toBeInTheDocument();
    await complete(user);

    expect(
      screen.getByText(/Confirm the staff discount with the code sent to the employee’s mobile/),
    ).toBeInTheDocument();
    expect(api.createPosBill).not.toHaveBeenCalled();
  });

  it('will not bill an Employee ID that matches no one', async () => {
    api.lookupPosEmployee.mockRejectedValue(new ApiClientError(404, 'No employee E999 here.'));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await openDetails(user);

    await user.type(screen.getByLabelText('Employee ID'), 'E999');
    expect(await screen.findByText('No employee E999 here.')).toBeInTheDocument();
    await complete(user);

    expect(screen.getByText(/The Employee ID matches no employee here/)).toBeInTheDocument();
    expect(api.createPosBill).not.toHaveBeenCalled();
  });

  it.each([
    ['UPI', 'UPI'],
    ['Card', undefined],
  ])('sends %s to the Pine Labs machine as soon as it is picked', async (mode, sentAs) => {
    api.getCardMachine.mockImplementation(() => reply({ name: 'Till 1 card machine' }));
    api.startOnlinePayment.mockReturnValue(new Promise(() => undefined));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await user.click(screen.getByRole('button', { name: mode }));

    expect(await screen.findByRole('dialog', { name: 'Waiting for payment' })).toHaveTextContent(
      'Sending the amount to the card machine…',
    );
    expect(api.startOnlinePayment).toHaveBeenCalledWith(
      expect.objectContaining({ paymentMode: sentAs, provider: 'PINELABS' }),
    );
    expect(screen.queryByLabelText(/reference/i)).not.toBeInTheDocument();
    expect(api.createPosBill).not.toHaveBeenCalled();
  });

  it('records UPI or card paid elsewhere under Other, only with its transaction ID', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await user.click(screen.getByRole('button', { name: 'Other' }));
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose UPI or Card.');
    const paidBy = within(screen.getByRole('group', { name: 'Paid by' }));
    await user.click(paidBy.getByRole('button', { name: 'Card' }));
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the transaction ID.');
    expect(api.createPosBill).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Transaction ID'), 'TXN-9');
    await complete(user);
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ paymentMode: 'CARD', paymentReference: 'TXN-9' }),
    );
    expect(api.startOnlinePayment).not.toHaveBeenCalled();
  });

  it('points to Other where the counter has no card machine', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await user.click(screen.getByRole('button', { name: 'UPI' }));
    expect(await screen.findByText(/This counter has no Pine Labs machine/)).toBeInTheDocument();
    await complete(user);

    expect(api.createPosBill).not.toHaveBeenCalled();
    expect(api.startOnlinePayment).not.toHaveBeenCalled();
  });
});

describe('what the till offers by the cashier’s rights', () => {
  it('bills counter orders only, never complimentary, without those rights', async () => {
    renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });

    expect(screen.queryByRole('group', { name: 'Order type' })).not.toBeInTheDocument();
    expect(screen.queryByText('Complimentary meal')).not.toBeInTheDocument();
  });

  it('bills a room order to a bed searched from the location’s beds, priced from the room menu', async () => {
    signedIn([...tillAccess, 'POS_ROOM_ORDER']);
    api.listPosBeds.mockImplementation(() =>
      reply([
        { id: 'b1', roomName: 'SMT-ICU-1-6' },
        { id: 'b2', roomName: 'SMT-ICU-1-7' },
        { id: 'b3', roomName: '1635-D' },
      ]),
    );
    api.createPosBill.mockImplementation(() => reply(savedBill({ roomNumber: 'SMT-ICU-1-6' })));
    const { user } = renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });

    await user.click(screen.getByRole('button', { name: 'Room' }));
    expect(api.getPosMenu).toHaveBeenLastCalledWith('counter-1', 'ROOM');
    // Only the bed: no room number to type.
    expect(screen.queryByLabelText('Room number')).not.toBeInTheDocument();
    await addTwoSandwiches(user);
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the bed.');

    // Any case finds it, from the beds of this counter's location.
    const bed = screen.getByRole('combobox', { name: 'Bed number' });
    await user.type(bed, 'icu-1');
    const matches = within(await screen.findByRole('listbox', { name: 'Matching beds' }));
    expect(matches.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'SMT-ICU-1-6',
      'SMT-ICU-1-7',
    ]);
    expect(api.listPosBeds).toHaveBeenCalledWith('counter-1');
    await user.click(matches.getByRole('option', { name: 'SMT-ICU-1-6' }));
    expect(bed).toHaveValue('SMT-ICU-1-6');
    await complete(user);

    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'ROOM', roomNumber: 'SMT-ICU-1-6' }),
    );
  });

  // The user, 2026-12-29: the delivery person takes a room order's payment, never the till.
  it('bills a room order Pay later only: nothing to take at the till', async () => {
    signedIn([...tillAccess, 'POS_ROOM_ORDER']);
    api.listPosBeds.mockImplementation(() => reply([{ id: 'b3', roomName: '1635-D' }]));
    api.createPosBill.mockImplementation(() =>
      reply(savedBill({ paymentMode: 'PAY_LATER', roomNumber: '1635-D' })),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });
    const modes = () => within(screen.getByRole('group', { name: 'Payment mode' }));

    const offered = () =>
      modes()
        .getAllByRole('button')
        .map((button) => button.textContent);
    // Counter orders are paid there and then: no Pay later.
    expect(offered()).toEqual(['Cash', 'UPI', 'Card', 'Other']);
    await user.click(screen.getByRole('button', { name: 'Room' }));
    expect(offered()).toEqual(['Pay later']);
    expect(modes().getByRole('button', { name: 'Pay later' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.type(screen.getByRole('combobox', { name: 'Bed number' }), '1635-d{Enter}');
    await addTwoSandwiches(user);
    // Nothing to tender.
    expect(screen.queryByRole('group', { name: 'Cash received' })).not.toBeInTheDocument();
    await complete(user);

    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'ROOM', paymentMode: 'PAY_LATER', roomNumber: '1635-D' }),
    );
    expect(await screen.findByRole('dialog', { name: 'Bill completed' })).toHaveTextContent(
      'Pay later: paid at delivery · Bed 1635-D',
    );
    await user.click(screen.getByRole('button', { name: /New bill|New order/ }));
    await user.click(screen.getByRole('button', { name: 'Counter' }));
    expect(offered()).toEqual(['Cash', 'UPI', 'Card', 'Other']);
  });

  it('takes a typed bed only when it is on the list: Enter picks the first match', async () => {
    signedIn([...tillAccess, 'POS_ROOM_ORDER']);
    api.listPosBeds.mockImplementation(() => reply([{ id: 'b3', roomName: '1635-D' }]));
    const { user } = renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });
    await user.click(screen.getByRole('button', { name: 'Room' }));
    const bed = screen.getByRole('combobox', { name: 'Bed number' });

    await user.type(bed, '9999');
    expect(await screen.findByText('No bed here matches “9999”.')).toBeInTheDocument();
    await addTwoSandwiches(user);
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the bed.');

    await user.clear(bed);
    await user.type(bed, '1635-d{Enter}');
    expect(bed).toHaveValue('1635-D');
  });

  it('sends a bed picked by room no. and bed ID as both', async () => {
    signedIn([...tillAccess, 'POS_ROOM_ORDER']);
    api.listPosBeds.mockImplementation(() => reply([{ bedId: 'A', id: 'b7', roomName: '701' }]));
    api.createPosBill.mockImplementation(() =>
      reply(savedBill({ paymentMode: 'PAY_LATER', roomNumber: '701' })),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });
    await user.click(screen.getByRole('button', { name: 'Room' }));
    const bed = screen.getByRole('combobox', { name: 'Bed number' });
    await user.type(bed, '701{Enter}');
    expect(bed).toHaveValue('701 · Bed A');
    await addTwoSandwiches(user);
    await complete(user);

    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ bedNumber: 'A', roomNumber: '701' }),
    );
  });

  it('offers Room only where the restaurant has In-room dining on', async () => {
    signedIn([...tillAccess, 'POS_ROOM_ORDER']);
    api.listPosCounters.mockImplementation(() =>
      reply([
        counter({
          restaurant: { ...counter().restaurant, inRoomDiningEnabled: false },
        }),
      ]),
    );
    renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });

    // Room access, but this restaurant does not deliver to rooms: counter orders only.
    expect(screen.queryByRole('group', { name: 'Order type' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Room' })).not.toBeInTheDocument();
    expect(api.getPosMenu).toHaveBeenLastCalledWith('counter-1', 'COUNTER');
  });

  it('makes a complimentary bill for staff by Employee ID, with no payment (the old app, 2026-12-23)', async () => {
    signedIn([...tillAccess, 'POS_COMPLIMENTARY_APPROVE']);
    api.lookupPosEmployee.mockImplementation(() =>
      reply({
        department: 'Information Technology',
        discountName: null,
        discountPercent: 0,
        employeeCode: 'M030634',
        employeeName: 'Sitam Singh',
        employmentType: 'ON_ROLL',
      }),
    );
    api.listComplimentaryApprovers.mockImplementation(() =>
      reply([{ id: 'approver-1', name: 'Dr Mehta' }]),
    );
    api.sendApproverOtp.mockImplementation(() => reply({ otpId: 'otp-9', sentTo: '******4321' }));
    api.verifyApproverOtp.mockImplementation(() => reply({ approverToken: 'approver-token' }));
    api.createPosBill.mockImplementation(() =>
      reply(savedBill({ isComplimentary: true, paymentMode: null })),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    // The shared Toggle shows its label beside the switch without naming the switch by it.
    await user.click(
      within(screen.getByText('Complimentary meal').parentElement!).getByRole('switch'),
    );
    expect(screen.queryByRole('group', { name: 'Payment mode' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'For staff' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Those who may approve pick an approver too (the user, 2026-12-24).
    expect(screen.getByLabelText(/Select approver/)).toBeInTheDocument();
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter the Employee ID of the staff member having the meal.',
    );

    await user.type(screen.getByLabelText(/Employee ID/), 'M030634');
    expect(await screen.findByText('Sitam Singh')).toBeInTheDocument();
    expect(screen.getByText('Information Technology')).toBeInTheDocument();
    // No code to the employee: only the approver gets one, as soon as they are picked.
    await screen.findByRole('option', { name: 'Dr Mehta' });
    await user.selectOptions(screen.getByLabelText(/Select approver/), 'approver-1');
    await user.type(await screen.findByLabelText('Code from the approver'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Approved by Dr Mehta/)).toBeInTheDocument();
    expect(api.sendStaffDiscountOtp).not.toHaveBeenCalled();
    await complete(user);

    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({
        approverId: 'approver-1',
        approverToken: 'approver-token',
        complimentaryFor: 'STAFF',
        complimentaryReason: 'Staff: Sitam Singh (M030634), Information Technology',
        employeeCode: 'M030634',
        isComplimentary: true,
        paymentMode: undefined,
      }),
    );
    expect(await screen.findByRole('dialog', { name: 'Bill completed' })).toHaveTextContent(
      'Complimentary',
    );
  });
});

describe('the operator’s access ticks', () => {
  it('offers only the kinds of order ticked: rooms only, no Counter/Room switch', async () => {
    signedIn(['POS_SHIFT_MANAGE', 'POS_ROOM_ORDER']);
    renderScreen(<BillingPageClient />);
    await screen.findByRole('list', { name: 'Categories' });

    expect(api.getPosMenu).toHaveBeenLastCalledWith('counter-1', 'ROOM');
    expect(screen.queryByRole('group', { name: 'Order type' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Bed number' })).toBeInTheDocument();
  });

  it('says so when no kind of order is ticked', async () => {
    signedIn(['POS_SHIFT_MANAGE']);
    renderScreen(<BillingPageClient />);

    expect(
      await screen.findByText(/You cannot bill orders here: no kind of order is ticked/),
    ).toBeInTheDocument();
  });

  it('bills a complimentary meal once the approver picked reads out the code sent to them', async () => {
    signedIn([...tillAccess, 'POS_COMPLIMENTARY_ADD']);
    api.listComplimentaryApprovers.mockImplementation(() =>
      reply([{ id: 'approver-1', name: 'Dr Mehta' }]),
    );
    api.sendApproverOtp.mockImplementation(() => reply({ otpId: 'otp-9', sentTo: '******4321' }));
    api.verifyApproverOtp.mockImplementation(() => reply({ approverToken: 'approver-token' }));
    api.createPosBill.mockImplementation(() =>
      reply(savedBill({ isComplimentary: true, paymentMode: null })),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);

    await user.click(
      within(screen.getByText('Complimentary meal').parentElement!).getByRole('switch'),
    );
    await user.click(screen.getByRole('button', { name: 'For customer' }));
    expect(screen.queryByLabelText(/Employee ID/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Customer name/), 'Ravi Kumar');
    await complete(user);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Select the approver and enter the code sent to them to approve the meal.',
    );
    expect(api.createPosBill).not.toHaveBeenCalled();

    await screen.findByRole('option', { name: 'Dr Mehta' });
    await user.selectOptions(screen.getByLabelText(/Select approver/), 'approver-1');
    // Picking them sends it: there is no button to press.
    expect(screen.queryByRole('button', { name: 'Send code' })).not.toBeInTheDocument();
    expect(api.sendApproverOtp).toHaveBeenCalledWith('counter-1', 'approver-1');
    expect(await screen.findByText(/Code sent to the approver on \*+4321/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Code from the approver'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Approved by Dr Mehta/)).toBeInTheDocument();
    await complete(user);

    expect(api.verifyApproverOtp).toHaveBeenCalledWith('counter-1', 'otp-9', '123456');
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({
        approverId: 'approver-1',
        approverToken: 'approver-token',
        complimentaryFor: 'CUSTOMER',
        complimentaryReason: 'Customer: Ravi Kumar',
        customerName: 'Ravi Kumar',
        isComplimentary: true,
      }),
    );
  });

  it('counts down 30 seconds before the approver’s code can be sent again', async () => {
    // The clock moves on its own too, so taps and the screen's own waits still work.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      signedIn([...tillAccess, 'POS_COMPLIMENTARY_ADD']);
      api.listComplimentaryApprovers.mockImplementation(() =>
        reply([{ id: 'approver-1', name: 'Dr Mehta' }]),
      );
      api.sendApproverOtp.mockImplementation(() => reply({ otpId: 'otp-9', sentTo: '******4321' }));
      const { user } = renderScreen(<BillingPageClient />);
      await addTwoSandwiches(user);
      await user.click(
        within(screen.getByText('Complimentary meal').parentElement!).getByRole('switch'),
      );
      await screen.findByRole('option', { name: 'Dr Mehta' });
      await user.selectOptions(screen.getByLabelText(/Select approver/), 'approver-1');

      expect(await screen.findByRole('button', { name: /Send again in \d+s/ })).toBeDisabled();
      for (let second = 0; second < 31; second += 1) {
        await act(() => vi.advanceTimersByTimeAsync(1000));
      }
      await user.click(screen.getByRole('button', { name: 'Send again' }));

      expect(api.sendApproverOtp).toHaveBeenCalledTimes(2);
      // The new code starts the wait again, though the till's stand-in gives it the same id.
      expect(await screen.findByRole('button', { name: /Send again in \d+s/ })).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prints only what is ticked: no print buttons, nothing printed by itself', async () => {
    signedIn(['POS_SHIFT_MANAGE', 'POS_COUNTER_ORDER']);
    api.posWhoAmI.mockImplementation(() =>
      reply({
        allowed: true,
        hospitalIds: ['h-ppg'],
        printInvoice: true,
        printKot: true,
        restaurants: ['Cafe Max'],
        till: 'PPG Till 1',
      }),
    );
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);
    await complete(user);

    const done = await screen.findByRole('dialog', { name: 'Bill completed' });
    expect(within(done).queryByRole('button', { name: 'Print bill' })).not.toBeInTheDocument();
    expect(within(done).queryByRole('button', { name: 'Print KOT' })).not.toBeInTheDocument();
    expect(printPlaced).toHaveBeenCalledWith(
      savedBill(),
      expect.objectContaining({ printInvoice: false, printKot: false }),
    );
  });
});

describe('the Customer details fold (the user, 2026-12-28)', () => {
  it('starts open, folds to what was typed, and opens again on a new bill', async () => {
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);
    const fold = () => screen.getByRole('button', { name: /^Customer details/ });

    expect(fold()).toHaveAttribute('aria-expanded', 'true');
    await user.type(screen.getByLabelText('Customer name'), 'Ravi');
    await user.type(screen.getByLabelText('Customer mobile'), '9876543210');
    await user.click(fold());

    expect(screen.queryByLabelText('Customer name')).not.toBeInTheDocument();
    expect(fold()).toHaveTextContent('Ravi · 9876543210');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fold()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Customer name')).toHaveValue('');
  });

  it('keeps itself open for a complimentary meal, which needs the fields', async () => {
    signedIn([...tillAccess, 'POS_COMPLIMENTARY_APPROVE']);
    api.listComplimentaryApprovers.mockImplementation(() => reply([]));
    const { user } = renderScreen(<BillingPageClient />);
    await addTwoSandwiches(user);
    await user.click(
      within(screen.getByText('Complimentary meal').parentElement!).getByRole('switch'),
    );

    expect(screen.getByRole('button', { name: /^Customer details/ })).toBeDisabled();
    expect(screen.getByLabelText(/Employee ID/)).toBeInTheDocument();
  });
});
