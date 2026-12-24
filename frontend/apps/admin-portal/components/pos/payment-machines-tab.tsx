'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pencil, Plus, ScrollText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { PaymentMachine, PaymentMachineInput, PrimaryUpiProvider } from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { confirmStatusChange, useConfirm } from '@/components/confirm-provider';
import { DataTable } from '@/components/data-table';
import { RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
import { PageActions } from '@/components/page-actions';
import { useLocationContext } from '@/components/location-context';
import { useToast } from '@/components/toast-provider';
import { Modal, PasswordInput, Toggle } from '@/components/ui-controls';
import { Field, Input, Panel, Select } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { useUrlNumberParam, useUrlParam, useUrlSearchParam } from '@/lib/use-url-state';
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
  optionalValue,
  useHospitalOptions,
} from '@/components/pos/shared/utils';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { StatusToggleCell } from '@/components/organization/shared/list-controls';
import { SetupNotice } from '@/components/location-empty-states';

const primaryUpiValues: PrimaryUpiProvider[] = [
  'PHONEPE',
  'UPI_PAYTM',
  'UPI_SALE',
  'UPI_BHARAT_QR',
  'BHARATPE',
  'GOOGLE_PAY',
  'OTHER',
];

// Spec wording for the Primary UPI dropdown; legacy values keep a readable label.
const primaryUpiLabels: Record<PrimaryUpiProvider, string> = {
  BHARATPE: 'BharatPe',
  GOOGLE_PAY: 'Google Pay',
  OTHER: 'Other',
  PHONEPE: 'PhonePe',
  UPI_BHARAT_QR: 'UPI Bharat QR',
  UPI_PAYTM: 'UPI Paytm',
  UPI_SALE: 'UPI Sale',
};

// Mirrors the service-side rules so the pop-up flags bad input before the request goes out.
const numericText = (maxLength: number) =>
  optionalText(maxLength).regex(/^$|^[0-9]+$/, 'Use digits only.');

const alphanumericText = (maxLength: number) =>
  optionalText(maxLength).regex(/^$|^[A-Za-z0-9-]+$/, 'Use letters, numbers or hyphens only.');

const paymentMachineSchema = z.object({
  hospitalId: z.string().uuid('Select a location.'),
  isActive: z.boolean(),
  isDefault: z.boolean(),
  name: z.string().trim().min(1, 'Name is required.').max(150),
  pinelabClientId: alphanumericText(100),
  pinelabImei: alphanumericText(100),
  pinelabMerchantId: numericText(150),
  pinelabMerchantStorePosCode: numericText(150),
  pinelabSecurityToken: optionalText(500),
  pinelabStoreId: alphanumericText(100),
  posDeviceId: z.string().uuid('Select a POS device.'),
  primaryUpi: z.custom<PrimaryUpiProvider | ''>(
    (value) => value === '' || primaryUpiValues.includes(value as PrimaryUpiProvider),
    { message: 'Select a valid UPI provider.' },
  ),
  serialNumber: numericText(100),
});

type PaymentMachineFormValues = z.infer<typeof paymentMachineSchema>;

const logStatus = {
  CANCELLED: { label: 'Cancelled', tone: 'text-ds-muted' },
  EXPIRED: { label: 'Expired', tone: 'text-ds-muted' },
  PAID: { label: 'Paid', tone: 'text-ds-status-ok-fg' },
  PENDING: { label: 'Waiting', tone: 'text-ds-status-pending-fg' },
  REFUSED: { label: 'Refused', tone: 'text-ds-status-bad-fg' },
} as const;

const logTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** What was sent to the machine: asked for only once its Logs are opened. */
function MachineLogs({
  machine,
  onClose,
}: Readonly<{ machine: PaymentMachine | null; onClose: () => void }>) {
  const query = useQuery({
    enabled: Boolean(machine),
    queryFn: async () => (await organizationApi.getPaymentMachineLogs(machine!.id)).data,
    queryKey: queryKeys.paymentMachines('logs', machine?.id),
  });

  return (
    <Modal
      description="Payments sent to this machine, newest first (the last 50)."
      onClose={onClose}
      open={Boolean(machine)}
      side
      title={`Logs of ${machine?.name ?? ''}`}
    >
      {query.isLoading ? (
        <p className="text-sm text-ds-muted">Loading…</p>
      ) : query.isError ? (
        <p className="text-sm text-ds-status-bad-fg">{getApiErrorMessage(query.error)}</p>
      ) : !query.data?.length ? (
        <p className="text-sm text-ds-muted">Nothing has been sent to this machine yet.</p>
      ) : (
        <ul className="divide-y divide-ds-divider text-sm">
          {query.data.map((entry) => (
            <li className="py-3" key={`${entry.at}-${entry.reference ?? entry.status}`}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold tabular-nums text-ds-text">
                  ₹{entry.amount.toFixed(2)}
                  {entry.mode ? ` · ${entry.mode === 'UPI' ? 'UPI' : 'Card'}` : ''}
                </span>
                <span className={cn('text-xs font-bold', logStatus[entry.status].tone)}>
                  {logStatus[entry.status].label}
                </span>
              </div>
              <p className="text-xs text-ds-muted">
                {[
                  logTime.format(new Date(entry.at)),
                  entry.reference && `PTRN ${entry.reference}`,
                  entry.billNumber && `Bill ${entry.billNumber}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {entry.error ? (
                <p className="mt-1 text-xs text-ds-status-bad-fg">{entry.error}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function formatUpiProvider(value: PrimaryUpiProvider | null | undefined): string {
  if (!value) return 'Not set';

  return primaryUpiLabels[value] ?? value;
}

function usePosDeviceOptions(hospitalId?: string) {
  return useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () =>
      (
        await organizationApi.listPosDevices({
          hospitalId,
          isActive: true,
          limit: 100,
          sortBy: 'name',
          sortOrder: 'asc',
        })
      ).data.items,
    queryKey: queryKeys.paymentMachinePosDeviceOptions(hospitalId),
  });
}

const paymentMachineFormId = 'payment-machine-form';

function PaymentMachineForm({
  editingMachine,
  onClose,
  open,
}: Readonly<{
  editingMachine?: PaymentMachine;
  onClose: () => void;
  open: boolean;
}>) {
  const form = useForm<PaymentMachineFormValues>({
    defaultValues: {
      hospitalId: '',
      isActive: true,
      isDefault: false,
      name: '',
      pinelabClientId: '',
      pinelabImei: '',
      pinelabMerchantId: '',
      pinelabMerchantStorePosCode: '',
      pinelabSecurityToken: '',
      pinelabStoreId: '',
      posDeviceId: '',
      primaryUpi: '',
      serialNumber: '',
    },
  });
  const selectedHospitalId = form.watch('hospitalId');
  const isActive = form.watch('isActive');
  const isDefault = form.watch('isDefault');
  const hospitalsQuery = useHospitalOptions();
  const posDevicesQuery = usePosDeviceOptions(selectedHospitalId);
  const { isAllLocations, scopedHospitalId } = useLocationContext();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) {
      return;
    }

    if (editingMachine) {
      form.reset({
        hospitalId: editingMachine.hospitalId,
        isActive: editingMachine.isActive,
        isDefault: editingMachine.isDefault,
        name: editingMachine.name,
        pinelabClientId: editingMachine.pinelabClientId ?? '',
        pinelabImei: editingMachine.pinelabImei ?? '',
        pinelabMerchantId: editingMachine.pinelabMerchantId ?? '',
        pinelabMerchantStorePosCode: editingMachine.pinelabMerchantStorePosCode ?? '',
        pinelabSecurityToken: '',
        pinelabStoreId: editingMachine.pinelabStoreId ?? '',
        posDeviceId: editingMachine.posDeviceId,
        primaryUpi: editingMachine.primaryUpi ?? '',
        serialNumber: editingMachine.serialNumber ?? '',
      });
    } else {
      form.reset({
        hospitalId: scopedHospitalId ?? '',
        isActive: true,
        isDefault: false,
        name: '',
        pinelabClientId: '',
        pinelabImei: '',
        pinelabMerchantId: '',
        pinelabMerchantStorePosCode: '',
        pinelabSecurityToken: '',
        pinelabStoreId: '',
        posDeviceId: '',
        primaryUpi: '',
        serialNumber: '',
      });
    }
  }, [editingMachine, form, open, scopedHospitalId]);

  const mutation = useMutation({
    mutationFn: (body: PaymentMachineInput) =>
      editingMachine
        ? organizationApi.updatePaymentMachine(editingMachine.id, body)
        : organizationApi.createPaymentMachine(body),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: editingMachine
          ? 'Payment machine was not updated'
          : 'Payment machine was not created',
        variant: 'error',
      });
    },
    onSuccess(response) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.paymentMachines() });
      showToast({
        recordId: response.data.id,
        title: editingMachine ? 'Payment machine updated' : 'Payment machine created',
        variant: 'success',
      });
      onClose();
    },
  });

  const handleSubmit = form.handleSubmit((values) => {
    const parsed = paymentMachineSchema.safeParse(values);

    if (!parsed.success) {
      applyValidationErrors(form, parsed.error);
      return;
    }

    // An edit sends a blank optional field as empty (or null), which clears the saved value.
    const clearable = (value: string) => (editingMachine ? value.trim() : optionalValue(value));
    const body: PaymentMachineInput = {
      hospitalId: parsed.data.hospitalId,
      isActive: parsed.data.isActive,
      isDefault: parsed.data.isDefault,
      name: parsed.data.name,
      pinelabClientId: clearable(parsed.data.pinelabClientId),
      pinelabImei: clearable(parsed.data.pinelabImei),
      pinelabMerchantId: clearable(parsed.data.pinelabMerchantId),
      pinelabMerchantStorePosCode: clearable(parsed.data.pinelabMerchantStorePosCode),
      // Blank keeps the saved token: it is never sent back to be shown.
      pinelabSecurityToken: optionalValue(parsed.data.pinelabSecurityToken),
      pinelabStoreId: clearable(parsed.data.pinelabStoreId),
      posDeviceId: parsed.data.posDeviceId,
      primaryUpi: parsed.data.primaryUpi || (editingMachine ? null : undefined),
      serialNumber: clearable(parsed.data.serialNumber),
    };

    mutation.mutate(body);
  });

  return (
    <Modal
      side
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={mutation.isPending} form={paymentMachineFormId} type="submit">
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {editingMachine ? 'Save changes' : 'Add payment machine'}
          </Button>
        </div>
      }
      onClose={onClose}
      open={open}
      title={editingMachine ? 'Edit Payment Machine' : 'New Payment Machine'}
    >
      <form
        className="grid gap-4"
        id={paymentMachineFormId}
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <Field
          error={form.formState.errors.hospitalId?.message}
          label="Location"
          name="payment-location"
          required
        >
          <Select
            disabled={hospitalsQuery.isLoading || !isAllLocations}
            id="payment-location"
            // Controlled, so the saved pick shows once the options arrive.
            value={selectedHospitalId}
            {...form.register('hospitalId')}
          >
            <option value="">Select location</option>
            {hospitalsQuery.data?.map((hospital) => (
              <option key={hospital.id} value={hospital.id}>
                {formatLocationOption(hospital)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          error={form.formState.errors.posDeviceId?.message}
          label="POS Device"
          name="payment-pos-device"
          required
        >
          <Select
            disabled={!selectedHospitalId || posDevicesQuery.isLoading}
            id="payment-pos-device"
            value={form.watch('posDeviceId')}
            {...form.register('posDeviceId')}
          >
            <option value="">Select POS device</option>
            {posDevicesQuery.data?.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name} ({device.code})
              </option>
            ))}
          </Select>
          {selectedHospitalId && posDevicesQuery.data?.length === 0 ? (
            <SetupNotice href="/masters/pos?tab=devices" linkLabel="Add a POS device">
              This location has no POS device yet to attach the machine to.
            </SetupNotice>
          ) : null}
        </Field>
        <ToggleField
          label="Status"
          onChange={(checked) => form.setValue('isActive', checked)}
          value={isActive}
        />
        <Field
          error={form.formState.errors.name?.message}
          label="Name"
          name="payment-name"
          required
        >
          <Input id="payment-name" {...form.register('name')} />
        </Field>
        <Field
          error={form.formState.errors.serialNumber?.message}
          label="Serial number"
          name="payment-serial"
        >
          <Input
            id="payment-serial"
            inputMode="numeric"
            placeholder="Optional"
            {...form.register('serialNumber')}
          />
        </Field>
        <Field
          error={form.formState.errors.pinelabMerchantId?.message}
          label="Pine Labs merchant ID"
          name="payment-merchant"
        >
          <Input
            id="payment-merchant"
            inputMode="numeric"
            placeholder="Optional"
            {...form.register('pinelabMerchantId')}
          />
        </Field>
        <Field
          error={form.formState.errors.pinelabSecurityToken?.message}
          label="Pine Labs security token"
          name="payment-token"
        >
          <PasswordInput
            id="payment-token"
            placeholder={editingMachine ? 'Leave blank to keep existing token' : 'Optional'}
            {...form.register('pinelabSecurityToken')}
          />
        </Field>
        <Field
          error={form.formState.errors.pinelabImei?.message}
          label="Pine Labs IMEI"
          name="payment-imei"
        >
          <Input id="payment-imei" placeholder="Optional" {...form.register('pinelabImei')} />
        </Field>
        <Field
          error={form.formState.errors.pinelabMerchantStorePosCode?.message}
          label="Pine Labs merchant store POS code"
          name="payment-store-pos-code"
        >
          <Input
            id="payment-store-pos-code"
            inputMode="numeric"
            placeholder="Optional"
            {...form.register('pinelabMerchantStorePosCode')}
          />
        </Field>
        {/* Pine Labs pushes the bill to this terminal: without it the cashier types the PTRN. */}
        <Field
          error={form.formState.errors.pinelabClientId?.message}
          label="Pine Labs client ID"
          name="payment-client-id"
        >
          <Input
            id="payment-client-id"
            placeholder="Shows the bill on the machine by itself"
            {...form.register('pinelabClientId')}
          />
        </Field>
        <Field
          error={form.formState.errors.pinelabStoreId?.message}
          label="Pine Labs store ID"
          name="payment-store-id"
        >
          <Input
            id="payment-store-id"
            placeholder="Optional"
            {...form.register('pinelabStoreId')}
          />
        </Field>
        <Field
          error={form.formState.errors.primaryUpi?.message}
          label="Primary UPI"
          name="payment-primary-upi"
        >
          <Select id="payment-primary-upi" {...form.register('primaryUpi')}>
            <option value="">Select provider</option>
            {primaryUpiValues.map((provider) => (
              <option key={provider} value={provider}>
                {formatUpiProvider(provider)}
              </option>
            ))}
          </Select>
        </Field>
        <ToggleField
          description="The first machine added to a POS device becomes its default. Turning this on for another one replaces it."
          label="Default"
          onChange={(checked) => form.setValue('isDefault', checked)}
          value={isDefault}
        />
        <div className="rounded-control bg-ds-status-pending-bg px-3 py-2 text-sm text-ds-status-pending-fg">
          Pine Labs security token is masked after save. Production should move this value to Key
          Vault or encrypted storage.
        </div>
      </form>
    </Modal>
  );
}

export function PaymentMachinesTab() {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('PAYMENT_MACHINE_CREATE');
  const canEdit = hasPermission('PAYMENT_MACHINE_UPDATE');
  const { scopedHospitalId } = useLocationContext();
  const [activeFilter, setActiveFilter] = useUrlParam<ActiveFilter>('status', '', [
    'active',
    'inactive',
  ]);
  const [editingMachine, setEditingMachine] = useState<PaymentMachine | undefined>();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [logsOf, setLogsOf] = useState<PaymentMachine | null>(null);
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
        await organizationApi.listPaymentMachines({
          hospitalId: scopedHospitalId,
          isActive: activeFilterToBoolean(activeFilter),
          limit,
          page,
          search,
          sortBy: 'createdAt',
          sortOrder: 'desc',
        })
      ).data,
    queryKey: queryKeys.paymentMachines({ activeFilter, limit, page, scopedHospitalId, search }),
  });
  const items = query.data?.items ?? [];
  const meta = query.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  // Status and Primary toggle straight from the grid; the service demotes the previous default.
  const flagMutation = useMutation({
    mutationFn: ({ body, id }: { body: Partial<PaymentMachineInput>; id: string }) =>
      organizationApi.updatePaymentMachine(id, body),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Payment machine was not updated',
        variant: 'error',
      });
      void query.refetch();
    },
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.paymentMachines() });
    },
  });

  async function toggleMachineStatus(machine: PaymentMachine) {
    const isActive = !machine.isActive;
    const confirmed = await confirmStatusChange(confirm, {
      activate: isActive,
      name: machine.name,
    });

    if (!confirmed) return;
    flagMutation.mutate(
      { body: { isActive }, id: machine.id },
      {
        onSuccess: () =>
          showToast({
            recordId: machine.id,
            title: isActive ? 'Payment machine activated' : 'Payment machine deactivated',
            variant: 'success',
          }),
      },
    );
  }

  const openCreateForm = () => {
    setEditingMachine(undefined);
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setEditingMachine(undefined);
    setIsFormOpen(false);
  };

  const openEditForm = (machine: PaymentMachine) => {
    if (!canEdit) return;
    setEditingMachine(machine);
    setIsFormOpen(true);
  };

  const numberCell = (value: string | null) =>
    value ? <span className={tableStyles.num}>{value}</span> : 'Not set';

  return (
    <div className="space-y-5">
      {canCreate ? (
        <PageActions>
          <Button onClick={openCreateForm} type="button">
            <Plus className="h-4 w-4" />
            New payment machine
          </Button>
        </PageActions>
      ) : null}
      <MachineLogs machine={logsOf} onClose={() => setLogsOf(null)} />
      <PaymentMachineForm editingMachine={editingMachine} onClose={closeForm} open={isFormOpen} />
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
          searchLabel="Search payment machines"
          searchPlaceholder="Name, serial no., merchant ID or IMEI"
        />
        {/* The switches have their own clicks: they do not open the machine. */}
        <DataTable
          className="phone-cards min-w-240 table-fixed [&_thead]:whitespace-nowrap"
          columns={[
            {
              cell: (machine) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={machine.name} />
                  <span className={cn('truncate', tableStyles.title)}>{machine.name}</span>
                </span>
              ),
              className: 'w-[15%]',
              header: 'Name',
              key: 'name',
            },
            {
              cell: (machine) => (
                <StatusToggleCell
                  disabled={!canEdit || flagMutation.isPending}
                  isActive={machine.isActive}
                  onToggle={() => void toggleMachineStatus(machine)}
                />
              ),
              className: 'w-[12%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (machine) => (
                <Toggle
                  ariaLabel={`Primary machine: ${machine.name}`}
                  checked={machine.isDefault}
                  disabled={!canEdit || flagMutation.isPending}
                  onChange={(checked) =>
                    flagMutation.mutate({ body: { isDefault: checked }, id: machine.id })
                  }
                />
              ),
              className: 'w-[8%]',
              header: 'Primary',
              key: 'primary',
            },
            {
              cell: (machine) => numberCell(machine.serialNumber),
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[12%]',
              header: 'Serial number',
              key: 'serial',
            },
            {
              cell: (machine) => numberCell(machine.pinelabMerchantId),
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[11%]',
              header: 'Merchant ID',
              key: 'merchant',
            },
            {
              cell: (machine) => numberCell(machine.pinelabMerchantStorePosCode),
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[12%]',
              header: 'Store POS code',
              key: 'storePos',
            },
            {
              cell: (machine) => (
                <>
                  <p className="truncate text-ds-text-2">{machine.posDevice.name}</p>
                  <p className={cn('truncate', tableStyles.code)}>{machine.posDevice.code}</p>
                </>
              ),
              className: 'w-[15%]',
              header: 'POS device',
              key: 'device',
            },
            {
              cell: (machine) => formatUpiProvider(machine.primaryUpi),
              cellClassName: 'truncate text-ds-text-2',
              className: 'w-[10%]',
              header: 'Primary UPI',
              key: 'upi',
            },
            {
              cell: (machine) => (
                <span className="flex justify-end gap-0.5">
                  <RowAction
                    icon={ScrollText}
                    label={`Logs of ${machine.name}`}
                    onClick={() => setLogsOf(machine)}
                  />
                  {canEdit ? (
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${machine.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        openEditForm(machine);
                      }}
                    />
                  ) : null}
                </span>
              ),
              cellClassName: 'pr-3',
              className: 'w-24',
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
              label="payment machines"
            />
          )}
          rowKey={(machine) => machine.id}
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
