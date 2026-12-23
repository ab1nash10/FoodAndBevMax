'use client';

import type { PaymentCodes } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useToast } from '@/components/toast-provider';
import { Field, Input, Panel, Select, Skeleton } from '@/components/ui';
import { organizationApi } from '@/lib/api';

const queryKey = ['payment-codes'];

/**
 * The codes sent to Pine Labs to say how the guest pays (the user, 2026-12-23), picked from the
 * payment method list, whose codes are editable too: Pine Labs can renumber one. Razorpay and PayU
 * have none: the guest picks on their page. One setting for every location, so only a Super Admin
 * changes it (the server checks too).
 */
export function PaymentCodesTab() {
  const query = useQuery({
    queryFn: async () => (await organizationApi.getPaymentCodes()).data,
    queryKey,
  });

  if (query.isError) {
    return (
      <Panel className="p-5 text-sm text-ds-status-bad-fg" role="alert">
        The payment codes did not load. Refresh the page to try again.
      </Panel>
    );
  }

  return query.data ? <CodesForm saved={query.data} /> : <Skeleton className="h-48" />;
}

type Row = { code: string; key: number; name: string };
/** Card or UPI: a row of the list (so it follows that row's code), or a saved combination (1|10). */
type Pick = { key: number } | { value: string };
type Setting = 'pinelabsCardCode' | 'pinelabsUpiCode';

let nextKey = 0;

function pickOf(rows: readonly Row[], value: string): Pick {
  const row = rows.find((candidate) => candidate.code === value);

  return row ? { key: row.key } : { value };
}

function CodesForm({ saved }: Readonly<{ saved: PaymentCodes }>) {
  const { roles } = useAuth();
  const canEdit = roles.includes('Super Admin');
  const [rows, setRows] = useState<Row[]>(() =>
    saved.pinelabsModes.map((mode) => ({ ...mode, key: nextKey++ })),
  );
  const [picks, setPicks] = useState<Record<Setting, Pick>>(() => ({
    pinelabsCardCode: pickOf(rows, saved.pinelabsCardCode),
    pinelabsUpiCode: pickOf(rows, saved.pinelabsUpiCode),
  }));
  const codeOf = (pick: Pick) =>
    'value' in pick ? pick.value : (rows.find((row) => row.key === pick.key)?.code ?? '');
  const inUse = (key: number) =>
    Object.values(picks).some((pick) => 'key' in pick && pick.key === key);
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const save = useMutation({
    mutationFn: () =>
      organizationApi.savePaymentCodes({
        pinelabsCardCode: codeOf(picks.pinelabsCardCode),
        pinelabsModes: rows.map(({ code, name }) => ({ code, name: name.trim() })),
        pinelabsUpiCode: codeOf(picks.pinelabsUpiCode),
      }),
    onError: (error) =>
      showToast({
        description: error instanceof Error ? error.message : 'Please try again.',
        title: 'Codes not saved',
        variant: 'error',
      }),
    onSuccess: ({ data }) => {
      queryClient.setQueryData(queryKey, data);
      showToast({ title: 'Payment codes saved', variant: 'success' });
    },
  });
  const edit = (key: number, change: Partial<Row>) =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const field = (name: Setting, label: string) => {
    const pick = picks[name];

    return (
      <Field label={label} name={name} required>
        <Select
          disabled={!canEdit}
          id={name}
          onChange={(event) => {
            const key = Number(event.target.value.slice(4));
            setPicks({
              ...picks,
              [name]: event.target.value.startsWith('row:')
                ? { key }
                : { value: event.target.value },
            });
          }}
          required
          value={'key' in pick ? `row:${pick.key}` : pick.value}
        >
          {/* A code saved some other way (such as 1|10) stays visible and kept. */}
          {'value' in pick ? <option value={pick.value}>{pick.value}</option> : null}
          {rows.map((row) => (
            <option key={row.key} value={`row:${row.key}`}>
              {row.code} · {row.name}
            </option>
          ))}
        </Select>
      </Field>
    );
  };

  return (
    <Panel className="max-w-xl p-5">
      <form
        className="space-y-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <h2 className="text-base font-semibold text-ds-text">Pine Labs</h2>
        {field('pinelabsCardCode', 'Card code')}
        {field('pinelabsUpiCode', 'UPI code')}
        <div className="space-y-2 border-t border-ds-divider pt-4">
          <h3 className="text-sm font-semibold text-ds-text">Payment methods</h3>
          <div className="grid grid-cols-[1fr_6rem_auto] items-center gap-2">
            <span className="text-xs font-medium text-ds-muted">Name</span>
            <span className="text-xs font-medium text-ds-muted">Code</span>
            <span />
            {rows.map((row, index) => {
              const named = row.name.trim() || `payment method ${index + 1}`;

              return (
                <Fragment key={row.key}>
                  <Input
                    aria-label={`Name of ${named}`}
                    disabled={!canEdit}
                    maxLength={80}
                    onChange={(event) => edit(row.key, { name: event.target.value })}
                    required
                    value={row.name}
                  />
                  <Input
                    aria-label={`Code for ${named}`}
                    disabled={!canEdit}
                    inputMode="numeric"
                    maxLength={3}
                    onChange={(event) => edit(row.key, { code: event.target.value.trim() })}
                    pattern="[0-9]{1,3}"
                    required
                    value={row.code}
                  />
                  {canEdit ? (
                    <button
                      aria-label={`Remove ${named}`}
                      className="grid h-9 w-9 place-items-center rounded-control text-ds-muted hover:bg-ds-subtle hover:text-ds-status-bad-fg disabled:cursor-not-allowed disabled:opacity-40"
                      disabled={inUse(row.key)}
                      onClick={() => setRows(rows.filter((other) => other.key !== row.key))}
                      title={inUse(row.key) ? 'In use above: pick another first' : undefined}
                      type="button"
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </button>
                  ) : (
                    <span />
                  )}
                </Fragment>
              );
            })}
          </div>
          {canEdit ? (
            <Button
              onClick={() => setRows([...rows, { code: '', key: nextKey++, name: '' }])}
              type="button"
              variant="outline"
            >
              <Plus aria-hidden="true" className="h-4 w-4" />
              Add payment method
            </Button>
          ) : null}
        </div>
        {canEdit ? (
          <Button disabled={save.isPending} type="submit">
            {save.isPending ? 'Saving…' : 'Save changes'}
          </Button>
        ) : (
          <p className="text-sm text-ds-muted">Only a Super Admin can change these codes.</p>
        )}
      </form>
    </Panel>
  );
}
