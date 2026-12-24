'use client';

import type {
  OnlinePaymentInput,
  OnlinePaymentProvider,
  PaymentMode,
  PosCollectInput,
} from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { OnlinePaymentDialog } from './online-payment-dialog';
import { onlineProvider } from './payment-collection';
import {
  formatMoney,
  ManualPayment,
  noCardMachine,
  paymentModeLabels,
  usePosCounter,
  type ManualMode,
} from './shared';

type CollectMode = Exclude<PaymentMode, 'PAY_LATER'>;

const modes: CollectMode[] = ['CASH', 'UPI', 'CARD', 'OTHER'];

/**
 * Takes a Pay later room bill's payment at this till, into its open shift (the user,
 * 2026-11-26). As at billing: UPI and card go to the counter's card machine as soon as they are
 * picked; "Other" is UPI or card paid elsewhere, with its transaction ID.
 */
export function CollectPaymentDialog({
  bill,
  onClose,
  onCollected,
}: Readonly<{
  bill: { billNumber: string; grandTotal: number; id: string };
  onClose: () => void;
  onCollected: () => void;
}>) {
  const { counter, query: countersQuery } = usePosCounter();
  const [mode, setMode] = useState<CollectMode>('CASH');
  const [reference, setReference] = useState('');
  const [otherVia, setOtherVia] = useState<ManualMode | null>(null);
  // UPI or Card was just tapped: the amount goes to the machine once it is known.
  const [sendNow, setSendNow] = useState(false);
  // The gateway or card machine taking it right now.
  const [taking, setTaking] = useState<OnlinePaymentProvider | null>(null);
  const byMachine = mode === 'UPI' || mode === 'CARD';
  const cardMachineQuery = useQuery({
    enabled: byMachine && Boolean(counter),
    queryFn: async () => (await organizationApi.getCardMachine(counter!.id)).data,
    queryKey: ['pos-card-machine', counter?.id],
    staleTime: 5 * 60_000,
  });
  const via = onlineProvider({
    cardMachine: Boolean(cardMachineQuery.data),
    isComplimentary: false,
    paymentMode: mode,
  });
  const checking = byMachine && cardMachineQuery.isPending;
  // What stops Collect: said under the choices.
  const problem =
    byMachine && !checking && !via
      ? cardMachineQuery.isError
        ? getApiErrorMessage(cardMachineQuery.error)
        : noCardMachine
      : mode === 'OTHER' && !(otherVia && reference.trim())
        ? 'Choose UPI or Card and enter the transaction ID.'
        : null;
  const collect = useMutation({
    mutationFn: async (body: Omit<PosCollectInput, 'counterId'>) =>
      (await organizationApi.collectPosBillPayment(bill.id, { counterId: counter!.id, ...body }))
        .data,
    onSuccess: onCollected,
  });
  // One object per payment: the payment dialog starts a new payment for each new request.
  const counterId = counter?.id;
  const request = useMemo<OnlinePaymentInput | null>(
    () => (taking && counterId ? { counterId, orderId: bill.id, provider: taking } : null),
    [bill.id, counterId, taking],
  );
  const shiftOpen = Boolean(counter?.shift.open);
  const ready = Boolean(counter) && shiftOpen;

  useEffect(() => {
    if (!sendNow || cardMachineQuery.isPending) return;
    setSendNow(false);
    if (via && ready) setTaking(via);
  }, [cardMachineQuery.isPending, ready, sendNow, via]);

  return (
    <>
      <Modal
        description={`${bill.billNumber} · ${formatMoney(bill.grandTotal)}`}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            {ready ? (
              <Button
                disabled={checking || collect.isPending || Boolean(problem)}
                onClick={() => {
                  if (via) {
                    setTaking(via);
                  } else {
                    collect.mutate(
                      mode === 'OTHER'
                        ? { paymentMode: otherVia!, paymentReference: reference.trim() }
                        : { paymentMode: mode },
                    );
                  }
                }}
                type="button"
              >
                {collect.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Collect {formatMoney(bill.grandTotal)}
              </Button>
            ) : null}
          </div>
        }
        onClose={onClose}
        open={!request}
        title="Collect payment"
      >
        {countersQuery.isLoading ? (
          <Loader2 aria-label="Loading" className="mx-auto h-6 w-6 animate-spin text-ds-link" />
        ) : !counter ? (
          <p className="text-sm text-ds-text-2">
            Collect it at a POS till: this computer is not one.
          </p>
        ) : !shiftOpen ? (
          <p className="text-sm text-ds-text-2">
            Open a shift at {counter.restaurant.restaurantName} before collecting a payment.
          </p>
        ) : (
          <div className="space-y-3">
            <div
              aria-label="Collect by"
              className="grid grid-cols-4 gap-1 rounded-control-lg bg-ds-subtle p-1"
              role="group"
            >
              {modes.map((option) => (
                <button
                  aria-pressed={mode === option}
                  className={cn(
                    'h-10 rounded-xl text-[13px] font-semibold transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary',
                    mode === option
                      ? 'bg-ds-primary text-white shadow-md shadow-ds-primary/25'
                      : 'text-ds-text-2 hover:bg-ds-surface hover:text-ds-text',
                  )}
                  key={option}
                  onClick={() => {
                    setMode(option);
                    setSendNow(option === 'UPI' || option === 'CARD');
                  }}
                  type="button"
                >
                  {paymentModeLabels[option]}
                </button>
              ))}
            </div>
            {mode === 'OTHER' ? (
              <ManualPayment
                onReference={setReference}
                onVia={setOtherVia}
                reference={reference}
                via={otherVia}
              />
            ) : null}
            {via ? (
              <p className="text-sm text-ds-text-2">
                The amount goes to the counter’s card machine.
              </p>
            ) : problem ? (
              <p className="text-sm text-ds-text-2">{problem}</p>
            ) : null}
            {collect.error ? (
              <p className="text-sm text-ds-status-bad-fg" role="alert">
                {getApiErrorMessage(collect.error)}
              </p>
            ) : null}
          </div>
        )}
      </Modal>
      <OnlinePaymentDialog
        onClose={() => setTaking(null)}
        onPaid={(payment) => {
          setTaking(null);
          collect.mutate({ onlinePaymentId: payment.id });
        }}
        request={request}
      />
    </>
  );
}
