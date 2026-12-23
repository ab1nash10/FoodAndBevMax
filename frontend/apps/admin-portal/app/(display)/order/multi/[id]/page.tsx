import type { Metadata, Viewport } from 'next';
import { MultiOrder } from '@/components/qr-order/multi-order';

// A QR's link on a guest's phone: never indexed, never sent on as a referrer.
export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Order food',
};

export const viewport: Viewport = { viewportFit: 'cover' };

interface MultiOrderPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * /order/multi/<id>: a multi-restaurant QR on the guest's phone. The payment page sends the
 * guest back with &order=<id>&key=<key>.
 */
export default async function MultiOrderPage({ params, searchParams }: MultiOrderPageProps) {
  const { id } = await params;
  const query = await searchParams;

  return <MultiOrder orderId={first(query.order)} orderKey={first(query.key)} qrId={id} />;
}
