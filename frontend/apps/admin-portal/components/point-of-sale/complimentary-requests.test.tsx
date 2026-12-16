import type { ComplimentaryRequest, PosBill } from '@aahar/api-client';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { organizationApi } from '@/lib/api';
import { mockedApi } from '@/components/inventory/test-support';
import { renderScreen, reply } from '@/test/harness';
import { signedIn } from '@/test/auth';
import { ComplimentaryRequests } from './complimentary-requests';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', () => import('@/test/location'));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  organizationApi: {
    approveComplimentary: vi.fn(),
    listComplimentaryRequests: vi.fn(),
    rejectComplimentary: vi.fn(),
  },
}));

const api = mockedApi(organizationApi);

const request = (patch: Partial<ComplimentaryRequest> = {}): ComplimentaryRequest => ({
  channel: 'COUNTER',
  createdAt: '2026-12-07T10:00:00Z',
  decidedAt: null,
  decidedBy: null,
  id: 'cr-1',
  items: [
    { name: 'Tea', quantity: 2 },
    { name: 'Samosa', quantity: 1 },
  ],
  orderId: null,
  reason: 'Duty doctor',
  rejectReason: null,
  requestedBy: 'Asha Rao',
  restaurantName: 'Cafe Max',
  roomNumber: null,
  status: 'PENDING',
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  api.listComplimentaryRequests.mockImplementation(() => reply([request()]));
});

describe('complimentary meals waiting for approval', () => {
  it('an approver approves one: it is billed and goes to the kitchen', async () => {
    signedIn(['POS_COMPLIMENTARY_APPROVE']);
    api.approveComplimentary.mockImplementation(() =>
      reply({ billNumber: 'IHCSKT/26-27/000947' } as PosBill),
    );
    const { user } = renderScreen(<ComplimentaryRequests />);

    const card = within(await screen.findByRole('listitem', { name: /Asha Rao/ }));
    expect(card.getByText('2 × Tea, 1 × Samosa')).toBeInTheDocument();
    expect(card.getByText(/Duty doctor/)).toBeInTheDocument();
    await user.click(card.getByRole('button', { name: 'Approve' }));

    expect(api.approveComplimentary).toHaveBeenCalledWith('cr-1');
    expect(await screen.findByText('Approved: bill IHCSKT/26-27/000947')).toBeInTheDocument();
  });

  it('a rejection needs its reason', async () => {
    signedIn(['POS_COMPLIMENTARY_APPROVE']);
    api.rejectComplimentary.mockImplementation(() => reply(request({ status: 'REJECTED' })));
    const { user } = renderScreen(<ComplimentaryRequests />);

    const card = within(await screen.findByRole('listitem', { name: /Asha Rao/ }));
    await user.click(card.getByRole('button', { name: 'Reject' }));
    await user.click(card.getByRole('button', { name: 'Reject meal' }));
    expect(api.rejectComplimentary).not.toHaveBeenCalled();
    await user.type(card.getByLabelText('Why it is rejected'), 'Not on the duty list');
    await user.click(card.getByRole('button', { name: 'Reject meal' }));

    expect(api.rejectComplimentary).toHaveBeenCalledWith('cr-1', 'Not on the duty list');
  });

  it('the sender sees what became of theirs, and cannot decide it', async () => {
    signedIn(['POS_COMPLIMENTARY_ADD']);
    api.listComplimentaryRequests.mockImplementation(() =>
      reply([
        request(),
        request({
          decidedBy: 'Ravi Kumar',
          id: 'cr-2',
          rejectReason: 'Not on the duty list',
          status: 'REJECTED',
        }),
      ]),
    );
    renderScreen(<ComplimentaryRequests />);

    expect(await screen.findAllByText('Waiting for approval')).toHaveLength(1);
    expect(screen.getByText('Rejected by Ravi Kumar: Not on the duty list')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('shows nothing to someone who may neither add nor approve', () => {
    signedIn(['POS_ORDER_HISTORY']);
    renderScreen(<ComplimentaryRequests />);

    expect(api.listComplimentaryRequests).not.toHaveBeenCalled();
  });
});
