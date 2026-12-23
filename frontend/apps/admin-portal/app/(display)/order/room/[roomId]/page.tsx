import type { Metadata, Viewport } from 'next';
import { RoomQr } from '@/components/qr-order/room-qr';

// A room's QR on a guest's phone: never indexed, never sent on as a referrer.
export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Order food',
};

export const viewport: Viewport = { viewportFit: 'cover' };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * /order/room/<roomId>: a room's QR, ordering from its restaurants to that bed. The payment page
 * sends the guest back with &order=<id>&key=<key>.
 */
export default async function RoomOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ roomId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { roomId } = await params;
  const query = await searchParams;

  return <RoomQr orderId={first(query.order)} orderKey={first(query.key)} roomId={roomId} />;
}
