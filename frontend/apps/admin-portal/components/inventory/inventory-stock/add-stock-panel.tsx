'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FoodTypeMarker } from '@/components/design-system';
import { useToast } from '@/components/toast-provider';
import { Modal } from '@/components/ui-controls';
import { Field, Select } from '@/components/ui';
import { useKitchens, useMappedKitchenItems } from '@/components/kitchen/shared/utils';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { invalidateKitchenProductionQueries } from '@/lib/query-invalidation';

/** Today in India as YYYY-MM-DD: the kitchen's business day. */
const todayInIndia = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/**
 * Add stock, as in the user's old app (2026-12-17): every ready-made item of a kitchen with
 * − / + and one Add stock. It is saved as a production posted at once, so the stock is in the
 * pool, ready to distribute to a counter's operator (Kitchen → Distribute stock).
 */
export function AddStockPanel({
  hospitalId,
  kitchenId: pickedKitchenId,
  onClose,
  open,
}: Readonly<{ hospitalId?: string; kitchenId?: string; onClose: () => void; open: boolean }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const kitchens = useKitchens(hospitalId).data ?? [];
  // Ready-made items are made in the Main Kitchen, so it is the one picked first.
  const fallback =
    kitchens.find((kitchen) => /main kitchen/i.test(kitchen.kitchenName)) ?? kitchens[0];
  const [kitchenId, setKitchenId] = useState('');
  const activeKitchenId = kitchenId || pickedKitchenId || fallback?.id || '';
  const items = useMappedKitchenItems(open ? activeKitchenId : undefined);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setCounts({});
      setError('');
      setKitchenId('');
    }
  }, [open]);

  const setCount = (itemId: string, value: number) =>
    setCounts((current) => ({ ...current, [itemId]: Math.max(0, Math.floor(value) || 0) }));

  const save = useMutation({
    mutationFn: async () => {
      const lines = (items.data ?? [])
        .filter((mapping) => (counts[mapping.itemId] ?? 0) > 0)
        .map((mapping) => {
          const qty = counts[mapping.itemId]!;
          return { acceptedQty: qty, itemId: mapping.itemId, producedQty: qty, wastageQty: 0 };
        });
      const created = await organizationApi.createKitchenProduction({
        businessDate: todayInIndia(),
        hospitalId: hospitalId ?? '',
        items: lines,
        kitchenId: activeKitchenId,
        productionDate: new Date().toISOString(),
        remarks: 'Add stock',
      });

      await organizationApi.postKitchenProduction(created.data.id);
      return lines.length;
    },
    onError: (failure) => setError(getApiErrorMessage(failure)),
    onSuccess: (added) => {
      invalidateKitchenProductionQueries(queryClient);
      showToast({
        description: 'Distribute it to a counter from Kitchen → Distribute stock.',
        title: `Stock added for ${added} ${added === 1 ? 'item' : 'items'}`,
        variant: 'success',
      });
      onClose();
    },
  });

  const submit = () => {
    if (!Object.values(counts).some((count) => count > 0)) {
      setError('Set a quantity for at least one item.');
      return;
    }
    setError('');
    save.mutate();
  };

  return (
    <Modal
      side
      description="Set how many of each item came in. It goes into inventory stock."
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending || !activeKitchenId} onClick={submit} type="button">
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Add stock
          </Button>
        </div>
      }
      onClose={onClose}
      open={open}
      title="Add stock"
    >
      <div className="grid gap-4">
        {kitchens.length > 1 ? (
          <Field label="Kitchen" name="add-stock-kitchen">
            <Select
              id="add-stock-kitchen"
              onChange={(event) => {
                setKitchenId(event.target.value);
                setCounts({});
              }}
              value={activeKitchenId}
            >
              {kitchens.map((kitchen) => (
                <option key={kitchen.id} value={kitchen.id}>
                  {kitchen.kitchenName}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {error ? (
          <p
            className="rounded-control bg-ds-status-bad-bg px-3 py-2 text-sm text-ds-status-bad-fg"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        {items.isLoading ? (
          <p className="text-sm text-ds-muted">Loading items…</p>
        ) : (items.data ?? []).length === 0 ? (
          <p className="text-sm text-ds-muted">
            No ready-made items are mapped to this kitchen yet (Kitchen items).
          </p>
        ) : (
          <ul className="divide-y divide-ds-border">
            {(items.data ?? []).map((mapping) => {
              const name = mapping.item.itemName;
              const count = counts[mapping.itemId] ?? 0;

              return (
                <li className="flex items-center gap-3 py-2.5" key={mapping.itemId}>
                  <FoodTypeMarker type={mapping.item.type} />
                  <span className="min-w-0 flex-1 text-[14px] font-medium text-ds-text">
                    {name}
                  </span>
                  <QtyStepper
                    name={name}
                    onChange={(value) => setCount(mapping.itemId, value)}
                    value={count}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/** − / count / + for one item, as the old app had it; never below 0 or above `max`. */
export function QtyStepper({
  max,
  name,
  onChange,
  value,
}: Readonly<{ max?: number; name: string; onChange: (value: number) => void; value: number }>) {
  const set = (next: number) =>
    onChange(Math.min(max ?? Infinity, Math.max(0, Math.floor(next) || 0)));

  return (
    <div className="flex h-10 items-stretch overflow-hidden rounded-control border border-ds-border focus-within:ring-2 focus-within:ring-ds-primary">
      <button
        aria-label={`One less ${name}`}
        className="grid w-10 place-items-center bg-ds-primary text-white hover:bg-ds-primary-hover disabled:opacity-40"
        disabled={value === 0}
        onClick={() => set(value - 1)}
        type="button"
      >
        <Minus aria-hidden="true" className="h-4 w-4" />
      </button>
      <input
        aria-label={`${name} quantity`}
        className="w-16 bg-ds-surface text-center font-mono text-[14px] tabular-nums outline-none"
        inputMode="numeric"
        max={max}
        min={0}
        onChange={(event) => set(Number(event.target.value))}
        onFocus={(event) => event.target.select()}
        type="number"
        value={value}
      />
      <button
        aria-label={`One more ${name}`}
        className="grid w-10 place-items-center bg-ds-primary text-white hover:bg-ds-primary-hover disabled:opacity-40"
        disabled={max !== undefined && value >= max}
        onClick={() => set(value + 1)}
        type="button"
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
