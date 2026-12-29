import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CodeDelivery } from '../../components/code-delivery';
import { CollectPayment } from '../../components/collect-payment';
import { Instructions, Items, useNow } from '../../components/order-parts';
import { isActive } from '../../lib/alerts';
import { useDeliveries } from '../../lib/deliveries';
import { agoText, itemCount, roomOf, timeOf } from '../../lib/format';
import { UNDELIVERED_REASONS } from '../../lib/types';
import { Button, colors, Icon, navyPanel, Screen, styles as ui } from '../../lib/ui';

/** One order, big, for carrying it to the bed: Delivered, or given back with why. */
export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { giveBack, markDelivered, orders } = useDeliveries();
  const now = useNow();
  const [askingWhy, setAskingWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const order = orders.find((candidate) => candidate.id === id && isActive(candidate));

  // Delivered, given back, or taken off them meanwhile: back to the list.
  if (!order) return <Redirect href="/" />;

  const ready = order.status === 'READY';
  // Each step's time, done or still to come.
  const steps: { done: boolean; label: string; value: string }[] = [
    { done: true, label: 'Ordered', value: timeOf(order.placedAt) },
    ...(order.stewardAssignedAt
      ? [{ done: true, label: 'Given to you', value: timeOf(order.stewardAssignedAt) }]
      : []),
    {
      done: Boolean(order.readyAt),
      label: 'Ready',
      value: order.readyAt
        ? `${timeOf(order.readyAt)} · ${agoText('', order.readyAt, now).trim()}`
        : 'Still being made',
    },
  ];

  return (
    <Screen back title={`Order #${order.orderNumber}`}>
      {/* The transaction ID is typed at the bottom: the keyboard must not cover it. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={{ gap: 14, padding: 16 }}>
          <View style={[navyPanel, styles.takeTo]}>
            <View pointerEvents="none" style={styles.ring} />
            <View style={styles.takeToTop}>
              <Text style={styles.takeToLabel}>Take to</Text>
              <View style={[styles.status, ready ? styles.statusReady : null]}>
                <View
                  style={[styles.statusDot, { backgroundColor: ready ? '#7BE0B6' : '#F6C177' }]}
                />
                <Text style={styles.statusText}>{ready ? 'Ready' : 'In the kitchen'}</Text>
              </View>
            </View>
            <Text adjustsFontSizeToFit numberOfLines={2} style={styles.takeToRoom}>
              {roomOf(order)}
            </Text>
            <View style={styles.takeToFrom}>
              <Icon color={colors.accent} name="restaurant-outline" size={16} />
              <Text style={styles.takeToFromText}>{`Pick up at ${order.restaurantName}`}</Text>
            </View>
          </View>

          <View style={ui.card}>
            <Text style={styles.label}>What to take · {itemCount(order)}</Text>
            <Items order={order} />
          </View>
          {order.instructions ? <Instructions text={order.instructions} /> : null}

          <View style={[ui.card, { gap: 0 }]}>
            {steps.map((step, index) => (
              <View
                key={step.label}
                style={[styles.step, index === steps.length - 1 && styles.stepLast]}
              >
                <View style={styles.rail}>
                  <View style={[styles.dot, step.done ? styles.dotDone : styles.dotTodo]} />
                  {index < steps.length - 1 ? <View style={styles.railLine} /> : null}
                </View>
                <View style={[styles.stepText, index === steps.length - 1 && styles.stepTextLast]}>
                  <Text style={ui.muted}>{step.label}</Text>
                  <Text style={[styles.stepValue, !step.done && { color: colors.muted }]}>
                    {step.value}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </ScrollView>

        <SafeAreaView edges={['bottom']} style={styles.actions}>
          {askingWhy ? (
            <>
              <Text accessibilityRole="header" style={styles.why}>
                Why couldn’t you deliver it?
              </Text>
              {UNDELIVERED_REASONS.map((reason) => (
                <Button
                  disabled={busy}
                  key={reason}
                  label={reason}
                  onPress={async () => {
                    setBusy(true);
                    const given = await giveBack(order, reason);
                    setBusy(false);
                    if (given && router.canGoBack()) router.back();
                  }}
                  size="medium"
                  variant="outline"
                />
              ))}
              <Button
                disabled={busy}
                label="Back"
                onPress={() => setAskingWhy(false)}
                size="medium"
                variant="ghost"
              />
            </>
          ) : (
            <>
              {/* Delivered, this screen goes: the order is no longer theirs to take. */}
              {ready && order.collect ? (
                <CollectPayment collect={order.collect} order={order} />
              ) : ready && order.needsCode ? (
                <CodeDelivery order={order} />
              ) : ready ? (
                <Button
                  icon="checkmark"
                  label="Delivered"
                  onPress={() => {
                    markDelivered(order);
                    if (router.canGoBack()) router.back();
                    else router.replace('/');
                  }}
                />
              ) : (
                <View style={styles.waiting}>
                  <Icon color={colors.pending} name="notifications-outline" size={18} />
                  <Text style={styles.waitingText}>
                    Still in the kitchen: it rings when it’s ready.
                  </Text>
                </View>
              )}
              <Button
                label="Couldn’t deliver"
                onPress={() => setAskingWhy(true)}
                size="medium"
                variant="danger"
              />
            </>
          )}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    boxShadow: '0 -8px 24px rgba(0, 38, 79, 0.08)',
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  dot: { borderRadius: 999, height: 12, width: 12 },
  dotDone: { backgroundColor: colors.primary },
  dotTodo: { backgroundColor: colors.surface, borderColor: colors.primaryBorder, borderWidth: 2 },
  label: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  rail: { alignItems: 'center', paddingTop: 4, width: 12 },
  railLine: { backgroundColor: colors.primaryBorder, flex: 1, marginVertical: 4, width: 2 },
  ring: {
    borderColor: 'rgba(69,192,190,0.2)',
    borderRadius: 999,
    borderWidth: 22,
    height: 220,
    position: 'absolute',
    right: -80,
    top: -70,
    width: 220,
  },
  status: {
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 999,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusDot: { borderRadius: 999, height: 8, width: 8 },
  statusReady: { backgroundColor: 'rgba(123,224,182,0.16)' },
  statusText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  step: { flexDirection: 'row', gap: 14, minHeight: 52 },
  stepLast: { minHeight: 0 },
  stepText: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingBottom: 14,
  },
  stepTextLast: { paddingBottom: 0 },
  stepValue: { color: colors.text, fontSize: 14, fontWeight: '700' },
  takeTo: { borderRadius: 24, gap: 8, overflow: 'hidden', padding: 20 },
  takeToFrom: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 4 },
  takeToFromText: { color: 'rgba(255,255,255,0.88)', flex: 1, fontSize: 15 },
  takeToLabel: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  takeToRoom: { color: '#FFFFFF', fontSize: 34, fontWeight: '800', letterSpacing: -0.8 },
  takeToTop: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  waiting: {
    alignItems: 'center',
    backgroundColor: colors.pendingSoft,
    borderRadius: 14,
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    padding: 14,
  },
  waitingText: { color: colors.pending, flexShrink: 1, fontSize: 14, fontWeight: '600' },
  why: { color: colors.text, fontSize: 17, fontWeight: '800', paddingBottom: 4 },
});
