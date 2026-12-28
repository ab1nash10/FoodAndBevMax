'use client';

import type { OrderPackItem, PosCounterBatch } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useToast } from '@/components/toast-provider';
import { Input, Skeleton } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import {
  findPacks,
  indiaDate,
  isRepeatScan,
  sameBatch,
  type Pack,
  type PackBatch,
} from '@/lib/pack-scan';
import { queryKeys } from '@/lib/query-keys';

type NamedPack<B extends PackBatch = PackBatch> = Pack<B, { itemName: string }>;

/** The packs a scan may be of, to tap the one in hand: the batch is printed on it. */
function PackChoice<P extends NamedPack>({
  onPick,
  packs,
}: Readonly<{ onPick: (pack: P) => void; packs: P[] }>) {
  return (
    <ul aria-label="Which pack" className="space-y-1.5">
      {packs.map((pack) => (
        <li key={`${pack.item.itemName}|${pack.batch.batchNumber}|${pack.batch.expiryDate}`}>
          <Button
            className="h-auto w-full justify-start py-2 text-left whitespace-normal"
            onClick={() => onPick(pack)}
            type="button"
            variant="outline"
          >
            {pack.item.itemName} · Batch {pack.batch.batchNumber}
            {pack.batch.expiryDate ? ` · Expires ${indiaDate(pack.batch.expiryDate)}` : ''}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/**
 * A box that takes packs one scan after another. A scan reaches it wherever the focus is in its
 * dialog, the gun reading one pack twice counts once, and one that could be several batches asks.
 */
function PackScanBox<P extends NamedPack>({
  children,
  disabled = false,
  label,
  missing,
  onPack,
  packs,
  unsure = null,
}: Readonly<{
  children?: ReactNode;
  disabled?: boolean;
  label: string;
  /** Why a batch that is not among the packs is refused. */
  missing: (batch: string) => string;
  /** Takes the pack, or says why not. */
  onPack: (pack: P) => string | null;
  packs: P[];
  /** Asked from the start: the packs an earlier scan may have been. */
  unsure?: P[] | null;
}>) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [choice, setChoice] = useState(unsure);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      const typing = target.closest('input:not([type="checkbox"]), textarea, select');
      if (event.ctrlKey || event.metaKey || event.altKey || typing) return;
      // The key itself goes on into the box, so the scan is whole.
      if (/^[\w\](]$/.test(event.key)) inputRef.current?.focus();
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function take(pack: P) {
    setChoice(null);
    setError(onPack(pack) ?? '');
    inputRef.current?.focus();
  }

  function read() {
    const raw = code.trim();
    if (!raw || disabled) return;
    setCode('');
    if (isRepeatScan(raw)) return;

    const found = findPacks(raw, packs);
    setChoice(null);
    if (!found) setError(missing(raw));
    else if ('packs' in found) {
      if (found.packs.length === 1) take(found.packs[0]!);
      else {
        setError('');
        setChoice(found.packs);
      }
    } else if (found.problem === 'batch') setError(missing(found.batch));
    else if (found.problem === 'expiry') {
      setError(
        `This pack’s expiry (${indiaDate(found.expiry)}) is not that of batch ${found.batch} here.`,
      );
    } else {
      setError('This barcode carries no batch number: type the batch number printed on the pack.');
    }
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        read();
      }}
    >
      <Input
        aria-invalid={Boolean(error)}
        aria-label={label}
        autoComplete="off"
        autoFocus
        onChange={(event) => setCode(event.target.value)}
        placeholder="Scan the pack or type its batch number"
        ref={inputRef}
        value={code}
      />
      {error ? (
        <p className="text-sm text-ds-status-bad-fg" role="alert">
          {error}
        </p>
      ) : null}
      {choice ? (
        <>
          <p className="text-sm font-semibold text-ds-text" role="status">
            Which one is the pack?
          </p>
          <PackChoice onPick={take} packs={choice} />
        </>
      ) : null}
      {children}
    </form>
  );
}

/**
 * The till's: a scan that could be more than one batch (or item) asks which pack it is. It keeps
 * the scan box, so the gun's Enter never presses one of the choices.
 */
export function PackChoiceDialog<P extends NamedPack>({
  onClose,
  onPick,
  packs,
  unsure,
}: Readonly<{
  onClose: () => void;
  onPick: (pack: P) => void;
  /** All the counter's packs, for a batch number typed here. */
  packs: P[];
  unsure: P[];
}>) {
  return (
    <Modal
      description="More than one item here has this batch number. Tap the one in your hand."
      onClose={onClose}
      open
      title="Which pack is it?"
    >
      <PackScanBox
        label="Batch number"
        missing={(batch) => `Batch ${batch} is not at this counter.`}
        onPack={(pack) => {
          onPick(pack);
          return null;
        }}
        packs={packs}
        unsure={unsure}
      />
    </Modal>
  );
}

/**
 * Fewer of a scanned item (the user, 2026-12-28): each pack handed back is scanned, so it comes
 * off its own batch. Before payment only: a paid bill is cancelled, which restocks its batches.
 */
export function ReturnPackDialog({
  count,
  isSaving,
  itemName,
  onClose,
  onReturn,
  packs,
}: Readonly<{
  /** Packs still to scan. */
  count: number;
  isSaving: boolean;
  itemName: string;
  onClose: () => void;
  onReturn: (batch: PackBatch, damaged: boolean) => void;
  /** Each batch of it on the bill, and how many. */
  packs: Array<NamedPack & { quantity: number }>;
}>) {
  const [damaged, setDamaged] = useState(false);

  return (
    <Modal
      description={`Scan ${count === 1 ? 'the pack' : `${count} packs`} handed back, to take ${count === 1 ? 'it' : 'them'} off the bill.`}
      onClose={onClose}
      open
      title={`Return ${itemName}`}
    >
      <PackScanBox
        disabled={isSaving}
        label="Returned pack"
        missing={(batch) => `Batch ${batch} of ${itemName} is not on this bill.`}
        onPack={(pack) => {
          onReturn(pack.batch, damaged);
          // The next pack is good unless said again.
          setDamaged(false);
          return null;
        }}
        packs={packs}
      >
        <ul className="divide-y divide-ds-divider rounded-control border border-ds-border text-sm">
          {packs.map(({ batch, quantity }) => (
            <li
              className="flex justify-between gap-3 px-3 py-2"
              key={`${batch.batchNumber}|${batch.expiryDate}`}
            >
              <span className="font-semibold text-ds-text">Batch {batch.batchNumber}</span>
              <span className="text-ds-muted tabular-nums">{quantity} on the bill</span>
            </li>
          ))}
        </ul>
        <label className="flex min-h-9 items-center gap-2 text-sm text-ds-text-2 pointer-coarse:min-h-11">
          <input
            checked={damaged}
            className="h-4 w-4"
            onChange={(event) => setDamaged(event.target.checked)}
            type="checkbox"
          />
          Damaged or opened: write it off, do not sell it again
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={isSaving} type="submit">
            Take off
          </Button>
        </div>
      </PackScanBox>
    </Modal>
  );
}

type OrderPack = NamedPack<PosCounterBatch> & { item: OrderPackItem };

/**
 * A guest's QR or kiosk order: nobody scanned its packs when it was ordered, so the bill took the
 * earliest batch. Scanned as they are handed over, the stock follows the packs really given.
 */
export function OrderPacksDialog({
  onClose,
  orderId,
  orderNumber,
}: Readonly<{ onClose: () => void; orderId: string; orderNumber: string }>) {
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [scanned, setScanned] = useState<OrderPack[]>([]);
  const query = useQuery({
    gcTime: 0,
    queryFn: async () => (await organizationApi.getOrderPacks(orderId)).data,
    queryKey: queryKeys.restaurantOrders('packs', orderId),
    // The list to scan against stays as it opened.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  const items = query.data ?? [];
  const save = useMutation({
    mutationFn: (packs: OrderPack[]) =>
      organizationApi.setOrderPacks(
        orderId,
        packs.map(({ batch, item }) => ({
          batchNumber: batch.batchNumber,
          expiryDate: batch.expiryDate ?? undefined,
          itemId: item.itemId,
          quantity: 1,
        })),
      ),
    onSuccess() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.posMenu() });
      showToast({ title: `Packs of order ${orderNumber} saved`, variant: 'success' });
      onClose();
    },
  });
  const countOf = (itemId: string) => scanned.filter((pack) => pack.item.itemId === itemId).length;
  const total = items.reduce((sum, item) => sum + item.quantity, 0);

  function add(pack: OrderPack): string | null {
    const { batch, item } = pack;
    const label = `${item.itemName} batch ${batch.batchNumber}`;
    const ofBatch = scanned.filter(
      (entry) => entry.item.itemId === item.itemId && sameBatch(entry.batch, batch),
    ).length;

    if (batch.expired) return `${label} is expired: do not give it.`;
    if (batch.held) return `${label} is on hold for a return to the vendor: do not give it.`;
    if (countOf(item.itemId) >= item.quantity) {
      return `All ${item.quantity} of ${item.itemName} are scanned already.`;
    }
    if (ofBatch >= batch.qty) return `Only ${batch.qty} of ${label} at this counter.`;

    const next = [...scanned, pack];
    setScanned(next);
    if (next.length === total) save.mutate(next);
    return null;
  }

  return (
    <Modal
      description="Scan each pack as you hand it over, so its own batch comes off the stock."
      onClose={onClose}
      open
      title={`Packs of order ${orderNumber}`}
    >
      {query.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : query.isError ? (
        <p className="text-sm text-ds-status-bad-fg" role="alert">
          {getApiErrorMessage(query.error)}
        </p>
      ) : (
        <PackScanBox
          disabled={save.isPending}
          label="Pack handed over"
          missing={(batch) => `Batch ${batch} is not of this order’s items at this counter.`}
          onPack={add}
          packs={items.flatMap((item) => item.batches.map((batch) => ({ batch, item })))}
        >
          <ul className="divide-y divide-ds-divider rounded-control border border-ds-border text-sm">
            {items.map((item) => (
              <li className="flex justify-between gap-3 px-3 py-2" key={item.itemId}>
                <span className="font-semibold text-ds-text">{item.itemName}</span>
                <span className="text-ds-muted tabular-nums">
                  {countOf(item.itemId)} of {item.quantity} scanned
                </span>
              </li>
            ))}
          </ul>
          {save.isError ? (
            <p className="text-sm text-ds-status-bad-fg" role="alert">
              {getApiErrorMessage(save.error)}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              disabled={scanned.length === 0 || save.isPending}
              onClick={() => {
                save.reset();
                setScanned([]);
              }}
              type="button"
              variant="ghost"
            >
              Start again
            </Button>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            {save.isError ? (
              <Button onClick={() => save.mutate(scanned)} type="button">
                Save again
              </Button>
            ) : null}
          </div>
        </PackScanBox>
      )}
    </Modal>
  );
}
