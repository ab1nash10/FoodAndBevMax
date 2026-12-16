import { Redirect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { nextSmsMessage, stopSmsMessage } from '../modules/sms-consent';
import { ApiError, sendCode, signIn } from '../lib/api';
import { codeFromSms } from '../lib/code';
import { useSession } from '../lib/session';
import {
  Button,
  CodeInput,
  colors,
  Icon,
  MaxLogo,
  navyPanel,
  shadow,
  styles as ui,
} from '../lib/ui';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Try again.';

/** The portal's sign-in, on the phone: a code texted to the steward's registered mobile. */
export default function SignInScreen() {
  const current = useSession();
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which wait for the OTP text message is current: an older one (number changed) is ignored.
  const smsWait = useRef(0);

  // Off this screen: no consent prompt for a message that comes later.
  useEffect(
    () => () => {
      smsWait.current += 1;
      stopSmsMessage();
    },
    [],
  );

  if (current.status === 'signedIn') return <Redirect href="/" />;

  const digits = mobile.replace(/\D/g, '');
  const run = async (step: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };
  const stopWaiting = () => {
    smsWait.current += 1;
    stopSmsMessage();
  };
  // On Android the OTP text message is offered to the app (one tap on Allow): its code fills the
  // boxes and signs in. Listening starts before the code is sent, so the message can't come first.
  const waitForSms = (number: string) => {
    const wait = ++smsWait.current;
    void nextSmsMessage().then((message) => {
      const sms = message ? codeFromSms(message) : null;
      if (wait !== smsWait.current || !sms) return;
      setCode(sms);
      void run(() => signIn(number, sms));
    });
  };

  return (
    <View style={[ui.screen, { backgroundColor: colors.surface }]}>
      {/* The clock and icons sit on the navy panel: white. */}
      <StatusBar style="light" />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          <View style={[navyPanel, styles.hero]}>
            {/* Two soft rings of the logo's teal, for depth. */}
            <View pointerEvents="none" style={[styles.ring, styles.ringBig]} />
            <View pointerEvents="none" style={[styles.ring, styles.ringSmall]} />
            <SafeAreaView edges={['top']} style={{ gap: 28 }}>
              <MaxLogo height={30} onDark />
              <View style={{ gap: 8 }}>
                <Text accessibilityRole="header" style={styles.title}>
                  {'F&B Deliveries'}
                </Text>
                <Text style={styles.lead}>Room orders, from the kitchen to the bed.</Text>
              </View>
            </SafeAreaView>
          </View>

          <View style={[styles.sheet, shadow.card]}>
            <View style={{ gap: 4 }}>
              <Text style={styles.heading}>{codeSent ? 'Enter your code' : 'Sign in'}</Text>
              <Text style={ui.muted}>
                {codeSent
                  ? `We texted a 6-digit code to ${mobile}.`
                  : 'We’ll text a code to the mobile your admin registered.'}
              </Text>
            </View>

            {codeSent ? (
              <View style={{ gap: 8 }}>
                <Text nativeID="code-label" style={styles.label}>
                  6-digit code
                </Text>
                <CodeInput autoFocus labelledBy="code-label" onChange={setCode} value={code} />
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Text nativeID="mobile-label" style={styles.label}>
                  Mobile number
                </Text>
                <View style={styles.field}>
                  <Icon color={colors.muted} name="call-outline" size={18} />
                  <TextInput
                    accessibilityLabelledBy="mobile-label"
                    autoComplete="tel"
                    editable={!busy}
                    inputMode="tel"
                    maxLength={14}
                    onChangeText={setMobile}
                    placeholder="10-digit number"
                    placeholderTextColor="#8A94A6"
                    style={styles.input}
                    value={mobile}
                  />
                </View>
              </View>
            )}

            {error ? (
              <View accessibilityRole="alert" style={styles.error}>
                <Icon color={colors.bad} name="alert-circle-outline" size={18} />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {codeSent ? (
              <View style={{ gap: 4 }}>
                <Button
                  busy={busy}
                  disabled={code.length !== 6}
                  label="Verify & sign in"
                  onPress={() => void run(() => signIn(digits, code))}
                />
                <Button
                  disabled={busy}
                  icon="create-outline"
                  label="Change number"
                  onPress={() => {
                    stopWaiting();
                    setCodeSent(false);
                    setCode('');
                    setError(null);
                  }}
                  size="medium"
                  variant="ghost"
                />
              </View>
            ) : (
              <Button
                busy={busy}
                disabled={digits.length < 10}
                label="Send code"
                onPress={() =>
                  void run(async () => {
                    waitForSms(digits);
                    try {
                      await sendCode(digits);
                    } catch (failure) {
                      stopWaiting();
                      throw failure;
                    }
                    setCodeSent(true);
                  })
                }
              />
            )}
          </View>

          <SafeAreaView edges={['bottom']} style={styles.footer}>
            <Text style={[ui.muted, { textAlign: 'center' }]}>
              Not registered? Contact the IT team.
            </Text>
          </SafeAreaView>
        </ScrollView>
      </KeyboardAvoidingView>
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
  field: {
    alignItems: 'center',
    backgroundColor: colors.page,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    height: 56,
    paddingHorizontal: 16,
  },
  footer: { marginTop: 'auto', paddingHorizontal: 24, paddingVertical: 20 },
  heading: { color: colors.text, fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  hero: {
    borderBottomLeftRadius: 32,
    borderBottomRightRadius: 32,
    overflow: 'hidden',
    paddingBottom: 72,
    paddingHorizontal: 24,
    paddingTop: 24,
  },
  input: { color: colors.text, flex: 1, fontSize: 18, height: '100%' },
  label: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  lead: { color: 'rgba(255,255,255,0.78)', fontSize: 16, lineHeight: 22 },
  ring: { borderColor: 'rgba(69,192,190,0.22)', borderRadius: 999, position: 'absolute' },
  ringBig: { borderWidth: 28, height: 300, right: -110, top: -90, width: 300 },
  ringSmall: { borderWidth: 14, height: 140, right: 40, top: 150, width: 140 },
  sheet: {
    backgroundColor: colors.surface,
    borderRadius: 24,
    gap: 18,
    marginHorizontal: 18,
    marginTop: -44,
    padding: 22,
  },
  title: { color: '#FFFFFF', fontSize: 32, fontWeight: '800', letterSpacing: -0.8 },
});
