'use client';

import type { PosCounter, PosOwnShift, PosShift } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, Clock3, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useToast } from '@/components/toast-provider';
import { Input, Label, Panel } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { OpenShiftCard, whereToEndIt } from './open-shift-card';
import { formatMoney } from './shared';

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
export const timeOf = (value: string | null) => (value ? clock.format(new Date(value)) : '—');
/** The cashier's open shift at another counter, which bars them from opening one here. */
function ShiftElsewhereCard({ elsewhere }: Readonly<{ elsewhere: PosOwnShift }>) {
  return (
    <OpenShiftCard
      advice={whereToEndIt(elsewhere)}
      heading="You still have a shift open at another counter."
      lead="End it before opening one here."
      shift={elsewhere}
    />
  );
}

/** Counted cash against expected: "None", "+₹20.00" (over) or "−₹15.00" (short), with a tone. */
export function cashDifference(shift: Pick<PosShift, 'countedCash' | 'expectedCash'>) {
  if (shift.countedCash === null || shift.expectedCash === null) {
    return { label: '—', tone: 'text-ds-text-2' };
  }

  const difference = Math.round((shift.countedCash - shift.expectedCash) * 100) / 100;

  if (difference === 0) return { label: 'None', tone: 'text-ds-status-ok-fg' };

  return difference < 0
    ? { label: `−${formatMoney(-difference)}`, tone: 'text-ds-status-bad-fg' }
    : { label: `+${formatMoney(difference)}`, tone: 'text-ds-status-pending-fg' };
}

/** "12.50" → 12.5; anything that is not a sum of money → null. */
export function cashValue(text: string): number | null {
  const trimmed = text.trim();

  return /^\d{1,8}(\.\d{1,2})?$/.test(trimmed) ? Number(trimmed) : null;
}

function useRefreshShift() {
  const queryClient = useQueryClient();

  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.posCounters() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.posSummary() });
  };
}

/** What the outgoing cashier passed on: their cash and the counter's stock. */
function HandoverCard({ shift }: Readonly<{ shift: PosShift }>) {
  const stock = shift.handoverStock ?? [];

  return (
    <div className="rounded-xl border border-ds-border bg-ds-subtle p-3.5">
      <p className="flex items-center gap-2 text-sm font-semibold text-ds-text">
        <ArrowRightLeft className="h-4 w-4 text-ds-link" />
        Handed over by {shift.openedByName ?? 'the last cashier'} at {timeOf(shift.closedAt)}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
        {shift.countedCash === null ? null : (
          <div>
            <dt className="text-ds-muted">Cash handed over</dt>
            <dd className="font-semibold tabular-nums text-ds-text">
              {formatMoney(shift.countedCash)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-ds-muted">Stock passed on</dt>
          <dd className="font-semibold text-ds-text">
            {stock.length ? `${stock.length} item${stock.length === 1 ? '' : 's'}` : 'None'}
          </dd>
        </div>
      </dl>
      {stock.length ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer font-medium text-ds-link">See the stock</summary>
          <ul className="mt-1.5 divide-y divide-ds-border">
            {stock.map((line) => (
              <li className="flex justify-between gap-3 py-1" key={line.itemId}>
                <span className="truncate text-ds-text-2">{line.itemName}</span>
                <span className="font-semibold tabular-nums text-ds-text">{line.quantity}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {shift.note ? <p className="mt-2 text-sm text-ds-text-2">“{shift.note}”</p> : null}
    </div>
  );
}

/**
 * Shown on the till while no shift is open at the counter: billing needs one. It opens with the
 * cash in the till, taking on a handover when the last cashier passed theirs on.
 *
 * With `autoOpen` (the till) it opens by itself: whoever signs in bills at once (the user,
 * 2026-12-23), after a handover and on a closed day too (2026-12-29). It starts with the cash the
 * handover leaves, else ₹0. Only a shift the cashier still has open elsewhere stops it.
 */
export function ShiftStartPanel({
  autoOpen = false,
  counter,
}: Readonly<{ autoOpen?: boolean; counter: PosCounter }>) {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const refresh = useRefreshShift();
  const { dayClosed, elsewhere, handover } = counter.shift;
  // Not counted on log out (the user, 2026-12-29): what its bills say should be in the till.
  const [cash, setCash] = useState(() =>
    String(handover?.countedCash ?? handover?.expectedCash ?? ''),
  );
  const openingCash = cashValue(cash);
  const openMutation = useMutation({
    mutationFn: (amount: number) => organizationApi.openPosShift(counter.id, amount),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Shift was not opened',
        variant: 'error',
      });
      // A shift opened elsewhere since this screen loaded: show where it is.
      refresh();
    },
    onSuccess() {
      refresh();
      showToast({
        description: dayClosed
          ? 'Today is closed at this counter, so bills from this shift go on tomorrow.'
          : undefined,
        title: 'Shift opened. You can bill now.',
        variant: 'success',
      });
    },
  });
  const opensItself = autoOpen && hasPermission('POS_SHIFT_MANAGE') && !elsewhere;
  const tried = useRef(false);
  useEffect(() => {
    if (!opensItself || tried.current) return;
    tried.current = true;
    openMutation.mutate(openingCash ?? 0);
  }, [openMutation, openingCash, opensItself]);

  // Refused: the form below, to see why and try again.
  if (opensItself && !openMutation.isError) {
    return (
      <Panel className="flex items-center gap-2 p-4 text-sm text-ds-muted" role="status">
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        Opening your shift…
      </Panel>
    );
  }

  return (
    <Panel aria-label="Open a shift" className="p-4 sm:p-5" role="region">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="flex items-center gap-2 text-base font-bold text-ds-text">
            <Clock3 className="h-5 w-5 text-ds-link" />
            Open a shift to start billing
          </h2>
          <p className="text-sm text-ds-text-2">
            Count the cash in the till first. At the end of the shift you count it again, and the
            difference from the bills is shown.
          </p>
          {dayClosed ? (
            <p className="text-sm font-medium text-ds-status-pending-fg">
              Today is closed at this counter, so bills from this shift go on tomorrow.
            </p>
          ) : null}
        </div>
        {hasPermission('POS_SHIFT_MANAGE') ? (
          <form
            className="flex w-full flex-col gap-3 lg:w-[360px]"
            onSubmit={(event) => {
              event.preventDefault();
              if (openingCash !== null && !elsewhere) openMutation.mutate(openingCash);
            }}
          >
            {elsewhere ? <ShiftElsewhereCard elsewhere={elsewhere} /> : null}
            {handover ? <HandoverCard shift={handover} /> : null}
            <div className="grid gap-1.5">
              <Label htmlFor="shift-opening-cash">Cash in the till</Label>
              <Input
                aria-invalid={cash !== '' && openingCash === null}
                id="shift-opening-cash"
                inputMode="decimal"
                onChange={(event) => setCash(event.target.value)}
                placeholder="0"
                value={cash}
              />
              {cash !== '' && openingCash === null ? (
                <p className="text-xs text-ds-status-bad-fg">
                  Enter an amount, e.g. 500 or 250.50.
                </p>
              ) : null}
            </div>
            <Button
              disabled={openMutation.isPending || openingCash === null || Boolean(elsewhere)}
              type="submit"
            >
              {openMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {handover ? 'Take over and open shift' : 'Open shift'}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-ds-muted lg:w-[360px]">
            Ask a cashier to open a shift at this counter.
          </p>
        )}
      </div>
    </Panel>
  );
}
