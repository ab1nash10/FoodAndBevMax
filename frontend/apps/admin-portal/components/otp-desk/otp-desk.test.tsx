import { ApiClientError, type OtpDeskSend } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import type * as ApiModule from '@/lib/api';
import { OtpDesk } from './otp-desk';

type Client = typeof ApiModule.authApi;

const api = vi.hoisted(() => ({
  otpDeskCodes: vi.fn<Client['otpDeskCodes']>(),
  otpDeskShow: vi.fn<Client['otpDeskShow']>(),
  otpDeskSignIn: vi.fn<Client['otpDeskSignIn']>(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  authApi: api,
}));

const send = (patch: Partial<OtpDeskSend>): OtpDeskSend => ({
  at: '2026-12-23T06:30:00.000Z',
  channel: 'mobile',
  id: 'a1',
  reason: null,
  sentTo: '******3210',
  status: 'SENT',
  user: { employeeCode: 'E7', id: '7c1f0c8e-0000-4000-8000-000000000007', name: 'Ravi Kumar' },
  waiting: false,
  ...patch,
});

beforeEach(() => {
  sessionStorage.clear();
  Object.values(api).forEach((fn) => fn.mockReset());
});

it('signs in with the desk email and password, then reads out only a waiting code', async () => {
  api.otpDeskSignIn.mockImplementation(() =>
    reply({ email: 'desk@max.in', expiresAt: Date.now() + 60_000, token: 'desk-token' }),
  );
  api.otpDeskCodes.mockImplementation(() =>
    reply([
      send({ id: 'a2', reason: 'delivery_failed', status: 'FAILED', waiting: true }),
      send({
        id: 'b1',
        user: { employeeCode: 'E9', id: '7c1f0c8e-0000-4000-8000-000000000009', name: 'Meena' },
      }),
    ]),
  );
  api.otpDeskShow.mockImplementation(() =>
    reply({ code: '482913', expiresAt: Date.now() + 120_000 }),
  );
  const { user } = renderScreen(<OtpDesk />);

  await user.type(screen.getByLabelText('Email'), 'desk@max.in');
  await user.type(screen.getByLabelText('Password'), 'Correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  expect(api.otpDeskSignIn).toHaveBeenCalledWith({
    email: 'desk@max.in',
    password: 'Correct horse 1',
  });
  const ravi = await screen.findByRole('listitem', { name: 'Ravi Kumar (E7)' });
  expect(within(ravi).getByText(/Could not be delivered/)).toBeInTheDocument();
  expect(
    within(screen.getByRole('listitem', { name: 'Meena (E9)' })).queryByRole('button'),
  ).toBeNull();
  expect(api.otpDeskCodes).toHaveBeenCalledWith('desk-token');

  await user.click(within(ravi).getByRole('button', { name: 'Show code' }));

  expect(await within(ravi).findByLabelText('Sign-in code')).toHaveTextContent('482913');
  expect(api.otpDeskShow).toHaveBeenCalledWith('desk-token', {
    channel: 'mobile',
    userId: '7c1f0c8e-0000-4000-8000-000000000007',
  });
});

it('a refused sign-in says so; an expired desk session goes back to sign-in', async () => {
  api.otpDeskSignIn.mockRejectedValue(new ApiClientError(401, 'Wrong email or password.'));
  const { unmount, user } = renderScreen(<OtpDesk />);

  await user.type(screen.getByLabelText('Email'), 'desk@max.in');
  await user.type(screen.getByLabelText('Password'), 'nope');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password.');
  unmount();

  sessionStorage.setItem(
    'fandb.otp-desk',
    JSON.stringify({ expiresAt: Date.now() + 60_000, token: 'old' }),
  );
  api.otpDeskCodes.mockRejectedValue(new ApiClientError(401, 'Sign in to the OTP desk again.'));
  renderScreen(<OtpDesk />);

  await waitFor(() => expect(sessionStorage.getItem('fandb.otp-desk')).toBeNull());
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
});
