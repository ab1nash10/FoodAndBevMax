import type { Metadata } from 'next';
import { KitchenBoard } from '@/components/kitchen/board/kitchen-board';

export const metadata: Metadata = { title: 'Kitchen board' };

/** /kitchen-board/<kitchenId>, signed in: a kitchen's orders as a full screen, no portal menu. */
export default async function KitchenBoardPage({
  params,
}: Readonly<{ params: Promise<{ kitchenId: string }> }>) {
  const { kitchenId } = await params;

  return <KitchenBoard kitchenId={kitchenId} />;
}
