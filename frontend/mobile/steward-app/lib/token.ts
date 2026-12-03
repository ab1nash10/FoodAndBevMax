// Who is signed in, read from the access token (a JWT).

/** The role orders are given to (organization-service STEWARD_ROLE); the portal's My deliveries checks it too. */
const STEWARD_ROLE = 'Delivery Operator';

/**
 * The name in the token, and whether this app is for them: a Delivery Operator who may see their
 * deliveries. Not just the permission: admins hold every permission, yet orders only ever go to
 * Delivery Operators, so an admin would sit on an empty list. Null when the token can't be read.
 */
export function userOf(accessToken: string): { name: string | null; steward: boolean } | null {
  try {
    const part = accessToken.split('.')[1] ?? '';
    const binary = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const json = decodeURIComponent(
      Array.from(binary, (char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
    );
    const payload = JSON.parse(json) as {
      name?: string | null;
      permissions?: string[];
      roles?: string[];
    };
    return {
      name: payload.name ?? null,
      steward:
        (payload.roles ?? []).includes(STEWARD_ROLE) &&
        (payload.permissions ?? []).includes('ORDER_DELIVER'),
    };
  } catch {
    return null;
  }
}

/**
 * Whether a refused token renewal means the session is over (signed in on another phone, signed
 * out, access taken away): only 401 and 403. A server restarting, a busy moment (429, 5xx) or no
 * network keeps the sign-in, and the next check tries again.
 */
export const refreshEndsSession = (status: number) => status === 401 || status === 403;
