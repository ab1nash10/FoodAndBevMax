import type { Metadata } from 'next';
import { OtpDesk } from '@/components/otp-desk/otp-desk';

export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'OTP desk',
};

/** /otp-desk: its own sign-in (accounts set by IT on the server), for when SMS/mail is down. */
export default function OtpDeskPage() {
  return <OtpDesk />;
}
