import type { Metadata } from 'next';
import { GuestInvoice } from '@/components/qr-order/guest-invoice';

// A guest's invoice behind their order's key: never indexed, never sent on as a referrer.
export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Invoice',
};

interface InvoicePageProps {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** /invoice/<QR order id>?key=<its key>: the tax invoice of a QR order, on the guest's phone. */
export default async function InvoicePage({ params, searchParams }: InvoicePageProps) {
  const { orderId } = await params;
  const { key } = await searchParams;

  return <GuestInvoice orderId={orderId} orderKey={(Array.isArray(key) ? key[0] : key) ?? ''} />;
}
