import type {
  AccessRole,
  AccessUser,
  Employee,
  Hospital,
  HospitalSummary,
} from '@aahar/api-client';
import { ApiClientError } from '@aahar/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { page, renderScreen, reply } from '@/test/harness';
import { signedIn } from '@/test/auth';
import { UserDialog } from './user-dialog';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
// The API calls the screen makes, each a typed stand-in.
type OrganizationApi = typeof ApiModule.organizationApi;
const organizationApi = vi.hoisted(() => ({
  listEmployees: vi.fn<OrganizationApi['listEmployees']>(),
  listHospitals: vi.fn<OrganizationApi['listHospitals']>(),
}));
type UserApi = typeof ApiModule.userApi;
const userApi = vi.hoisted(() => ({
  createUser: vi.fn<UserApi['createUser']>(),
  updateUser: vi.fn<UserApi['updateUser']>(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi,
  userApi,
}));

const role = (
  id: string,
  name: string,
  locationScope: AccessRole['locationScope'],
): AccessRole => ({
  description: null,
  id,
  isOperator: false,
  locationScope,
  name,
  status: 'ACTIVE',
});
const superAdmin = role('r-super', 'Super Admin', 'ALL');
const storeManager = role('r-store', 'Store Manager', 'MULTI');
const cashier = role('r-cash', 'Cashier', 'SINGLE');
// Operator roles: at most one of them a person. POS gives order history and bill printing.
const pos: AccessRole = {
  ...role('r-pos', 'POS Operator', 'SINGLE'),
  isOperator: true,
  permissions: [
    { code: 'POS_ORDER_HISTORY' },
    { code: 'POS_PRINT_BILL' },
    { code: 'POS_ORDER_VIEW' },
  ],
};
const delivery: AccessRole = {
  ...role('r-del', 'Delivery Operator', 'SINGLE'),
  isOperator: true,
  permissions: [{ code: 'ORDER_DELIVER' }],
};
const roles = [superAdmin, storeManager, cashier, pos, delivery];

const place = (id: string, code: string, name: string) =>
  ({ hospitalCode: code, hospitalName: name, id, isActive: true }) as HospitalSummary;
const ppg = place('h-ppg', 'PPG', 'Patparganj');
const saket = place('h-skt', 'SKT', 'Saket');

const asha: AccessUser = {
  access: [],
  avatarUrl: null,
  createdAt: '2026-10-01T00:00:00Z',
  credentialsLockedUntil: null,
  defaultLocationId: 'h-ppg',
  designation: 'Store Lead',
  email: 'asha@max.in',
  employeeCode: 'E100',
  hospitals: [{ id: 'h-ppg', name: 'Patparganj' }],
  id: 'u-asha',
  lastActiveAt: null,
  lastLoginAt: null,
  locationScope: 'MULTI',
  mobile: '9800000001',
  name: 'Asha Rao',
  operatorHospitalId: null,
  roles: [storeManager],
  status: 'ACTIVE',
  updatedAt: '2026-10-01T00:00:00Z',
};

const field = (name: RegExp) => screen.getByLabelText(name);
const tick = (name: string) => screen.getByRole('checkbox', { name });

async function fillNewUser(user: ReturnType<typeof renderScreen>['user'], ...roleNames: string[]) {
  await user.type(field(/^Name/), 'neha kapoor');
  await user.type(field(/^Email/), ' Neha@Max.in ');
  await user.type(field(/^Employee code/), 'e200');
  await user.type(field(/^Mobile/), '98-0000-0002');
  for (const name of roleNames.length ? roleNames : ['Store Manager']) await user.click(tick(name));
}

const onClose = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  signedIn(['USER_EDIT'], ['Store Manager']);
  organizationApi.listHospitals.mockReturnValue(page([ppg, saket] as Hospital[]));
  userApi.createUser.mockImplementation(() => reply({ ...asha, id: 'u-new' }));
  userApi.updateUser.mockImplementation(() => reply(asha));
});

describe('adding a user', () => {
  it('asks for the required fields before sending anything', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);

    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Complete the required fields');
    expect(userApi.createUser).not.toHaveBeenCalled();
  });

  it('sends the new user with a clean email and their default location first', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user);
    await screen.findByRole('option', { name: 'SKT - Saket' });
    await user.selectOptions(field(/^Default location/), 'h-skt');

    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(userApi.createUser).toHaveBeenCalledWith({
      designation: undefined,
      email: 'neha@max.in',
      employeeCode: 'E200',
      hospitalIds: ['h-skt'],
      mobile: '9800000002',
      name: 'Neha Kapoor',
      operatorHospitalId: null,
      roleIds: ['r-store'],
      status: 'ACTIVE',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('needs a location for a role that works at chosen locations', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user);

    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The Store Manager role needs at least one location.',
    );
    expect(userApi.createUser).not.toHaveBeenCalled();
  });

  it('needs exactly one location for a single-location role', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user, 'Cashier');

    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Select a location');
    expect(screen.getByRole('alert')).toHaveTextContent('The Cashier role works at one location');
  });

  it('needs only a default location for an all-locations role', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user, 'Super Admin');

    expect(screen.getByRole('button', { name: /Add location/ })).toBeDisabled();
    expect(
      screen.getByText(
        'Super Admin reaches every location, so only the default location is needed.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Select a default location');

    await user.selectOptions(field(/^Default location/), 'h-ppg');
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ hospitalIds: ['h-ppg'], roleIds: ['r-super'] }),
    );
  });

  it('picks locations in the location picker', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user);

    await user.click(screen.getByRole('button', { name: /Add location/ }));
    const picker = within(screen.getByRole('dialog', { name: 'Select locations' }));
    await user.click(await picker.findByRole('checkbox', { name: 'PPG - Patparganj' }));
    await user.click(picker.getByRole('checkbox', { name: 'SKT - Saket' }));
    await user.click(picker.getByRole('button', { name: 'Add 2 locations' }));

    // The first picked becomes the default.
    expect(screen.getByText('(default)').parentElement).toHaveTextContent('Patparganj');
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ hospitalIds: ['h-ppg', 'h-skt'] }),
    );
  });

  it('says why the user was not created', async () => {
    userApi.createUser.mockRejectedValue(new ApiClientError(409, 'Employee code E200 is taken'));
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await fillNewUser(user);
    await user.selectOptions(field(/^Default location/), 'h-ppg');

    await user.click(screen.getByRole('button', { name: 'Add user' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('User was not created');
    expect(alert).toHaveTextContent('Employee code E200 is taken');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('adding someone from the Employees list', () => {
  const adarsh = {
    designation: 'Steward',
    employeeCode: '7449',
    employeeName: 'Adarsh Shukla',
    hospitalId: 'h-skt',
    id: 'e-adarsh',
    mobile: '+91 95692 58373',
    officialEmail: 'adarsh@max.in',
  } as Employee;

  it('fills in their details, which can still be changed', async () => {
    signedIn(['USER_CREATE', 'EMPLOYEE_VIEW'], ['Super Admin']);
    organizationApi.listEmployees.mockReturnValue(page([adarsh]));
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    await screen.findByRole('option', { name: 'SKT - Saket' });

    await user.type(screen.getByRole('textbox', { name: 'Pick from Employees' }), 'adarsh');
    await user.click(await screen.findByRole('button', { name: /Adarsh Shukla/ }));

    expect(organizationApi.listEmployees).toHaveBeenCalledWith(
      expect.objectContaining({ isActive: true, search: 'adarsh' }),
    );
    expect(field(/^Name/)).toHaveValue('Adarsh Shukla');
    expect(field(/^Email/)).toHaveValue('adarsh@max.in');
    expect(field(/^Employee code/)).toHaveValue('7449');
    expect(field(/^Mobile/)).toHaveValue('9569258373');
    expect(field(/^Designation/)).toHaveValue('Steward');
    expect(field(/^Default location/)).toHaveValue('h-skt');

    await user.clear(field(/^Email/));
    await user.type(field(/^Email/), 'adarsh.s@max.in');
    await user.click(tick('Cashier'));
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'adarsh.s@max.in',
        employeeCode: '7449',
        hospitalIds: ['h-skt'],
        mobile: '9569258373',
        name: 'Adarsh Shukla',
        roleIds: ['r-cash'],
      }),
    );
  });

  it('is offered only to someone who may see employees, and only for someone new', () => {
    signedIn(['USER_CREATE'], ['Super Admin']);
    const { unmount } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    expect(screen.queryByRole('textbox', { name: 'Pick from Employees' })).toBeNull();
    unmount();

    signedIn(['USER_UPDATE', 'EMPLOYEE_VIEW'], ['Super Admin']);
    renderScreen(<UserDialog onClose={onClose} roles={roles} user={asha} />);
    expect(screen.queryByRole('textbox', { name: 'Pick from Employees' })).toBeNull();
  });
});

describe('editing a user', () => {
  it('keeps the employee code unless changed, sends no password, and clears a blanked designation', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={asha} />);

    expect(field(/^Employee code/)).toBeDisabled();
    expect(field(/^Name/)).toHaveValue('Asha Rao');
    await user.clear(field(/^Designation/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    const [id, body] = userApi.updateUser.mock.calls[0]!;
    expect(id).toBe('u-asha');
    expect(body).not.toHaveProperty('employeeCode');
    expect(body).not.toHaveProperty('password');
    expect(body).toMatchObject({
      designation: null,
      hospitalIds: ['h-ppg'],
      status: 'ACTIVE',
    });
  });

  it('disables a user with the Active switch', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={asha} />);

    await user.click(screen.getByRole('checkbox', { name: 'Active' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(userApi.updateUser).toHaveBeenCalledWith(
      'u-asha',
      expect.objectContaining({ status: 'DISABLED' }),
    );
  });

  it('locks the email and mobile of someone signed in', () => {
    const lockedUntil = new Date(Date.now() + 3_600_000).toISOString();
    renderScreen(
      <UserDialog
        onClose={onClose}
        roles={roles}
        user={{ ...asha, credentialsLockedUntil: lockedUntil }}
      />,
    );

    expect(screen.getByRole('note')).toHaveTextContent('Asha Rao is signed in.');
    expect(field(/^Email/)).toBeDisabled();
    expect(field(/^Mobile/)).toBeDisabled();
    // There is no password: sign-in is by a code to the email or mobile.
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(field(/^Name/)).toBeEnabled();
  });

  it('lets a Super Admin change them anyway', () => {
    signedIn(['USER_EDIT'], ['Super Admin']);
    const lockedUntil = new Date(Date.now() + 3_600_000).toISOString();
    renderScreen(
      <UserDialog
        onClose={onClose}
        roles={roles}
        user={{ ...asha, credentialsLockedUntil: lockedUntil }}
      />,
    );

    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(field(/^Email/)).toBeEnabled();
  });

  it('leaves your own email and mobile to another administrator', () => {
    // The stand-in signs in as user-1: this is their own record.
    renderScreen(<UserDialog onClose={onClose} roles={roles} user={{ ...asha, id: 'user-1' }} />);

    expect(field(/^Email/)).toBeDisabled();
    expect(field(/^Mobile/)).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('another administrator changes them');
    expect(field(/^Name/)).toBeEnabled();
  });

  it('removes a location, and the default with it', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={asha} />);

    await user.click(await screen.findByRole('button', { name: 'Remove Patparganj' }));

    expect(screen.getByText('No locations added yet.')).toBeInTheDocument();
    expect(field(/^Default location/)).toHaveValue('');
  });
});

describe('several roles', () => {
  const add = () => renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);

  it('gives any number of roles, the widest deciding the locations', async () => {
    const { user } = add();
    await fillNewUser(user, 'Cashier', 'Store Manager');
    await user.click(screen.getByRole('button', { name: /Add location/ }));
    const picker = within(screen.getByRole('dialog', { name: 'Select locations' }));
    await user.click(await picker.findByRole('checkbox', { name: 'PPG - Patparganj' }));
    await user.click(picker.getByRole('checkbox', { name: 'SKT - Saket' }));
    await user.click(picker.getByRole('button', { name: 'Add 2 locations' }));
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    const body = userApi.createUser.mock.calls[0]![0];
    expect(body.roleIds).toEqual(['r-store', 'r-cash']);
    expect(body.hospitalIds).toEqual(['h-ppg', 'h-skt']);
  });

  it('keeps one operator role at a time: ticking another replaces it', async () => {
    const { user } = add();
    await fillNewUser(user, 'POS Operator');
    await user.selectOptions(field(/^Default location/), 'h-ppg');
    expect(tick('Order history')).toBeChecked();

    await user.click(tick('Delivery Operator'));

    expect(tick('Delivery Operator')).toBeChecked();
    expect(tick('POS Operator')).not.toBeChecked();
    // What only the POS role gave goes with it.
    expect(tick('Order history')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ access: [], roleIds: ['r-del'] }),
    );
  });

  it('an operator role on its own works at their one location', async () => {
    const { user } = add();
    await fillNewUser(user, 'POS Operator');
    await user.selectOptions(field(/^Default location/), 'h-ppg');

    expect(screen.queryByLabelText(/^Operator location/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ operatorHospitalId: null, roleIds: ['r-pos'] }),
    );
  });

  it('beside another role, their only location is the one they operate at', async () => {
    const { user } = add();
    await fillNewUser(user, 'Store Manager', 'POS Operator');
    await user.selectOptions(field(/^Default location/), 'h-ppg');

    expect(field(/^Operator location/)).toHaveValue('h-ppg');
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ operatorHospitalId: 'h-ppg', roleIds: ['r-store', 'r-pos'] }),
    );
  });

  it('beside an all-locations role, asks which one location they operate at', async () => {
    const { user } = add();
    await fillNewUser(user, 'Super Admin', 'POS Operator');
    await user.selectOptions(field(/^Default location/), 'h-ppg');

    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('Choose the operator location')).toBeInTheDocument();
    expect(userApi.createUser).not.toHaveBeenCalled();

    await user.selectOptions(field(/^Operator location/), 'Saket');
    await user.click(screen.getByRole('button', { name: 'Add user' }));
    expect(userApi.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ operatorHospitalId: 'h-skt', roleIds: ['r-super', 'r-pos'] }),
    );
  });

  it('an edit starts from the roles held; unticking one takes it off', async () => {
    const { user } = renderScreen(
      <UserDialog
        onClose={onClose}
        roles={roles}
        user={{ ...asha, access: ['POS_MENU_UPDATE'], roles: [storeManager, pos] }}
      />,
    );
    expect(tick('Store Manager')).toBeChecked();
    expect(tick('POS Operator')).toBeChecked();

    await user.click(tick('POS Operator'));
    expect(screen.queryByRole('checkbox', { name: 'Order history' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    // The ticks go with the operator role: nothing of it stays as a permission of their own.
    expect(userApi.updateUser).toHaveBeenCalledWith(
      'u-asha',
      expect.objectContaining({ access: [], operatorHospitalId: null, roleIds: ['r-store'] }),
    );
  });

  it('asks for a role when none is ticked', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={asha} />);

    await user.click(tick('Store Manager'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Complete the required fields');
    expect(userApi.updateUser).not.toHaveBeenCalled();
  });
});

describe('an operator’s access ticks', () => {
  it('the operator role ticks what it gives; the ticks are saved with the user', async () => {
    const { user } = renderScreen(<UserDialog onClose={onClose} roles={roles} user={null} />);
    expect(screen.queryByRole('checkbox', { name: 'Order history' })).toBeNull();
    await fillNewUser(user, 'POS Operator');
    await user.selectOptions(field(/^Default location/), 'h-ppg');

    expect(tick('Order history')).toBeChecked();
    // Every kind of order comes with the role: nothing to tick (the user, 2026-12-23).
    expect(screen.queryByRole('checkbox', { name: /orders$/ })).toBeNull();
    expect(tick('Can print invoice?')).toBeChecked();
    expect(tick('Manage menu')).not.toBeChecked();
    // Approving is a Super Admin's (the user, 2026-12-23).
    expect(screen.queryByRole('checkbox', { name: /approve complimentary/ })).toBeNull();
    await user.click(tick('Manage menu'));
    await user.click(tick('Can print invoice?'));
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalled());
    expect(userApi.createUser.mock.calls[0]?.[0].access?.slice().sort()).toEqual([
      'POS_MENU_UPDATE',
      'POS_ORDER_HISTORY',
    ]);
  });

  it('an edit starts from the person’s own ticks, not the role’s', async () => {
    const { user } = renderScreen(
      <UserDialog
        onClose={onClose}
        roles={roles}
        user={{ ...asha, access: ['POS_MENU_UPDATE'], locationScope: 'SINGLE', roles: [pos] }}
      />,
    );

    expect(tick('Manage menu')).toBeChecked();
    expect(tick('Order history')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(userApi.updateUser).toHaveBeenCalled());
    expect(userApi.updateUser.mock.calls[0]?.[1].access).toEqual(['POS_MENU_UPDATE']);
  });
});
