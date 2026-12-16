import { Redirect } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useDeliveries } from '../lib/deliveries';
import { itemCount, roomOf, timeOf } from '../lib/format';
import { useSession } from '../lib/session';
import { colors, IconTile, Screen, shadow, styles as ui } from '../lib/ui';

/** Today's delivered orders, and those given back with why, newest first. */
export default function DoneScreen() {
  const current = useSession();
  const { orders } = useDeliveries();

  if (current.status !== 'signedIn') return <Redirect href="/sign-in" />;

  const at = (order: (typeof orders)[number]) => order.deliveredAt ?? order.undeliveredAt ?? '';
  const done = orders
    .filter((order) => order.status === 'COLLECTED' || order.undeliveredReason)
    .sort((a, b) => at(b).localeCompare(at(a)));

  return (
    <Screen back title="Delivered today">
      <FlatList
        contentContainerStyle={{ gap: 10, padding: 16 }}
        data={done}
        keyExtractor={(order) => order.id}
        ListEmptyComponent={
          <View style={[ui.card, styles.emptyCard]}>
            <IconTile color={colors.ok} name="checkmark-done" size={56} tint={colors.okSoft} />
            <Text style={styles.empty}>Nothing delivered yet today</Text>
            <Text style={[ui.muted, { textAlign: 'center' }]}>
              Each order you deliver today is listed here.
            </Text>
          </View>
        }
        renderItem={({ item: order }) => {
          const delivered = order.status === 'COLLECTED';

          return (
            <View style={styles.row}>
              <IconTile
                color={delivered ? colors.ok : colors.bad}
                name={delivered ? 'checkmark' : 'close'}
                size={42}
                tint={delivered ? colors.okSoft : colors.badSoft}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={1} style={styles.room}>
                  {roomOf(order)}
                </Text>
                <Text style={{ color: delivered ? colors.muted : colors.bad, fontSize: 13 }}>
                  {delivered
                    ? `#${order.orderNumber} · ${itemCount(order)}`
                    : `#${order.orderNumber} · couldn’t deliver · ${order.undeliveredReason}`}
                </Text>
              </View>
              <Text style={styles.time}>{timeOf(at(order))}</Text>
            </View>
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  empty: { color: colors.text, fontSize: 17, fontWeight: '800' },
  emptyCard: { alignItems: 'center', gap: 10, paddingVertical: 30 },
  room: { color: colors.text, fontSize: 16, fontWeight: '700' },
  row: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 12,
    padding: 12,
    ...shadow.card,
  },
  time: { color: colors.muted, fontSize: 13, fontWeight: '600' },
});
