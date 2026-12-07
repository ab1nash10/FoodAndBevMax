// A Pay later bill, taken at the bed on the steward's Pine Labs machine before Delivered: its
// total goes to the machine (a card, or the machine's UPI QR), checked every few seconds until
// the guest pays; paid, it is on the bill and the order comes back with nothing to collect.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ApiError, deliveriesApi } from '../lib/api';
import { collectStep, rupees } from '../lib/collect';
import { useDeliveries } from '../lib/deliveries';
import type { Delivery, MachinePaymentState } from '../lib/types';
import { Button, colors, Icon } from '../lib/ui';

/** How often a payment waiting on the machine is asked about. */
const CHECK_MS = 3_000;

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Try again.';

export function MachineCollect({
  collect,
  order,
}: {
  collect: NonNullable<Delivery['collect']>;
  order: Delivery;
}) {
  const { refresh } = useDeliveries();
  const [state, setState] = useState<MachinePaymentState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = collectStep(state);

  // Where it was left (the app closed while waiting, say), then every few seconds while it
  // waits on the machine. Paid, the orders are checked again: Delivered takes its place.
  useEffect(() => {
    if (step === 'paid') {
      void refresh();
      return;
    }
    if (state && step !== 'waiting') return;

    let stopped = false;
    const check = () =>
      deliveriesApi.machinePayment(order.id).then(
        (next) => {
          if (!stopped) setState(next);
        },
        (failure: unknown) => {
          if (!stopped) setError(messageOf(failure));
        },
      );
    const timer = state ? setInterval(() => void check(), CHECK_MS) : undefined;

    if (!state) void check();

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [order.id, refresh, state, step]);

  const act = async (send: () => Promise<MachinePaymentState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await send());
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      {step === 'paid' ? (
        <View style={styles.paid}>
          <Icon color={colors.ok} name="checkmark-circle" size={22} />
          <Text style={[styles.title, { color: colors.ok }]}>Paid</Text>
        </View>
      ) : step === 'waiting' ? (
        <>
          <View accessibilityLiveRegion="polite" style={styles.paid}>
            <Icon color={colors.link} name="card-outline" size={22} />
            <Text
              style={styles.title}
            >{`Waiting for the guest to pay on ${collect.machineName}`}</Text>
          </View>
          <Text style={styles.hint}>{`${rupees(collect.amount)} is on the machine.`}</Text>
          <Button
            busy={busy}
            label="Cancel payment"
            onPress={() => void act(() => deliveriesApi.cancelMachinePayment(order.id))}
            size="medium"
            variant="outline"
          />
        </>
      ) : (
        <>
          <Text style={styles.title}>
            {`Collect ${rupees(collect.amount)} on ${collect.machineName}`}
          </Text>
          {step === 'retry' ? (
            <Text style={styles.hint}>
              Not paid on the machine. Try again, or the guest pays at the till.
            </Text>
          ) : null}
          <View style={styles.modes}>
            <View style={{ flex: 1 }}>
              <Button
                busy={busy}
                disabled={!state}
                icon="card-outline"
                label="Card"
                onPress={() => void act(() => deliveriesApi.startMachinePayment(order.id, 'CARD'))}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                disabled={busy || !state}
                icon="qr-code-outline"
                label="UPI QR"
                onPress={() => void act(() => deliveriesApi.startMachinePayment(order.id, 'UPI'))}
                variant="outline"
              />
            </View>
          </View>
        </>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  error: {
    backgroundColor: colors.badSoft,
    borderRadius: 12,
    color: colors.bad,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  hint: { color: colors.muted, fontSize: 13 },
  modes: { flexDirection: 'row', gap: 8 },
  paid: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center' },
  title: { color: colors.text, flexShrink: 1, fontSize: 16, fontWeight: '800' },
});
