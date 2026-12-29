'use client';

import type { PosOwnShift } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { readStoredCounter, readTillKey } from '@/components/point-of-sale/shared';
import { useToast } from '@/components/toast-provider';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';

/** The shift Log out asks about, and whose it is when it is not the user's own. */
export type LogOutShift = PosOwnShift & { openedByName?: string | null };

/**
 * The user's own open shifts (one per restaurant they work on their till); else, for those who may
 * end anyone's, the one open at the counter this till is on (the user, 2026-12-24). Empty when there
 * is nothing for them to end.
 */
export async function shiftsToEnd(mayEndOthers: boolean): Promise<LogOutShift[]> {
  const own = (await organizationApi.listMyPosShifts()).data;
  const tillKey = readTillKey();
  if (own.length || !tillKey || !mayEndOthers) return own;

  const counters = (await organizationApi.listPosCounters(tillKey)).data;
  const counter = counters.find((entry) => entry.id === readStoredCounter()) ?? counters[0];
  const open = counter?.shift.open;

  return counter && open
    ? [
        {
          counterName: counter.counterName,
          hasTill: true,
          id: open.id,
          openedAt: open.openedAt,
          openedByName: open.openedByName ?? 'another cashier',
          restaurantName: counter.restaurant.restaurantName,
        },
      ]
    : [];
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
 * logs out with their own shift open (2026-12-24): they end it and hand its leftovers to the next
 * shift, or close it for the day, its handover then waiting for a supervisor (2026-12-29). Each
 * asks one plain question: no cash count and no stock sheet (the user, 2026-12-29). With shifts
 * open at several restaurants they pick one at a time (2026-12-29), logging out after the last.
 * Nobody leaves any shift open (2026-12-27): not another cashier's, and one no till can end goes to an admin (POS
 * & payment machines).
 */
export function LogOutShiftDialog({
  onClose,
  onEnded,
  shifts,
}: Readonly<{
  onClose: () => void;
  /** A shift has ended: the caller logs out once none is left. */
  onEnded: (shift: LogOutShift) => void;
  shifts: LogOutShift[];
}>) {
  const { showToast } = useToast();
  const [asked, setAsked] = useState<{ how: 'close' | 'end'; shift: LogOutShift } | null>(null);
  const only = shifts.length === 1 ? shifts[0]! : null;
  const unreachable = shifts.filter((shift) => !shift.hasTill);
  const dismiss = () => {
    setAsked(null);
    onClose();
  };
  const endShift = useMutation({
    mutationFn: ({ how, shift }: NonNullable<typeof asked>) =>
      organizationApi.endPosShift(shift.id, { handover: how === 'end' }, readTillKey()),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Shift was not ended',
        variant: 'error',
      });
    },
    onSuccess(_ended, { shift }) {
      setAsked(null);
      if (!only) showToast({ title: `Shift at ${shift.restaurantName} ended`, variant: 'success' });
      onEnded(shift);
    },
  });
  const question = () => {
    if (only) {
      return asked?.how === 'end'
        ? 'Are you sure you want to log out from this session?'
        : 'Are you sure you want to close the shift for the day?';
    }
    return asked?.how === 'end'
      ? `Are you sure you want to end your shift at ${asked.shift.restaurantName}?`
      : `Are you sure you want to close the shift at ${asked?.shift.restaurantName} for the day?`;
  };

  return (
    <Modal onClose={dismiss} open={shifts.length > 0} title="Logout confirmation">
      {asked === null ? (
        <div className="grid gap-5 text-center">
          <p className="font-semibold text-ds-status-bad-fg">
            {only?.openedByName
              ? 'You are about to log out of this POS terminal. Please choose one of the following options:'
              : only
                ? `Your shift at ${only.restaurantName} is still open. End it before you log out:`
                : `You have shifts open at ${shifts.length} restaurants. Which one do you want to end?`}
          </p>
          {only?.openedByName ? (
            <p className="text-sm text-ds-text">
              {`The open shift at ${only.restaurantName} is ${only.openedByName}’s.`}
            </p>
          ) : null}
          {only ? (
            <div className="flex flex-wrap justify-center gap-8">
              <Choice
                caption="Passes stock to the next shift"
                disabled={!only.hasTill}
                onClick={() => setAsked({ how: 'end', shift: only })}
              >
                End current shift and handover
              </Choice>
              <Choice
                caption="Sends stock for review"
                disabled={!only.hasTill}
                onClick={() => setAsked({ how: 'close', shift: only })}
              >
                Close shift for the day
              </Choice>
            </div>
          ) : (
            <ul className="divide-y divide-ds-divider rounded-card border border-ds-border text-left">
              {shifts.map((shift) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
                  key={shift.id}
                >
                  <span className="font-semibold text-ds-text">{shift.restaurantName}</span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      aria-label={`End current shift and handover at ${shift.restaurantName}`}
                      disabled={!shift.hasTill}
                      onClick={() => setAsked({ how: 'end', shift })}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      End current shift and handover
                    </Button>
                    <Button
                      aria-label={`Close shift for the day at ${shift.restaurantName}`}
                      disabled={!shift.hasTill}
                      onClick={() => setAsked({ how: 'close', shift })}
                      size="sm"
                      type="button"
                    >
                      Close shift for the day
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {only ? null : (
            <p className="text-sm text-ds-muted">You are logged out once every shift is ended.</p>
          )}
          {unreachable.length ? (
            <p className="text-sm text-ds-muted">
              The counter at {unreachable.map((shift) => shift.restaurantName).join(', ')} has no
              till, so its shift can’t be ended here. Ask an admin to end it under POS &amp; payment
              machines.
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            endShift.mutate(asked);
          }}
        >
          <p className="text-sm text-ds-text">{question()}</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setAsked(null)} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={endShift.isPending} type="submit">
              {endShift.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              OK
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
