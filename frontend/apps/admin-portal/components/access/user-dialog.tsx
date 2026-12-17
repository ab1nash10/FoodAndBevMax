'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiClientError,
  type AccessRole,
  type AccessUser,
  type AccessUserInput,
  type Employee,
} from '@aahar/api-client';
import { Loader2, Lock, MapPin, X } from 'lucide-react';
import { useState } from 'react';
import { LocationPickerDialog } from '@/components/access/location-picker-dialog';
import { useAuth } from '@/components/auth-provider';
import { EmployeeSearch } from '@/components/master-data/employees/employee-search';
import { useToast } from '@/components/toast-provider';
import { Field, Input, RequiredMark, Select } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi, userApi } from '@/lib/api';
import { accessOfRole, operatorAccess } from '@/lib/operator-access';
import { queryKeys } from '@/lib/query-keys';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface FormValues {
  designation: string;
  email: string;
  employeeCode: string;
  isActive: boolean;
  mobile: string;
  name: string;
  operatorRoleId: string;
  roleId: string;
}

function toFormValues(user: AccessUser | null): FormValues {
  return {
    designation: user?.designation ?? '',
    email: user?.email ?? '',
    employeeCode: user?.employeeCode ?? '',
    isActive: user ? user.status === 'ACTIVE' : true,
    mobile: user?.mobile ?? '',
    name: user?.name ?? '',
    // The main role comes first; an operator role held beside it after.
    operatorRoleId: user?.roles.slice(1).find((role) => role.isAddOn)?.id ?? '',
    roleId: user?.roles[0]?.id ?? '',
  };
}

function Toggle({
  checked,
  label,
  onChange,
}: Readonly<{ checked: boolean; label: string; onChange: (value: boolean) => void }>) {
  return (
    <label className="flex cursor-pointer items-center gap-3">
      <span className="relative inline-flex">
        <input
          checked={checked}
          className="peer sr-only"
          onChange={(event) => onChange(event.target.checked)}
          type="checkbox"
        />
        <span className="h-6 w-11 rounded-full bg-ds-input transition peer-checked:bg-ds-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ds-primary peer-focus-visible:ring-offset-2" />
        <span className="absolute left-1 top-1 h-4 w-4 rounded-full bg-white transition peer-checked:translate-x-5" />
      </span>
      <span className="text-sm font-medium text-ds-text-2">{label}</span>
    </label>
  );
}

export function UserDialog({
  access: withAccess = false,
  noun = 'user',
  onClose,
  operatorRoles = [],
  roles,
  user,
}: Readonly<{
  /** The operator access ticks (Operators screen): order kinds, inventory, prints, complimentary. */
  access?: boolean;
  /** What the person is called in the title and messages: "admin", "operator". */
  noun?: string;
  onClose: () => void;
  /** The roles one of which may be held beside a main role that is not one of them. */
  operatorRoles?: AccessRole[];
  roles: AccessRole[];
  user: AccessUser | null;
}>) {
  const [values, setValues] = useState<FormValues>(() => toFormValues(user));
  // Their own ticks on an edit; a new operator's come from the type picked.
  const [access, setAccess] = useState<string[]>(() => user?.access ?? []);
  const { currentUser, hasPermission, roles: myRoles } = useAuth();
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  // The server refuses these changes while the user is signed in (8 hours from their last
  // activity, or until they sign out); the fields say so up front. A Super Admin may change
  // them at any time. Your own record is locked separately (isSelf, below).
  const [credentialsLockedUntil] = useState(() => {
    if (myRoles.includes('Super Admin') || currentUser?.id === user?.id) return null;

    const until = user?.credentialsLockedUntil ? new Date(user.credentialsLockedUntil) : null;

    return until && until.getTime() > Date.now() ? until : null;
  });
  // The user's default location: where they start after sign-in (users.hospital_id).
  const [homeId, setHomeId] = useState(
    () => user?.defaultLocationId ?? user?.hospitals[0]?.id ?? '',
  );
  const [accessIds, setAccessIds] = useState<string[]>(
    () => user?.hospitals.map((hospital) => hospital.id) ?? [],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  // An admin found by the mobile or email a new operator was typed with: they become an operator
  // on their own sign-in rather than a second account (the user, 2026-12-12).
  const [linked, setLinked] = useState<AccessUser | null>(null);
  const target = user ?? linked;
  // On Operators, someone whose main role is an admin's: only their operator role and ticks here.
  const alsoAdmin =
    withAccess && target !== null && !roles.some((role) => role.id === target.roles[0]?.id);
  // Their ticks are their one sign-in's, so they are sent only once changed.
  const [ticked, setTicked] = useState(false);

  // Your own email and mobile receive your sign-in codes: another administrator changes them.
  const isSelf = Boolean(user) && currentUser?.id === user?.id;
  const contactLocked = Boolean(credentialsLockedUntil) || isSelf;

  const selectedRole = roles.find((role) => role.id === values.roleId);
  // One operator role beside an admin-side role; never beside another operator role.
  const offersOperatorRole = operatorRoles.length > 0 && selectedRole?.isAddOn === false;
  const scope = selectedRole?.locationScope;
  const isSingle = scope === 'SINGLE';
  // Only an ALL-scope role makes location selection meaningless. With no role chosen yet the
  // controls stay usable, so locations can be picked in any order; submit does the validating.
  const canPickLocations = scope !== 'ALL';

  // Only the assigned locations are fetched by name; the full list lives in the picker dialog.
  const hospitalsQuery = useQuery({
    queryFn: async () =>
      (await organizationApi.listHospitals({ isActive: true, limit: 100, page: 1 })).data,
    queryKey: queryKeys.accessHospitals(),
  });
  const hospitals = hospitalsQuery.data?.items ?? [];
  const nameOf = (id: string) =>
    hospitals.find((hospital) => hospital.id === id)?.hospitalName ??
    user?.hospitals.find((hospital) => hospital.id === id)?.name ??
    id;

  // The one location an operator role beside an admin role works at (the user, 2026-12-17): one
  // of their locations, or any for an all-locations role. With only one to pick, it is that one.
  const [operatorHospitalId, setOperatorHospitalId] = useState(
    () => user?.operatorHospitalId ?? '',
  );
  const operatorPlaces = alsoAdmin
    ? target.locationScope === 'ALL'
      ? hospitals.map((hospital) => ({ id: hospital.id, name: hospital.hospitalName }))
      : target.hospitals
    : scope === 'ALL'
      ? hospitals.map((hospital) => ({ id: hospital.id, name: hospital.hospitalName }))
      : (homeId ? [homeId, ...accessIds.filter((id) => id !== homeId)] : accessIds).map((id) => ({
          id,
          name: nameOf(id),
        }));
  const operatorLocation = operatorPlaces.some((place) => place.id === operatorHospitalId)
    ? operatorHospitalId
    : operatorPlaces.length === 1
      ? operatorPlaces[0]!.id
      : '';
  const operatorLocationField = (
    <Field label="Operator location" name="operatorHospitalId" required>
      <Select
        id="operatorHospitalId"
        onChange={(event) => setOperatorHospitalId(event.target.value)}
        value={operatorLocation}
      >
        <option value="">Select the operator location</option>
        {operatorPlaces.map((place) => (
          <option key={place.id} value={place.id}>
            {place.name}
          </option>
        ))}
      </Select>
    </Field>
  );
  const needsOperatorLocation = () => {
    showToast({
      description: 'An operator works at one location: choose where they work as an operator.',
      title: 'Choose the operator location',
      variant: 'error',
    });
  };

  const notSaved = (error: unknown) =>
    showToast({
      description: getApiErrorMessage(error),
      title: user ? `${Noun} was not updated` : `${Noun} was not created`,
      variant: 'error',
    });

  // A new operator's mobile or email already signs someone in: an admin becomes an operator on
  // that sign-in; anyone else stays refused.
  async function offerSameSignIn(error: unknown): Promise<void> {
    const email = values.email.trim().toLowerCase();
    const find = async (search: string, matches: (found: AccessUser) => boolean) =>
      search ? (await userApi.listUsers({ limit: 5, search })).data.items.find(matches) : undefined;

    try {
      const found =
        (await find(values.mobile, (person) => person.mobile === values.mobile)) ??
        (await find(email, (person) => person.email === email));

      if (!found || found.status !== 'ACTIVE') {
        notSaved(error);
        return;
      }

      if (
        roles.some((role) => role.id === found.roles[0]?.id) ||
        found.roles.some((role) => role.isAddOn)
      ) {
        notSaved(
          new Error(
            `${found.name} is already on Operators (${found.roles.map((role) => role.name).join(', ')}).`,
          ),
        );
        return;
      }

      setLinked(found);
      setOperatorHospitalId(found.operatorHospitalId ?? found.defaultLocationId ?? '');
      setAccess(found.access);
      setTicked(false);
      update(
        'operatorRoleId',
        operatorRoles.some((role) => role.id === values.roleId) ? values.roleId : '',
      );
    } catch {
      notSaved(error);
    }
  }

  const saveMutation = useMutation({
    mutationFn: (body: AccessUserInput | Partial<AccessUserInput>) =>
      target ? userApi.updateUser(target.id, body) : userApi.createUser(body as AccessUserInput),
    onError(error) {
      if (!target && withAccess && error instanceof ApiClientError && error.status === 409) {
        void offerSameSignIn(error);
        return;
      }

      notSaved(error);
    },
    onSuccess(response) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessUsers() });
      showToast({
        recordId: response.data.id,
        title: user ? `${Noun} updated` : linked ? `${Noun} added` : `${Noun} created`,
        variant: 'success',
      });
      onClose();
    },
  });

  const update = <K extends keyof FormValues>(name: K, value: FormValues[K]) =>
    setValues((current) => ({ ...current, [name]: value }));

  // Someone on the Employees list: their details fill the form, which stays editable.
  const fillFrom = (employee: Employee) => {
    setValues((current) => ({
      ...current,
      designation: employee.designation ?? current.designation,
      email: employee.officialEmail ?? current.email,
      employeeCode: employee.employeeCode,
      mobile: employee.mobile?.replace(/\D/g, '').slice(-10) || current.mobile,
      name: employee.employeeName,
    }));

    if (employee.hospitalId) {
      setHomeId(employee.hospitalId);
      setAccessIds([employee.hospitalId]);
    }
  };

  const chooseHome = (id: string) => {
    setHomeId(id);
    // A single-location role holds exactly its home; otherwise the home must be inside the set.
    setAccessIds((current) =>
      isSingle ? (id ? [id] : []) : current.includes(id) || !id ? current : [...current, id],
    );
  };

  function submit() {
    // Their admin side is Admins' to change: here only the operator role (None takes it off) and,
    // once changed, the ticks.
    if (alsoAdmin) {
      if (!user && !values.operatorRoleId) {
        showToast({
          description: `Choose the operator role ${target.name} also works as.`,
          title: 'Choose an operator role',
          variant: 'error',
        });
        return;
      }

      if (values.operatorRoleId && !operatorLocation) {
        needsOperatorLocation();
        return;
      }

      saveMutation.mutate({
        ...(ticked && values.operatorRoleId ? { access } : {}),
        operatorHospitalId: values.operatorRoleId ? operatorLocation : null,
        operatorRoleId: values.operatorRoleId || null,
      });
      return;
    }

    if (
      !values.name.trim() ||
      !values.mobile.match(/^\d{10}$/) ||
      !values.roleId ||
      !emailPattern.test(values.email.trim()) ||
      (!user && !values.employeeCode.trim())
    ) {
      showToast({
        description: 'Enter a name, 10-digit mobile number, email, code, and role.',
        title: 'Complete the required fields',
        variant: 'error',
      });
      return;
    }

    // Default first: the API keeps the first location as the user's default location, so with
    // none chosen the first added location becomes the default.
    const hospitalIds = homeId
      ? [homeId, ...accessIds.filter((id) => id !== homeId)]
      : [...accessIds];

    if (scope === 'ALL' && !homeId) {
      showToast({
        description: `Choose where ${values.name.trim() || 'this user'} starts after signing in.`,
        title: 'Select a default location',
        variant: 'error',
      });
      return;
    }

    if (isSingle && hospitalIds.length !== 1) {
      showToast({
        description: `The ${selectedRole?.name ?? ''} role works at one location, so select exactly one.`,
        title: 'Select a location',
        variant: 'error',
      });
      return;
    }
    if (scope === 'MULTI' && hospitalIds.length === 0) {
      showToast({
        description: `The ${selectedRole?.name ?? ''} role needs at least one location.`,
        title: 'Select a location',
        variant: 'error',
      });
      return;
    }

    const besideAdmin = operatorRoles.length > 0 && offersOperatorRole && values.operatorRoleId;
    if (besideAdmin && !operatorLocation) {
      needsOperatorLocation();
      return;
    }

    // No avatarUrl: the field was removed from this dialog, and leaving it out means an edit
    // keeps whatever avatar a user already has.
    const payload: AccessUserInput = {
      // Blank on an edit clears it (null); on create it is simply left out.
      designation: values.designation.trim() || (user ? null : undefined),
      email: values.email.trim().toLowerCase(),
      employeeCode: values.employeeCode.trim(),
      hospitalIds,
      mobile: values.mobile,
      name: values.name.trim(),
      // Not offered (an operator role chosen as the main role): any held beside it comes off.
      operatorRoleId: operatorRoles.length
        ? (offersOperatorRole && values.operatorRoleId) || null
        : undefined,
      operatorHospitalId: operatorRoles.length
        ? (besideAdmin && operatorLocation) || null
        : undefined,
      roleId: values.roleId,
      status: values.isActive ? 'ACTIVE' : 'DISABLED',
      ...(withAccess ? { access } : {}),
    };

    if (user) {
      const { employeeCode: _employeeCode, ...rest } = payload;
      saveMutation.mutate(rest);
      return;
    }

    saveMutation.mutate(payload);
  }

  return (
    <>
      <Modal
        footer={
          <div className="flex justify-end gap-2">
            <Button
              disabled={saveMutation.isPending}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={saveMutation.isPending} onClick={submit} type="button">
              {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {user ? 'Save changes' : `Add ${noun}`}
            </Button>
          </div>
        }
        // While the location picker is open over it, Esc and outside clicks close only the picker.
        onClose={() => {
          if (!pickerOpen) onClose();
        }}
        open
        side
        title={user ? `Edit ${noun}` : `Add ${noun}`}
      >
        <div className="space-y-4">
          {alsoAdmin ? (
            <>
              <p
                className="rounded-md border border-ds-border bg-ds-subtle px-3 py-2 text-sm text-ds-text-2"
                role="note"
              >
                {linked
                  ? `${target.name} already signs in as an admin (${target.roles[0]?.name ?? 'no role'}). They become an operator on that same sign-in, and show on Admins and Operators both.`
                  : `${target.name} is also an admin (${target.roles[0]?.name ?? 'no role'}), so their details, role and locations are changed on Admins. None takes them off Operators; they stay an admin.`}
              </p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                {(
                  [
                    ['Name', target.name],
                    ['Email', target.email ?? '—'],
                    ['Mobile', target.mobile],
                  ] as const
                ).map(([label, value]) => (
                  <div className="contents" key={label}>
                    <dt className="text-ds-muted">{label}</dt>
                    <dd className="font-medium text-ds-text">{value}</dd>
                  </div>
                ))}
              </dl>
              <Field label="Operator role" name="operatorRoleId" required={!user}>
                <Select
                  id="operatorRoleId"
                  onChange={(event) => update('operatorRoleId', event.target.value)}
                  value={values.operatorRoleId}
                >
                  <option value="">{user ? 'None' : 'Select an operator role'}</option>
                  {operatorRoles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {values.operatorRoleId ? (
                <>
                  {operatorLocationField}
                  <p className="text-xs text-ds-muted">
                    One sign-in: these ticks apply to their admin work too.
                  </p>
                </>
              ) : null}
            </>
          ) : (
            <>
              {!user && hasPermission('EMPLOYEE_VIEW') ? (
                <EmployeeSearch id="employee-pick" label="Pick from Employees" onPick={fillFrom} />
              ) : null}

              {credentialsLockedUntil ? (
                <p
                  className="flex items-start gap-2 rounded-md border border-ds-border bg-ds-subtle px-3 py-2 text-sm text-ds-muted"
                  role="note"
                >
                  <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {user?.name} is signed in. Their email and mobile can be changed after{' '}
                    {credentialsLockedUntil.toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                    , or once they sign out.
                  </span>
                </p>
              ) : null}

              <Field label="Name" name="name" required>
                <Input
                  id="name"
                  onChange={(event) => update('name', event.target.value)}
                  placeholder="Name"
                  value={values.name}
                />
              </Field>

              <Field label="Email" name="email" required>
                <Input
                  disabled={contactLocked}
                  id="email"
                  onChange={(event) => update('email', event.target.value)}
                  placeholder="Email"
                  type="email"
                  value={values.email}
                />
              </Field>

              <Field label="Employee code" name="employeeCode" required={!user}>
                <Input
                  disabled={Boolean(user)}
                  id="employeeCode"
                  onChange={(event) => update('employeeCode', event.target.value)}
                  placeholder="Employee code"
                  value={values.employeeCode}
                />
              </Field>

              <Field label="Mobile" name="mobile" required>
                <div className="flex">
                  <span className="inline-flex items-center rounded-l-md border border-r-0 border-ds-border bg-ds-subtle px-3 text-sm text-ds-muted">
                    +91
                  </span>
                  <Input
                    className="rounded-l-none"
                    disabled={contactLocked}
                    id="mobile"
                    inputMode="numeric"
                    maxLength={10}
                    onChange={(event) => update('mobile', event.target.value.replace(/\D/g, ''))}
                    value={values.mobile}
                  />
                </div>
              </Field>

              {isSelf ? (
                <p className="text-xs text-ds-muted" role="note">
                  Your email and mobile receive your sign-in codes, so another administrator changes
                  them.
                </p>
              ) : null}

              <Field label="Designation" name="designation">
                <Input
                  id="designation"
                  onChange={(event) => update('designation', event.target.value)}
                  value={values.designation}
                />
              </Field>

              <Field label="Role" name="roleId" required>
                <Select
                  id="roleId"
                  onChange={(event) => {
                    update('roleId', event.target.value);
                    const next = roles.find((role) => role.id === event.target.value);
                    // Another type starts from what that type gives.
                    if (withAccess) setAccess(accessOfRole(next));
                    // Switching to a single-location role trims the set back to the home location.
                    if (next?.locationScope === 'SINGLE') setAccessIds(homeId ? [homeId] : []);
                  }}
                  value={values.roleId}
                >
                  <option value="">Select a role</option>
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                </Select>
              </Field>

              {offersOperatorRole ? (
                <Field label="Operator role" name="operatorRoleId">
                  <Select
                    id="operatorRoleId"
                    onChange={(event) => update('operatorRoleId', event.target.value)}
                    value={values.operatorRoleId}
                  >
                    <option value="">None</option>
                    {operatorRoles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              {offersOperatorRole && values.operatorRoleId ? operatorLocationField : null}

              {/* Required for an all-locations role; otherwise the first assigned location is the default. */}
              <Field label="Default location" name="location" required={scope === 'ALL'}>
                <Select
                  id="location"
                  onChange={(event) => chooseHome(event.target.value)}
                  value={homeId}
                >
                  <option value="">Select default location</option>
                  {/* Only active locations are offered; a user's current one made inactive since stays. */}
                  {homeId && !hospitals.some((hospital) => hospital.id === homeId) ? (
                    <option value={homeId}>{nameOf(homeId)} (inactive)</option>
                  ) : null}
                  {hospitals.map((hospital) => (
                    <option key={hospital.id} value={hospital.id}>
                      {hospital.hospitalCode} - {hospital.hospitalName}
                    </option>
                  ))}
                </Select>
              </Field>

              <Toggle
                checked={values.isActive}
                label="Active"
                onChange={(value) => update('isActive', value)}
              />

              <div>
                <p className="mb-2 text-sm font-medium text-ds-text-2">
                  Location(s) Access
                  {isSingle || scope === 'MULTI' ? (
                    <>
                      <RequiredMark />
                      <span className="sr-only"> (required)</span>
                    </>
                  ) : null}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={!canPickLocations}
                    onClick={() => setPickerOpen(true)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <MapPin className="h-4 w-4" />
                    Add locations
                  </Button>
                  <Button
                    disabled={accessIds.length === 0}
                    onClick={() => {
                      setAccessIds([]);
                      setHomeId('');
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Clear All
                  </Button>
                </div>

                {scope === 'ALL' ? (
                  <p className="mt-2 text-xs text-ds-muted">
                    {selectedRole?.name} reaches every location, so only the default location is
                    needed.
                  </p>
                ) : accessIds.length === 0 ? (
                  <p className="mt-2 text-xs text-ds-muted">No locations added yet.</p>
                ) : (
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {accessIds.map((id) => (
                      <li
                        className="flex items-center gap-1 rounded-full bg-ds-selected px-3 py-1 text-xs font-medium text-ds-link"
                        key={id}
                      >
                        {nameOf(id)}
                        {id === homeId ? <span className="opacity-70">(default)</span> : null}
                        <button
                          aria-label={`Remove ${nameOf(id)}`}
                          onClick={() => {
                            setAccessIds((current) => current.filter((value) => value !== id));
                            if (id === homeId) setHomeId('');
                          }}
                          type="button"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {withAccess && (!alsoAdmin || values.operatorRoleId)
            ? operatorAccess.map(({ boxes, heading }) => (
                <fieldset className="space-y-2" key={heading}>
                  <legend className="mb-2 flex w-full items-center gap-3 text-sm text-ds-muted">
                    <span aria-hidden="true" className="h-px flex-1 bg-ds-divider" />
                    {heading}
                    <span aria-hidden="true" className="h-px flex-1 bg-ds-divider" />
                  </legend>
                  {boxes.map(({ codes, hint, label }) => (
                    <div key={label}>
                      <label className="flex cursor-pointer items-center gap-3 text-sm">
                        <input
                          aria-describedby={hint ? `${codes[0]}-hint` : undefined}
                          checked={codes.every((code) => access.includes(code))}
                          className="h-4 w-4 accent-ds-primary"
                          onChange={(event) => {
                            setTicked(true);
                            setAccess((current) =>
                              event.target.checked
                                ? [...new Set([...current, ...codes])]
                                : current.filter((code) => !codes.includes(code)),
                            );
                          }}
                          type="checkbox"
                        />
                        <span className="font-medium text-ds-text-2">{label}</span>
                      </label>
                      {hint ? (
                        <p className="ml-7 text-xs text-ds-muted" id={`${codes[0]}-hint`}>
                          {hint}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </fieldset>
              ))
            : null}
        </div>
      </Modal>

      {pickerOpen ? (
        <LocationPickerDialog
          onCancel={() => setPickerOpen(false)}
          onConfirm={(ids) => {
            setAccessIds(ids);
            if (!ids.includes(homeId)) setHomeId(ids[0] ?? '');
            setPickerOpen(false);
          }}
          selectedIds={accessIds}
          singleSelect={isSingle}
        />
      ) : null}
    </>
  );
}
