// Where the app finds the F&B services.

/**
 * A release build sets EXPO_PUBLIC_FANDB_URL to the F&B https address (e.g.
 * https://<host>/fandb); both services answer under its /api/v1. Without one (or with a plain http
 * one, which is never used), it is a development build reaching the dev stack on the PC that served
 * it, at that PC's address (`devHost`, from Metro), or localhost through `adb reverse` (USB).
 */
export function serviceUrls(configured: string | undefined, devHost: string | undefined) {
  if (configured?.startsWith('https://')) {
    const base = `${configured.replace(/\/+$/, '')}/api/v1`;
    return { auth: base, organization: base };
  }
  const host = devHost ?? 'localhost';
  return { auth: `http://${host}:4001/api/v1`, organization: `http://${host}:4003/api/v1` };
}
