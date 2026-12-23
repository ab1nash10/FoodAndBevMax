import { Suspense } from 'react';
import { TransfersPageClient } from '@/components/inventory/transfers/transfers-page';

/** The Transfers list with the New transfer panel open, for links and shortcuts to it. */
export default function CreateTransferPage() {
  return (
    <Suspense>
      <TransfersPageClient startNew />
    </Suspense>
  );
}
