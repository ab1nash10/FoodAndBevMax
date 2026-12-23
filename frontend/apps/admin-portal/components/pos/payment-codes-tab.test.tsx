import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, reply } from '@/test/harness';
import type * as ApiModule from '@/lib/api';
import { PaymentCodesTab } from './payment-codes-tab';

type Client = typeof ApiModule.organizationApi;

const api = vi.hoisted(() => ({
  getPaymentCodes: vi.fn<Client['getPaymentCodes']>(),
  savePaymentCodes: vi.fn<Client['savePaymentCodes']>(),
}));
const auth = vi.hoisted(() => ({ roles: ['Super Admin'] }));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi: api,
}));
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth }));

const pinelabsModes = [
  { code: '1', name: 'Card' },
  { code: '10', name: 'UPI Sale' },
  { code: '11', name: 'UPI Bharat QR' },
];

beforeEach(() => {
  auth.roles = ['Super Admin'];
  api.getPaymentCodes.mockReset();
  api.savePaymentCodes.mockReset();
  api.getPaymentCodes.mockImplementation(() =>
    reply({ pinelabsCardCode: '1', pinelabsModes, pinelabsUpiCode: '10' }),
  );
  api.savePaymentCodes.mockImplementation((body) => reply(body));
});

it('a Super Admin picks the UPI method from the list', async () => {
  const { user } = renderScreen(<PaymentCodesTab />);
  const upi = await screen.findByLabelText(/UPI code/);

  expect(within(upi).getByRole('option', { name: '11 · UPI Bharat QR' })).toBeInTheDocument();
  await user.selectOptions(upi, '11 · UPI Bharat QR');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() =>
    expect(api.savePaymentCodes).toHaveBeenCalledWith({
      pinelabsCardCode: '1',
      pinelabsModes,
      pinelabsUpiCode: '11',
    }),
  );
});

it("changing a method's code moves the setting that uses it along", async () => {
  const { user } = renderScreen(<PaymentCodesTab />);
  const code = await screen.findByLabelText('Code for UPI Sale');

  // Pine Labs moves UPI Sale from 10 to 12.
  await user.clear(code);
  await user.type(code, '12');
  expect(screen.getByLabelText(/UPI code/)).toHaveDisplayValue('12 · UPI Sale');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() =>
    expect(api.savePaymentCodes).toHaveBeenCalledWith({
      pinelabsCardCode: '1',
      pinelabsModes: [pinelabsModes[0], { code: '12', name: 'UPI Sale' }, pinelabsModes[2]],
      pinelabsUpiCode: '12',
    }),
  );
});

it('adds a new payment method and removes one not in use', async () => {
  const { user } = renderScreen(<PaymentCodesTab />);

  await user.click(await screen.findByRole('button', { name: 'Add payment method' }));
  const code = screen.getByLabelText('Code for payment method 4');
  await user.type(screen.getByLabelText('Name of payment method 4'), 'UPI Intent');
  await user.type(code, '51');
  await user.click(screen.getByRole('button', { name: 'Remove UPI Bharat QR' }));
  // The methods in use cannot be removed.
  expect(screen.getByRole('button', { name: 'Remove UPI Sale' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() =>
    expect(api.savePaymentCodes).toHaveBeenCalledWith({
      pinelabsCardCode: '1',
      pinelabsModes: [pinelabsModes[0], pinelabsModes[1], { code: '51', name: 'UPI Intent' }],
      pinelabsUpiCode: '10',
    }),
  );
});

it('a code saved outside the list still shows', async () => {
  api.getPaymentCodes.mockImplementation(() =>
    reply({ pinelabsCardCode: '1|10', pinelabsModes, pinelabsUpiCode: '10' }),
  );
  renderScreen(<PaymentCodesTab />);

  expect(await screen.findByLabelText(/Card code/)).toHaveValue('1|10');
});

it('anyone else only sees them', async () => {
  auth.roles = ['Store Supervisor'];
  renderScreen(<PaymentCodesTab />);

  expect(await screen.findByLabelText(/Card code/)).toBeDisabled();
  expect(screen.getByLabelText('Code for UPI Sale')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add payment method' })).toBeNull();
});
