'use client';

import type { StockBalance, Transfer, TransferInput } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { FoodTypeMarker } from '@/components/design-system';
import { useCounterOptions } from '@/components/inventory/distribute/distribute-stock-page';
import { QtyStepper } from '@/components/inventory/inventory-stock/add-stock-panel';
import {
  formatDateOnly,
  formatQuantity,
  plural,
  toDateOnlyValue,
  useHospitals,
  useRestaurants,
  useStores,
} from '@/components/inventory/shared/utils';
import {
  allocateFefo,
  buildTransferItemGroups,
  type TransferItemGroup,
} from '@/components/inventory/transfers/fefo-allocation';
import type { TransferPrefill } from '@/components/inventory/transfers/transfer-prefill';
import { useSourceStock } from '@/components/inventory/transfers/use-source-stock';
import { HospitalSelect } from '@/components/kitchen/shared/components';
import { SetupNotice } from '@/components/location-empty-states';
import { useToast } from '@/components/toast-provider';
import { Field, Input, Select } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { ClearSearchButton } from '@/components/clear-search-button';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { invalidateTransferQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';

/** With more items than this, a search box saves scrolling. */
const searchFrom = 8;

/** What one item sends: from the batch chosen, else the earliest expiry first. */
function allocate(
  group: TransferItemGroup,
  quantity: number,
  batchId: string | undefined,
  sourceType: 'RESTAURANT' | 'STORE',
) {
  const stocks = batchId ? group.stocks.filter(({ id }) => id === batchId) : group.stocks;

  return allocateFefo(stocks, quantity, sourceType);
}

/**
 * New transfer, shaped like Kitchen → Distribute stock (the user, 2026-12-23): where from, which
 * restaurant, who receives it, then what is in stock with − / +. A store's stock goes to the
 * restaurant's counter, which its till sells from; a restaurant's leftovers go to another one.
 * `onClose` gets the transfer's id when it was saved but could not be sent.
 */
export function NewTransferPanel({
  hospitalId: givenHospitalId,
  onClose,
  open,
  prefill,
}: Readonly<{
  hospitalId: string;
  onClose: (transferId?: string) => void;
  open: boolean;
  prefill?: TransferPrefill | null;
}>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { currentUser, hasPermission } = useAuth();
  const mayUseStores = hasPermission('TRANSFER_CREATE');
  const [pickedHospitalId, setPickedHospitalId] = useState('');
  const [pickedFrom, setPickedFrom] = useState<string | null>(null);
  const [pickedTo, setPickedTo] = useState<string | null>(null);
  const [pickedReceiverId, setReceiverId] = useState<string | null>(null);
  // Quantities by item (with its day, for ready-made stock), and the batch where one was chosen.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [batches, setBatches] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const hospitalId = givenHospitalId || pickedHospitalId || prefill?.hospitalId || '';
  const queryHospitalId = open ? hospitalId : '';
  const hospitals = useHospitals();
  const stores = useStores(mayUseStores ? queryHospitalId : undefined);
  const restaurants = useRestaurants(queryHospitalId);
  const counters = useCounterOptions(queryHospitalId);

  const storeOptions = (mayUseStores ? (stores.data ?? []) : []).map(({ id, storeName }) => ({
    name: storeName,
    value: `STORE:${id}`,
  }));
  const restaurantOptions = (restaurants.data ?? []).map(({ id, restaurantName }) => ({
    name: restaurantName,
    value: `RESTAURANT:${id}`,
  }));
  // Until chosen: the link's store, else the location's only one.
  const from =
    pickedFrom ??
    (prefill?.storeId
      ? `STORE:${prefill.storeId}`
      : storeOptions.length === 1
        ? storeOptions[0]!.value
        : '');
  const [fromType = '', sourceId = ''] = from.split(':');
  const sourceType = fromType === 'RESTAURANT' ? 'RESTAURANT' : 'STORE';
  const isLeftovers = sourceType === 'RESTAURANT';

  const toOptions = isLeftovers
    ? (restaurants.data ?? [])
        .filter(({ id }) => id !== sourceId)
        .map(({ id, restaurantName }) => ({ id, name: restaurantName, restaurantId: id }))
    : (counters.data ?? []);
  const asked = prefill?.destination;
  const to =
    pickedTo ??
    (asked
      ? toOptions.find(({ id, restaurantId }) => id === asked.id || restaurantId === asked.id)?.id
      : toOptions.length === 1
        ? toOptions[0]!.id
        : undefined) ??
    '';

  const receivers = useQuery({
    enabled: Boolean(queryHospitalId) && mayUseStores && !isLeftovers,
    queryFn: async () => (await organizationApi.listTransferReceivers(hospitalId, 'COUNTER')).data,
    queryKey: queryKeys.transfers('counter-operators', hospitalId),
  });
  // As on Distribute stock: whoever is making it, where they may receive, until changed.
  const receiverId =
    pickedReceiverId ??
    (receivers.data?.some((user) => user.id === currentUser?.id) ? currentUser!.id : '');
  const stock = useSourceStock(sourceType, open ? sourceId : undefined);
  const all = useMemo(() => stock.data ?? [], [stock.data]);
  // The server refuses both: a batch waits for the storeman's scan, an expired one is discarded.
  const awaitingScan = all.filter((line) => line.awaitingScan).length;
  const expired = all.filter((line) => !line.awaitingScan && line.status === 'EXPIRED').length;
  const groups = useMemo(
    () =>
      buildTransferItemGroups(
        all.filter((line) => !line.awaitingScan && line.status !== 'EXPIRED'),
        sourceType,
      ),
    [all, sourceType],
  );
  const missing = stock.data
    ? (prefill?.items ?? []).filter(({ itemId }) => !groups.some((g) => g.itemId === itemId)).length
    : 0;
  const typed = search.trim().toLowerCase();
  const shown = groups.filter(
    ({ itemCode, itemName }) =>
      !typed || itemName.toLowerCase().includes(typed) || itemCode.toLowerCase().includes(typed),
  );

  function holds(group: TransferItemGroup): number {
    const batch = group.stocks.find(({ id }) => id === batches[group.key]);
    return batch ? batch.availableQty : group.totalAvailableQty;
  }

  /** What is set for an item (a link's quantity until changed), never above what is there. */
  function countOf(group: TransferItemGroup): number {
    const wanted =
      counts[group.key] ?? prefill?.items.find(({ itemId }) => itemId === group.itemId)?.qty ?? 0;
    return Math.min(wanted, holds(group));
  }

  // Closed: the next one starts clean.
  useEffect(() => {
    if (open) return;
    setPickedHospitalId('');
    setPickedFrom(null);
    setPickedTo(null);
    setReceiverId(null);
    setCounts({});
    setBatches({});
    setSearch('');
    setError('');
  }, [open]);

  const save = useMutation({
    mutationFn: async (input: TransferInput) => {
      const created = (await organizationApi.createTransfer(input)).data;

      try {
        await organizationApi.dispatchTransfer(created.id);
        return { created, failure: null };
      } catch (failure) {
        // It is saved as a draft: opened, so it can be sent or cancelled there.
        return { created, failure };
      }
    },
    onError: (failure) => setError(getApiErrorMessage(failure)),
    onSuccess: ({ created, failure }: { created: Transfer; failure: unknown }) => {
      invalidateTransferQueries(queryClient);
      if (failure) {
        showToast({
          description: `${created.transferNumber}: ${getApiErrorMessage(failure)}`,
          title: 'Saved as a draft, not sent',
          variant: 'error',
        });
        onClose(created.id);
        return;
      }
      showToast({
        description: isLeftovers
          ? 'The restaurant acknowledges it on Transfers.'
          : `${created.receiverName ?? 'The counter'} receives it on the till (POS → Receive inventory).`,
        recordId: created.id,
        title: `Sent ${created.transferNumber}`,
        variant: 'success',
      });
      onClose();
    },
  });

  function submit() {
    if (!hospitalId) return setError('Choose the location.');
    if (!sourceId) return setError('Choose where the stock comes from.');
    if (!to) return setError('Choose the restaurant.');

    const picked = groups.filter((group) => countOf(group) > 0);
    if (picked.length === 0) return setError('Set a quantity for at least one item.');

    const days = new Set(picked.map(({ businessDate }) => businessDate));
    if (isLeftovers && days.size > 1) {
      return setError('Send one day’s ready-made stock at a time.');
    }

    const line = ({ allocatedQty, stock: from }: { allocatedQty: number; stock: StockBalance }) =>
      isLeftovers
        ? { itemId: from.itemId, sentQty: allocatedQty }
        : {
            batchNumber: from.batchNumber ?? '',
            expiryDate: toDateOnlyValue(from.expiryDate),
            itemId: from.itemId,
            sentQty: allocatedQty,
          };
    const items = picked.flatMap((group) =>
      allocate(group, countOf(group), batches[group.key], sourceType).map(line),
    );
    if (items.length > 200) {
      return setError('That is more than 200 batches. Send it as two transfers.');
    }

    const businessDate = isLeftovers ? picked[0]!.businessDate : null;
    setError('');
    save.mutate({
      destinationId: to,
      destinationType: isLeftovers ? 'RESTAURANT' : 'COUNTER',
      hospitalId,
      items,
      ...(businessDate ? { businessDate } : {}),
      ...(receiverId && !isLeftovers ? { receiverId } : {}),
      sourceId,
      sourceType,
      transferDate: new Date().toISOString(),
    });
  }

  function chooseFrom(value: string) {
    setPickedFrom(value);
    setCounts({});
    setBatches({});
    if (value.split(':')[0] !== fromType) setPickedTo(null);
  }

  return (
    <Modal
      side
      description="Stock sent to a restaurant, which receives it on its till."
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button onClick={() => onClose()} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit} type="button">
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Send transfer
          </Button>
        </div>
      }
      onClose={() => onClose()}
      open={open}
      title="New transfer"
    >
      <div className="grid gap-4">
        {givenHospitalId ? null : (
          <Field label="Location" name="transfer-location" required>
            <HospitalSelect
              hospitals={hospitals.data ?? []}
              onChange={(value) => {
                setPickedHospitalId(value);
                setPickedFrom(null);
                setPickedTo(null);
                setReceiverId(null);
                setCounts({});
              }}
              value={hospitalId}
            />
          </Field>
        )}
        <Field label="From" name="transfer-from" required>
          <Select
            disabled={!hospitalId}
            id="transfer-from"
            onChange={(event) => chooseFrom(event.target.value)}
            value={from}
          >
            <option value="">
              {mayUseStores ? 'Choose the store' : 'Choose the restaurant it leaves'}
            </option>
            {storeOptions.map(({ name, value }) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
            {restaurantOptions.length > 0 ? (
              <optgroup label="Leftovers from a restaurant">
                {restaurantOptions.map(({ name, value }) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>
        <Field label="To" name="transfer-to" required>
          <Select
            disabled={!hospitalId}
            id="transfer-to"
            onChange={(event) => setPickedTo(event.target.value)}
            value={to}
          >
            <option value="">Choose the restaurant</option>
            {toOptions.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        {hospitalId && !isLeftovers && counters.data?.length === 0 ? (
          <SetupNotice href="/masters/pos" linkLabel="Add a POS device">
            No restaurant here has a till to send stock to yet: add a POS device that serves it.
          </SetupNotice>
        ) : null}
        {isLeftovers || !mayUseStores ? null : (
          <Field label="Operator" name="transfer-operator">
            <Select
              disabled={!hospitalId}
              id="transfer-operator"
              onChange={(event) => setReceiverId(event.target.value)}
              value={receiverId}
            >
              <option value="">Anyone at the counter</option>
              {(receivers.data ?? []).map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error ? (
          <p
            className="rounded-control bg-ds-status-bad-bg px-3 py-2 text-sm text-ds-status-bad-fg"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        {!sourceId ? (
          <p className="text-sm text-ds-muted">Choose where it comes from to see its stock.</p>
        ) : stock.isLoading ? (
          <p className="text-sm text-ds-muted">Loading stock…</p>
        ) : stock.isError ? (
          <p className="text-sm text-ds-status-bad-fg">{getApiErrorMessage(stock.error)}</p>
        ) : (
          <div className="grid gap-2">
            {awaitingScan > 0 ? (
              <p className="text-[13px] text-ds-muted">
                {plural(awaitingScan, 'batch', 'batches')} {awaitingScan === 1 ? 'is' : 'are'} not
                scanned in yet, so {awaitingScan === 1 ? 'it is' : 'they are'} not listed. Scan on
                Store → ERP GRNs.
              </p>
            ) : null}
            {expired > 0 ? (
              <p className="text-[13px] text-ds-muted">
                {plural(expired, 'batch', 'batches')} {expired === 1 ? 'has' : 'have'} expired and
                cannot be sent.
              </p>
            ) : null}
            {missing > 0 ? (
              <p className="text-[13px] text-ds-status-pending-fg">
                {plural(missing, 'item')} asked for {missing === 1 ? 'is' : 'are'} not in this{' '}
                {sourceType.toLowerCase()}.
              </p>
            ) : null}
            {groups.length > searchFrom ? (
              <div className="relative">
                <Input
                  aria-label="Search items"
                  className="pr-10"
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search items"
                  type="search"
                  value={search}
                />
                <ClearSearchButton
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  onClear={() => setSearch('')}
                  value={search}
                />
              </div>
            ) : null}
            {shown.length === 0 ? (
              <p className="text-sm text-ds-muted">
                {groups.length > 0 ? 'No item matches.' : 'Nothing in stock to send.'}
              </p>
            ) : (
              <ul className="divide-y divide-ds-border">
                {shown.map((group) => (
                  <li className="grid gap-2 py-2.5" key={group.key}>
                    <div className="flex items-center gap-3">
                      <FoodTypeMarker type={group.stocks[0]!.item.type} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium text-ds-text">
                          {group.itemName}
                        </span>
                        <span className="block text-[12px] text-ds-muted">
                          {formatQuantity(holds(group))} in stock
                          {isLeftovers
                            ? ` · made ${formatDateOnly(group.businessDate)}`
                            : group.nearestExpiryDate
                              ? ` · first expires ${formatDateOnly(group.nearestExpiryDate)}`
                              : ''}
                        </span>
                      </span>
                      <QtyStepper
                        max={holds(group)}
                        name={group.itemName}
                        onChange={(value) => setCounts((now) => ({ ...now, [group.key]: value }))}
                        value={countOf(group)}
                      />
                    </div>
                    {/* Only once it is being sent, and only where there is a choice. */}
                    {!isLeftovers && group.stocks.length > 1 && countOf(group) > 0 ? (
                      <Select
                        aria-label={`Batch for ${group.itemName}`}
                        onChange={(event) =>
                          setBatches((now) => ({ ...now, [group.key]: event.target.value }))
                        }
                        value={batches[group.key] ?? ''}
                      >
                        <option value="">Earliest expiry first</option>
                        {group.stocks.map((batch) => (
                          <option key={batch.id} value={batch.id}>
                            {batch.batchNumber} · {formatQuantity(batch.availableQty)} in stock
                            {batch.expiryDate ? ` · exp ${formatDateOnly(batch.expiryDate)}` : ''}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
