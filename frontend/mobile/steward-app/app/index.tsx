import { Link, Redirect, router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { CodeDelivery } from '../components/code-delivery';
import { Instructions, Items, useNow } from '../components/order-parts';
import { isActive } from '../lib/alerts';
import { signOut } from '../lib/api';
import { useDeliveries } from '../lib/deliveries';
import { rupees } from '../lib/collect';
import { agoText, itemCount, minutesSince, roomOf } from '../lib/format';
import { useSession } from '../lib/session';
import type { Delivery } from '../lib/types';
import { Button, colors, Icon, IconTile, Pill, Screen, shadow, styles as ui } from '../lib/ui';

function ReadyCard({ now, order }: { now: number; order: Delivery }) {
  const { markDelivered } = useDeliveries();
  const waited = minutesSince(order.readyAt, now);
  // Waiting a while: amber, so the oldest is taken first.
  const tone = waited >= 5 ? colors.pending : colors.ok;

  return (
    <View style={ui.card}>
      <View style={styles.cardTop}>
        <IconTile name="bed-outline" />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.roomText}>{roomOf(order)}</Text>
          <Text numberOfLines={1} style={ui.muted}>{`Pick up at ${order.restaurantName}`}</Text>
        </View>
      </View>
      <View style={styles.row}>
        <Pill tone={waited >= 5 ? 'pending' : 'ok'}>
          <Icon color={tone} name="time-outline" size={14} />
          <Text style={[ui.pillText, { color: tone }]}>{agoText('Ready', order.readyAt, now)}</Text>
        </Pill>
        <Link asChild href={{ params: { id: order.id }, pathname: '/order/[id]' }}>
          <Pressable
            accessibilityLabel={`Open order #${order.orderNumber}`}
            accessibilityRole="link"
            hitSlop={8}
            style={styles.number}
          >
            <Text style={styles.numberText}>#{order.orderNumber}</Text>
            <Icon color={colors.muted} name="chevron-forward" size={15} />
          </Pressable>
        </Link>
      </View>
      <View style={styles.divider} />
      <Items order={order} />
      {order.instructions ? <Instructions text={order.instructions} /> : null}
      {/* A phone order is handed over with the guest's QR; one from the till with a tap. */}
      {/* A Pay later bill is taken on their Pine Labs machine first, on the order's screen. */}
      {order.collect ? (
        <Button
          icon="card-outline"
          label={`Collect ${rupees(order.collect.amount)}`}
          onPress={() => router.push({ params: { id: order.id }, pathname: '/order/[id]' })}
        />
      ) : order.needsCode ? (
        <CodeDelivery order={order} />
      ) : (
        <Button icon="checkmark" label="Delivered" onPress={() => markDelivered(order)} />
      )}
    </View>
  );
}

function Section({ count, title }: { count: number; title: string }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      <View style={styles.count}>
        <Text style={styles.countText}>{count}</Text>
      </View>
    </View>
  );
}

export default function MyDeliveriesScreen() {
  const current = useSession();

  if (current.status !== 'signedIn') return <Redirect href="/sign-in" />;
  if (!current.steward) {
    return (
      <Screen subtitle={current.name} title="My deliveries">
        <View style={{ padding: 16 }}>
          <View style={[ui.card, styles.emptyCard]}>
            <IconTile
              color={colors.pending}
              name="person-outline"
              size={56}
              tint={colors.pendingSoft}
            />
            <Text style={styles.empty}>This app is for delivery staff</Text>
            <Text style={[ui.muted, { textAlign: 'center' }]}>
              Your account is not a Delivery Operator. Ask your admin, or sign in with a delivery
              account.
            </Text>
            <View style={{ alignSelf: 'stretch', marginTop: 4 }}>
              <Button label="Sign out" onPress={() => void signOut()} variant="outline" />
            </View>
          </View>
        </View>
      </Screen>
    );
  }

  return <DeliveriesList name={current.name} />;
}

function DeliveriesList({ name }: { name: string | null }) {
  const { error, held, loading, orders } = useDeliveries();
  const now = useNow();
  const [pulling, setPulling] = useState(false);
  const active = orders.filter((order) => isActive(order) && order.id !== held?.id);
  const ready = active.filter((order) => order.status === 'READY');
  const coming = active.filter((order) => order.status !== 'READY');
  const deliveredToday = orders.filter((order) => order.status === 'COLLECTED').length;

  return (
    <Screen subtitle={name} title="My deliveries">
      <ScrollView
        contentContainerStyle={[styles.page, held && { paddingBottom: 104 }]}
        refreshControl={
          // The list is checked every few seconds; a pull just shows it is current.
          <RefreshControl
            colors={[colors.primary]}
            onRefresh={() => {
              setPulling(true);
              setTimeout(() => setPulling(false), 600);
            }}
            refreshing={pulling}
            tintColor={colors.primary}
          />
        }
      >
        {error ? (
          <View style={styles.error}>
            <Icon color={colors.bad} name="cloud-offline-outline" size={18} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}
        {loading ? (
          <ActivityIndicator color={colors.primary} size="large" style={{ marginTop: 40 }} />
        ) : ready.length + coming.length === 0 ? (
          <View style={[ui.card, styles.emptyCard]}>
            <View style={styles.emptyHalo}>
              <IconTile name="notifications-outline" size={60} />
            </View>
            <Text style={styles.empty}>No deliveries for you right now</Text>
            <Text style={[ui.muted, { textAlign: 'center' }]}>
              When a cashier or the kitchen gives you a room order, this phone rings.
            </Text>
          </View>
        ) : null}

        {ready.length ? (
          <View style={{ gap: 12 }}>
            <Section count={ready.length} title="Ready to take" />
            {ready.map((order) => (
              <ReadyCard key={order.id} now={now} order={order} />
            ))}
          </View>
        ) : null}

        {coming.length ? (
          <View style={{ gap: 10 }}>
            <Section count={coming.length} title="Being made" />
            {coming.map((order) => (
              <Link
                asChild
                href={{ params: { id: order.id }, pathname: '/order/[id]' }}
                key={order.id}
              >
                <Pressable
                  accessibilityLabel={`Open order #${order.orderNumber}`}
                  style={styles.coming}
                >
                  <IconTile
                    color={colors.pending}
                    name="flame-outline"
                    size={40}
                    tint={colors.pendingSoft}
                  />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={styles.comingRoom}>
                      {roomOf(order)}
                    </Text>
                    <Text style={styles.comingMeta}>
                      {`#${order.orderNumber} · ${itemCount(order)}`}
                    </Text>
                  </View>
                  <Icon color={colors.muted} name="chevron-forward" size={18} />
                </Pressable>
              </Link>
            ))}
          </View>
        ) : null}

        <Link asChild href="/done">
          <Pressable accessibilityRole="link" style={styles.doneLink}>
            <IconTile color={colors.ok} name="checkmark-done" size={40} tint={colors.okSoft} />
            <Text style={styles.doneText}>Delivered today</Text>
            <Text style={styles.doneCount}>{deliveredToday}</Text>
            <Icon color={colors.muted} name="chevron-forward" size={18} />
          </Pressable>
        </Link>
        <Button
          icon="log-out-outline"
          label="Sign out"
          onPress={() => void signOut()}
          size="medium"
          variant="ghost"
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTop: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  coming: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...shadow.card,
  },
  comingMeta: { color: colors.muted, fontSize: 13, marginTop: 1 },
  comingRoom: { color: colors.text, fontSize: 16, fontWeight: '700' },
  count: {
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: 999,
    minWidth: 24,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  divider: { backgroundColor: colors.border, height: StyleSheet.hairlineWidth },
  doneCount: { color: colors.ok, fontSize: 20, fontWeight: '800', marginLeft: 'auto' },
  doneLink: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
    minHeight: 64,
    paddingHorizontal: 12,
    ...shadow.card,
  },
  doneText: { color: colors.text, fontSize: 16, fontWeight: '700' },
  empty: { color: colors.text, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  emptyCard: { alignItems: 'center', gap: 10, paddingVertical: 32 },
  emptyHalo: {
    backgroundColor: colors.primarySoft,
    borderRadius: 32,
    marginBottom: 6,
    padding: 10,
  },
  error: {
    alignItems: 'center',
    backgroundColor: colors.badSoft,
    borderRadius: 14,
    flexDirection: 'row',
    gap: 8,
    padding: 12,
  },
  errorText: { color: colors.bad, flex: 1, fontSize: 14 },
  number: {
    alignItems: 'center',
    backgroundColor: colors.page,
    borderRadius: 999,
    flexDirection: 'row',
    gap: 2,
    minHeight: 34,
    paddingLeft: 12,
    paddingRight: 8,
  },
  numberText: { color: colors.text, fontSize: 15, fontWeight: '800', letterSpacing: 0.2 },
  page: { gap: 22, padding: 16, paddingBottom: 28 },
  roomText: { color: colors.text, fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  row: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  section: { alignItems: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 4 },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: '800', letterSpacing: -0.2 },
});
