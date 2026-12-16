// Pieces of an order shared by the list and the order screen.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Delivery } from '../lib/types';
import { colors, Icon } from '../lib/ui';

/** The clock the "Ready 6 min ago" badges count from, ticking each half minute. */
export function useNow() {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  return now;
}

export function Items({ order }: { order: Delivery }) {
  return (
    <View style={{ gap: 10 }}>
      {order.items.map((item, index) => (
        <View key={`${item.name}-${index}`} style={styles.item}>
          <View style={styles.quantity}>
            <Text style={styles.quantityText}>{item.quantity}</Text>
          </View>
          <Text style={styles.itemText}>
            {item.name}
            {item.note ? <Text style={{ color: colors.muted }}> · {item.note}</Text> : null}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function Instructions({ text }: { text: string }) {
  return (
    <View style={styles.note}>
      <Icon color={colors.pending} name="chatbox-ellipses-outline" size={18} />
      <Text style={styles.noteText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  item: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  itemText: { color: colors.text, flex: 1, fontSize: 16, lineHeight: 22 },
  note: {
    backgroundColor: colors.pendingSoft,
    borderLeftColor: '#E7A34A',
    borderLeftWidth: 3,
    borderRadius: 12,
    flexDirection: 'row',
    gap: 10,
    padding: 12,
  },
  noteText: { color: colors.pending, flex: 1, fontSize: 14, lineHeight: 20 },
  quantity: {
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: 9,
    height: 30,
    justifyContent: 'center',
    minWidth: 30,
    paddingHorizontal: 6,
  },
  quantityText: { color: colors.primary, fontSize: 14, fontWeight: '800' },
});
