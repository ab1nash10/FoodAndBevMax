import {
  ApiClientError,
  createApiClient,
  createAuditApi,
  createAuthApi,
  createErpPostingsApi,
  createGrnEntriesApi,
  createOrganizationApi,
  createReportsApi,
  createUserApi,
} from '@aahar/api-client';
import {
  clearAaharClientStorage,
  getStoredAccessToken,
  getStoredRefreshToken,
  saveStoredAuth,
  TILL_KEY_STORAGE_KEY,
} from './auth-storage';
import { BASE_PATH } from './base-path';

// Every deployment serves the APIs from the portal's own origin under the same routing
// prefix - the ingress sends <prefix>/api/v1/* to the services. So the default is that
// relative path rather than a hard-coded host: it is correct on any hostname, needs no
// CORS, and an image built without the NEXT_PUBLIC_* args still reaches the real APIs
// instead of localhost. Local development points these at the per-service ports via .env.
const sameOriginApi = `${BASE_PATH}/api/v1`;

// `||`, not `??`: an unset --build-arg is inlined as an empty string, not as undefined, and
// an empty base URL would send every request to the origin root.
const apiConfig = {
  authBaseUrl:
    process.env.NEXT_PUBLIC_AUTH_API_URL || process.env.NEXT_PUBLIC_API_BASE_URL || sameOriginApi,
  organizationBaseUrl: process.env.NEXT_PUBLIC_ORGANIZATION_API_URL || sameOriginApi,
  userBaseUrl: process.env.NEXT_PUBLIC_USER_API_URL || sameOriginApi,
};

export const authApi = createAuthApi({
  baseUrl: apiConfig.authBaseUrl,
});

let refreshPromise: Promise<string | null> | null = null;
let sessionExpiredHandler: ((message: string) => Promise<void> | void) | null = null;

export function setApiSessionExpiredHandler(
  handler: ((message: string) => Promise<void> | void) | null,
): void {
  sessionExpiredHandler = handler;
}

async function handleUnauthorizedSession(): Promise<void> {
  clearAaharClientStorage();
  await sessionExpiredHandler?.('Your session has expired. Please login again.');
}

export async function refreshStoredSession(): Promise<string | null> {
  if (refreshPromise) {
    return refreshPromise;
  }

  const seen = getStoredRefreshToken();

  refreshPromise = takeTurns(async () => {
    const refreshToken = getStoredRefreshToken();

    if (!refreshToken) {
      return null;
    }

    // The server takes a refresh token once. Another tab renewed while this one waited its
    // turn: use the pair it stored, as sending the spent token again would be refused.
    if (refreshToken !== seen) {
      return getStoredAccessToken();
    }

    try {
      const response = await authApi.refresh({ refreshToken });

      saveStoredAuth(response.data);

      return response.data.accessToken;
    } catch (error) {
      // Tabs share one stored session. If another tab spent this refresh token first, it has
      // already stored the new pair: use that instead of signing every tab out.
      if (getStoredRefreshToken() !== refreshToken) {
        return getStoredAccessToken();
      }

      throw error;
    }
  });

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

/**
 * One renewal at a time across every tab of this browser. ponytail: Web Locks exist only on
 * https or localhost (UAT and prod are https-only, guards.yaml); elsewhere tabs renew unordered,
 * and one that loses the race keeps its session only if the winner stored first.
 */
function takeTurns<T>(renew: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request('fandb-auth-refresh', renew) : renew();
}

/**
 * The till key, on the POS screens only: there the server narrows bills and summaries to the
 * till's counters, while the same lists elsewhere (dashboard, search) stay the location's.
 */
function tillKeyOnPosScreens(): string | null {
  if (typeof window === 'undefined' || !window.location.pathname.includes('/pos/')) return null;
  try {
    return window.localStorage.getItem(TILL_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
}

export const organizationApi = createOrganizationApi({
  baseUrl: apiConfig.organizationBaseUrl,
  getAccessToken: getStoredAccessToken,
  getTillKey: tillKeyOnPosScreens,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

export const reportsApi = createReportsApi({
  baseUrl: apiConfig.organizationBaseUrl,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

export const auditApi = createAuditApi({
  baseUrl: apiConfig.organizationBaseUrl,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

export const erpPostingsApi = createErpPostingsApi({
  baseUrl: apiConfig.organizationBaseUrl,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

export const grnEntriesApi = createGrnEntriesApi({
  baseUrl: apiConfig.organizationBaseUrl,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

/**
 * Live changes (lib/live-changes.ts). Same origin on every screen, guests' phones included: in
 * development next.config.ts forwards it to the organization service.
 */
export const changesUrl = `${sameOriginApi}/changes`;

/** No sign-in: only for public endpoints such as the TV order board. */
export const publicOrganizationApi = createOrganizationApi({
  baseUrl: sameOriginApi,
});

export const userApi = createUserApi({
  baseUrl: apiConfig.userBaseUrl,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

/** The portal's own server routes (under <base path>/api), signed in like the service APIs. */
export const portalApi = createApiClient({
  baseUrl: `${BASE_PATH}/api`,
  getAccessToken: getStoredAccessToken,
  onUnauthorized: handleUnauthorizedSession,
  refreshAccessToken: refreshStoredSession,
});

export function getApiErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }

  if (error instanceof Error) {
    if (error.message.toLowerCase().includes('failed to fetch')) {
      return 'Unable to connect to F&B services. Please check your network and try again.';
    }

    return error.message;
  }

  return 'Something went wrong. Please try again.';
}
