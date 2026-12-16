// The full-screen alert that rings: a new order given to the steward, or one turned ready.
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDeliveries } from '../lib/deliveries';
import { itemCount, roomOf } from '../lib/format';
import { Button, colors, Icon, MaxLogo, navyPanel } from '../lib/ui';

export function AlertOverlay() {
  const { alerts, dismissAlerts } = useDeliveries();
  const latest = alerts[alerts.length - 1];

  if (!latest) return null;
  const { kind, order } = latest;

  return (
    <Modal animationType="fade" onRequestClose={dismissAlerts} statusBarTranslucent visible>
      <View style={[navyPanel, { flex: 1 }]}>
        <StatusBar style="light" />
        <SafeAreaView style={styles.screen}>
          <MaxLogo height={24} onDark />
          <View style={styles.bell}>
            <View style={styles.bellMid}>
              <View style={styles.bellInner}>
                <Icon color={colors.primary} name="notifications" size={36} />
              </View>
            </View>
          </View>
          <View accessibilityRole="alert" style={{ alignItems: 'center', gap: 8 }}>
            <Text style={styles.kind}>
              {kind === 'new' ? 'New delivery for you' : 'Ready to take'}
            </Text>
            <Text
              adjustsFontSizeToFit
              numberOfLines={2}
              // Big enough to read across a corridor; a long room name steps down to fit.
              style={[styles.room, { fontSize: roomOf(order).length > 14 ? 34 : 40 }]}
            >
              {roomOf(order)}
            </Text>
            <Text style={styles.order}>
              Order #{order.orderNumber} · {itemCount(order)}
            </Text>
          </View>
          <View style={styles.box}>
            <View style={styles.line}>
              <Icon color={colors.accent} name="restaurant-outline" size={20} />
              <Text style={styles.lineText}>
                Pick up at <Text style={{ fontWeight: '700' }}>{order.restaurantName}</Text>
              </Text>
            </View>
            <View style={styles.rule} />
            <View style={styles.line}>
              <Icon color={colors.accent} name="time-outline" size={20} />
              <Text style={styles.lineText}>
                {kind === 'new' ? 'Being made · it rings again when it’s ready' : 'Ready now'}
              </Text>
            </View>
          </View>
          <Text style={styles.more}>
            {alerts.length > 1 ? `and ${alerts.length - 1} more · ` : ''}Rings until you tap
          </Text>
          <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 'auto' }}>
            <Button label="Got it" onPress={dismissAlerts} variant="white" />
            <Button
              label="Open the order"
              onPress={() => {
                dismissAlerts();
                router.push({ params: { id: order.id }, pathname: '/order/[id]' });
              }}
              size="medium"
              variant="onBlue"
            />
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bell: {
    alignItems: 'center',
    backgroundColor: 'rgba(69,192,190,0.1)',
    borderRadius: 999,
    height: 148,
    justifyContent: 'center',
    width: 148,
  },
  bellInner: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.25)',
    height: 80,
    justifyContent: 'center',
    width: 80,
  },
  bellMid: {
    alignItems: 'center',
    backgroundColor: 'rgba(69,192,190,0.16)',
    borderRadius: 999,
    height: 112,
    justifyContent: 'center',
    width: 112,
  },
  box: {
    alignSelf: 'stretch',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderColor: 'rgba(255,255,255,0.14)',
    borderRadius: 22,
    borderWidth: 1,
    gap: 14,
    padding: 18,
  },
  kind: { color: colors.accent, fontSize: 16, fontWeight: '700', letterSpacing: 0.2 },
  line: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  lineText: { color: '#FFFFFF', flex: 1, fontSize: 15 },
  more: { color: 'rgba(255,255,255,0.7)', fontSize: 14 },
  order: { color: 'rgba(255,255,255,0.85)', fontSize: 17 },
  room: {
    color: '#FFFFFF',
    fontSize: 40,
    fontWeight: '800',
    letterSpacing: -1,
    textAlign: 'center',
  },
  rule: { backgroundColor: 'rgba(255,255,255,0.12)', height: 1 },
  screen: {
    alignItems: 'center',
    flex: 1,
    gap: 24,
    paddingBottom: 24,
    paddingHorizontal: 24,
    paddingTop: 24,
  },
});
