'use client';

import { Button } from '@aahar/ui';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/toast-provider';
import { getApiErrorMessage } from '@/lib/api';
import { downloadQrZip, type QrCodeFile } from '@/lib/qr-download';

/**
 * A screen's top-bar "Download QR codes": the ticked rows' QRs, or every row's when none is
 * ticked, as JPEGs in one .zip. `codes` gets the rows to use and builds their QRs.
 */
export function QrZipButton<T>({
  all,
  codes,
  ticked,
  zipName,
}: Readonly<{
  all: () => Promise<T[]>;
  codes: (rows: T[]) => Promise<QrCodeFile[]> | QrCodeFile[];
  ticked: T[];
  zipName: string;
}>) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const count = ticked.length;

  async function download() {
    setBusy(true);
    try {
      const rows = count ? ticked : await all();
      if (rows.length === 0) {
        showToast({ title: 'There are no QR codes to download', variant: 'info' });
        return;
      }
      await downloadQrZip(zipName, await codes(rows));
    } catch (error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'QR codes were not downloaded',
        variant: 'error',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button disabled={busy} onClick={() => void download()} type="button" variant="outline">
      <Download aria-hidden="true" className="h-4 w-4" />
      {busy
        ? 'Making QR codes…'
        : count
          ? `Download ${count} QR code${count === 1 ? '' : 's'}`
          : 'Download all QR codes'}
    </Button>
  );
}
