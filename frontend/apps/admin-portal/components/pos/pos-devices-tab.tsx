'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Loader2, Pencil, Plus, UserPlus, Utensils, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';
import type { PosDevice, PosDeviceCounter, PosDeviceInput } from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { confirmStatusChange, useConfirm } from '@/components/confirm-provider';
import { DataTable } from '@/components/data-table';
import { RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
import { useLocationContext } from '@/components/location-context';
import { useToast } from '@/components/toast-provider';
import { Modal, Toggle } from '@/components/ui-controls';
import { Badge, Field, FieldError, Input, Panel, Select, Skeleton } from '@/components/ui';
import { EndStuckShiftDialog } from '@/components/pos/end-stuck-shift-dialog';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
import { OrderKeyButton } from '@/components/order-key-button';
import { RestaurantAccessibilityModal } from '@/components/pos/restaurant-accessibility-modal';
import {
  FilterBar,
  PaginationControls,
  TableState,
  ToggleField,
} from '@/components/pos/shared/components';
import type { ActiveFilter } from '@/components/pos/shared/types';
import {
  activeFilterToBoolean,
  applyValidationErrors,
  defaultPageLimit,
  formatLocationOption,
  optionalText,
  useHospitalOptions,
  useRestaurantOptions,
} from '@/components/pos/shared/utils';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { StatusToggleCell } from '@/components/organization/shared/list-controls';
import { useLegalEntityNames } from '@/components/organization/shared/hooks';
import {
  LegalEntityCell,
  LegalEntitySelect,
} from '@/components/organization/shared/legal-entity-select';

const deviceText = (maxLength: number) =>
  optionalText(maxLength).regex(
    /^$|^[A-Za-z0-9][A-Za-z0-9 ._-]*$/,
    'Use letters, numbers, spaces, dots, hyphens or underscores only.',
  );

// The API's host name rule (RFC 1123, create-pos-device.dto.ts): dot-separated parts of letters,
// digits and hyphens, 1-63 characters each, no hyphen at either end; 253 in all. Empty is allowed.
const hostNameText = optionalText(253).regex(
  /^$|^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/,
  'Enter a valid host name: letters, numbers and hyphens, with dots between parts (e.g. MAX-LKO-POS-01).',
);

const posDeviceSchema = z.object({
  code: deviceText(50).min(1, 'Code is required.'),
  hospitalId: z.string().uuid('Select a location.'),
  /** Empty: not linked to an entity. */
  legalEntityId: z.string(),
  hostName: hostNameText,
  isActive: z.boolean(),
  isInvoicePrintEnabled: z.boolean(),
  isKotPrintEnabled: z.boolean(),
  name: deviceText(150).min(1, 'Name is required.'),
  restaurantIds: z.array(z.string().uuid()).default([]),
  // Who may open its till, each only on their own computer.
  users: z
    .array(
      z.object({
        hostName: hostNameText.min(1, 'Enter their computer’s name.'),
        userId: z.string().uuid('Select a user.'),
      }),
    )
    .refine(
      (users) => new Set(users.map((user) => user.userId)).size === users.length,
      'List each user once.',
    ),
});

type PosDeviceFormValues = z.infer<typeof posDeviceSchema>;

const sinceDay = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });

/**
 * Each restaurant the device serves, with the counter its till bills at there (made or linked as
 * the device is saved) and the shift open at it. One no till reaches could never be ended on a
 * till: it is flagged, and an admin who closes days ends it here.
 */
function DeviceRestaurantsCell({
  canEnd,
  device,
  onEnd,
}: Readonly<{ canEnd: boolean; device: PosDevice; onEnd: (counter: PosDeviceCounter) => void }>) {
  if (device.restaurants.length === 0) return <span>Not mapped</span>;

  return (
    <ul className="grid gap-2">
      {device.restaurants.map((restaurant) => (
        <li className="min-w-0" key={restaurant.id}>
          <span className="block truncate">{restaurant.restaurantName}</span>
          {device.counters
            .filter((counter) => counter.restaurantId === restaurant.id)
            .map((counter) => {
              const shift = counter.openShift;

              return (
                <span className="flex flex-col items-start gap-1" key={counter.id}>
                  {shift ? (
                    <>
                      <Badge
                        className="normal-case"
                        variant={counter.hasTill ? 'success' : 'warning'}
                      >
                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
                        {counter.hasTill ? 'Shift open' : 'No till to end it'}
                      </Badge>
                      <span className="truncate text-xs text-ds-muted">
                        {shift.openedByName ?? 'A cashier'} · since{' '}
                        {sinceDay.format(new Date(shift.openedAt))}
                      </span>
                      {!counter.hasTill && canEnd ? (
                        <Button
                          onClick={() => onEnd(counter)}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          End shift
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </span>
              );
            })}
        </li>
      ))}
    </ul>
  );
}

const posDeviceFormId = 'pos-device-form';

function PosDeviceForm({
  editingDevice,
  onClose,
  open,
}: Readonly<{
  editingDevice?: PosDevice;
  onClose: () => void;
  open: boolean;
}>) {
  const form = useForm<PosDeviceFormValues>({
    // Field rules (the host name's) run when a field is left, then as it is corrected; the
    // whole form is still checked on Submit.
    mode: 'onTouched',
    defaultValues: {
      code: '',
      hospitalId: '',
      legalEntityId: '',
      hostName: '',
      isActive: true,
      isInvoicePrintEnabled: false,
      isKotPrintEnabled: false,
      name: '',
      restaurantIds: [],
      users: [],
    },
  });
  const userRows = useFieldArray({ control: form.control, name: 'users' });
  const hospitalsQuery = useHospitalOptions();
  const { isAllLocations, scopedHospitalId } = useLocationContext();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const isActive = form.watch('isActive');
  const isKotPrintEnabled = form.watch('isKotPrintEnabled');
  const isInvoicePrintEnabled = form.watch('isInvoicePrintEnabled');
  const selectedHospitalId = form.watch('hospitalId');
  const selectedRestaurantIds = form.watch('restaurantIds');
  // Same query as the Restaurant's Accessibility pop-up, so both list the same restaurants.
  const restaurantsQuery = useRestaurantOptions(selectedHospitalId || undefined);
  const hospitals = hospitalsQuery.data;
  const pickedUsers = form.watch('users');
  const userOptionsQuery = useQuery({
    enabled: open && Boolean(selectedHospitalId),
    queryFn: async () => (await organizationApi.listPosDeviceUserOptions(selectedHospitalId)).data,
    queryKey: queryKeys.posDeviceUserOptions(selectedHospitalId),
  });
  // A listed user no longer at the location still shows by name, to be kept or removed.
  const userOptions = [
    ...(userOptionsQuery.data ?? []),
    ...(editingDevice?.users ?? [])
      .filter((user) => !userOptionsQuery.data?.some((option) => option.id === user.userId))
      .map((user) => ({ employeeCode: user.employeeCode, id: user.userId, name: user.name })),
  ];
  // A device bills under its location's entity unless another one is chosen.
  const locationEntityId = (hospitalId: string) =>
    hospitals?.find((hospital) => hospital.id === hospitalId)?.legalEntityId ?? '';

  const toggleRestaurant = (restaurantId: string) => {
    form.setValue(
      'restaurantIds',
      selectedRestaurantIds.includes(restaurantId)
        ? selectedRestaurantIds.filter((id) => id !== restaurantId)
        : [...selectedRestaurantIds, restaurantId],
    );
  };

  // Filled when it opens; after that only while untouched, so a refresh of the locations (live
  // changes) never wipes what is being typed.
  const isDirty = form.formState.isDirty;
  const filled = useRef(false);
  useEffect(() => {
    if (!open) {
      filled.current = false;
      return;
    }

    if (filled.current && isDirty) {
      return;
    }

    filled.current = true;
    if (editingDevice) {
      form.reset({
        code: editingDevice.code,
        hospitalId: editingDevice.hospitalId,
        legalEntityId: editingDevice.legalEntityId ?? locationEntityId(editingDevice.hospitalId),
        hostName: editingDevice.hostName ?? '',
        isActive: editingDevice.isActive,
        isInvoicePrintEnabled: editingDevice.isInvoicePrintEnabled,
        isKotPrintEnabled: editingDevice.isKotPrintEnabled,
        name: editingDevice.name,
        restaurantIds: editingDevice.restaurantIds,
        users: editingDevice.users.map(({ hostName, userId }) => ({ hostName, userId })),
      });
    } else {
      form.reset({
        code: '',
        hospitalId: scopedHospitalId ?? '',
        legalEntityId: locationEntityId(scopedHospitalId ?? ''),
        hostName: '',
        isActive: true,
        isInvoicePrintEnabled: false,
        isKotPrintEnabled: false,
        name: '',
        restaurantIds: [],
        users: [],
      });
    }
    // hospitals: the location's entity is known once the locations have loaded.
  }, [editingDevice, form, hospitals, isDirty, open, scopedHospitalId]);

  const mutation = useMutation({
    mutationFn: (body: PosDeviceInput) =>
      editingDevice
        ? organizationApi.updatePosDevice(editingDevice.id, body)
        : organizationApi.createPosDevice(body),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: editingDevice ? 'POS device was not updated' : 'POS device was not created',
        variant: 'error',
      });
    },
    onSuccess(response) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.posDevices() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.paymentMachinePosDeviceOptions() });
      showToast({
        recordId: response.data.id,
        title: editingDevice ? 'POS device updated' : 'POS device created',
        variant: 'success',
      });
      onClose();
    },
  });

  const handleSubmit = form.handleSubmit((values) => {
    const parsed = posDeviceSchema.safeParse(values);

    if (!parsed.success) {
      applyValidationErrors(form, parsed.error);
      return;
    }

    // Send the mapping only when it was edited here. The saved mapping can still hold a
    // restaurant deactivated since, which the service rejects, so re-sending it untouched failed
    // every edit of the device; it would also undo a change made meanwhile in the Restaurant's
    // Accessibility pop-up. An edited mapping keeps only restaurants the picker can show.
    const picked = parsed.data.restaurantIds;
    const mappingUnchanged =
      editingDevice !== undefined &&
      editingDevice.hospitalId === parsed.data.hospitalId &&
      picked.length === editingDevice.restaurantIds.length &&
      picked.every((id) => editingDevice.restaurantIds.includes(id));
    const restaurantIds = mappingUnchanged
      ? undefined
      : picked.filter((id) => restaurantsQuery.data?.some((restaurant) => restaurant.id === id));

    mutation.mutate({
      code: parsed.data.code,
      hospitalId: parsed.data.hospitalId,
      legalEntityId: parsed.data.legalEntityId || null,
      hostName: parsed.data.hostName.trim(),
      isActive: parsed.data.isActive,
      isInvoicePrintEnabled: parsed.data.isInvoicePrintEnabled,
      isKotPrintEnabled: parsed.data.isKotPrintEnabled,
      name: parsed.data.name,
      restaurantIds,
      users: parsed.data.users,
    });
  });

  return (
    <Modal
      side
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={mutation.isPending} form={posDeviceFormId} type="submit">
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {editingDevice ? 'Save changes' : 'Add POS device'}
          </Button>
        </div>
      }
      onClose={onClose}
      open={open}
      title={editingDevice ? 'Edit POS device' : 'New POS device'}
    >
      <form
        className="grid gap-4"
        id={posDeviceFormId}
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <Field error={form.formState.errors.name?.message} label="Name" name="pos-name" required>
          <Input id="pos-name" {...form.register('name')} />
        </Field>
        <Field error={form.formState.errors.code?.message} label="Code" name="pos-code" required>
          <Input id="pos-code" {...form.register('code')} />
        </Field>
        <ToggleField
          label="Active"
          onChange={(checked) => form.setValue('isActive', checked)}
          value={isActive}
        />
        <Field
          error={form.formState.errors.hospitalId?.message}
          label="Location"
          name="pos-location"
          required
        >
          <Select
            disabled={hospitalsQuery.isLoading || !isAllLocations}
            id="pos-location"
            {...form.register('hospitalId', {
              // Restaurants belong to one location, and the service rejects any that are not
              // in the selected one, so a change of location clears the picks.
              onChange: (event: ChangeEvent<HTMLSelectElement>) => {
                form.setValue('restaurantIds', []);
                // The entity follows the location, unless another one was chosen.
                const entityId = form.getValues('legalEntityId');

                if (!entityId || entityId === locationEntityId(selectedHospitalId)) {
                  form.setValue('legalEntityId', locationEntityId(event.target.value));
                }
              },
            })}
          >
            <option value="">Select location</option>
            {hospitalsQuery.data?.map((hospital) => (
              <option key={hospital.id} value={hospital.id}>
                {formatLocationOption(hospital)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Restaurants" name="pos-restaurants">
          <div
            aria-label="Restaurants"
            className="grid max-h-56 gap-2 overflow-y-auto"
            role="group"
          >
            {!selectedHospitalId ? (
              <p className="text-sm text-ds-muted">Select a location to choose its restaurants.</p>
            ) : null}
            {selectedHospitalId && restaurantsQuery.isLoading ? (
              <Skeleton className="h-11" />
            ) : null}
            {selectedHospitalId && restaurantsQuery.isError ? (
              <p className="text-sm text-ds-status-bad-fg">
                {getApiErrorMessage(restaurantsQuery.error)}
              </p>
            ) : null}
            {selectedHospitalId &&
            !restaurantsQuery.isLoading &&
            restaurantsQuery.data?.length === 0 ? (
              <p className="text-sm text-ds-muted">
                No active restaurants found for this location.
              </p>
            ) : null}
            {selectedHospitalId
              ? restaurantsQuery.data?.map((restaurant) => (
                  <label
                    className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md border bg-white px-3 text-sm font-medium text-ds-text-2 shadow-xs"
                    key={restaurant.id}
                  >
                    <input
                      checked={selectedRestaurantIds.includes(restaurant.id)}
                      className="h-4 w-4 accent-ds-primary"
                      onChange={() => toggleRestaurant(restaurant.id)}
                      type="checkbox"
                    />
                    {restaurant.restaurantName}
                  </label>
                ))
              : null}
          </div>
        </Field>
        <Field
          error={form.formState.errors.legalEntityId?.message}
          label="Entity"
          name="pos-entity"
        >
          <LegalEntitySelect
            id="pos-entity"
            value={form.watch('legalEntityId')}
            {...form.register('legalEntityId')}
          />
        </Field>
        <Field error={form.formState.errors.hostName?.message} label="Host name" name="pos-host">
          <Input
            id="pos-host"
            placeholder="Optional, for reference"
            {...form.register('hostName', {
              validate: (value) => {
                const result = hostNameText.safeParse(value);

                return (
                  result.success || (result.error.issues[0]?.message ?? 'Enter a valid host name.')
                );
              },
            })}
          />
        </Field>
        <Field error={form.formState.errors.users?.message} label="Users" name="pos-users">
          <div aria-label="Users" className="grid gap-2" role="group">
            <p className="text-xs text-ds-muted">
              Only these users can open this POS, each on their own computer. Its name is in
              Windows: Settings → System → About → Device name.
            </p>
            {userRows.fields.map((row, index) => {
              const errors = form.formState.errors.users?.[index];

              return (
                <div
                  className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                  key={row.id}
                >
                  <div className="[&>*+*]:mt-1">
                    <Select
                      aria-label={`User ${index + 1}`}
                      disabled={!selectedHospitalId}
                      {...form.register(`users.${index}.userId`)}
                    >
                      <option value="">Select user</option>
                      {userOptions
                        .filter(
                          (option) =>
                            option.id === pickedUsers[index]?.userId ||
                            !pickedUsers.some((picked) => picked.userId === option.id),
                        )
                        .map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name} ({option.employeeCode})
                          </option>
                        ))}
                    </Select>
                    <FieldError>{errors?.userId?.message}</FieldError>
                  </div>
                  <div className="[&>*+*]:mt-1">
                    <Input
                      aria-label={`User ${index + 1}’s computer name`}
                      // A computer's name, not a person's: kept as typed (the Input would Title Case
                      // a field named …hostName inside the users list).
                      autoCapitalize="none"
                      placeholder="Computer name"
                      {...form.register(`users.${index}.hostName`)}
                    />
                    <FieldError>{errors?.hostName?.message}</FieldError>
                  </div>
                  <Button
                    className="justify-self-end"
                    aria-label={`Remove user ${index + 1}`}
                    onClick={() => userRows.remove(index)}
                    type="button"
                    variant="ghost"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              );
            })}
            {selectedHospitalId ? null : (
              <p className="text-sm text-ds-muted">Select a location to choose its users.</p>
            )}
            <Button
              className="justify-self-start"
              disabled={!selectedHospitalId}
              onClick={() => userRows.append({ hostName: '', userId: '' })}
              type="button"
              variant="outline"
            >
              <UserPlus className="h-4 w-4" />
              Add user
            </Button>
          </div>
        </Field>
        <ToggleField
          description="Prints the KOT on this till's printer by itself once a bill is paid."
          label="KOT print"
          onChange={(checked) => form.setValue('isKotPrintEnabled', checked)}
          value={isKotPrintEnabled}
        />
        <ToggleField
          description="Prints the bill on this till's printer by itself once it is paid."
          label="Invoice print"
          onChange={(checked) => form.setValue('isInvoicePrintEnabled', checked)}
          value={isInvoicePrintEnabled}
        />
      </form>
    </Modal>
  );
}

/** A print switch's state in words, beside it, as the Status column shows Active / Inactive. */
function OnOffLabel({ on }: Readonly<{ on: boolean }>) {
  return (
    <span className={cn('text-xs font-bold', on ? 'text-ds-status-ok-fg' : 'text-ds-muted')}>
      {on ? 'On' : 'Off'}
    </span>
  );
}

export function PosDevicesTab() {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('POS_DEVICE_CREATE');
  const canEdit = hasPermission('POS_DEVICE_UPDATE');
  const canEndShifts = hasPermission('POS_DAY_CLOSE');
  const [endingAt, setEndingAt] = useState<PosDeviceCounter | null>(null);
  const entityNamesQuery = useLegalEntityNames();
  const { scopedHospitalId } = useLocationContext();
  const [accessibilityDevice, setAccessibilityDevice] = useState<PosDevice | undefined>();
  const [activeFilter, setActiveFilter] = useUrlParam<ActiveFilter>('status', '', [
    'active',
    'inactive',
  ]);
  const [editingDevice, setEditingDevice] = useState<PosDevice | undefined>();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [limit, setLimit] = useState(defaultPageLimit);
  const [page, setPage] = useUrlNumberParam('page');
  // Queries and the URL wait for a pause in typing; the box updates at once.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const query = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listPosDevices({
          hospitalId: scopedHospitalId,
          isActive: activeFilterToBoolean(activeFilter),
          limit,
          page,
          search,
          sortBy: 'createdAt',
          sortOrder: 'desc',
        })
      ).data,
    queryKey: queryKeys.posDevices({ activeFilter, limit, page, scopedHospitalId, search }),
  });
  const items = query.data?.items ?? [];
  const meta = query.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  // Grid toggles for Status, KOT Print and Invoice Print write straight through to the record.
  const flagMutation = useMutation({
    mutationFn: ({ body, id }: { body: Partial<PosDeviceInput>; id: string }) =>
      organizationApi.updatePosDevice(id, body),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'POS device was not updated',
        variant: 'error',
      });
      void query.refetch();
    },
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.posDevices() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.paymentMachinePosDeviceOptions() });
    },
  });
  const revokeTillMutation = useMutation({
    mutationFn: (posDeviceId: string) => organizationApi.revokeTill(posDeviceId),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Browser till access was not revoked',
        variant: 'error',
      });
    },
    onSuccess(_result, posDeviceId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.posDevices() });
      showToast({
        recordId: posDeviceId,
        title: 'Browser till access revoked',
        variant: 'success',
      });
    },
  });

  async function toggleDeviceStatus(device: PosDevice) {
    const isActive = !device.isActive;
    const confirmed = await confirmStatusChange(confirm, { activate: isActive, name: device.name });

    if (!confirmed) return;
    flagMutation.mutate(
      { body: { isActive }, id: device.id },
      {
        onSuccess: () =>
          showToast({
            recordId: device.id,
            title: isActive ? 'POS device activated' : 'POS device deactivated',
            variant: 'success',
          }),
      },
    );
  }

  async function revokeTill(device: PosDevice) {
    const confirmed = await confirm({
      confirmLabel: 'Revoke access',
      description: `Every computer set up as ${device.name} loses POS access at once. Its listed users can type their computer’s name to open it again; to keep someone out, remove them from the device’s users.`,
      icon: KeyRound,
      title: `Revoke browser access for ${device.name}?`,
      tone: 'danger',
    });

    if (confirmed) revokeTillMutation.mutate(device.id);
  }

  const openCreateForm = () => {
    setEditingDevice(undefined);
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setEditingDevice(undefined);
    setIsFormOpen(false);
  };

  const openEditForm = (device: PosDevice) => {
    if (!canEdit) return;
    setEditingDevice(device);
    setIsFormOpen(true);
  };

  return (
    <div className="space-y-5">
      {canCreate ? (
        <div className="flex justify-end">
          <Button onClick={openCreateForm} type="button">
            <Plus className="h-4 w-4" />
            New POS device
          </Button>
        </div>
      ) : null}
      <PosDeviceForm editingDevice={editingDevice} onClose={closeForm} open={isFormOpen} />
      <RestaurantAccessibilityModal
        device={accessibilityDevice}
        onClose={() => setAccessibilityDevice(undefined)}
      />
      <EndStuckShiftDialog counter={endingAt} onClose={() => setEndingAt(null)} />
      <Panel>
        <FilterBar
          activeFilter={activeFilter}
          onActiveFilterChange={(value) => {
            setActiveFilter(value);
            setPage(1);
          }}
          onClear={() => {
            setSearch('');
            setActiveFilter('');
            setPage(1);
          }}
          onRefresh={() => void query.refetch()}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          search={searchInput}
          searchLabel="Search POS devices"
          searchPlaceholder="Code, name, hostname or restaurant"
        />
        {/* The switches and the order key's confirm and pop-up have their own clicks: they do
            not open the device. */}
        <DataTable
          className="phone-cards min-w-250 table-fixed [&_thead]:whitespace-nowrap"
          columns={[
            {
              // The code under the name, as the Locations list shows its codes.
              cell: (device) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={device.name} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn('truncate', tableStyles.title)}>{device.name}</span>
                    <span className={cn('truncate', tableStyles.code)}>{device.code}</span>
                    {device.hasActiveTillKey ? (
                      <span className="flex items-center gap-1 text-[11px] font-semibold text-ds-status-ok-fg">
                        <KeyRound aria-hidden="true" className="h-3 w-3" /> Browser enrolled
                      </span>
                    ) : null}
                  </span>
                </span>
              ),
              className: 'w-[15%]',
              header: 'Name',
              key: 'name',
            },
            {
              cell: (device) => device.hospital.hospitalName,
              cellClassName: 'text-ds-text-2',
              className: 'w-[11%]',
              header: 'Location',
              key: 'location',
            },
            {
              cell: (device) => (
                <DeviceRestaurantsCell canEnd={canEndShifts} device={device} onEnd={setEndingAt} />
              ),
              cellClassName: 'text-ds-text-2',
              className: 'w-[18%]',
              header: 'Restaurants',
              key: 'restaurants',
            },
            {
              cell: (device) => (
                <LegalEntityCell
                  entity={
                    device.legalEntityId
                      ? entityNamesQuery.data?.get(device.legalEntityId)
                      : undefined
                  }
                />
              ),
              className: 'w-[11%]',
              header: 'Entity',
              key: 'entity',
            },
            {
              cell: (device) => (
                <>
                  <span className={cn(device.hostName && tableStyles.code)}>
                    {device.hostName ?? 'Not set'}
                  </span>
                  <span className="block font-sans text-xs text-ds-muted">
                    {device.users.length === 1 ? '1 user' : `${device.users.length} users`}
                  </span>
                </>
              ),
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[11%]',
              header: 'Hostname',
              key: 'hostname',
            },
            {
              cell: (device) => (
                <StatusToggleCell
                  disabled={!canEdit || flagMutation.isPending}
                  isActive={device.isActive}
                  onToggle={() => void toggleDeviceStatus(device)}
                />
              ),
              className: 'w-[12%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (device) => (
                <div className="flex items-center gap-2">
                  <Toggle
                    ariaLabel={`KOT print for ${device.name}`}
                    checked={device.isKotPrintEnabled}
                    disabled={!canEdit || flagMutation.isPending}
                    onChange={(checked) =>
                      flagMutation.mutate({ body: { isKotPrintEnabled: checked }, id: device.id })
                    }
                  />
                  <OnOffLabel on={device.isKotPrintEnabled} />
                </div>
              ),
              className: 'w-[8%]',
              header: 'KOT print',
              key: 'kot',
            },
            {
              cell: (device) => (
                <div className="flex items-center gap-2">
                  <Toggle
                    ariaLabel={`Invoice print for ${device.name}`}
                    checked={device.isInvoicePrintEnabled}
                    disabled={!canEdit || flagMutation.isPending}
                    onChange={(checked) =>
                      flagMutation.mutate({
                        body: { isInvoicePrintEnabled: checked },
                        id: device.id,
                      })
                    }
                  />
                  <OnOffLabel on={device.isInvoicePrintEnabled} />
                </div>
              ),
              className: 'w-[9%]',
              header: 'Invoice print',
              key: 'invoice',
            },
            {
              cell: (device) =>
                canEdit ? (
                  <span className="flex items-center justify-end gap-0.5">
                    <RowAction
                      icon={Utensils}
                      label={`Map restaurants to ${device.name}`}
                      onClick={() => setAccessibilityDevice(device)}
                    />
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${device.name}`}
                      onClick={() => openEditForm(device)}
                    />
                    {device.hasActiveTillKey ? (
                      <RowAction
                        icon={KeyRound}
                        label={`Revoke browser till access for ${device.name}`}
                        onClick={() => void revokeTill(device)}
                      />
                    ) : null}
                    <OrderKeyButton
                      issue={async () =>
                        (await organizationApi.issuePosDeviceKey(device.id)).data.apiKey
                      }
                      name={device.name}
                      usage="lets this POS send orders to the kitchen screen and TV board"
                    />
                  </span>
                ) : null,
              cellClassName: 'pr-3',
              className: 'w-36',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <TableState
              colSpan={colSpan}
              error={query.error}
              isError={query.isError}
              isLoading={query.isLoading}
              label="POS devices"
            />
          )}
          rowKey={(device) => device.id}
          rows={items}
        />
        <PaginationControls
          limit={meta.limit}
          onLimitChange={(value) => {
            setLimit(value);
            setPage(1);
          }}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
    </div>
  );
}
