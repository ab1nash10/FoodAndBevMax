'use client';

import { ApiClientError, type OtpDeskSend } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FnbMark } from '@/components/design-system';
import { authApi } from '@/lib/api';

/**
 * The OTP desk (the user, 2026-12-23): when SMS or mail is down, a trusted person signs in here
 * with the email and password IT set on the server, and reads a waiting sign-in code out to the
 * user. Not the dashboard's sign-in; the desk session lives in this tab only (30 minutes).
 */
const STORAGE_KEY = 'fandb.otp-desk';
const REFRESH_MS = 10_000;

const field =
  'h-11 w-full rounded-lg border border-ds-border bg-ds-surface px-3 text-sm outline-none focus-visible:border-ds-primary';

const timeFormatter = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

const REASONS: Record<string, string> = {
  cooldown: 'Asked again too soon',
  delivery_failed: 'Could not be delivered',
  error: 'Could not be sent',
  not_registered: 'Not a registered user',
};

function readSession(): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as {
      expiresAt: number;
      token: string;
    } | null;
    return saved && saved.expiresAt > Date.now() ? saved.token : null;
  } catch {
    return null;
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

export function OtpDesk() {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => setToken(readSession()), []);

  const signOut = () => {
    sessionStorage.removeItem(STORAGE_KEY);
    setToken(null);
  };

  return (
    <main className="min-h-svh bg-ds-page px-4 py-10 text-ds-text">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <header className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-3">
            <FnbMark className="h-10 w-10 rounded-xl text-sm" />
            <span className="flex flex-col">
              <h1 className="text-lg font-semibold">OTP desk</h1>
              <span className="text-xs text-ds-muted">
                Sign-in codes, for when they cannot be delivered
              </span>
            </span>
          </span>
          {token ? (
            <Button onClick={signOut} variant="outline">
              Sign out
            </Button>
          ) : null}
        </header>
        {token ? <Codes onExpired={signOut} token={token} /> : <SignIn onSignedIn={setToken} />}
      </div>
    </main>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const signIn = useMutation({
    mutationFn: () => authApi.otpDeskSignIn({ email, password }),
    onSuccess: ({ data }) => {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      onSignedIn(data.token);
    },
  });

  return (
    <form
      className="mx-auto flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-ds-surface p-6 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        signIn.mutate();
      }}
    >
      <label className="flex flex-col gap-1 text-sm font-medium">
        Email
        <input
          autoComplete="username"
          className={field}
          onChange={(event) => setEmail(event.target.value)}
          required
          type="email"
          value={email}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Password
        <input
          autoComplete="current-password"
          className={field}
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </label>
      {signIn.error ? (
        <p className="text-sm text-ds-status-bad-fg" role="alert">
          {messageOf(signIn.error)}
        </p>
      ) : null}
      <Button disabled={signIn.isPending} type="submit">
        {signIn.isPending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}

function Codes({ onExpired, token }: { onExpired: () => void; token: string }) {
  const sends = useQuery({
    queryFn: () => authApi.otpDeskCodes(token),
    queryKey: ['otp-desk', token],
    refetchInterval: REFRESH_MS,
    retry: false,
  });

  const expired = sends.error instanceof ApiClientError && sends.error.status === 401;
  useEffect(() => {
    if (expired) onExpired();
  }, [expired, onExpired]);

  if (sends.isPending) return <p className="text-sm text-ds-muted">Loading…</p>;
  if (sends.error) {
    return (
      <p className="text-sm text-ds-status-bad-fg" role="alert">
        {messageOf(sends.error)}
      </p>
    );
  }
  if (!sends.data.data.length) {
    return (
      <p className="rounded-2xl bg-ds-surface p-6 text-sm text-ds-muted">
        No sign-in codes were sent in the last day.
      </p>
    );
  }

  return (
    <ul className="flex flex-col gap-2" aria-label="Sign-in codes sent">
      {sends.data.data.map((send) => (
        <SendRow key={send.id} send={send} token={token} />
      ))}
    </ul>
  );
}

function SendRow({ send, token }: { send: OtpDeskSend; token: string }) {
  const show = useMutation({
    mutationFn: () => authApi.otpDeskShow(token, { channel: send.channel, userId: send.user!.id }),
  });
  const name = send.user ? `${send.user.name} (${send.user.employeeCode})` : 'Unknown user';

  return (
    <li
      aria-label={name}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-ds-surface px-4 py-3"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">{name}</span>
        <span className="text-xs text-ds-muted">
          {timeFormatter.format(new Date(send.at))} ·{' '}
          {send.channel === 'email' ? 'Email' : 'Mobile'} {send.sentTo} ·{' '}
          {send.status === 'SENT' ? 'Sent' : (REASONS[send.reason ?? ''] ?? 'Could not be sent')}
        </span>
      </span>
      {show.data ? (
        <Code code={show.data.data.code} expiresAt={show.data.data.expiresAt} />
      ) : send.waiting ? (
        <Button disabled={show.isPending} onClick={() => show.mutate()} variant="outline">
          Show code
        </Button>
      ) : null}
      {show.error ? (
        <p className="basis-full text-sm text-ds-status-bad-fg" role="alert">
          {messageOf(show.error)}
        </p>
      ) : null}
    </li>
  );
}

function Code({ code, expiresAt }: { code: string; expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));

  if (!left) return <span className="text-sm text-ds-muted">Expired</span>;
  return (
    <span className="flex items-baseline gap-2">
      <strong className="font-mono text-2xl tracking-[0.2em]" aria-label="Sign-in code">
        {code}
      </strong>
      <span className="text-xs text-ds-muted">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left
      </span>
    </span>
  );
}
