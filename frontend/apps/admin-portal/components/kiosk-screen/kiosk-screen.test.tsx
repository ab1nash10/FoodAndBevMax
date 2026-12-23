import {
  ApiClientError,
  type KioskMenu,
  type KioskMenuItem,
  type QrGuest,
  type QrOrderView,
} from '@aahar/api-client';
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import { KioskScreen } from './kiosk-screen';
import type * as ApiModule from '@/lib/api';
import type * as QrOrderModule from '@/lib/qr-order';

type Client = typeof ApiModule.publicOrganizationApi;

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  cancelGuestOrder: vi.fn<Client['cancelGuestOrder']>(),
  createKioskPaidOrder: vi.fn<Client['createKioskPaidOrder']>(),
  getKioskMenu: vi.fn<Client['getKioskMenu']>(),
  getQrGuestDiscount: vi.fn<Client['getQrGuestDiscount']>(),
  getQrOrder: vi.fn<Client['getQrOrder']>(),
  sendQrGuestOtp: vi.fn<Client['sendQrGuestOtp']>(),
  verifyQrGuestOtp: vi.fn<Client['verifyQrGuestOtp']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  publicOrganizationApi: api,
}));
// jsdom has no canvas: the QR codes are stood in for by a fixed picture.
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,QR')) },
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element -- a plain stand-in for next/image
  default: ({ alt, src }: { alt: string; src: string }) => <img alt={alt} src={src} />,
}));
// The address phones reach this site by: asked of the server in the app.
vi.mock('@/lib/qr-order', async (importOriginal) => ({
  ...(await importOriginal<typeof QrOrderModule>()),
  fetchQrOrigin: vi.fn(() => Promise.resolve('http://10.0.0.5:3000')),
}));

const dish = (patch: Partial<KioskMenuItem>): KioskMenuItem => ({
  category: { categoryName: 'Snacks', id: 'c1', sortOrder: 1 },
  foodType: 'VEG',
  gstPercent: 5,
  id: 'm1',
  isDiscountable: true,
  isFeatured: false,
  isGstInclusive: true,
  itemName: 'Veg Sandwich',
  preparationTimeMinutes: 10,
  price: 100,
  ...patch,
});

const sandwich = dish({});
const chai = dish({
  category: { categoryName: 'Beverages', id: 'c2', sortOrder: 2 },
  id: 'm2',
  itemName: 'Masala Chai',
  price: 30,
});
const omelette = dish({ foodType: 'EGGETARIAN', id: 'm3', itemName: 'Omelette', price: 60 });

const menu = (patch: Partial<KioskMenu> = {}): KioskMenu => ({
  items: [sandwich, chai, omelette],
  locationName: 'Saket',
  open: true,
  payWith: ['UPI', 'CARD'],
  restaurantName: 'Cafe Max',
  staffDiscount: true,
  ...patch,
});

const guest: QrGuest = {
  expiresAt: '2099-01-01T00:00:00.000Z',
  guestToken: 'guest-token',
  mobile: '9876543210',
  name: 'Asha Rao',
};

const order = (patch: Partial<QrOrderView> = {}): QrOrderView => ({
  billNumber: 'INV-9',
  channel: 'COUNTER',
  checkout: null,
  deliveredAt: null,
  deliveryCode: null,
  grandTotal: 200,
  id: 'abcdef123456',
  key: 'key-1',
  kitchenStatus: null,
  lines: [],
  message: null,
  orderNumber: 'K-42',
  paidAt: null,
  paymentUrl: 'upi://pay?am=200',
  provider: 'RAZORPAY',
  readyAt: null,
  readyBy: null,
  restaurantName: 'Cafe Max',
  roomNumber: null,
  settled: false,
  status: 'AWAITING_PAYMENT',
  tableName: null,
  ...patch,
});

const wakeLock = vi.fn(() => Promise.resolve({ release: () => Promise.resolve() }));

beforeEach(() => {
  vi.clearAllMocks();
  api.getKioskMenu.mockImplementation(() => reply(menu()));
  api.sendQrGuestOtp.mockImplementation(() => reply({ sentTo: '******3210' }));
  api.verifyQrGuestOtp.mockImplementation(() => reply(guest));
  api.getQrGuestDiscount.mockImplementation(() => reply({ discountPercent: 0 }));
  api.createKioskPaidOrder.mockImplementation(() => reply(order()));
  api.getQrOrder.mockImplementation(() => reply(order()));
  // The kiosk keeps its screen awake; jsdom has no wake lock.
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: { request: wakeLock },
  });
});

type User = ReturnType<typeof renderScreen>['user'];

async function pad(user: User, digits: string) {
  const keys = within(screen.getByRole('group', { name: 'Number pad' }));
  for (const digit of digits) await user.click(keys.getByRole('button', { name: digit }));
}

/** A dish's tile on the menu (its + and its stepper are buttons of their own). */
const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

/** Past the welcome screen, two sandwiches in the order, and the order open at its first step. */
async function toCart(user: User) {
  await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
  await user.click(tile('Veg Sandwich'));
  const sheet = screen.getByRole('dialog', { name: 'Veg Sandwich' });
  await user.click(within(sheet).getByRole('button', { name: 'One more Veg Sandwich' }));
  await user.click(within(sheet).getByRole('button', { name: /Add to order/ }));
  await user.click(screen.getByRole('button', { name: /Checkout/ }));
  return screen.getByRole('dialog', { name: 'Your order' });
}

/** On to the order's second step: the guest's name and mobile, confirmed by OTP. */
async function toDetails(user: User) {
  const sheet = await toCart(user);
  await user.click(within(sheet).getByRole('button', { name: /Continue/ }));
  return sheet;
}

/** Name, mobile, OTP: the sixth digit confirms the guest and moves on to paying by itself. */
async function signIn(user: User) {
  await user.type(screen.getByLabelText('Your name'), 'Asha Rao');
  await pad(user, '9876543210');
  await user.click(screen.getByRole('button', { name: 'Send OTP' }));
  await screen.findByLabelText('OTP sent to ******3210');
  await pad(user, '123456');
  await screen.findByText(/Mobile \*\*\*\*\*\*3210 · confirmed/);
}

describe('the kiosk before ordering', () => {
  it('sends guests to the counter when its link has no secret', () => {
    renderScreen(<KioskScreen restaurantId="r1" />);

    expect(screen.getByText(/This kiosk is not set up/)).toBeInTheDocument();
    expect(api.getKioskMenu).not.toHaveBeenCalled();
  });

  it('sends guests to the counter when the server does not know the link', async () => {
    api.getKioskMenu.mockRejectedValue(new ApiClientError(404, 'Not found'));
    renderScreen(<KioskScreen restaurantId="r1" token="old" />);

    expect(await screen.findByText(/This kiosk is not set up/)).toBeInTheDocument();
  });

  it('takes no orders while its counter is closed', async () => {
    api.getKioskMenu.mockImplementation(() => reply(menu({ open: false })));
    renderScreen(<KioskScreen restaurantId="r1" token="t" />);

    expect(
      await screen.findByText(/This kiosk is not taking orders right now/),
    ).toBeInTheDocument();
  });

  it('welcomes guests with the restaurant and keeps the screen awake', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);

    const start = await screen.findByRole('button', { name: /Tap to order/ });
    expect(start).toHaveTextContent('Cafe Max · Saket');
    expect(start).toHaveTextContent('Pay by UPI or card');
    expect(api.getKioskMenu).toHaveBeenCalledWith('r1', 't');
    expect(wakeLock).toHaveBeenCalledWith('screen');

    await user.click(start);
    expect(screen.getByRole('heading', { name: 'What would you like today?' })).toBeInTheDocument();
  });
});

describe('the kiosk menu', () => {
  it('shows each category, and narrows the dishes to one category or to veg', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
    const dishes = within(screen.getByRole('region', { name: 'Dishes' }));

    expect(dishes.getAllByRole('listitem')).toHaveLength(3);
    expect(dishes.getByRole('heading', { name: 'All dishes' })).toBeInTheDocument();
    await user.click(
      within(screen.getByRole('navigation', { name: 'Categories' })).getByRole('button', {
        name: /Beverages/,
      }),
    );
    expect(dishes.getAllByRole('listitem')).toHaveLength(1);
    expect(dishes.getByText('Masala Chai')).toBeInTheDocument();
    expect(dishes.getByRole('heading', { name: 'Beverages' })).toBeInTheDocument();

    await user.click(
      within(screen.getByRole('navigation', { name: 'Categories' })).getByRole('button', {
        name: /All/,
      }),
    );
    await user.click(dishes.getByRole('button', { name: 'Veg' }));
    expect(dishes.queryByText('Omelette')).not.toBeInTheDocument();
    expect(dishes.getAllByRole('listitem')).toHaveLength(2);
  });

  it('sorts by price, low to high and back', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
    const names = () =>
      within(screen.getByRole('region', { name: 'Dishes' }))
        .getAllByRole('listitem')
        .map((card) => card.textContent);

    await user.click(screen.getByRole('button', { name: 'Sort by price, low to high' }));
    expect(names()[0]).toContain('Masala Chai');
    await user.click(screen.getByRole('button', { name: 'Sort by price, high to low' }));
    expect(names()[0]).toContain('Veg Sandwich');
  });

  it('adds a dish from its sheet and counts it on its tile and on the one checkout button', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));

    expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
    await user.click(tile('Masala Chai'));
    const sheet = screen.getByRole('dialog', { name: 'Masala Chai' });
    expect(sheet).toHaveTextContent('ready in about 10 min');
    await user.click(within(sheet).getByRole('button', { name: 'One more Masala Chai' }));
    await user.click(within(sheet).getByRole('button', { name: /Add to order.*₹60/ }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tile('Masala Chai')).toHaveTextContent('2 in order');
    const checkout = screen.getByRole('button', { name: /Checkout/ });
    expect(checkout).toBeEnabled();
    expect(checkout).toHaveTextContent('2 items');
    expect(checkout).toHaveTextContent('₹60');
    // One way on from the menu: no Cart button beside Checkout opening the same thing.
    expect(screen.queryByRole('button', { name: /Cart/ })).not.toBeInTheDocument();
  });

  it('adds a dish with its + and changes it right on its tile, no sheet needed', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));

    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tile('Masala Chai')).toHaveTextContent('1 in order');
    await user.click(screen.getByRole('button', { name: 'One more Masala Chai' }));
    expect(tile('Masala Chai')).toHaveTextContent('2 in order');
    expect(screen.getByRole('button', { name: /Checkout/ })).toHaveTextContent('₹60');

    await user.click(screen.getByRole('button', { name: 'One less Masala Chai' }));
    await user.click(screen.getByRole('button', { name: 'One less Masala Chai' }));
    expect(tile('Masala Chai')).not.toHaveTextContent('in order');
    expect(screen.getByRole('button', { name: 'Add Masala Chai' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
  });

  // The user, 2026-12-09: stopped while adding, not at checkout.
  it('stops at the stock the counter has, on the tile and on the number pad', async () => {
    api.getKioskMenu.mockImplementation(() =>
      reply(menu({ items: [sandwich, { ...chai, stock: 2 }, omelette] })),
    );
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));

    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));
    await user.click(screen.getByRole('button', { name: 'One more Masala Chai' }));
    await user.click(screen.getByRole('button', { name: 'One more Masala Chai' }));
    expect(
      await screen.findByText("Only 2 Masala Chai available. You can't add more."),
    ).toBeInTheDocument();
    expect(tile('Masala Chai')).toHaveTextContent('2 in order');

    await user.click(screen.getByRole('button', { name: 'Type how many Masala Chai' }));
    const ask = screen.getByRole('dialog', { name: 'How many Masala Chai?' });
    await pad(user, '5');
    expect(within(ask).getByRole('alert')).toHaveTextContent(
      "Only 2 Masala Chai available. You can't add more.",
    );
    expect(within(ask).getByRole('button', { name: 'Set quantity' })).toBeDisabled();
  });

  it('types how many on the number pad by tapping the count, as at the till', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));

    await user.click(screen.getByRole('button', { name: 'Type how many Masala Chai' }));
    const ask = screen.getByRole('dialog', { name: 'How many Masala Chai?' });
    await pad(user, '25');
    expect(within(ask).getByRole('alert')).toHaveTextContent('At most 20 at a time.');
    expect(within(ask).getByRole('button', { name: 'Set quantity' })).toBeDisabled();

    await user.click(within(ask).getByRole('button', { name: 'Delete' }));
    await user.click(within(ask).getByRole('button', { name: 'Delete' }));
    await pad(user, '12');
    await user.click(within(ask).getByRole('button', { name: 'Set quantity' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tile('Masala Chai')).toHaveTextContent('12 in order');
    expect(screen.getByRole('button', { name: /Checkout/ })).toHaveTextContent('₹360');
  });

  it('leaves the count as it was when the number pad is cancelled', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
    await user.click(screen.getByRole('button', { name: 'Add Masala Chai' }));

    await user.click(screen.getByRole('button', { name: 'Type how many Masala Chai' }));
    await pad(user, '7');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tile('Masala Chai')).toHaveTextContent('1 in order');
  });

  it('takes a dish off from its sheet', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await toCart(user);
    await user.click(screen.getByRole('button', { name: 'Back to menu' }));

    await user.click(tile('Veg Sandwich'));
    const sheet = screen.getByRole('dialog', { name: 'Veg Sandwich' });
    await user.click(within(sheet).getByRole('button', { name: 'One less Veg Sandwich' }));
    await user.click(within(sheet).getByRole('button', { name: 'One less Veg Sandwich' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove from order' }));

    expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
  });

  it('tells the guest when a dish in the order came off the menu', async () => {
    const { queryClient, user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await toCart(user);

    api.getKioskMenu.mockImplementation(() => reply(menu({ items: [chai, omelette] })));
    await act(() => queryClient.refetchQueries({ queryKey: ['kiosk-menu'] }));

    expect(
      await screen.findByRole('button', {
        name: /Veg Sandwich is no longer available and came off your order/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
  });
});

describe('the kiosk order, in three steps', () => {
  it('lists the order and what to pay, GST included', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toCart(user);

    expect(within(sheet).getByText('Veg Sandwich')).toBeInTheDocument();
    expect(within(sheet).getByText('₹100 each')).toBeInTheDocument();
    expect(within(sheet).getByText('To pay').parentElement).toHaveTextContent('₹200');
    expect(sheet).toHaveTextContent('Includes GST. Pay here by UPI or card');
    // Nothing to fill in yet: the guest's details come next.
    expect(within(sheet).queryByLabelText('Mobile number')).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /Pay by/ })).not.toBeInTheDocument();
  });

  it('suggests dishes that go with the order, each added with one tap', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toCart(user);
    const extras = within(within(sheet).getByRole('region', { name: 'Goes well with' }));

    expect(extras.queryByText('Veg Sandwich')).not.toBeInTheDocument();
    await user.click(extras.getByRole('button', { name: 'Add Masala Chai' }));

    expect(within(sheet).getByText('₹30 each')).toBeInTheDocument();
    expect(within(sheet).getByText('To pay').parentElement).toHaveTextContent('₹230');
    expect(extras.queryByText('Masala Chai')).not.toBeInTheDocument();
  });

  it('asks for the guest’s details, then goes on to paying by itself once the OTP is in', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toCart(user);

    await user.click(within(sheet).getByRole('button', { name: /Continue/ }));
    expect(within(sheet).getByRole('heading', { name: 'Your details' })).toBeInTheDocument();
    await signIn(user);

    // The sixth digit of the OTP moved on: the number is asked for once, and no extra tap.
    const paying = within(sheet).getByRole('heading', { name: 'How would you like to pay?' });
    expect(paying).toBeInTheDocument();
    expect(within(sheet).queryByLabelText('Mobile number')).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Pay by UPI' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Pay by card' })).toBeInTheDocument();

    // Back to the order and on again: a guest already confirmed goes straight to paying.
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await user.click(within(sheet).getByRole('button', { name: /Continue/ }));
    expect(
      within(sheet).getByRole('heading', { name: 'How would you like to pay?' }),
    ).toBeInTheDocument();

    // Change: another mobile, confirmed afresh.
    await user.click(within(sheet).getByRole('button', { name: 'Change' }));
    expect(within(sheet).getByRole('button', { name: 'Send OTP' })).toBeInTheDocument();
  });

  it('offers only the ways this kiosk takes payment', async () => {
    api.getKioskMenu.mockImplementation(() => reply(menu({ payWith: ['CARD'] })));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    expect(within(sheet).getByRole('button', { name: 'Pay by card' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Pay by UPI' })).not.toBeInTheDocument();
  });

  it('takes the mobile on the number pad: ten digits at most, delete and clear', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await toDetails(user);
    const mobile = screen.getByLabelText('Mobile number');

    await pad(user, '98765432109');
    expect(mobile).toHaveValue('9876543210');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mobile).toHaveValue('987654321');
    expect(screen.getByRole('button', { name: 'Send OTP' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(mobile).toHaveValue('');
  });

  it('will not send an OTP to a number that cannot be an Indian mobile', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await toDetails(user);

    await user.type(screen.getByLabelText('Your name'), 'Asha');
    await pad(user, '1234567890');

    expect(screen.getByRole('button', { name: 'Send OTP' })).toBeDisabled();
  });

  it('confirms the guest with the OTP and brings an employee’s discount', async () => {
    api.getQrGuestDiscount.mockImplementation(() => reply({ discountPercent: 10 }));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);

    await signIn(user);

    expect(api.sendQrGuestOtp).toHaveBeenCalledWith('r1', 't', {
      mobile: '9876543210',
      name: 'Asha Rao',
    });
    expect(api.verifyQrGuestOtp).toHaveBeenCalledWith('r1', 't', {
      mobile: '9876543210',
      otp: '123456',
    });
    expect(api.getQrGuestDiscount).toHaveBeenCalledWith('r1', 't', 'guest-token');
    expect(sheet).toHaveTextContent('· 10% staff discount applied');
    expect(within(sheet).getByText('Staff discount').parentElement).toHaveTextContent('−₹19.05');
    // 171.43 + 8.58 GST = 180.01: any paise round up, to 181.
    expect(within(sheet).getByText('To pay').parentElement).toHaveTextContent('₹181');
  });

  it('shows a wrong OTP and lets the guest change the number', async () => {
    api.verifyQrGuestOtp.mockRejectedValue(new ApiClientError(400, 'The OTP is not correct.'));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    await toDetails(user);

    await user.type(screen.getByLabelText('Your name'), 'Asha');
    await pad(user, '9876543210');
    await user.click(screen.getByRole('button', { name: 'Send OTP' }));
    await screen.findByLabelText('OTP sent to ******3210');
    await pad(user, '000000');

    expect(await screen.findByRole('alert')).toHaveTextContent('The OTP is not correct.');
    await user.click(screen.getByRole('button', { name: 'Change number' }));
    expect(screen.queryByLabelText(/OTP sent to/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send OTP' })).toBeEnabled();
  });

  describe('with a clock', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('lets the OTP be sent again only after a minute', async () => {
      // The clock moves on its own too, so taps and the screen's own waits still work.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      await toDetails(user);
      await user.type(screen.getByLabelText('Your name'), 'Asha');
      await pad(user, '9876543210');
      await user.click(screen.getByRole('button', { name: 'Send OTP' }));

      expect(await screen.findByRole('button', { name: /Resend OTP in \d+s/ })).toBeDisabled();
      // One second at a time: each tick of the countdown sets the next.
      for (let second = 0; second < 61; second += 1) {
        await act(() => vi.advanceTimersByTimeAsync(1000));
      }
      await user.click(screen.getByRole('button', { name: 'Resend OTP' }));

      expect(api.sendQrGuestOtp).toHaveBeenCalledTimes(2);
    });

    it('asks whether anyone is still there, then starts over and forgets the order', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
      await user.click(tile('Masala Chai'));
      await user.click(screen.getByRole('button', { name: /Add to order/ }));

      await act(() => vi.advanceTimersByTimeAsync(61_000));
      const ask = screen.getByRole('alertdialog');
      expect(ask).toHaveTextContent('Still ordering?');
      expect(ask).toHaveTextContent(/The kiosk starts over in 1[3-5] seconds/);

      // Any tap means someone is there.
      await user.click(within(ask).getByRole('button', { name: /still here/ }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(76_000));
      expect(screen.getByRole('button', { name: /Tap to order/ })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Tap to order/ }));
      expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
    });

    it('does not start over while a payment is being started', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let started: ((value: Awaited<ReturnType<typeof reply<QrOrderView>>>) => void) | undefined;
      api.createKioskPaidOrder.mockImplementation(
        () =>
          new Promise((resolve) => {
            started = resolve;
          }),
      );
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      const sheet = await toDetails(user);
      await signIn(user);
      await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

      // The server is slow to start the payment; the guest is waiting, not gone.
      await act(() => vi.advanceTimersByTimeAsync(80_000));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Tap to order/ })).not.toBeInTheDocument();

      await act(async () => started?.(await reply(order())));
      expect(await screen.findByText('Scan to pay by UPI')).toBeInTheDocument();
    });
  });
});

describe('paying at the kiosk', () => {
  it('starts a UPI payment with the order and shows its QR and amount', async () => {
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    expect(api.createKioskPaidOrder).toHaveBeenCalledWith('r1', 't', {
      clientOrderId: expect.any(String) as string,
      guestToken: 'guest-token',
      lines: [{ menuId: 'm1', quantity: 2 }],
      method: 'UPI',
    });
    expect(await screen.findByText('Scan to pay by UPI')).toBeInTheDocument();
    expect(screen.getByText('₹200')).toBeInTheDocument();
    expect(await screen.findByAltText('QR code to pay ₹200 by UPI')).toHaveAttribute(
      'src',
      'data:image/png;base64,QR',
    );
    const QRCode = (await import('qrcode')).default;
    expect(QRCode.toDataURL).toHaveBeenCalledWith('upi://pay?am=200', expect.any(Object));
    expect(screen.getByText(/Waiting for payment · [23]:\d\d/)).toBeInTheDocument();
  });

  it('points the QR at the guest’s own phone when Razorpay’s checkout takes the payment there', async () => {
    api.createKioskPaidOrder.mockImplementation(() =>
      reply(
        order({
          checkout: {
            amount: 20_000,
            currency: 'INR',
            keyId: 'rzp_test_key',
            name: 'Cafe Max',
            orderId: 'order_rzp_1',
            prefill: { contact: '9876543210', name: 'Asha Rao' },
          },
          paymentUrl: null,
        }),
      ),
    );
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    expect(await screen.findByAltText('QR code to pay ₹200 by UPI')).toBeInTheDocument();
    const QRCode = (await import('qrcode')).default;
    expect(QRCode.toDataURL).toHaveBeenCalledWith(
      'http://10.0.0.5:3000/fandb/order/r1?key=key-1&order=abcdef123456&token=t',
      expect.any(Object),
    );
    expect(screen.getByText('Scan the code with your phone’s camera')).toBeInTheDocument();
    expect(screen.getByText('Your name and number are already filled in')).toBeInTheDocument();
  });

  it('checks every 5 s for 30 s, then every 10 s, and gives the payment up after 3 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.cancelGuestOrder.mockImplementation(() => reply(order({ status: 'CLOSED' })));
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      const sheet = await toDetails(user);
      await signIn(user);
      await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));
      await screen.findByText('Scan to pay by UPI');
      const checks = () => api.getQrOrder.mock.calls.length;
      const first = checks();

      // At 5, 10, 15, 20 and 25 s.
      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(checks() - first).toBe(5);
      // At 30, 40 and 50 s.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(checks() - first).toBe(8);

      await act(() => vi.advanceTimersByTimeAsync(119_000));
      expect(api.cancelGuestOrder).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(2_000));

      expect(api.cancelGuestOrder).toHaveBeenCalledWith('abcdef123456', 'key-1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries giving the payment up again when that fails, then starts over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.cancelGuestOrder
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(() => reply(order({ status: 'CLOSED' })));
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      const sheet = await toDetails(user);
      await signIn(user);
      await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));
      await screen.findByText('Scan to pay by UPI');

      await act(() => vi.advanceTimersByTimeAsync(181_000));
      expect(api.cancelGuestOrder).toHaveBeenCalledTimes(1);
      // The countdown does not stop at the failure: it asks again a few seconds later.
      await act(() => vi.advanceTimersByTimeAsync(6_000));

      expect(api.cancelGuestOrder).toHaveBeenCalledTimes(2);
      expect(await screen.findByRole('button', { name: /Tap to order/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts over and forgets the guest when a payment is left for 3 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.cancelGuestOrder.mockImplementation(() => reply(order({ status: 'CLOSED' })));
      const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
      const sheet = await toDetails(user);
      await signIn(user);
      await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));
      await screen.findByText('Scan to pay by UPI');

      await act(() => vi.advanceTimersByTimeAsync(181_000));

      // Nobody paid for 3 minutes, so the guest has gone: the next one must not order as them.
      await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
      expect(screen.getByRole('button', { name: /Checkout/ })).toBeDisabled();
      await user.click(tile('Masala Chai'));
      await user.click(screen.getByRole('button', { name: /Add to order/ }));
      await user.click(screen.getByRole('button', { name: /Checkout/ }));
      await user.click(screen.getByRole('button', { name: /Continue/ }));
      expect(screen.getByRole('button', { name: 'Send OTP' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for the card machine when paying by card', async () => {
    api.createKioskPaidOrder.mockImplementation(() => reply(order({ paymentUrl: null })));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by card' }));

    expect(await screen.findByText('Pay on the card machine')).toBeInTheDocument();
    expect(api.createKioskPaidOrder).toHaveBeenCalledWith(
      'r1',
      't',
      expect.objectContaining({ method: 'CARD' }),
    );
  });

  it('says Starting… only on the way the guest picked; the other waits, unclickable', async () => {
    api.createKioskPaidOrder.mockImplementation(() => new Promise(() => {}));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);
    const card = within(sheet).getByRole('button', { name: 'Pay by card' });
    const upi = within(sheet).getByRole('button', { name: 'Pay by UPI' });

    await user.click(card);

    expect(card).toHaveTextContent('Starting…');
    expect(upi).not.toHaveTextContent('Starting…');
    expect(upi).toHaveTextContent('Scan a QR with your phone');
    // One payment at a time.
    expect(upi).toBeDisabled();
  });

  it('shows why a payment could not start, back on the order', async () => {
    api.createKioskPaidOrder.mockRejectedValue(new ApiClientError(409, 'The counter is closed.'));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    expect(await within(sheet).findByRole('alert')).toHaveTextContent('The counter is closed.');
  });

  it('hands over the order number, the take-away QR and the dishes once paid', async () => {
    api.getQrOrder.mockImplementation(() =>
      reply(
        order({
          kitchenStatus: 'PLACED',
          lines: [{ amount: 200, itemName: 'Veg Sandwich', quantity: 2 }],
          status: 'BILLED',
        }),
      ),
    );
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    expect(await screen.findByText('K-42')).toBeInTheDocument();
    expect(screen.getByText('Paid · ₹200 by UPI')).toBeInTheDocument();
    expect(screen.getByText('Invoice INV-9')).toBeInTheDocument();
    expect(screen.getByText('2 × Veg Sandwich')).toBeInTheDocument();
    expect(await screen.findByAltText('QR code to take your order with you')).toBeInTheDocument();
    const QRCode = (await import('qrcode')).default;
    expect(QRCode.toDataURL).toHaveBeenCalledWith(
      'http://10.0.0.5:3000/fandb/order/r1?key=key-1&order=abcdef123456&token=t',
      expect.any(Object),
    );

    // Done: ready for the next guest, who is not signed in as this one.
    await user.click(screen.getByRole('button', { name: /Done · next order in \d+s/ }));
    await user.click(await screen.findByRole('button', { name: /Tap to order/ }));
    await user.click(tile('Masala Chai'));
    await user.click(screen.getByRole('button', { name: /Add to order/ }));
    await user.click(screen.getByRole('button', { name: /Checkout/ }));
    await user.click(screen.getByRole('button', { name: /Continue/ }));
    expect(screen.getByRole('button', { name: 'Send OTP' })).toBeInTheDocument();
  });

  it('gives a payment up on Cancel and says nothing was charged', async () => {
    api.cancelGuestOrder.mockImplementation(() => reply(order({ status: 'CLOSED' })));
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);
    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    await user.click(await screen.findByRole('button', { name: 'Cancel payment' }));

    expect(api.cancelGuestOrder).toHaveBeenCalledWith('abcdef123456', 'key-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Payment cancelled. Nothing was charged.',
    );
    expect(screen.getByRole('dialog', { name: 'Your order' })).toBeInTheDocument();
    // The guest is still there to try again, so they stay confirmed, one tap from paying.
    expect(screen.getByText(/Mobile \*\*\*\*\*\*3210 · confirmed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay by UPI' })).toBeInTheDocument();
  });

  it('says to ask for a refund when it was paid but could not be placed', async () => {
    api.getQrOrder.mockImplementation(() =>
      reply(order({ message: 'Veg Sandwich sold out.', status: 'PAID_NOT_BILLED' })),
    );
    const { user } = renderScreen(<KioskScreen restaurantId="r1" token="t" />);
    const sheet = await toDetails(user);
    await signIn(user);

    await user.click(within(sheet).getByRole('button', { name: 'Pay by UPI' }));

    expect(await screen.findByText('Payment received, order not placed')).toBeInTheDocument();
    expect(
      screen.getByText('Veg Sandwich sold out. Amount: ₹200. Reference: ABCDEF12.'),
    ).toBeInTheDocument();
  });
});
