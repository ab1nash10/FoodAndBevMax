import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import type * as LocationModule from '@/components/location-context';
import { renderScreen, reply } from '@/test/harness';
import { signedIn } from '@/test/auth';
import { at, router } from '@/test/next-navigation';
import { ThemeProvider } from '@/components/theme-provider';
import { AdminShell } from './admin-shell';

// The stand-ins, with a way to sign the user out or hold the locations for one test.
const override = vi.hoisted(() => ({
  auth: {},
  location: {},
}));

vi.mock('next/navigation', () => import('@/test/next-navigation'));
// Whether a link's page is still on its way (Next's useLinkStatus): set per test.
const linkStatus = vi.hoisted(() => ({ pending: false }));
vi.mock('next/link', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLinkStatus: () => ({ pending: linkStatus.pending }),
}));
vi.mock('@/components/auth-provider', async () => {
  const auth = await import('@/test/auth');
  return { ...auth, useAuth: () => ({ ...auth.useAuth(), ...override.auth }) };
});
vi.mock('@/components/location-context', async () => {
  const location = await import('@/test/location');
  // The stand-in leaves out the label helpers; the real ones need nothing from the provider.
  const { formatGlobalLocationLabel, getLocationTitle } = await vi.importActual<
    typeof LocationModule
  >('@/components/location-context');
  return {
    ...location,
    formatGlobalLocationLabel,
    getLocationTitle,
    useLocationContext: () => ({ ...location.useLocationContext(), ...override.location }),
  };
});
// The API calls the screen makes, each a typed stand-in.
type OrganizationApi = typeof ApiModule.organizationApi;
const organizationApi = vi.hoisted(() => ({
  getDashboardNavCounts: vi.fn<OrganizationApi['getDashboardNavCounts']>(),
  endPosShift: vi.fn<OrganizationApi['endPosShift']>(),
  listMyPosShifts: vi.fn<OrganizationApi['listMyPosShifts']>(),
  listPosCounters: vi.fn<OrganizationApi['listPosCounters']>(),
}));
type UserApi = typeof ApiModule.userApi;
const userApi = vi.hoisted(() => ({
  getMyPreferences: vi.fn<UserApi['getMyPreferences']>(),
  updateMyPreferences: vi.fn<UserApi['updateMyPreferences']>(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi,
  userApi,
}));

const logout = vi.fn(() => Promise.resolve());

const renderShell = () =>
  renderScreen(
    <ThemeProvider>
      <AdminShell>
        <h1>Items page</h1>
      </AdminShell>
    </ThemeProvider>,
  );

const modules = () =>
  within(screen.getByRole('navigation', { name: 'Modules' }))
    .getAllByRole('link')
    .map((link) => link.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  linkStatus.pending = false;
  override.auth = { logout };
  override.location = {};
  at('/masters/items');
  signedIn(['ITEM_VIEW', 'ITEM_CATEGORY_VIEW', 'USER_VIEW'], ['Store Manager']);
  userApi.getMyPreferences.mockReturnValue(
    reply({ defaultLocationId: 'h-ppg', startPage: null, theme: null }),
  );
  organizationApi.getDashboardNavCounts.mockReturnValue(
    reply({ grns: 3, productions: 0, transfers: 0 }),
  );
  organizationApi.listMyPosShifts.mockReturnValue(reply([]));
  window.localStorage.removeItem('aahar.pos.tillKey');
  window.localStorage.removeItem('aahar.pos.counter');
});

describe('the portal shell', () => {
  it('shows the page with only the modules the user may open', () => {
    renderShell();

    expect(screen.getByRole('heading', { name: 'Items page' })).toBeInTheDocument();
    expect(modules()).toEqual(['Dashboard', 'Item & menu', 'Access']);
    const pills = within(screen.getByRole('navigation', { name: 'Modules' }));
    expect(pills.getByRole('link', { current: 'page' })).toHaveTextContent('Item & menu');
  });

  it('keeps the menus from being selected or copied like page text', async () => {
    const { user } = renderShell();

    expect(screen.getByRole('banner')).toHaveClass('select-none');
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(screen.getByRole('complementary')).toHaveClass('select-none');
    expect(screen.getByRole('heading', { name: 'Items page' }).closest('.select-none')).toBeNull();
  });

  it('gives a POS screen a back arrow to the tiles and its own buttons, with no menus or tabs', () => {
    at('/pos/billing');
    signedIn(['POS_ORDER_CREATE', 'POS_ORDER_HISTORY'], ['POS Operator']);
    renderShell();

    expect(screen.getByRole('link', { name: 'Back to POS home' })).toHaveAttribute('href', '/pos');
    expect(screen.getByRole('banner')).toHaveTextContent('POS |');
    expect(screen.queryByRole('navigation', { name: 'Modules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'POS pages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('heads the tiles with the menu button, which has the other modules', async () => {
    at('/pos');
    signedIn(['POS_ORDER_CREATE', 'ITEM_VIEW'], ['POS Operator', 'Store Supervisor']);
    const { user } = renderShell();

    expect(screen.queryByRole('link', { name: 'Back to POS home' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All modules' }));
    const menu = within(screen.getByRole('complementary'));
    expect(menu.getByText(/item & menu/i)).toBeInTheDocument();
  });

  it('heads the tiles with the menu button, which gives a POS Operator no other module', async () => {
    at('/pos');
    signedIn(['POS_ORDER_CREATE', 'ITEM_VIEW'], ['POS Operator']);
    const { user } = renderShell();

    expect(screen.queryByRole('link', { name: 'Back to POS home' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All modules' }));
    const menu = within(screen.getByRole('complementary'));
    expect(menu.queryByText(/item & menu/i)).not.toBeInTheDocument();
  });

  it('keeps the menus and tabs outside POS', () => {
    renderShell();

    expect(screen.getByRole('navigation', { name: 'Modules' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All modules' })).not.toBeInTheDocument();
  });

  it('gives a steward’s phone screen the whole phone: no top bar', () => {
    signedIn(['ORDER_DELIVER'], ['Delivery Operator']);
    at('/deliveries');
    renderShell();

    expect(screen.getByRole('heading', { name: 'Items page' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Modules' })).toBeNull();
  });

  it('answers a menu click at once: the page gives way to the loading shape', () => {
    // A module or page link whose page has not arrived yet (dev mode, or not prefetched).
    linkStatus.pending = true;
    renderShell();

    const main = within(screen.getByRole('main'));
    expect(main.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(main.queryByRole('heading', { name: 'Items page' })).not.toBeInTheDocument();
  });

  it('gives the module pill back when the page it was clicked for never opens', async () => {
    const { rerender, user } = renderShell();
    // A new element each time, so the shell renders again and reads the links' status.
    const shell = () => (
      <ThemeProvider>
        <AdminShell>
          <h1>Items page</h1>
        </AdminShell>
      </ThemeProvider>
    );
    const pills = within(screen.getByRole('navigation', { name: 'Modules' }));

    await user.click(pills.getByRole('link', { name: 'Access' }));
    // Chosen at once, before its page arrives.
    expect(pills.getByRole('link', { name: 'Access' })).toHaveAttribute('data-chosen');

    // Its page starts loading, then the navigation is dropped (another click, Back, a failed
    // load): the address never changed, so the module shown is still the one chosen.
    linkStatus.pending = true;
    rerender(shell());
    linkStatus.pending = false;
    rerender(shell());

    expect(pills.getByRole('link', { name: 'Access' })).not.toHaveAttribute('data-chosen');
    expect(pills.getByRole('link', { name: 'Item & menu' })).toHaveAttribute('data-chosen');
  });

  it('shows the right module after Back from a page that opened at once (prefetched)', async () => {
    const { user } = renderShell();
    const pills = within(screen.getByRole('navigation', { name: 'Modules' }));

    // Prefetched: the page opens with no loading in between, so no link ever reports pending.
    await user.click(pills.getByRole('link', { name: 'Access' }));
    act(() => at('/users'));
    expect(pills.getByRole('link', { name: 'Access' })).toHaveAttribute('data-chosen');

    act(() => at('/masters/items'));

    expect(pills.getByRole('link', { name: 'Item & menu' })).toHaveAttribute('data-chosen');
    expect(pills.getByRole('link', { name: 'Access' })).not.toHaveAttribute('data-chosen');
  });

  it('leaves the page up when no menu link is waiting (a prefetched page opens at once)', () => {
    renderShell();

    const main = within(screen.getByRole('main'));
    expect(main.getByRole('heading', { name: 'Items page' })).toBeInTheDocument();
    expect(main.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
  });

  it('lists the current module’s pages as tabs', () => {
    renderShell();

    const tabs = within(screen.getByRole('navigation', { name: 'Item & menu pages' }));
    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Item categories',
      'Items',
    ]);
    expect(tabs.getByRole('link', { name: 'Items' })).toHaveAttribute('aria-current', 'page');
  });

  it('adds the work waiting in a module to its pill', async () => {
    signedIn(['GRN_VIEW']);
    at('/inventory/erp-grns');
    renderShell();

    const pills = within(screen.getByRole('navigation', { name: 'Modules' }));
    expect(await pills.findByRole('link', { name: /Store\s*3\s*waiting/ })).toBeInTheDocument();
  });

  it('sends a user away from a page they may not open, without showing it', async () => {
    at('/masters/employees');
    renderShell();

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/forbidden'));
    expect(screen.queryByRole('heading', { name: 'Items page' })).not.toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign in', async () => {
    override.auth = { currentUser: null, isAuthenticated: false };
    renderShell();

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/auth/login'));
    expect(screen.queryByRole('heading', { name: 'Items page' })).not.toBeInTheDocument();
  });

  it('leaves an ended session to the sign-in redirect that says why (an idle hour)', async () => {
    override.auth = {
      currentUser: null,
      isAuthenticated: false,
      sessionNotice: 'You were signed out after an hour without activity. Please login again.',
    };
    renderShell();

    await act(() => Promise.resolve());
    expect(router.replace).not.toHaveBeenCalledWith('/auth/login');
    expect(screen.queryByRole('heading', { name: 'Items page' })).not.toBeInTheDocument();
  });

  it('offers a retry when the user’s locations cannot be loaded', async () => {
    const retryLocations = vi.fn();
    override.location = { isLoadingLocations: true, locationsFailed: true, retryLocations };
    const { user } = renderShell();

    expect(screen.getByText('Could not load your locations')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Items page' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retryLocations).toHaveBeenCalled();
  });

  it('logs out straight away when no POS shift is open', async () => {
    const { user } = renderShell();

    await user.click(screen.getAllByRole('menuitem', { name: 'Log out' })[0]!);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/auth/login'));
    expect(logout).toHaveBeenCalled();
  });

  it('logs out from the button on the POS home bar, asking about an open shift first', async () => {
    at('/pos');
    signedIn(['POS_ORDER_CREATE'], ['POS Operator']);
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Log out' }));

    expect(await screen.findByRole('dialog', { name: 'Logout confirmation' })).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  const openShift = {
    counterName: 'Counter 2',
    hasTill: true,
    id: 'shift-1',
    openedAt: new Date().toISOString(),
    restaurantName: 'Cafe Max',
  };
  const askToLogOut = async () => {
    const { user } = renderShell();
    await user.click(screen.getAllByRole('menuitem', { name: 'Log out' })[0]!);
    const dialog = within(await screen.findByRole('dialog', { name: 'Logout confirmation' }));
    return { dialog, user };
  };

  // The user, 2026-12-24: no log out until their shift is ended or closed for the day.
  it('offers no way out that leaves the user’s own shift open', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    organizationApi.endPosShift.mockReturnValue(reply({} as never));
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    const { dialog, user } = await askToLogOut();

    expect(dialog.queryByRole('button', { name: /leave the shift open/ })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'End current shift and handover' }));
    expect(logout).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(organizationApi.endPosShift).toHaveBeenCalledWith(
      'shift-1',
      { handover: true },
      'till_k',
    );
  });

  it('stays signed in when the shift could not be ended', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    organizationApi.endPosShift.mockRejectedValue(new Error('Failed to fetch'));
    const { dialog, user } = await askToLogOut();

    await user.click(dialog.getByRole('button', { name: 'End current shift and handover' }));
    await user.click(dialog.getByRole('button', { name: 'OK' }));

    expect(await screen.findByText('Shift was not ended')).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  // The user, 2026-12-29: one plain question each, no cash count and no stock sheet.
  it('asks only whether they are sure', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    const { dialog, user } = await askToLogOut();

    await user.click(dialog.getByRole('button', { name: 'End current shift and handover' }));
    expect(
      dialog.getByText('Are you sure you want to log out from this session?'),
    ).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await user.click(dialog.getByRole('button', { name: 'Close shift for the day' }));
    expect(
      dialog.getByText('Are you sure you want to close the shift for the day?'),
    ).toBeInTheDocument();
    expect(dialog.queryByRole('table')).not.toBeInTheDocument();
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('closes the shift for the day without asking for a cash count, and logs out', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    organizationApi.endPosShift.mockReturnValue(reply({} as never));
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    const { dialog, user } = await askToLogOut();

    await user.click(dialog.getByRole('button', { name: 'Close shift for the day' }));
    await user.click(dialog.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(logout).toHaveBeenCalled());
    // With the till's key: the tiles' screen and the pages outside the POS send none by themselves.
    expect(organizationApi.endPosShift).toHaveBeenCalledWith(
      'shift-1',
      { handover: false },
      'till_k',
    );
  });

  // The user, 2026-12-24: signed in as an admin on a till whose shift another cashier opened.
  const tillCounters = [
    { id: 'c-1', restaurant: { restaurantName: 'Cafe Max' }, shift: { open: null } },
    {
      counterName: 'Counter 2',
      id: 'c-2',
      restaurant: { restaurantName: 'First' },
      shift: {
        open: { id: 'shift-2', openedAt: new Date().toISOString(), openedByName: 'Kalinga' },
      },
    },
  ] as never;

  it('asks an admin about the shift another cashier has open on this till', async () => {
    signedIn(['ITEM_VIEW', 'POS_DAY_CLOSE']);
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    window.localStorage.setItem('aahar.pos.counter', 'c-2');
    organizationApi.listPosCounters.mockReturnValue(reply(tillCounters));
    organizationApi.endPosShift.mockReturnValue(reply({} as never));
    const { dialog, user } = await askToLogOut();

    expect(organizationApi.listPosCounters).toHaveBeenCalledWith('till_k');
    expect(dialog.getByText('The open shift at First is Kalinga’s.')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close shift for the day' }));
    await user.click(dialog.getByRole('button', { name: 'OK' }));

    await waitFor(() =>
      expect(organizationApi.endPosShift).toHaveBeenCalledWith(
        'shift-2',
        { handover: false },
        'till_k',
      ),
    );
  });

  it('never asks a cashier about another’s shift, which they may not end', async () => {
    signedIn(['ITEM_VIEW', 'POS_SHIFT_MANAGE']);
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    window.localStorage.setItem('aahar.pos.counter', 'c-2');
    organizationApi.listPosCounters.mockReturnValue(reply(tillCounters));
    const { user } = renderShell();

    await user.click(screen.getAllByRole('menuitem', { name: 'Log out' })[0]!);

    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(organizationApi.listPosCounters).not.toHaveBeenCalled();
  });

  // The user, 2026-12-27: leaving a shift open is never a choice, whoever's it is.
  it('offers an admin no way to log out leaving another cashier’s shift open', async () => {
    signedIn(['ITEM_VIEW', 'POS_DAY_CLOSE']);
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    window.localStorage.setItem('aahar.pos.counter', 'c-2');
    organizationApi.listPosCounters.mockReturnValue(reply(tillCounters));
    const { dialog } = await askToLogOut();

    expect(dialog.queryByRole('button', { name: /leave the shift open/ })).not.toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  it('sends a user whose shift no till can end to an admin, not out with it open', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([{ ...openShift, hasTill: false }]));
    const { dialog } = await askToLogOut();

    expect(dialog.getByRole('button', { name: 'End current shift and handover' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Close shift for the day' })).toBeDisabled();
    expect(
      dialog.getByText(/Ask an admin to end it under POS & payment machines/),
    ).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: /leave the shift open/ })).not.toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  // The user, 2026-12-29: one operator with shifts at several restaurants of their till.
  it('asks which restaurant’s shift to end, and logs out after the last', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(
      reply([openShift, { ...openShift, id: 'shift-2', restaurantName: 'First' }]),
    );
    organizationApi.endPosShift.mockReturnValue(reply({} as never));
    window.localStorage.setItem('aahar.pos.tillKey', 'till_k');
    const { dialog, user } = await askToLogOut();

    expect(dialog.getByText(/shifts open at 2 restaurants/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close shift for the day at First' }));
    expect(
      dialog.getByText('Are you sure you want to close the shift at First for the day?'),
    ).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'OK' }));
    expect(organizationApi.endPosShift).toHaveBeenLastCalledWith(
      'shift-2',
      { handover: false },
      'till_k',
    );

    // Cafe Max's is still open: still signed in, asked about that one alone.
    expect(await dialog.findByText(/Your shift at Cafe Max is still open/)).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'End current shift and handover' }));
    await user.click(dialog.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(organizationApi.endPosShift).toHaveBeenLastCalledWith(
      'shift-1',
      { handover: true },
      'till_k',
    );
  });

  it('Cancel goes back to the choices', async () => {
    organizationApi.listMyPosShifts.mockReturnValue(reply([openShift]));
    const { dialog, user } = await askToLogOut();

    await user.click(dialog.getByRole('button', { name: 'End current shift and handover' }));
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));

    expect(
      dialog.getByRole('button', { name: 'End current shift and handover' }),
    ).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  it('logs out even when the shift check fails', async () => {
    organizationApi.listMyPosShifts.mockRejectedValue(new Error('Failed to fetch'));
    const { user } = renderShell();

    await user.click(screen.getAllByRole('menuitem', { name: 'Log out' })[0]!);

    await waitFor(() => expect(logout).toHaveBeenCalled());
  });

  it('opens the full menu on small screens and closes it with Esc', async () => {
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(screen.getAllByRole('navigation', { name: 'Modules' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Item & menu' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    await user.keyboard('{Escape}');
    expect(screen.getAllByRole('navigation', { name: 'Modules' })).toHaveLength(1);
  });

  it('opens search from the top bar', async () => {
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(screen.getByRole('dialog', { name: 'Search and commands' })).toBeInTheDocument();
  });

  it('opens Preferences from the account menu', async () => {
    const { user } = renderShell();

    await user.click(screen.getAllByRole('menuitem', { name: 'Preferences' })[0]!);

    expect(await screen.findByRole('dialog', { name: 'Preferences' })).toBeInTheDocument();
  });
});
