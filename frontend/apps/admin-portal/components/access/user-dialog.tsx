'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccessRole, AccessUser, AccessUserInput, Employee } from '@aahar/api-client';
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
  roleIds: string[];
}

function toFormValues(user: AccessUser | null): FormValues {
  return {
    designation: user?.designation ?? '',
    email: user?.email ?? '',
    employeeCode: user?.employeeCode ?? '',
    isActive: user ? user.status === 'ACTIVE' : true,
    mobile: user?.mobile ?? '',
    name: user?.name ?? '',
    roleIds: user?.roles.map((role) => role.id) ?? [],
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

/** The operator ticks these roles give together. */
const accessOf = (roles: AccessRole[]) => [...new Set(roles.flatMap(accessOfRole))];

/** Roles to tick, each with what it is for. */
function RoleTicks({
  heading,
  hint,
  onToggle,
  required = false,
  roles,
  selectedIds,
}: Readonly<{
  heading: string;
  hint?: string;
  onToggle: (role: AccessRole, checked: boolean) => void;
  required?: boolean;
  roles: AccessRole[];
  selectedIds: string[];
}>) {
  if (!roles.length) return null;

  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ds-text-2">
        {heading}
        {required ? (
          <>
            <RequiredMark />
            <span className="sr-only"> (required)</span>
          </>
        ) : null}
        {hint ? <span className="ml-2 text-xs font-normal text-ds-muted">{hint}</span> : null}
      </legend>
      <div className="divide-y divide-ds-divider rounded-md border border-ds-border">
        {roles.map((role) => (
          <label
            className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm hover:bg-ds-subtle"
            key={role.id}
          >
            <input
              aria-describedby={role.description ? `role-${role.id}-about` : undefined}
              aria-label={role.name}
              checked={selectedIds.includes(role.id)}
              className="mt-0.5 h-4 w-4 accent-ds-primary"
              onChange={(event) => onToggle(role, event.target.checked)}
              type="checkbox"
            />
            <span className="min-w-0">
              <span className="block font-medium text-ds-text">{role.name}</span>
              {role.description ? (
                <span className="block text-xs text-ds-muted" id={`role-${role.id}-about`}>
                  {role.description}
                </span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function UserDialog({
  onClose,
  roles,
  user,
}: Readonly<{
  onClose: () => void;
  /** The roles that may be given. */
  roles: AccessRole[];
  user: AccessUser | null;
}>) {
  const [values, setValues] = useState<FormValues>(() => toFormValues(user));
  // Their own operator ticks on an edit; a new user's come from the roles ticked.
  const [access, setAccess] = useState<string[]>(() => user?.access ?? []);
  const { currentUser, hasPermission, roles: myRoles } = useAuth();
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
  // Your own email and mobile receive your sign-in codes: another administrator changes them.
  const isSelf = Boolean(user) && currentUser?.id === user?.id;
  const contactLocked = Boolean(credentialsLockedUntil) || isSelf;

  // One held already stays listed even where it can no longer be given.
  const offered = [
    ...roles,
    ...(user?.roles.filter((held) => !roles.some((role) => role.id === held.id)) ?? []),
  ];
  const selected = offered.filter((role) => values.roleIds.includes(role.id));
  const operatorRole = selected.find((role) => role.isOperator);
  // The widest role decides how many locations they hold, as on the server.
  const widest = (among: AccessRole[]) =>
    (['ALL', 'MULTI', 'SINGLE'] as const)
      .map((scope) => among.find((role) => role.locationScope === scope))
      .find(Boolean);
  const selectedRole = widest(selected);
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

  // The one location an operator role beside another role works at (the user, 2026-12-17): one
  // of their locations, or any for an all-locations role. With only one to pick, it is that one.
  const [operatorHospitalId, setOperatorHospitalId] = useState(
    () => user?.operatorHospitalId ?? '',
  );
  const operatorPlaces =
    scope === 'ALL'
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
  const besideAnother = Boolean(operatorRole) && selected.length > 1;

  function toggleRole(role: AccessRole, checked: boolean) {
    // Only one operator role: ticking another replaces it.
    const next = checked
      ? [...selected.filter((held) => !(role.isOperator && held.isOperator)), role]
      : selected.filter((held) => held.id !== role.id);
    const kept = accessOf(next);
    const dropped = accessOf(selected).filter((code) => !kept.includes(code));

    update(
      'roleIds',
      next.map(({ id }) => id),
    );
    // What the role gives is ticked with it and goes with it; ticks changed by hand stay.
    setAccess((current) => [
      ...new Set([
        ...current.filter((code) => !dropped.includes(code)),
        ...(checked ? accessOf([role]) : []),
      ]),
    ]);
    // Down to single-location roles, the set is trimmed back to the home location.
    if (widest(next)?.locationScope === 'SINGLE') setAccessIds(homeId ? [homeId] : []);
  }
  const saveMutation = useMutation({
    mutationFn: (body: AccessUserInput | Partial<AccessUserInput>) =>
      user ? userApi.updateUser(user.id, body) : userApi.createUser(body as AccessUserInput),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: user ? 'User was not updated' : 'User was not created',
        variant: 'error',
      });
    },
    onSuccess(response) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessUsers() });
      showToast({
        recordId: response.data.id,
        title: user ? 'User updated' : 'User created',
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
    if (
      !values.name.trim() ||
      !values.mobile.match(/^\d{10}$/) ||
      !selected.length ||
      !emailPattern.test(values.email.trim()) ||
      (!user && !values.employeeCode.trim())
    ) {
      showToast({
        description: 'Enter a name, 10-digit mobile number, email, code, and at least one role.',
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

    if (besideAnother && !operatorLocation) {
      showToast({
        description: 'An operator works at one location: choose where they work as an operator.',
        title: 'Choose the operator location',
        variant: 'error',
      });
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
      operatorHospitalId: (besideAnother && operatorLocation) || null,
      roleIds: selected.map((role) => role.id),
      status: values.isActive ? 'ACTIVE' : 'DISABLED',
      // Without an operator role nothing of its ticks stays: only what their other roles give.
      ...(operatorRole
        ? { access }
        : user?.roles.some((role) => role.isOperator)
          ? { access: accessOf(selected) }
          : {}),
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
              {user ? 'Save changes' : 'Add user'}
            </Button>
          </div>
        }
        // While the location picker is open over it, Esc and outside clicks close only the picker.
        onClose={() => {
          if (!pickerOpen) onClose();
        }}
        open
        side
        title={user ? 'Edit user' : 'Add user'}
      >
        <div className="space-y-4">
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

          <RoleTicks
            heading="Roles"
            hint="Tick as many as they need"
            onToggle={toggleRole}
            required
            roles={offered.filter((role) => !role.isOperator)}
            selectedIds={values.roleIds}
          />
          <RoleTicks
            heading="Operator role"
            hint="Only one: ticking another replaces it"
            onToggle={toggleRole}
            roles={offered.filter((role) => role.isOperator)}
            selectedIds={values.roleIds}
          />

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

          {besideAnother ? (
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
          ) : null}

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
                {selectedRole?.name} reaches every location, so only the default location is needed.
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

          {operatorRole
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
