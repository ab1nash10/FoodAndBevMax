'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { AuthProvider } from '@/components/auth-provider';
import { ConfirmProvider } from '@/components/confirm-provider';
import { LocationProvider } from '@/components/location-context';
import { SelectSearch } from '@/components/select-search';
import { ThemeProvider } from '@/components/theme-provider';
import { ToastProvider } from '@/components/toast-provider';
import { LiveChanges } from '@/lib/live-changes';
import { rememberPosLaunch } from '@/lib/pos-launch';
import { createQueryClient } from '@/lib/query-client';

// On load, before sign-in can redirect the launcher's `?pc=` away.
if (typeof window !== 'undefined') rememberPosLaunch();

export function Providers({ children }: Readonly<{ children: ReactNode }>) {
  const [queryClient] = useState(createQueryClient);

  // A focused number box changes its value under the mouse wheel; quantities and prices then
  // change by accident while scrolling the form. Blurring it lets the wheel scroll the page.
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      const target = event.target;

      if (
        target instanceof HTMLInputElement &&
        target.type === 'number' &&
        target === document.activeElement
      ) {
        target.blur();
      }
    };

    document.addEventListener('wheel', onWheel, { capture: true, passive: true });

    return () => document.removeEventListener('wheel', onWheel, { capture: true });
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <LiveChanges />
      {/* Every dropdown in the app opens with a search box (the user, 2026-12-14). */}
      <SelectSearch />
      <ThemeProvider>
        <ToastProvider>
          <ConfirmProvider>
            <AuthProvider>
              <LocationProvider>{children}</LocationProvider>
            </AuthProvider>
          </ConfirmProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
