'use client';

import type { PosOwnShift } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { readStoredCounter, readTillKey } from '@/components/point-of-sale/shared';
import { cashValue } from '@/components/point-of-sale/shift-controls';
import { useToast } from '@/components/toast-provider';
import { Input, Label } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';

/** The shift Log out asks about, and whose it is when it is not the user's own. */
export type LogOutShift = PosOwnShift & { openedByName?: string | null };

/**
 * The user's own open shift; else, for those who may end anyone's, the one open at the counter this
 * till is on (the user, 2026-12-24). Null when there is nothing for them to end.
 */
export async function shiftToEnd(mayEndOthers: boolean): Promise<LogOutShift | null> {
  const own = (await organizationApi.getMyPosShift()).data;
  const tillKey = readTillKey();
  if (own || !tillKey || !mayEndOthers) return own;

  const counters = (await organizationApi.listPosCounters(tillKey)).data;
  const counter = counters.find((entry) => entry.id === readStoredCounter()) ?? counters[0];
  const open = counter?.shift.open;

  return counter && open
    ? {
        counterName: counter.counterName,
        hasTill: true,
        id: open.id,
        openedAt: open.openedAt,
        openedByName: open.openedByName ?? 'another cashier',
        restaurantName: counter.restaurant.restaurantName,
      }
    : null;
}

function Choice({
  caption,
  children,
  disabled,
  onClick,
}: Readonly<{ caption: string; children: ReactNode; disabled?: boolean; onClick: () => void }>) {
  return (
    <div className="grid justify-items-center gap-2">
      <Button disabled={disabled} onClick={onClick} type="button">
        {children}
      </Button>
      <p className="text-xs uppercase tracking-wide text-ds-muted">{caption}</p>
    </div>
  );
}

/**
 * Asked on Log out while a POS shift is open, as the old app asked (the user, 2026-12-23). Nobody
 * logs out with their own shift open (2026-12-24): they end it, or close the counter for the day
 * and hand the stock over, with the cash counted. Nobody leaves any shift open (2026-12-27): not
 * another cashier's, and one no till can end goes to an admin (POS & payment machines).
 */
export function LogOutShiftDialog({
  onClose,
  onLogOut,
  shift,
}: Readonly<{ onClose: () => void; onLogOut: () => void; shift: LogOutShift | null }>) {
  const { showToast } = useToast();
  const [asked, setAsked] = useState<'close' | 'end' | null>(null);
  const [cash, setCash] = useState('');
  const countedCash = cashValue(cash);
  const dismiss = () => {
    setAsked(null);
    setCash('');
    onClose();
  };
  const endShift = useMutation({
    mutationFn: () =>
      organizationApi.endPosShift(
        shift!.id,
        { countedCash: countedCash ?? 0, handover: asked === 'close' },
        readTillKey(),
      ),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Shift was not ended',
        variant: 'error',
      });
    },
    onSuccess() {
      onLogOut();
    },
  });

  return (
    <Modal onClose={dismiss} open={shift !== null} title="Logout confirmation">
      {asked === null ? (
        <div className="grid gap-5 text-center">
          <p className="font-semibold text-ds-status-bad-fg">
            {shift && !shift.openedByName
              ? `Your shift at ${shift.restaurantName} is still open. End it before you log out:`
              : 'You are about to log out of this POS terminal. Please choose one of the following options:'}
          </p>
          {shift?.openedByName ? (
            <p className="text-sm text-ds-text">
              {`The open shift at ${shift.restaurantName} is ${shift.openedByName}’s.`}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-center gap-8">
            <Choice
              caption="Ends the shift and logs out"
              disabled={!shift?.hasTill}
              onClick={() => setAsked('end')}
            >
              End current shift
            </Choice>
            <Choice
              caption="Closes shift for the day"
              disabled={!shift?.hasTill}
              onClick={() => setAsked('close')}
            >
              Close counter &amp; handover
            </Choice>
          </div>
          {shift && !shift.hasTill ? (
            <p className="text-sm text-ds-muted">
              The counter at {shift.restaurantName} has no till, so its shift can’t be ended here.
              Ask an admin to end it under POS &amp; payment machines.
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (countedCash !== null) endShift.mutate();
          }}
        >
          <p className="text-sm text-ds-text">
            {asked === 'end'
              ? 'Are you sure you want to end the shift and log out?'
              : 'Are you sure you want to close the shift for the day and hand over the remaining stock?'}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="logout-counted-cash">Cash counted in the till</Label>
            <Input
              aria-invalid={cash !== '' && countedCash === null}
              autoFocus
              id="logout-counted-cash"
              inputMode="decimal"
              onChange={(event) => setCash(event.target.value)}
              placeholder="0"
              value={cash}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setAsked(null)} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={endShift.isPending || countedCash === null} type="submit">
              {endShift.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              OK
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
