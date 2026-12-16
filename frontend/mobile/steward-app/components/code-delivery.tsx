// A phone order's Delivered: the guest's QR, scanned (or its six digits typed) at the bed.
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useDeliveries } from '../lib/deliveries';
import type { Delivery } from '../lib/types';
import { Button, CodeInput, colors, Icon } from '../lib/ui';

export function CodeDelivery({ onDone, order }: { onDone?: () => void; order: Delivery }) {
  const { deliverWithCode } = useDeliveries();
  const [typing, setTyping] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!typing) {
    return (
      <View style={{ gap: 8 }}>
        <Button
          icon="qr-code-outline"
          label="Scan guest’s QR"
          onPress={() => router.push({ params: { id: order.id }, pathname: '/scan/[id]' })}
        />
        <Button
          icon="keypad-outline"
          label="Type the code"
          onPress={() => setTyping(true)}
          size="medium"
          variant="soft"
        />
      </View>
    );
  }

  return (
    <View style={{ gap: 10 }}>
      <Text nativeID={`code-${order.id}`} style={styles.label}>
        Guest’s 6-digit code
      </Text>
      <CodeInput autoFocus labelledBy={`code-${order.id}`} onChange={setCode} value={code} />
      <Text style={styles.hint}>Under the QR on the guest’s order page; they can read it out.</Text>
      {error ? (
        <View accessibilityRole="alert" style={styles.error}>
          <Icon color={colors.bad} name="alert-circle-outline" size={18} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      <Button
        busy={busy}
        disabled={code.length !== 6}
        icon="checkmark"
        label="Confirm delivery"
        onPress={async () => {
          setBusy(true);
          setError(null);
          const failed = await deliverWithCode(order, code);
          setBusy(false);
          if (failed) setError(failed);
          else onDone?.();
        }}
      />
      <Button
        disabled={busy}
        label="Cancel"
        onPress={() => {
          setTyping(false);
          setCode('');
          setError(null);
        }}
        size="medium"
        variant="ghost"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  error: {
    alignItems: 'center',
    backgroundColor: colors.badSoft,
    borderRadius: 12,
    flexDirection: 'row',
    gap: 8,
    padding: 12,
  },
  errorText: { color: colors.bad, flex: 1, fontSize: 14 },
  hint: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  label: { color: colors.muted, fontSize: 13, fontWeight: '700' },
});
