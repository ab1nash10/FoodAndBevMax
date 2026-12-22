import { Suspense } from 'react';
import { EamItemCodesPage } from '@/components/inventory/erp-grns/eam-item-codes-page';

/** Each EAM item code and the F&B item it is mapped to, under Store. */
export default function EamItemCodesRoute() {
  // The search and page live in the address, which needs a Suspense boundary.
  return (
    <Suspense>
      <EamItemCodesPage />
    </Suspense>
  );
}
