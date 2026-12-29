// A Pay later bill, taken at the bed before Delivered, in the till's four ways (the user,
// 2026-12-29). UPI and Card go to the steward's Pine Labs machine, checked every few seconds until
// the guest pays; Cash is what they were handed; Other is UPI or card paid elsewhere, with its
// transaction ID. Paid, it is on the bill and the order comes back with nothing to collect.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, deliveriesApi } from '../lib/api';
import { collectStep, rupees } from '../lib/collect';
import { useDeliveries } from '../lib/deliveries';
import type { Delivery, MachinePaymentState } from '../lib/types';
import { Button, colors, Icon } from '../lib/ui';

const modes = [
  { icon: 'cash-outline', label: 'Cash', mode: 'CASH' },
  { icon: 'qr-code-outline', label: 'UPI', mode: 'UPI' },
  { icon: 'card-outline', label: 'Card', mode: 'CARD' },
  { icon: 'wallet-outline', label: 'Other', mode: 'OTHER' },
] as const;

/** How often a payment waiting on the machine is asked about. */
const CHECK_MS = 3_000;

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Try again.';

export function CollectPayment({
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
  // Cash or Other: taken by hand, confirmed with a button of its own.
  const [byHand, setByHand] = useState<'CASH' | 'OTHER' | null>(null);
  const [via, setVia] = useState<'CARD' | 'UPI' | null>(null);
  const [reference, setReference] = useState('');
  const step = collectStep(state);
  const amount = rupees(collect.amount);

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
      // It may be collected already (at the till, on the machine): look again.
      void refresh();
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
            >{`Waiting for the guest to pay on ${collect.machineName ?? 'the machine'}`}</Text>
          </View>
          <Text style={styles.hint}>{`${amount} is on the machine.`}</Text>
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
          <Text style={styles.title}>{`Collect ${amount}`}</Text>
          {step === 'retry' ? (
            <Text style={styles.hint}>
              Not paid on the machine. Try again, or take it another way.
            </Text>
          ) : null}
          <View style={styles.modes}>
            {modes.map(({ icon, label, mode }) => {
              const onMachine = mode === 'CARD' || mode === 'UPI';

              return (
                <View key={mode} style={styles.mode}>
                  <Button
                    disabled={busy || !state || (onMachine && !collect.machineName)}
                    icon={icon}
                    label={label}
                    onPress={() => {
                      setError(null);
                      setByHand(onMachine ? null : mode);
                      if (onMachine) {
                        void act(() => deliveriesApi.startMachinePayment(order.id, mode));
                      }
                    }}
                    size="medium"
                    variant={byHand === mode ? 'soft' : 'outline'}
                  />
                </View>
              );
            })}
          </View>
          {collect.machineName ? null : (
            <Text style={styles.hint}>
              No Pine Labs machine with this order: take UPI or card under Other.
            </Text>
          )}
          {byHand === 'CASH' ? (
            <Button
              busy={busy}
              icon="checkmark"
              label={`Received ${amount} in cash`}
              onPress={() =>
                void act(() => deliveriesApi.collect(order.id, { paymentMode: 'CASH' }))
              }
            />
          ) : byHand === 'OTHER' ? (
            <>
              <View style={styles.modes}>
                {(['UPI', 'CARD'] as const).map((value) => (
                  <View key={value} style={styles.mode}>
                    <Button
                      disabled={busy}
                      label={value === 'UPI' ? 'Paid by UPI' : 'Paid by card'}
                      onPress={() => setVia(value)}
                      size="medium"
                      variant={via === value ? 'soft' : 'outline'}
                    />
                  </View>
                ))}
              </View>
              <TextInput
                accessibilityLabel="Transaction ID"
                autoCapitalize="characters"
                autoCorrect={false}
                editable={!busy}
                maxLength={100}
                onChangeText={setReference}
                placeholder="Transaction ID (required)"
                placeholderTextColor="#8A94A6"
                style={styles.input}
                value={reference}
              />
              <Button
                busy={busy}
                disabled={!via || !reference.trim()}
                icon="checkmark"
                label={`Collect ${amount}`}
                onPress={() =>
                  void act(() =>
                    deliveriesApi.collect(order.id, {
                      paymentMode: via!,
                      paymentReference: reference.trim(),
                    }),
                  )
                }
              />
            </>
          ) : null}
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
  input: {
    backgroundColor: colors.page,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    color: colors.text,
    fontSize: 16,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  // Two to a row.
  mode: { flexBasis: '45%', flexGrow: 1 },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  paid: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center' },
  title: { color: colors.text, flexShrink: 1, fontSize: 16, fontWeight: '800' },
});
