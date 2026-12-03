'use client';

import { CrashScreen } from '@/components/crash-screen';

export default function PageError({
  error,
  retry,
}: Readonly<{ error: unknown; retry: () => void }>) {
  return <CrashScreen error={error} retry={retry} />;
}
