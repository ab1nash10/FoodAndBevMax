import { CameraView, useCameraPermissions } from 'expo-camera';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isActive } from '../../lib/alerts';
import { codeFromScan } from '../../lib/code';
import { useDeliveries } from '../../lib/deliveries';
import { roomOf } from '../../lib/format';
import { Button, colors, Icon } from '../../lib/ui';

const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

/** The four corners of the scan window, in the logo's teal. */
const CORNERS = [
  { borderLeftWidth: 4, borderTopLeftRadius: 22, borderTopWidth: 4, left: 0, top: 0 },
  { borderRightWidth: 4, borderTopRightRadius: 22, borderTopWidth: 4, right: 0, top: 0 },
  { borderBottomLeftRadius: 22, borderBottomWidth: 4, borderLeftWidth: 4, bottom: 0, left: 0 },
  { borderBottomRightRadius: 22, borderBottomWidth: 4, borderRightWidth: 4, bottom: 0, right: 0 },
] as const;

/** The camera, at the bed: the guest's delivery QR hands this order over. */
export default function ScanScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { deliverWithCode, orders } = useDeliveries();
  const [permission, requestPermission] = useCameraPermissions();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // One scan at a time: the camera keeps reporting the same QR while it is in view.
  const busy = useRef(false);
  const order = orders.find((candidate) => candidate.id === id && isActive(candidate));

  // Delivered or taken off them meanwhile: back to the list.
  if (!order) return <Redirect href="/" />;

  const onScan = async (data: string) => {
    if (busy.current) return;
    const code = codeFromScan(data);
    if (!code) {
      setMessage('That isn’t a delivery QR. Scan the one on the guest’s order page.');
      return;
    }
    busy.current = true;
    setChecking(true);
    const failed = await deliverWithCode(order, code);
    setChecking(false);
    if (failed) {
      setMessage(failed);
      // A moment before the next try, so the same QR is not sent again at once.
      setTimeout(() => (busy.current = false), 1500);
      return;
    }
    // Delivered: off this screen and the order's, back to the list.
    if (router.canDismiss()) router.dismissAll();
    else router.replace('/');
  };

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      <View style={styles.top}>
        <Text style={styles.title}>Scan the guest’s QR</Text>
        <View style={styles.order}>
          <Icon color={colors.accent} name="bed-outline" size={15} />
          <Text style={styles.subtitle}>
            #{order.orderNumber} · {roomOf(order)}
          </Text>
        </View>
      </View>

      {!permission ? (
        <ActivityIndicator color="#FFFFFF" size="large" style={{ flex: 1 }} />
      ) : !permission.granted ? (
        <View style={styles.ask}>
          <View style={styles.askIcon}>
            <Icon color={colors.accent} name="camera-outline" size={36} />
          </View>
          <Text style={styles.askText}>The camera reads the QR on the guest’s order page.</Text>
          <View style={{ alignSelf: 'stretch' }}>
            <Button
              label="Allow the camera"
              onPress={() => void requestPermission()}
              variant="white"
            />
          </View>
        </View>
      ) : (
        <View style={styles.cameraBox}>
          <CameraView
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            facing="back"
            onBarcodeScanned={({ data }) => void onScan(data)}
            style={StyleSheet.absoluteFill}
          />
          <View pointerEvents="none" style={styles.frame}>
            {CORNERS.map((corner, index) => (
              <View key={index} style={[styles.corner, corner]} />
            ))}
          </View>
          {checking ? (
            <ActivityIndicator color="#FFFFFF" size="large" style={styles.checking} />
          ) : null}
        </View>
      )}

      <View style={styles.bottom}>
        {message ? (
          <View accessibilityRole="alert" style={styles.message}>
            <Icon color={colors.bad} name="alert-circle-outline" size={18} />
            <Text style={styles.messageText}>{message}</Text>
          </View>
        ) : (
          <Text style={styles.hint}>Point the camera at the QR on the guest’s phone.</Text>
        )}
        <Button
          icon="keypad-outline"
          label="Type the code instead"
          onPress={back}
          size="medium"
          variant="onBlue"
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  ask: { alignItems: 'center', flex: 1, gap: 18, justifyContent: 'center', padding: 24 },
  askIcon: {
    alignItems: 'center',
    backgroundColor: 'rgba(69,192,190,0.14)',
    borderRadius: 28,
    height: 80,
    justifyContent: 'center',
    width: 80,
  },
  askText: { color: '#FFFFFF', fontSize: 16, lineHeight: 22, textAlign: 'center' },
  bottom: { gap: 14, padding: 18 },
  cameraBox: {
    alignItems: 'center',
    borderRadius: 28,
    flex: 1,
    justifyContent: 'center',
    marginHorizontal: 12,
    overflow: 'hidden',
  },
  checking: { position: 'absolute' },
  corner: { borderColor: colors.accent, height: 44, position: 'absolute', width: 44 },
  frame: { height: 250, width: 250 },
  hint: { color: 'rgba(255,255,255,0.8)', fontSize: 15, textAlign: 'center' },
  message: {
    alignItems: 'center',
    backgroundColor: colors.badSoft,
    borderRadius: 14,
    flexDirection: 'row',
    gap: 8,
    padding: 12,
  },
  messageText: { color: colors.bad, flex: 1, fontSize: 14 },
  order: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  screen: { backgroundColor: '#061426', flex: 1 },
  subtitle: { color: 'rgba(255,255,255,0.8)', fontSize: 15 },
  title: { color: '#FFFFFF', fontSize: 24, fontWeight: '800', letterSpacing: -0.4 },
  top: { gap: 6, paddingBottom: 16, paddingHorizontal: 20, paddingTop: 12 },
});
