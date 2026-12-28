'use client';

import { Button } from '@aahar/ui';
import { ApiClientError, type AuthTokens } from '@aahar/api-client';
import {
  AUTH_STORAGE_EVENT,
  clearAaharClientStorage,
  getStoredRefreshToken,
  readStoredAuth,
  saveStoredAuth,
  type StoredAuth,
} from '@/lib/auth-storage';
import {
  authApi,
  organizationApi,
  refreshStoredSession,
  setApiSessionExpiredHandler,
  userApi,
} from '@/lib/api';
import { isServiceUnavailable, serviceRetries, serviceRetryDelay } from '@/lib/query-client';
import { isAccessTokenExpired, sessionUserFromAccessToken, type SessionUser } from '@/lib/session';
import { watchSession } from '@/lib/session-watch';
import {
  idleTooLong,
  keepsSessionWhileIdle,
  LAST_ACTIVITY_KEY,
  watchIdle,
} from '@/lib/idle-sign-out';
import { useQueryClient } from '@tanstack/react-query';
import { LogIn } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const IDLE_NOTICE = 'You were signed out after an hour without activity. Please login again.';

/** An open POS shift of their own keeps an idle user signed in (the user, 2026-12-24). */
const hasOpenShift = async () => (await organizationApi.getMyPosShift()).data !== null;

interface AuthContextValue {
  accessToken: string | null;
  currentUser: SessionUser | null;
  hasPermission: (permission: string | string[]) => boolean;
  isAuthenticated: boolean;
  isReady: boolean;
  login: (tokens: AuthTokens) => void;
  logout: () => Promise<void>;
  permissions: string[];
  refreshToken: string | null;
  refreshSession: () => Promise<boolean>;
  roles: string[];
  /** Why the last session ended, until the sign-in page has said so. */
  sessionNotice: string | null;
  dismissSessionNotice: () => void;
  signIn: (tokens: AuthTokens) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [auth, setAuth] = useState<StoredAuth | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const router = useRouter();

  const clearSessionState = useCallback(() => {
    clearAaharClientStorage();
    setAuth(null);
    queryClient.clear();
  }, [queryClient]);

  // Read through a ref by expireSession, which must keep one identity: the session bootstrap
  // below depends on it and would otherwise run again (and renew the token) on every page change.
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const expireSession = useCallback(
    (message = 'Your session has expired. Please login again.', reason = 'session-expired') => {
      clearSessionState();
      setSessionNotice(message);

      if (!pathnameRef.current.startsWith('/auth/login')) {
        router.replace(`/auth/login?reason=${reason}`);
      }
    },
    [clearSessionState, router],
  );

  // An hour without activity: end the session here and on the server (operators excepted).
  const signOutIdle = useCallback(
    (refreshToken: string | null) => {
      if (refreshToken) {
        void authApi.logout({ refreshToken }).catch(() => undefined);
      }

      expireSession(IDLE_NOTICE, 'idle');
    },
    [expireSession],
  );

  useEffect(() => {
    setApiSessionExpiredHandler(expireSession);

    return () => setApiSessionExpiredHandler(null);
  }, [expireSession]);

  useEffect(() => {
    let isMounted = true;

    async function bootstrapSession() {
      const found = readStoredAuth();

      // Opened again after an idle hour (a closed browser, a computer that slept): sign out
      // before anything shows. Operators keep their session (the user, 2026-12-23), and so does
      // anyone whose shift is open; not known counts as none here, as nobody is at work yet.
      if (
        found &&
        !keepsSessionWhileIdle(sessionUserFromAccessToken(found.accessToken)?.roles ?? []) &&
        idleTooLong(window.localStorage, Date.now()) &&
        !(await hasOpenShift().catch(() => false))
      ) {
        if (isMounted) {
          signOutIdle(getStoredRefreshToken() ?? found.refreshToken);
          setIsReady(true);
        }

        return;
      }

      // Read after the check above, which may have renewed the session.
      const storedAuth = readStoredAuth();

      if (!storedAuth) {
        if (isMounted) {
          setAuth(null);
          setIsReady(true);
        }

        return;
      }

      const savedAtTime = new Date(storedAuth.savedAt).getTime();
      const secondsSinceSave = Number.isFinite(savedAtTime)
        ? (Date.now() - savedAtTime) / 1000
        : Number.POSITIVE_INFINITY;
      const isExpired = isAccessTokenExpired(storedAuth.accessToken, 0);
      const shouldRefresh = isAccessTokenExpired(storedAuth.accessToken) || secondsSinceSave > 60;

      if (!shouldRefresh) {
        if (isMounted) {
          setAuth(storedAuth);
          setIsReady(true);
        }

        return;
      }

      // A still-valid access token opens the portal at once, and the session is renewed behind it
      // (refreshStoredSession is shared, so a request renewing too waits on the same one). Only an
      // expired token holds the shell until the renewal answers.
      if (!isExpired && isMounted) {
        setAuth(storedAuth);
        setIsReady(true);
      }

      // While the auth service is starting, keep trying (the shell shows its loading state)
      // rather than end a session that is still good.
      async function refreshWhileStarting(): Promise<string | null> {
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await refreshStoredSession();
          } catch (error) {
            if (!isServiceUnavailable(error) || attempt + 1 >= serviceRetries) {
              throw error;
            }
          }

          await new Promise((resolve) => setTimeout(resolve, serviceRetryDelay(attempt)));

          if (!isMounted) {
            return null;
          }
        }
      }

      try {
        const refreshedAccessToken = await refreshWhileStarting();

        if (isMounted) {
          if (refreshedAccessToken) {
            setAuth(readStoredAuth());
          } else if (isExpired) {
            expireSession();
          } else {
            setAuth(storedAuth);
          }

          setIsReady(true);
        }
      } catch (error) {
        // Only a rejected refresh token ends the session; a network error with a still-valid
        // access token keeps the user signed in, and their next request retries the refresh.
        const rejected =
          error instanceof ApiClientError && (error.status === 401 || error.status === 403);

        if (isMounted) {
          if (!rejected && !isExpired) {
            setAuth(storedAuth);
          }

          setIsReady(true);
        }

        if (rejected || isExpired) {
          expireSession();
        }
      }
    }

    void bootstrapSession();

    return () => {
      isMounted = false;
    };
  }, [expireSession, signOutIdle]);

  useEffect(() => {
    function syncAuthFromStorage() {
      const storedAuth = readStoredAuth();

      setAuth(storedAuth);

      if (!storedAuth) {
        queryClient.clear();
      }
    }

    function handleStorageEvent(event: StorageEvent) {
      if (!event.key || event.key.startsWith('aahar')) {
        syncAuthFromStorage();
      }
    }

    window.addEventListener(AUTH_STORAGE_EVENT, syncAuthFromStorage);
    window.addEventListener('storage', handleStorageEvent);

    return () => {
      window.removeEventListener(AUTH_STORAGE_EVENT, syncAuthFromStorage);
      window.removeEventListener('storage', handleStorageEvent);
    };
  }, [queryClient]);

  // A sign-in on another browser ends this session. Ask the server now and then (a 401 that the
  // refresh cannot fix lands on the login page), so this browser leaves without waiting for a click.
  const isSignedIn = Boolean(auth?.accessToken);

  useEffect(() => {
    if (!isSignedIn) {
      return undefined;
    }

    return watchSession(() => void userApi.getMyAccess().catch(() => undefined));
  }, [isSignedIn]);

  const operator = keepsSessionWhileIdle(
    auth?.accessToken ? (sessionUserFromAccessToken(auth.accessToken)?.roles ?? []) : [],
  );

  useEffect(() => {
    if (!isSignedIn || operator) {
      return undefined;
    }

    return watchIdle(() => signOutIdle(getStoredRefreshToken()), { mayStay: hasOpenShift });
  }, [isSignedIn, operator, signOutIdle]);

  const signIn = useCallback(
    (tokens: AuthTokens) => {
      queryClient.clear();
      setSessionNotice(null);
      // Signing in is activity: an hours-old time left behind must not sign them straight out.
      window.localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
      setAuth(saveStoredAuth(tokens));
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    const refreshToken = auth?.refreshToken ?? getStoredRefreshToken();

    clearSessionState();

    if (refreshToken) {
      await authApi.logout({ refreshToken }).catch(() => undefined);
    }
  }, [auth?.refreshToken, clearSessionState]);

  const refreshSession = useCallback(async () => {
    try {
      const refreshedAccessToken = await refreshStoredSession();
      const storedAuth = readStoredAuth();

      setAuth(storedAuth);

      return Boolean(refreshedAccessToken);
    } catch {
      expireSession('Your session has expired or your access has changed. Please login again.');

      return false;
    }
  }, [expireSession]);

  const dismissSessionNotice = useCallback(() => setSessionNotice(null), []);

  const currentUser = useMemo(
    () => (auth?.accessToken ? sessionUserFromAccessToken(auth.accessToken) : null),
    [auth?.accessToken],
  );
  const permissions = useMemo(() => currentUser?.permissions ?? [], [currentUser?.permissions]);
  const roles = useMemo(() => currentUser?.roles ?? [], [currentUser?.roles]);
  const hasPermission = useCallback(
    (permission: string | string[]) => {
      const requestedPermissions = Array.isArray(permission) ? permission : [permission];

      if (requestedPermissions.length === 0) {
        return true;
      }

      // "role:<name>" is held by anyone with that role: a screen that is one role's own, whatever
      // permissions others hold (admins hold them all), such as a steward's My deliveries.
      return requestedPermissions.some(
        (requestedPermission) =>
          permissions.includes(requestedPermission) ||
          (requestedPermission.startsWith('role:') && roles.includes(requestedPermission.slice(5))),
      );
    },
    [permissions, roles],
  );
  const isAuthenticated = Boolean(auth?.accessToken && currentUser);

  const contextValue = useMemo(
    () => ({
      accessToken: auth?.accessToken ?? null,
      currentUser,
      hasPermission,
      isAuthenticated,
      isReady,
      login: signIn,
      logout,
      permissions,
      refreshToken: auth?.refreshToken ?? null,
      refreshSession,
      roles,
      sessionNotice,
      dismissSessionNotice,
      signIn,
    }),
    [
      dismissSessionNotice,
      sessionNotice,
      auth?.accessToken,
      auth?.refreshToken,
      currentUser,
      hasPermission,
      isAuthenticated,
      isReady,
      logout,
      permissions,
      refreshSession,
      roles,
      signIn,
    ],
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
      {/* Not on the sign-in page: it says "Signed out" itself (a toast that goes away), and this
          box's only way out, Login Again, leads to that same page, so it stayed over the form. */}
      {sessionNotice && !pathname.startsWith('/auth/login') ? (
        <div className="fixed inset-x-4 top-5 z-70 mx-auto max-w-md rounded-card border border-ds-status-pending-fg/20 bg-ds-status-pending-bg p-4 text-ds-status-pending-fg shadow-xl shadow-ds-text/10">
          <p className="text-sm font-semibold">Session expired</p>
          <p className="mt-1 text-sm">{sessionNotice}</p>
          <div className="mt-3 flex justify-end">
            <Button
              onClick={() => {
                setSessionNotice(null);
                router.replace('/auth/login');
              }}
              size="sm"
              type="button"
            >
              <LogIn className="h-4 w-4" />
              Login Again
            </Button>
          </div>
        </div>
      ) : null}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }

  return context;
}
