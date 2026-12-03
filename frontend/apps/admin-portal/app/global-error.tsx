'use client';

// A crash in the outer layout itself. It replaces that layout, so it brings its own document and
// styles; without it Next showed its plain default page.
import './globals.css';
import { CrashScreen } from '@/components/crash-screen';

export default function GlobalError({
  error,
  retry,
}: Readonly<{ error: unknown; retry: () => void }>) {
  return (
    <html lang="en">
      <body>
        <title>Unable to load this page | F&amp;B</title>
        <CrashScreen error={error} retry={retry} />
      </body>
    </html>
  );
}
