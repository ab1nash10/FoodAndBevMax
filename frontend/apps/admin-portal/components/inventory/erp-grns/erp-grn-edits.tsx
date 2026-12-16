'use client';

import {
  ApiClientError,
  KEY_GRN_FIELDS,
  OPTIONAL_GRN_FIELDS,
  type ErpGrnField,
  type ErpGrnRowInput,
  type FillableGrnField,
  type GrnEntryRow,
  type GrnRefusal,
  type GrnRowFill,
  type OptionalGrnField,
} from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/toast-provider';
import { Input, Select } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, grnEntriesApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** Each ERP field in plain words (the ERP's own names never show on screen). */
const labels: Record<ErpGrnField, string> = {
  'Discount/Extra Charges': 'Discount / extra',
  'HSN No': 'HSN code',
  MRP: 'MRP',
  'Tax Rate': 'Tax rate',
  'Total Value': 'Total value',
  UOM: 'Unit',
  'Unit Rate': 'Unit rate',
  batch: 'Batch',
  date: 'Date',
  expiry_date: 'Expiry date',
  flag: 'Goods in or return',
  grn_No: 'GRN number',
  issued_by: 'Issued by',
  item_name: 'Item name',
  location: 'Location code',
  part_item_code: 'Item code',
  purchase_order: 'PO number',
  requisition: 'Requisition number',
  supplier: 'Supplier code',
  transaction_qty: 'Quantity',
};

/** What an optional field becomes when the ERP leaves it out. */
const defaults: Partial<Record<OptionalGrnField, string>> = {
  'HSN No': 'From the Item master',
  batch: '“*”, no batch',
  date: 'When F&B received it',
  expiry_date: 'No expiry',
  flag: 'Goods in',
  item_name: 'From the Item master',
};

const NUMBERS = new Set<ErpGrnField>([
  'Discount/Extra Charges',
  'MRP',
  'Total Value',
  'Unit Rate',
  'flag',
  'transaction_qty',
]);

/** A typed value as the API takes it: a number field as a number when it is one. */
const typed = (field: ErpGrnField, value: string) =>
  NUMBERS.has(field) && value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;

/** The reasons the API gave, else its message. */
const reasons = (error: unknown) =>
  error instanceof ApiClientError && error.errors?.length
    ? error.errors.map((each) => (typeof each === 'string' ? each : JSON.stringify(each)))
    : [getApiErrorMessage(error)];

/** The fields of a received row the ERP left blank, that the store may fill in. */
export function blanksOf(row: GrnEntryRow): FillableGrnField[] {
  const unscannedIn = row.flag === 0 && !row.scanned_at;
  const fields: FillableGrnField[] = [
    'batch',
    'expiry_date',
    'MRP',
    'Unit Rate',
    'Tax Rate',
    'Discount/Extra Charges',
    'Total Value',
    'UOM',
    'HSN No',
    'supplier',
    'purchase_order',
    'requisition',
    'issued_by',
  ];

  return fields.filter((field) =>
    field === 'batch'
      ? unscannedIn && row.batch === '*'
      : field === 'expiry_date'
        ? unscannedIn && row.expiry_date === null
        : row[field] === null,
  );
}

/**
 * Fills in what the ERP left blank on one batch (the user, 2026-12-09). What it sent stays as
 * sent; batch and expiry only before the storeman scans the batch, and its stock moves with it.
 */
export function FillRowForm({
  blanks,
  grnNumber,
  onDone,
  row,
}: Readonly<{
  blanks: FillableGrnField[];
  grnNumber: string;
  onDone: () => void;
  row: GrnEntryRow;
}>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [values, setValues] = useState<Partial<Record<FillableGrnField, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (fill: GrnRowFill) =>
      (await grnEntriesApi.fillGrnRow(grnNumber, row.row_id, fill)).data,
    onError: (error) => setProblem(getApiErrorMessage(error)),
    onSuccess: () => {
      showToast({ title: `Batch ${row.batch} saved`, variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.grnEntries() });
      onDone();
    },
  });

  return (
    <form
      aria-label={`Fill in batch ${row.batch}`}
      className="mt-3 grid gap-3 border-t border-ds-border pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        const fill = Object.fromEntries(
          blanks
            .map((field) => [field, (values[field] ?? '').trim()] as const)
            .filter(([, value]) => value !== '')
            .map(([field, value]) => [field, typed(field, value)]),
        ) as GrnRowFill;

        if (Object.keys(fill).length === 0) {
          setProblem('Fill in at least one field.');
          return;
        }
        setProblem(null);
        save.mutate(fill);
      }}
    >
      <p className="text-[12.5px] text-ds-muted">
        Only what the ERP left blank.
        {blanks.includes('batch') || blanks.includes('expiry_date')
          ? ' A new batch or expiry moves this batch’s stock with it.'
          : ''}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {blanks.map((field) => {
          const id = `fill-${row.row_id}-${field}`.replace(/[^\w-]/g, '-');

          return (
            <div className="grid gap-1" key={field}>
              <label className="text-[12.5px] font-medium text-ds-text-2" htmlFor={id}>
                {labels[field]}
              </label>
              <Input
                id={id}
                inputMode={NUMBERS.has(field) ? 'decimal' : undefined}
                maxLength={64}
                onChange={(event) =>
                  setValues((before) => ({ ...before, [field]: event.target.value }))
                }
                type={field === 'expiry_date' ? 'date' : 'text'}
                value={values[field] ?? ''}
              />
            </div>
          );
        })}
      </div>
      {problem ? (
        <p className="text-[13px] text-ds-status-bad-fg" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onDone} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={save.isPending} type="submit">
          {save.isPending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
          Save changes
        </Button>
      </div>
    </form>
  );
}

/**
 * Which of the optional fields the ERP must send after all (Super Admin, 2026-12-09). The four
 * stock needs are always required; a GRN missing a required field is refused and listed on ERP
 * GRN errors.
 */
export function RequiredFieldsButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)} type="button" variant="outline">
        <ListChecks aria-hidden="true" className="h-4 w-4" />
        Required fields
      </Button>
      {open ? <RequiredFieldsPanel onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function RequiredFieldsPanel({ onClose }: Readonly<{ onClose: () => void }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const settings = useQuery({
    queryFn: async () => (await grnEntriesApi.getGrnSettings()).data,
    queryKey: queryKeys.grnEntries('settings'),
  });
  const [chosen, setChosen] = useState<Set<OptionalGrnField> | null>(null);
  const ticked = chosen ?? new Set(settings.data?.requiredFields ?? []);
  const save = useMutation({
    mutationFn: async () =>
      (await grnEntriesApi.saveGrnSettings(OPTIONAL_GRN_FIELDS.filter((f) => ticked.has(f)))).data,
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Not saved',
        variant: 'error',
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.grnEntries('settings'), saved);
      showToast({ title: 'Required fields saved', variant: 'success' });
      onClose();
    },
  });

  return (
    <Modal
      description="Choose what the ERP must send on every row. A GRN missing a required field is refused and listed on ERP GRN errors; a field it may leave out is left blank, or takes the default shown."
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!settings.data || save.isPending}
            onClick={() => save.mutate()}
            type="button"
          >
            {save.isPending ? (
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            ) : null}
            Save changes
          </Button>
        </div>
      }
      onClose={onClose}
      open
      side
      title="Required GRN fields"
    >
      {settings.isError ? (
        <p className="text-[13px] text-ds-status-bad-fg" role="alert">
          {getApiErrorMessage(settings.error)}
        </p>
      ) : !settings.data ? (
        <Loader2 aria-label="Loading" className="h-5 w-5 animate-spin text-ds-muted" />
      ) : (
        <ul className="divide-y divide-ds-divider">
          {[...KEY_GRN_FIELDS, ...OPTIONAL_GRN_FIELDS].map((field) => {
            const key = (KEY_GRN_FIELDS as readonly string[]).includes(field);
            const id = `required-${field}`.replace(/[^\w-]/g, '-');
            const hint = key
              ? 'Always required: no stock moves without it'
              : (defaults[field as OptionalGrnField] ?? 'Left blank');

            return (
              <li className="flex items-start gap-3 py-2.5" key={field}>
                <input
                  aria-describedby={`${id}-hint`}
                  checked={key || ticked.has(field as OptionalGrnField)}
                  className="mt-0.5 h-4 w-4"
                  disabled={key}
                  id={id}
                  onChange={(event) => {
                    const next = new Set(ticked);
                    if (event.target.checked) next.add(field as OptionalGrnField);
                    else next.delete(field as OptionalGrnField);
                    setChosen(next);
                  }}
                  type="checkbox"
                />
                <div className="min-w-0">
                  <label className="text-sm font-medium text-ds-text" htmlFor={id}>
                    {labels[field]}
                  </label>
                  <p className="text-[12px] text-ds-muted" id={`${id}-hint`}>
                    {key ? hint : `Left out: ${hint}`}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

/** Every field of a row in the order the form shows them: what stock needs first. */
const FORM_FIELDS: ErpGrnField[] = [...KEY_GRN_FIELDS, ...OPTIONAL_GRN_FIELDS];

/**
 * A refused GRN, fixed and received from ERP GRN errors (2026-12-09): each row's fields as the
 * ERP sent them, to correct; Receive runs the same checks as the ERP's own call.
 */
export function FixRefusalPanel({
  onClose,
  refusal,
}: Readonly<{ onClose: () => void; refusal: GrnRefusal }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [rows, setRows] = useState(() =>
    refusal.rows.map((row) =>
      Object.fromEntries(
        FORM_FIELDS.map((field) => [field, row[field] == null ? '' : String(row[field])]),
      ),
    ),
  );
  const [problems, setProblems] = useState(refusal.errors);
  const receive = useMutation({
    mutationFn: async (sent: ErpGrnRowInput[]) =>
      (await grnEntriesApi.receiveGrnRefusal(refusal.id, sent)).data,
    onError: (error) => setProblems(reasons(error)),
    onSuccess: () => {
      showToast({
        description: 'Its stock is in the Main Store.',
        title: `GRN ${refusal.grn_No} received`,
        variant: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.grnEntries() });
      onClose();
    },
  });
  const formId = `fix-${refusal.id}`;

  return (
    <Modal
      description="Correct the rows, then receive the GRN: it goes through the same checks as the ERP's own call."
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={receive.isPending} form={formId} type="submit">
            {receive.isPending ? (
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            ) : null}
            Receive GRN
          </Button>
        </div>
      }
      onClose={onClose}
      open
      side
      title={`Fix GRN ${refusal.grn_No || '(no GRN number)'}`}
    >
      <div
        aria-label="Why it is refused"
        className="rounded-xl bg-ds-status-bad-bg px-3 py-2 text-[13px] text-ds-status-bad-fg"
        role="alert"
      >
        <ul className="list-disc pl-5">
          {problems.map((problem, index) => (
            <li key={index}>{problem}</li>
          ))}
        </ul>
      </div>
      <form
        className="mt-4 space-y-4"
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          receive.mutate(
            rows.map((row) =>
              Object.fromEntries(
                FORM_FIELDS.map((field) => [field, row[field]!.trim()] as const)
                  .filter(([, value]) => value !== '')
                  .map(([field, value]) => [field, typed(field, value)]),
              ),
            ),
          );
        }}
      >
        {rows.map((row, index) => (
          <fieldset className="rounded-card border border-ds-border p-3" key={index}>
            <legend className="px-1 text-[13px] font-semibold text-ds-text">Row {index + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {FORM_FIELDS.map((field) => {
                const id = `${formId}-${index}-${field}`.replace(/[^\w-]/g, '-');
                const change = (value: string) =>
                  setRows((before) =>
                    before.map((each, at) => (at === index ? { ...each, [field]: value } : each)),
                  );

                return (
                  <div className="grid gap-1" key={field}>
                    <label className="text-[12.5px] font-medium text-ds-text-2" htmlFor={id}>
                      {labels[field]}
                    </label>
                    {field === 'flag' ? (
                      <Select
                        id={id}
                        onChange={(event) => change(event.target.value)}
                        value={row[field]}
                      >
                        <option value="">Goods in (not sent)</option>
                        <option value="0">Goods in</option>
                        <option value="1">Return to vendor</option>
                      </Select>
                    ) : (
                      <Input
                        id={id}
                        inputMode={NUMBERS.has(field) ? 'decimal' : undefined}
                        maxLength={200}
                        onChange={(event) => change(event.target.value)}
                        value={row[field]}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
      </form>
    </Modal>
  );
}
