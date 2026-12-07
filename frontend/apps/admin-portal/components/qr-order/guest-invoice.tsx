'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { invoiceBody } from '@/components/point-of-sale/shared';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { receiptStyles } from '@/lib/print';
import { Notice, QrScreen } from './qr-order';

/**
 * A QR guest's tax invoice on their own phone: the one the till prints, as the page itself. The
 * phone's print screen keeps it as a PDF (Save as PDF), so no PDF is made here.
 */
export function GuestInvoice({
  orderId,
  orderKey,
}: Readonly<{ orderId: string; orderKey: string }>) {
  const invoice = useQuery({
    queryFn: async () => {
      const bill = (await publicOrganizationApi.getQrOrderInvoice(orderId, orderKey)).data;

      return { billNumber: bill.billNumber, body: await invoiceBody(bill) };
    },
    queryKey: ['qr-order-invoice', orderId],
    retry: false,
  });
  const billNumber = invoice.data?.billNumber;

  // The PDF is saved under the page's title.
  useEffect(() => {
    if (billNumber) document.title = `Invoice ${billNumber}`;
  }, [billNumber]);

  if (invoice.isError) {
    return (
      <QrScreen>
        <Notice tone="bad" title="This invoice could not be found">
          {getApiErrorMessage(invoice.error)}
        </Notice>
      </QrScreen>
    );
  }
  if (!invoice.data) {
    return (
      <QrScreen>
        <div className="grid flex-1 place-items-center">
          <Loader2
            aria-label="Loading your invoice"
            className="h-8 w-8 animate-spin text-ds-link"
          />
        </div>
      </QrScreen>
    );
  }

  return (
    <>
      {/* The slip's own look; the portal's table headings (grey, sticky, ruled) undone. */}
      <style>{`${receiptStyles} thead th { color: inherit; position: static; box-shadow: none; }`}</style>
      {/* Every value in it is escaped (invoiceBody), as on the till's printout. */}
      <div dangerouslySetInnerHTML={{ __html: invoice.data.body }} />
      <div className="mt-6 grid gap-2 font-sans print:hidden">
        <button
          className="min-h-12 rounded-2xl bg-ds-primary px-4 text-base font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-primary"
          onClick={() => window.print()}
          type="button"
        >
          Download PDF
        </button>
        <p className="text-center text-xs">Choose “Save as PDF” on the next screen.</p>
      </div>
    </>
  );
}
