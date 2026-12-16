// "#0142 delivered · Undo": shown for the few seconds before a delivery is sent.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDeliveries } from '../lib/deliveries';
import { colors, Icon, shadow } from '../lib/ui';

export function UndoBar() {
  const { held, undo } = useDeliveries();
  const insets = useSafeAreaInsets();

  if (!held) return null;

  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      style={[styles.bar, { bottom: Math.max(insets.bottom, 12) + 8 }]}
    >
      <View style={styles.tick}>
        <Icon color={colors.navy} name="checkmark" size={18} />
      </View>
      <Text style={styles.text}>#{held.orderNumber} delivered</Text>
      <Pressable
        accessibilityRole="button"
        onPress={undo}
        style={({ pressed }) => [styles.undo, pressed && { opacity: 0.8 }]}
      >
        <Icon color="#FFFFFF" name="arrow-undo" size={16} />
        <Text style={styles.undoText}>Undo</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: 'center',
    backgroundColor: colors.navy,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 12,
    left: 16,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 8,
    position: 'absolute',
    right: 16,
    ...shadow.raised,
  },
  text: { color: '#FFFFFF', flex: 1, fontSize: 15, fontWeight: '600' },
  tick: {
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: 999,
    height: 30,
    justifyContent: 'center',
    width: 30,
  },
  undo: {
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 12,
    flexDirection: 'row',
    gap: 6,
    height: 44,
    paddingHorizontal: 16,
  },
  undoText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
