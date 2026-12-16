/**
 * The six digits in a guest's delivery QR ("fandb-delivery:482913", drawn on their order page);
 * null for any other QR, so a bed's ordering QR or a payment QR is never taken for a code.
 */
export function codeFromScan(data: string): string | null {
  return /^fandb-delivery:(\d{6})$/.exec(data.trim())?.[1] ?? null;
}

/**
 * The sign-in code in the OTP text message the phone hands over (Android's SMS consent): six
 * digits standing alone, so a mobile number or a longer reference never yields one.
 */
export function codeFromSms(message: string): string | null {
  return /(?<!\d)(\d{6})(?!\d)/.exec(message)?.[1] ?? null;
}
