'use client';

import type { Transfer } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Printer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  FoodTypeMarker,
  ListPager,
  StatusChip,
  tableStyles,
} from '@/components/design-system';
import { QtyStepper } from '@/components/inventory/inventory-stock/add-stock-panel';
import { HospitalSelect } from '@/components/kitchen/shared/components';
import { useHospitals } from '@/components/kitchen/shared/utils';
import { useLocationContext } from '@/components/location-context';
import { QueryState } from '@/components/location-empty-states';
import { RefreshButton, ListToolbar } from '@/components/list-toolbar';
import { useToast } from '@/components/toast-provider';
import { Field, Panel, Select } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { printDistributionMemo } from '@/lib/inventory-prints';
import { useListLimit } from '@/lib/list-limit';
import { invalidateTransferQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

/** Today in India as YYYY-MM-DD: the stock's business day. */
const todayInIndia = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** A location's counters, named by restaurant (and by till where a restaurant has two). */
export function useCounterOptions(hospitalId: string) {
  return useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () =>
      (
        await organizationApi.listCounters({
          hospitalId,
          isActive: true,
          limit: 100,
          sortBy: 'counterName',
          sortOrder: 'asc',
        })
      ).data.items,
    queryKey: queryKeys.counters('transfer-options', hospitalId),
    select: (counters) =>
      counters.map((counter, _index, all) => ({
        id: counter.id,
        restaurantId: counter.restaurantId,
        name:
          all.filter((other) => other.restaurantId === counter.restaurantId).length > 1 &&
          counter.posDeviceName
            ? `${counter.restaurant.restaurantName} · ${counter.posDeviceName}`
            : counter.restaurant.restaurantName,
      })),
  });
}

/**
 * Distribute stock, as in the user's old app (2026-12-17): ready-made stock goes from the pool to
 * a counter for one named POS operator, who alone receives it on the till (POS → Receive
 * inventory). Each distribution prints as a memo. MRP keeps its ERP GRN and Transfers path.
 */
export function DistributeStockPageClient() {
  const { hasPermission } = useAuth();
  const { scopedHospitalId } = useLocationContext();
  const [hospitalId, setHospitalId] = useState(scopedHospitalId ?? '');
  const [distributing, setDistributing] = useState(false);
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const hospitals = useHospitals();
  const counters = useCounterOptions(hospitalId);
  const counterName = (id: string) =>
    counters.data?.find((counter) => counter.id === id)?.name ?? 'Counter';
  const canDistribute =
    hasPermission('KITCHEN_TRANSFER_CREATE') && hasPermission('KITCHEN_TRANSFER_DISPATCH');

  useEffect(() => setHospitalId(scopedHospitalId ?? ''), [scopedHospitalId]);

  const listQuery = useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () =>
      (
        await organizationApi.listTransfers({
          destinationType: 'COUNTER',
          hospitalId,
          limit,
          page,
          sortBy: 'transferDate',
          sortOrder: 'desc',
          sourceType: 'KITCHEN',
        })
      ).data,
    queryKey: queryKeys.transfers('distributions', hospitalId, page, limit),
  });
  const rows = listQuery.data?.items ?? [];
  const meta = listQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };

  const printMemo = useMutation({
    mutationFn: async (transfer: Transfer) => {
      // The memo names the shift, which only the single transfer carries.
      const full = (await organizationApi.getTransfer(transfer.id)).data;
      printDistributionMemo({
        createdByName: full.createdByName,
        items: full.lines.map((line) => ({ itemName: line.item.itemName, quantity: line.sentQty })),
        receiverName: full.receiverName,
        restaurantName: counterName(full.destinationId),
        shift: full.shift ?? null,
        transferDate: full.transferDate,
        transferNumber: full.transferNumber,
      });
    },
  });

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={
          <div className="flex flex-wrap items-center gap-2">
            {scopedHospitalId ? null : (
              <HospitalSelect
                hospitals={hospitals.data ?? []}
                onChange={(value) => {
                  setHospitalId(value);
                  setPage(1);
                }}
                value={hospitalId}
              />
            )}
            {canDistribute ? (
              <Button disabled={!hospitalId} onClick={() => setDistributing(true)}>
                Distribute stock
              </Button>
            ) : null}
          </div>
        }
        count={listQuery.data?.meta.total}
        description="Ready-made stock sent to a counter for its operator, who receives it on the till."
        title="Distribute stock"
      />
      {canDistribute ? (
        <DistributePanel
          hospitalId={hospitalId}
          onClose={() => setDistributing(false)}
          open={distributing}
        />
      ) : null}
      <Panel className="overflow-hidden">
        <ListToolbar>
          <RefreshButton onClick={() => void listQuery.refetch()} />
        </ListToolbar>
        <DataTable
          className="table-fixed sm:min-w-[880px]"
          columns={[
            {
              cell: (transfer) => (
                <span className={tableStyles.title}>{transfer.transferNumber}</span>
              ),
              className: 'w-[14%]',
              header: 'Reference no',
              key: 'reference',
            },
            {
              cell: (transfer) => counterName(transfer.destinationId),
              className: 'w-[18%]',
              header: 'Restaurant',
              key: 'restaurant',
            },
            {
              cell: (transfer) => transfer.receiverName ?? 'Anyone at the counter',
              className: cn(tableStyles.phoneHidden, 'w-[16%]'),
              header: 'Operator',
              key: 'operator',
            },
            {
              cell: (transfer) => <StatusChip status={transfer.status} />,
              className: 'w-[16%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (transfer) => transfer.createdByName ?? '-',
              className: cn(tableStyles.phoneHidden, 'w-[14%]'),
              header: 'Distributed by',
              key: 'by',
            },
            {
              cell: (transfer) => <DateTimeCell value={transfer.transferDate} />,
              className: cn(tableStyles.phoneHidden, 'w-[12%]'),
              header: 'Distributed at',
              key: 'at',
            },
            {
              align: 'end',
              cell: (transfer) => (
                <Button
                  aria-label={`Print memo ${transfer.transferNumber}`}
                  disabled={printMemo.isPending}
                  onClick={() => printMemo.mutate(transfer)}
                  size="sm"
                  variant="outline"
                >
                  <Printer aria-hidden="true" className="h-4 w-4" />
                  Memo
                </Button>
              ),
              className: 'w-[10%]',
              header: '',
              key: 'memo',
            },
          ]}
          placeholder={() => (
            <QueryState
              colSpan={7}
              error={listQuery.error}
              hint="Stock appears here once it is distributed to a counter."
              isError={listQuery.isError}
              isLoading={listQuery.isLoading}
              label="distributions"
            />
          )}
          rowKey={(transfer) => transfer.id}
          rows={rows}
        />
        <ListPager
          limit={meta.limit}
          noun="distribution"
          onLimitChange={setLimit}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
    </section>
  );
}

/** Operator, restaurant, then today's ready-made stock of its menu, with − / + up to what is in stock. */
function DistributePanel({
  hospitalId,
  onClose,
  open,
}: Readonly<{ hospitalId: string; onClose: () => void; open: boolean }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const counters = useCounterOptions(hospitalId);
  const { currentUser } = useAuth();
  // Null until chosen: then the signed-in user, when they are one of its operators (one login may
  // be an admin and a POS operator too, the user 2026-12-17).
  const [pickedReceiverId, setReceiverId] = useState<string | null>(null);
  const [counterId, setCounterId] = useState('');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const today = todayInIndia();

  useEffect(() => {
    if (!open) {
      setReceiverId(null);
      setCounterId('');
      setCounts({});
      setError('');
    }
  }, [open]);

  const receivers = useQuery({
    enabled: open && Boolean(hospitalId),
    queryFn: async () => (await organizationApi.listTransferReceivers(hospitalId, 'COUNTER')).data,
    queryKey: queryKeys.transfers('counter-operators', hospitalId),
  });
  const receiverId =
    pickedReceiverId ??
    (receivers.data?.some((user) => user.id === currentUser?.id) ? currentUser!.id : '');
  const restaurantId = counters.data?.find((counter) => counter.id === counterId)?.restaurantId;
  // Ready-made stock is kept by business day: today's is what goes out, from every kitchen of the
  // location, and only what the chosen restaurant sells.
  const stock = useQuery({
    enabled: open && Boolean(restaurantId),
    queryFn: async () =>
      (
        await organizationApi.listKitchenStock({
          businessDate: today,
          hospitalId,
          itemType: 'READYMADE',
          limit: 100,
          menuRestaurantId: restaurantId,
        })
      ).data.items,
    queryKey: queryKeys.transferKitchenStock(hospitalId, today, restaurantId),
  });
  const items = useMemo(() => {
    // One row per item of a kitchen: a transfer leaves from one kitchen.
    const byItem = new Map<
      string,
      {
        available: number;
        itemId: string;
        itemName: string;
        key: string;
        kitchenId: string;
        kitchenName: string;
        type: string;
      }
    >();
    for (const line of stock.data ?? []) {
      if (line.availableQty <= 0) continue;
      const key = `${line.locationId}:${line.item.id}`;
      const entry = byItem.get(key) ?? {
        available: 0,
        itemId: line.item.id,
        itemName: line.item.itemName,
        key,
        kitchenId: line.locationId,
        kitchenName: line.location.name,
        type: line.item.type,
      };
      entry.available += line.availableQty;
      byItem.set(key, entry);
    }
    return [...byItem.values()].sort((a, b) => a.itemName.localeCompare(b.itemName));
  }, [stock.data]);
  const kitchenIds = [...new Set(items.map((item) => item.kitchenId))];

  const save = useMutation({
    mutationFn: async () => {
      const sent: Transfer[] = [];
      for (const kitchenId of kitchenIds) {
        const chosen = items.filter(
          (item) => item.kitchenId === kitchenId && (counts[item.key] ?? 0) > 0,
        );
        if (chosen.length === 0) continue;
        const created = (
          await organizationApi.createTransfer({
            businessDate: today,
            destinationId: counterId,
            destinationType: 'COUNTER',
            hospitalId,
            items: chosen.map((item) => ({ itemId: item.itemId, sentQty: counts[item.key]! })),
            receiverId,
            sourceId: kitchenId,
            sourceType: 'KITCHEN',
            transferDate: new Date().toISOString(),
          })
        ).data;
        await organizationApi.dispatchTransfer(created.id);
        sent.push(created);
        // Sent: should the next kitchen's fail, trying again must not send these twice.
        setCounts((now) => ({
          ...now,
          ...Object.fromEntries(chosen.map((item) => [item.key, 0])),
        }));
      }
      return sent;
    },
    onError: (failure) => {
      setError(getApiErrorMessage(failure));
      invalidateTransferQueries(queryClient);
    },
    onSuccess: (sent) => {
      invalidateTransferQueries(queryClient);
      showToast({
        description: `${sent[0]?.receiverName ?? 'The operator'} receives it on the till (POS → Receive inventory).`,
        title: `Distributed ${sent.map((transfer) => transfer.transferNumber).join(', ')}`,
        variant: 'success',
      });
      onClose();
    },
  });

  const submit = () => {
    if (!receiverId) return setError('Choose the operator.');
    if (!counterId) return setError('Choose the restaurant.');
    if (!Object.values(counts).some((count) => count > 0)) {
      return setError('Set a quantity for at least one item.');
    }
    setError('');
    save.mutate();
  };

  return (
    <Modal
      side
      description="Today's ready-made stock, sent to a counter for one operator to receive."
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit} type="button">
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Distribute stock
          </Button>
        </div>
      }
      onClose={onClose}
      open={open}
      title="Distribute stock"
    >
      <div className="grid gap-4">
        <Field label="Operator" name="distribute-operator" required>
          <Select
            id="distribute-operator"
            onChange={(event) => setReceiverId(event.target.value)}
            value={receiverId}
          >
            <option value="">Choose the operator</option>
            {(receivers.data ?? []).map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Restaurant" name="distribute-counter" required>
          <Select
            id="distribute-counter"
            onChange={(event) => {
              setCounterId(event.target.value);
              setCounts({});
            }}
            value={counterId}
          >
            <option value="">Choose the restaurant</option>
            {(counters.data ?? []).map((counter) => (
              <option key={counter.id} value={counter.id}>
                {counter.name}
              </option>
            ))}
          </Select>
        </Field>
        {error ? (
          <p
            className="rounded-control bg-ds-status-bad-bg px-3 py-2 text-sm text-ds-status-bad-fg"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        {!restaurantId ? (
          <p className="text-sm text-ds-muted">Choose the restaurant to see its items.</p>
        ) : stock.isLoading ? (
          <p className="text-sm text-ds-muted">Loading stock…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-ds-muted">
            None of this restaurant&apos;s ready-made items are in stock today. Add them from
            Kitchen → Inventory stock.
          </p>
        ) : (
          <ul className="divide-y divide-ds-border">
            {items.map((item) => (
              <li className="flex items-center gap-3 py-2.5" key={item.key}>
                <FoodTypeMarker type={item.type as never} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-medium text-ds-text">
                    {item.itemName}
                  </span>
                  <span className="block text-[12px] text-ds-muted">
                    {Number(item.available.toFixed(3))} in stock
                    {kitchenIds.length > 1 ? ` · ${item.kitchenName}` : null}
                  </span>
                </span>
                <QtyStepper
                  max={item.available}
                  name={
                    kitchenIds.length > 1 ? `${item.itemName}, ${item.kitchenName}` : item.itemName
                  }
                  onChange={(value) => setCounts((now) => ({ ...now, [item.key]: value }))}
                  value={counts[item.key] ?? 0}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
