import type { MultiRestaurantQr, Restaurant } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as LocationModule from '@/components/location-context';
import type * as ApiModule from '@/lib/api';
import { downloadQrZip } from '@/lib/qr-download';
import { signedIn } from '@/test/auth';
import { page, renderScreen, reply } from '@/test/harness';
import { atLocation, ppg } from '@/test/location';
import { at } from '@/test/next-navigation';
import { MultiRestaurantQrPageClient } from './multi-restaurant-qr-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', async (importOriginal) => ({
  ...(await importOriginal<typeof LocationModule>()),
  ...(await import('@/test/location')),
}));
vi.mock('@/lib/qr-download', () => ({ downloadQrZip: vi.fn(() => Promise.resolve()) }));
// jsdom has no canvas to draw a QR on.
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,QR')) },
}));
type Client = typeof ApiModule.organizationApi;

const api = vi.hoisted(() => ({
  createMultiRestaurantQr: vi.fn<Client['createMultiRestaurantQr']>(),
  listMultiRestaurantQrs: vi.fn<Client['listMultiRestaurantQrs']>(),
  listRestaurants: vi.fn<Client['listRestaurants']>(),
  updateMultiRestaurantQr: vi.fn<Client['updateMultiRestaurantQr']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const court: MultiRestaurantQr = {
  createdAt: '2026-12-23T05:00:00Z',
  hospital: ppg,
  hospitalId: ppg.id,
  id: 'mq-1',
  isActive: true,
  name: 'Food court',
  restaurantIds: ['cafe', 'juice'],
  restaurants: [
    { id: 'cafe', isActive: true, restaurantName: 'Cafe Max' },
    { id: 'juice', isActive: true, restaurantName: 'Juice Bar' },
  ],
  updatedAt: '2026-12-23T05:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  at('/masters/multi-restaurant-qr');
  atLocation(ppg);
  signedIn(['RESTAURANT_VIEW', 'RESTAURANT_UPDATE']);
  api.listMultiRestaurantQrs.mockImplementation(() => page([court]));
  api.listRestaurants.mockImplementation(() =>
    page([
      { id: 'cafe', restaurantName: 'Cafe Max' },
      { id: 'juice', restaurantName: 'Juice Bar' },
      { id: 'pizza', restaurantName: 'Pizza Place' },
    ] as Restaurant[]),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({ json: () => Promise.resolve({ origin: 'https://aahar.test' }), ok: true }),
    ),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe('Multi-restaurant QR', () => {
  it('lists each QR with its restaurants', async () => {
    renderScreen(<MultiRestaurantQrPageClient />);

    expect(await screen.findByText('Food court')).toBeInTheDocument();
    expect(screen.getByText('Cafe Max, Juice Bar')).toBeInTheDocument();
  });

  it('adds a QR over two or more of the location’s restaurants', async () => {
    api.createMultiRestaurantQr.mockImplementation(() =>
      reply({ ...court, id: 'mq-2', name: 'Lobby' }),
    );
    const { user } = renderScreen(<MultiRestaurantQrPageClient />);

    await user.click(await screen.findByRole('button', { name: /New QR/ }));
    const dialog = screen.getByRole('dialog', { name: 'New QR' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Lobby');
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Pizza Place' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    // One restaurant is not enough.
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Pick at least two restaurants.');
    expect(api.createMultiRestaurantQr).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('checkbox', { name: 'Cafe Max' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(api.createMultiRestaurantQr).toHaveBeenCalledWith({
        hospitalId: 'h-ppg',
        isActive: true,
        name: 'Lobby',
        restaurantIds: ['pizza', 'cafe'],
      }),
    );
    expect(await screen.findByText('Lobby added')).toBeInTheDocument();
  });

  it('shows a QR on screen with its link, to print or save, like a restaurant’s', async () => {
    const { user } = renderScreen(<MultiRestaurantQrPageClient />);

    await user.click(
      await screen.findByRole('button', { name: 'Menu and ordering QR for Food court' }),
    );
    const dialog = within(await screen.findByRole('dialog', { name: 'Food court' }));
    expect(
      await dialog.findByRole('img', { name: 'QR code for Food court menu and ordering' }),
    ).toBeInTheDocument();
    expect(dialog.getByLabelText('Ordering link')).toHaveValue(
      'https://aahar.test/fandb/order/multi/mq-1',
    );
    expect(dialog.getByText('Live menu link')).toBeInTheDocument();
    for (const name of ['Copy link', 'Print QR', 'Download PNG'])
      expect(dialog.getByRole('button', { name })).toBeInTheDocument();

    await user.click(dialog.getByRole('button', { name: 'Close QR' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says so when the QR shown is inactive', async () => {
    api.listMultiRestaurantQrs.mockImplementation(() => page([{ ...court, isActive: false }]));
    const { user } = renderScreen(<MultiRestaurantQrPageClient />);

    await user.click(
      await screen.findByRole('button', { name: 'Menu and ordering QR for Food court' }),
    );
    expect(await screen.findByText(/^Inactive: guests cannot order/)).toBeInTheDocument();
    expect(screen.queryByText('Live menu link')).toBeNull();
  });

  it('downloads every QR from the top when none is ticked, the ticked ones when some are', async () => {
    const lobby = { ...court, id: 'mq-2', name: 'Lobby' };
    api.listMultiRestaurantQrs.mockImplementation(() => page([court, lobby]));
    const { user } = renderScreen(<MultiRestaurantQrPageClient />);
    const code = (row: MultiRestaurantQr) => ({
      subtitle: 'Cafe Max · Juice Bar',
      title: row.name,
      url: `https://aahar.test/fandb/order/multi/${row.id}`,
    });

    await user.click(await screen.findByRole('button', { name: 'Download all QR codes' }));
    await waitFor(() =>
      expect(downloadQrZip).toHaveBeenCalledWith('multi-restaurant-qr-codes', [
        code(court),
        code(lobby),
      ]),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Lobby' }));
    await user.click(screen.getByRole('button', { name: 'Download 1 QR code' }));
    await waitFor(() =>
      expect(downloadQrZip).toHaveBeenLastCalledWith('multi-restaurant-qr-codes', [code(lobby)]),
    );
  });
});
