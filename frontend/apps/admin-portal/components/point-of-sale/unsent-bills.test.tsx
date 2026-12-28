import { ApiClientError } from '@aahar/api-client';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedBill } from '@/lib/pos-offline-queue';
import { renderScreen, reply } from '@/test/harness';
import { UnsentBillsButton, UnsentBillsDialog, useUnsentBills } from './unsent-bills';
import type * as ApiModule from '@/lib/api';

// Signed in as user-1, Test Admin.
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
type Client = typeof ApiModule.organizationApi;

// The API calls the screen makes, each a typed stand-in.
const api = vi.hoisted(() => ({
  createPosBill: vi.fn<Client['createPosBill']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));

const queued = (id: string, patch: Partial<QueuedBill> = {}): QueuedBill => ({
  payload: {
    channel: 'COUNTER',
    clientOrderId: id,
    counterId: 'counter-1',
    lines: [{ menuId: 'm1', quantity: 2 }],
    paymentMode: 'CASH',
  },
  queuedAt: '2026-11-19T05:00:00.000Z',
  summary: '2 × Veg Sandwich',
  total: 210,
  ...patch,
});

/** Bills this till kept, as the device stores them. */
const kept = (...bills: QueuedBill[]) =>
  window.localStorage.setItem('aahar.pos.unsent-bills.counter-1', JSON.stringify(bills));

const onSent = vi.fn();

function Till() {
  const unsent = useUnsentBills('counter-1', onSent);

  return (
    <>
      <UnsentBillsButton unsent={unsent} />
      <UnsentBillsDialog unsent={unsent} />
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('bills kept on the till', () => {
  it('shows nothing while every bill was sent', () => {
    renderScreen(<Till />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('counts the bills waiting and the ones the server refused', () => {
    kept(queued('a'), queued('b', { error: 'Item out of stock' }));
    renderScreen(<Till />);

    expect(
      screen.getByRole('button', { name: '1 waiting to send · 1 needs attention' }),
    ).toBeInTheDocument();
  });

  it('lists them and sends them on Retry now', async () => {
    kept(queued('a'));
    api.createPosBill.mockImplementation(() => reply({ billNumber: 'INV/0009' } as never));
    const { user } = renderScreen(<Till />);

    await user.click(screen.getByRole('button', { name: '1 waiting to send' }));
    const dialog = screen.getByRole('dialog', { name: 'Unsent bills' });
    const bill = within(dialog).getByText('2 × Veg Sandwich').closest('li')!;
    expect(bill).toHaveTextContent('₹210.00');
    expect(bill).toHaveTextContent('Cash · Not yet sent: no bill number');
    await user.click(within(dialog).getByRole('button', { name: 'Retry now' }));

    expect(api.createPosBill).toHaveBeenCalledWith(expect.objectContaining({ clientOrderId: 'a' }));
    expect(await screen.findByText('1 saved bill sent')).toBeInTheDocument();
    // The till prints it now: it had no bill number to print while it waited.
    expect(onSent.mock.calls).toEqual([[{ billNumber: 'INV/0009' }]]);
    expect(screen.queryByRole('button', { name: /waiting to send/ })).not.toBeInTheDocument();
  });

  it('keeps them while the server is still out of reach', async () => {
    kept(queued('a'));
    api.createPosBill.mockRejectedValue(new ApiClientError(0, 'Failed to fetch'));
    const { user } = renderScreen(<Till />);

    await user.click(screen.getByRole('button', { name: '1 waiting to send' }));
    await user.click(screen.getByRole('button', { name: 'Retry now' }));

    expect(await screen.findByText('Not sent yet')).toBeInTheDocument();
    expect(onSent).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '1 waiting to send' })).toBeInTheDocument();
  });

  it('marks a refused bill with why, and discards it only after a check', async () => {
    kept(queued('a', { error: 'Item out of stock' }));
    const { user } = renderScreen(<Till />);

    await user.click(screen.getByRole('button', { name: '1 needs attention' }));
    const dialog = screen.getByRole('dialog', { name: 'Unsent bills' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Item out of stock');
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
    const check = screen.getByRole('dialog', { name: 'Discard this ₹210.00 bill?' });
    await user.click(within(check).getByRole('button', { name: 'Discard' }));

    expect(screen.getByRole('button', { name: '1 discarded' })).toBeInTheDocument();
    expect(within(dialog).getByText(/Discarded at/)).toBeInTheDocument();
  });

  // The till gave the payment to the bill when it queued it: the server lists it to refund.
  it('says where a discarded bill’s online payment goes', async () => {
    kept(
      queued('a', {
        error: 'Item out of stock',
        payload: { ...queued('a').payload, onlinePaymentId: 'pay-1', paymentMode: 'UPI' },
      }),
    );
    const { user } = renderScreen(<Till />);

    await user.click(screen.getByRole('button', { name: '1 needs attention' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Unsent bills' })).getByRole('button', {
        name: 'Discard',
      }),
    );

    expect(screen.getByRole('dialog', { name: 'Discard this ₹210.00 bill?' })).toHaveTextContent(
      'The guest paid online for it: refund it from the refund list in Orders & reports.',
    );
  });

  // Sent under this session, a bill would land in this cashier's shift, not the one who took it.
  it('leaves another cashier’s bills for them: listed by name, never sent or discarded here', async () => {
    kept(
      queued('mine', { cashierId: 'user-1', cashierName: 'Test Admin' }),
      queued('theirs', { cashierId: 'user-2', cashierName: 'Ravi', summary: '1 × Masala Chai' }),
      queued('refused', {
        cashierId: 'user-2',
        cashierName: 'Ravi',
        error: 'Item out of stock',
        summary: '3 × Samosa',
      }),
    );
    api.createPosBill.mockImplementation(() => reply({} as never));
    const { user } = renderScreen(<Till />);

    await user.click(
      screen.getByRole('button', { name: '1 waiting to send · 2 waiting for another cashier' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Unsent bills' });
    const theirs = within(dialog).getByText('1 × Masala Chai').closest('li')!;
    expect(theirs).toHaveTextContent('Waiting for Ravi to sign in on this till and send it');
    const refused = within(dialog).getByText('3 × Samosa').closest('li')!;
    expect(within(refused).queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Retry now' }));

    expect(await screen.findByText('1 saved bill sent')).toBeInTheDocument();
    expect(api.createPosBill).toHaveBeenCalledTimes(1);
    expect(api.createPosBill).toHaveBeenCalledWith(
      expect.objectContaining({ clientOrderId: 'mine' }),
    );
    expect(
      screen.getByRole('button', { name: '2 waiting for another cashier' }),
    ).toBeInTheDocument();
  });
});
