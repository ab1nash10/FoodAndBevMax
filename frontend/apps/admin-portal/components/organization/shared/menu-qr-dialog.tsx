'use client';

import { Button } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { Copy, Download, ExternalLink, Printer, X } from 'lucide-react';
import Image from 'next/image';
import QRCode from 'qrcode';
import { useEffect, useRef, type ReactNode } from 'react';
import { useToast } from '@/components/toast-provider';
import { getApiErrorMessage } from '@/lib/api';
import { fetchQrOrigin } from '@/lib/qr-order';

/**
 * A guest-ordering QR on screen: scan it, copy or open its link, print it, or save it as a PNG.
 * Shown while mounted. `getUrl` makes the link the QR holds, on the address phones can reach.
 */
export function MenuQrDialog({
  description,
  fileName,
  getUrl,
  id,
  isLive = true,
  linkNote,
  name,
  onClose,
  printNote = 'Scan to view the menu and place an order',
  steps,
}: {
  description: ReactNode;
  fileName: string;
  getUrl: (origin: string) => Promise<string> | string;
  id: string;
  isLive?: boolean;
  linkNote: string;
  name: string;
  onClose: () => void;
  printNote?: string;
  steps: string;
}) {
  const { showToast } = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const qrQuery = useQuery({
    // Made afresh each time it opens: the link's token can change.
    gcTime: 0,
    queryFn: async () => {
      const url = await getUrl(await fetchQrOrigin());

      return {
        image: await QRCode.toDataURL(url, { errorCorrectionLevel: 'H', margin: 2, width: 512 }),
        url,
      };
    },
    queryKey: ['menu-qr', id],
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const qr = qrQuery.data;

  useEffect(() => {
    const dialog = dialogRef.current;

    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function print(imageUrl: string) {
    const printWindow = window.open('', '_blank');

    if (!printWindow) {
      showToast({
        description: 'Allow pop-ups for this site, then try printing again.',
        title: 'Print window was blocked',
        variant: 'error',
      });
      return;
    }

    printWindow.opener = null;
    const printDocument = printWindow.document;
    const style = printDocument.createElement('style');
    style.textContent =
      'body{align-items:center;display:flex;flex-direction:column;font-family:Arial,sans-serif;justify-content:center;min-height:90vh;text-align:center}img{height:72mm;width:72mm}h1{font-size:24pt;margin:12px 0 4px}p{font-size:12pt}';
    const heading = printDocument.createElement('h1');
    heading.textContent = name;
    const image = printDocument.createElement('img');
    image.alt = `QR code for ${name} menu and ordering`;
    image.src = imageUrl;
    const instructions = printDocument.createElement('p');
    instructions.textContent = printNote;
    printDocument.title = `${name} menu QR`;
    printDocument.body.replaceChildren(style, heading, image, instructions);
    void image.decode().then(() => {
      printWindow.focus();
      printWindow.print();
    });
  }

  return (
    <dialog
      aria-labelledby="menu-qr-title"
      className="m-auto max-h-[92dvh] w-[min(94vw,56rem)] max-w-none overflow-y-auto rounded-[30px] border border-[#dce6f3] bg-[#f6f9fe] p-0 text-ds-text shadow-[0_32px_100px_-40px_rgba(15,35,65,.5)] backdrop:bg-[#15243a]/55"
      onClose={onClose}
      ref={dialogRef}
    >
      <div className="p-5 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-[.15em] text-[#2563eb]">
              Guest ordering · QR module
            </p>
            <h2
              className="mt-2 text-[24px] font-extrabold tracking-tight text-[#14233b] sm:text-[32px]"
              id="menu-qr-title"
            >
              {name}
            </h2>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-ds-muted sm:text-base">
              {description}
            </p>
          </div>
          <Button
            aria-label="Close QR"
            onClick={() => dialogRef.current?.close()}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </Button>
        </div>
        <div className="mt-6 grid gap-5 rounded-card border border-[#e1e9f3] bg-white p-4 sm:grid-cols-[minmax(0,1fr)_230px] sm:items-center sm:p-6">
          <div className="order-2 sm:order-1">
            <p className="text-[18px] font-extrabold text-[#14233b]">Ready to scan</p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-ds-muted">{steps}</p>
            {isLive ? (
              <div className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#eef5ff] px-3 py-2 text-[12px] font-bold text-[#2563eb]">
                <span className="h-2 w-2 rounded-full bg-[#34a879]" /> Live menu link
              </div>
            ) : (
              <p className="mt-5 text-sm font-semibold text-ds-status-bad-fg">
                Inactive: guests cannot order with it until it is made active.
              </p>
            )}
          </div>
          {qr ? (
            <Image
              alt={`QR code for ${name} menu and ordering`}
              className="order-1 mx-auto h-56 w-56 max-w-full rounded-card bg-white object-contain sm:order-2 sm:h-56 sm:w-56"
              height={512}
              src={qr.image}
              unoptimized
              width={512}
            />
          ) : qrQuery.isError ? (
            <p className="order-1 text-sm text-ds-danger sm:order-2">
              {getApiErrorMessage(qrQuery.error)}
            </p>
          ) : (
            <p className="order-1 text-sm text-ds-muted sm:order-2">Preparing QR…</p>
          )}
        </div>
        {qr ? (
          // The same link the QR holds, to send by message or open on a screen without a camera.
          <div className="mt-5 rounded-card border border-[#e1e9f3] bg-white p-4">
            <label className="text-[13px] font-bold text-[#14233b]" htmlFor="menu-qr-link">
              Ordering link
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                className="h-11 min-w-0 flex-1 rounded-xl border border-ds-border bg-ds-subtle px-3 font-mono text-xs text-ds-text"
                id="menu-qr-link"
                onFocus={(event) => event.currentTarget.select()}
                readOnly
                ref={linkRef}
                value={qr.url}
              />
              <Button
                className="min-h-11 rounded-xl px-4"
                onClick={() =>
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(qr.url))
                    .catch(() => {
                      // No clipboard API on a plain http address: copy the selected text.
                      linkRef.current?.select();
                      document.execCommand('copy');
                    })
                    .then(() => showToast({ title: 'Ordering link copied', variant: 'success' }))
                }
                type="button"
                variant="outline"
              >
                <Copy aria-hidden="true" className="h-4 w-4" />
                Copy link
              </Button>
              <Button asChild className="min-h-11 rounded-xl px-4" variant="outline">
                <a href={qr.url} rel="noreferrer" target="_blank">
                  <ExternalLink aria-hidden="true" className="h-4 w-4" />
                  Open
                </a>
              </Button>
            </div>
            <p className="mt-2 text-xs text-ds-muted">{linkNote}</p>
          </div>
        ) : null}
        {qr ? (
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <Button
              className="min-h-11 rounded-xl px-5"
              onClick={() => print(qr.image)}
              type="button"
            >
              <Printer aria-hidden="true" className="h-4 w-4" />
              Print QR
            </Button>
            <Button
              className="min-h-11 rounded-xl px-5"
              onClick={() => {
                const link = document.createElement('a');
                link.download = `${fileName}.png`;
                link.href = qr.image;
                link.click();
              }}
              type="button"
              variant="outline"
            >
              <Download aria-hidden="true" className="h-4 w-4" />
              Download PNG
            </Button>
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
