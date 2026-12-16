// Android's SMS User Consent (modules/sms-consent): the OTP text message, handed over with one tap
// on Allow. Not there on iPhone (its keyboard offers the code itself), Expo Go or the web: null.
import { requireOptionalNativeModule } from 'expo';

const native = requireOptionalNativeModule<{
  nextMessage(): Promise<string | null>;
  stop(): Promise<void>;
}>('SmsConsent');

/** The next text message with a code, once the steward allows it; null otherwise. */
export const nextSmsMessage = () => native?.nextMessage() ?? Promise.resolve(null);

/** No longer waiting: a late message is not offered. */
export const stopSmsMessage = () => void native?.stop();
