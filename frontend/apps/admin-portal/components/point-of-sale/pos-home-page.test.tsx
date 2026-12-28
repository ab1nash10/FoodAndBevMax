import type { PosCounter } from '@aahar/api-client';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signedIn } from '@/test/auth';
import { renderScreen, reply } from '@/test/harness';
import { at } from '@/test/next-navigation';
import type * as ApiModule from '@/lib/api';
import { PosHomePageClient, wideTiles } from './pos-home-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
type Client = typeof ApiModule.organizationApi;
const api = vi.hoisted(() => ({
  listPosCounters: vi.fn<Client['listPosCounters']>(),
  listTransfers: vi.fn<Client['listTransfers']>(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const waiting = (total: number) =>
  reply({ items: [], meta: { limit: 100, page: 1, total, totalPages: 1 } });

beforeEach(() => {
  vi.clearAllMocks();
  api.listPosCounters.mockReturnValue(
    reply([
      { id: 'c1', restaurantId: 'r1' },
      { id: 'c2', restaurantId: 'r2' },
    ] as PosCounter[]),
  );
  api.listTransfers.mockReturnValue(waiting(0));
});

describe('the POS home (the user, 2026-12-23: tiles, as on the old app)', () => {
  it('shows one tile for each POS screen the user may open, and no other', () => {
    at('/pos');
    signedIn(['POS_ORDER_CREATE', 'ORDER_VIEW', 'COUNTER_STOCK_RECEIVE']);
    renderScreen(<PosHomePageClient />);

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/pos/billing',
      '/pos/orders',
      '/pos/receive',
    ]);
    expect(screen.getByRole('link', { name: /^POS/ })).toHaveAttribute('href', '/pos/billing');
    expect(screen.getByRole('link', { name: /^Orders/ })).toHaveAttribute('href', '/pos/orders');
  });

  it('counts the stock waiting at any of the till’s counters on Receive inventory', async () => {
    at('/pos');
    signedIn(['COUNTER_STOCK_RECEIVE']);
    api.listTransfers.mockReturnValue(waiting(3));
    renderScreen(<PosHomePageClient />);

    expect(await screen.findByRole('link', { name: /^3\s*waiting/ })).toBeInTheDocument();
    expect(api.listTransfers).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: ['c1', 'r1', 'c2', 'r2'],
        status: 'PENDING_ACKNOWLEDGEMENT',
      }),
    );
  });

  it('shows no count with nothing waiting, and asks nothing of a user who can’t receive', async () => {
    at('/pos');
    signedIn(['COUNTER_STOCK_RECEIVE']);
    const { unmount } = renderScreen(<PosHomePageClient />);
    await vi.waitFor(() => expect(api.listTransfers).toHaveBeenCalled());
    expect(screen.queryByText(/waiting/)).not.toBeInTheDocument();
    unmount();

    vi.clearAllMocks();
    signedIn(['ORDER_VIEW']);
    renderScreen(<PosHomePageClient />);
    expect(api.listPosCounters).not.toHaveBeenCalled();
    expect(api.listTransfers).not.toHaveBeenCalled();
  });
});

describe('the bento (the user, 2026-12-28)', () => {
  it('widens just enough tiles that billing plus the rest end on a full row of four', () => {
    const all = [
      '/pos/orders',
      '/pos/history',
      '/pos/complimentary',
      '/pos/menu',
      '/pos/stock',
      '/pos/receive',
    ];
    expect([...wideTiles(all)]).toEqual(['/pos/orders', '/pos/receive']);
    expect([...wideTiles(all.slice(0, 4))]).toEqual([]);
    expect([...wideTiles(['/pos/orders', '/pos/history', '/pos/receive'])]).toEqual([
      '/pos/orders',
    ]);
    expect([...wideTiles(['/pos/complimentary'])]).toEqual([]);
  });
});
