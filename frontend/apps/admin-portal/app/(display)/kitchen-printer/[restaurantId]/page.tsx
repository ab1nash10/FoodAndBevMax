import type { Metadata } from 'next';
import { KitchenPrinter } from '@/components/kitchen-printer/kitchen-printer';

// A secret link: never indexed, never sent on as a referrer.
export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Kitchen printer',
};

interface KitchenPrinterPageProps {
  params: Promise<{ restaurantId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * /kitchen-printer/<restaurantId>?token=<kitchen printer secret>, open in a browser whose printer
 * is the kitchen's: it prints each new order's KOT there by itself.
 */
export default async function KitchenPrinterPage({
  params,
  searchParams,
}: KitchenPrinterPageProps) {
  const { restaurantId } = await params;
  const { token } = await searchParams;

  return (
    <KitchenPrinter restaurantId={restaurantId} token={Array.isArray(token) ? token[0] : token} />
  );
}
