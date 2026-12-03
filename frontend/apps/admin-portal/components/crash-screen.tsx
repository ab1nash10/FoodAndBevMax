'use client';

import { Button } from '@aahar/ui';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { withBasePath } from '@/lib/base-path';

/**
 * What a crash shows, inside a page (app/error.tsx) or when the outer layout itself failed
 * (app/global-error.tsx). Try again reloads the broken part's data (Next's `retry`); the
 * dashboard link is a full page load, so whatever broke starts afresh.
 */
export function CrashScreen({ error, retry }: Readonly<{ error: unknown; retry: () => void }>) {
  // A thrown value need not be an Error (Next passes a client component's as is).
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;

  useEffect(() => {
    console.error('F&B page error', {
      digest,
      message: error instanceof Error ? error.message : String(error),
    });
  }, [digest, error]);

  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-10 text-foreground">
      <section className="w-full max-w-lg rounded-xl border border-ds-border bg-ds-surface p-8 text-center shadow-xl shadow-ds-text/10">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-ds-status-pending-bg text-ds-status-pending-fg">
          <AlertTriangle aria-hidden="true" className="h-7 w-7" />
        </span>
        <h1 className="mt-5 text-2xl font-semibold text-ds-text">Unable to load this page</h1>
        <p className="mt-3 text-sm leading-6 text-ds-text-3">
          Please try again. If it keeps happening, contact the IT team with the error ID below.
        </p>
        {digest ? (
          <p className="mt-3 rounded-lg bg-ds-subtle px-3 py-2 text-xs font-medium text-ds-muted">
            Error ID: {digest}
          </p>
        ) : null}
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          <Button onClick={retry} type="button">
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            Try again
          </Button>
          <Button asChild type="button" variant="outline">
            <a href={withBasePath('/dashboard')}>Go to dashboard</a>
          </Button>
        </div>
      </section>
    </main>
  );
}
