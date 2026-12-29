import type { Metadata, Viewport } from 'next';
import { TableQr } from '@/components/qr-order/table-qr';

// A table's QR on a guest's phone: never indexed, never sent on as a referrer.
export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Order food',
};

export const viewport: Viewport = { viewportFit: 'cover' };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * /order/table/<tableId>: a dine-in table's QR, ordering from its restaurants to that table. The
 * payment page sends the guest back with &order=<id>&key=<key>.
 */
export default async function TableOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ tableId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tableId } = await params;
  const query = await searchParams;

  return <TableQr orderId={first(query.order)} orderKey={first(query.key)} tableId={tableId} />;
}
