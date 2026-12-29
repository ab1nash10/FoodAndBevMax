'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { MaxHealthcareMark } from '@/components/design-system';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { Notice, QrScreen } from './qr-order';
import { SharedQr } from './room-qr';

/**
 * A dine-in table's QR. Of one restaurant, it opens its menu with the table filled in (the
 * ordering page's `table` and `tableId`); of several, the guest orders from any of them, paid
 * once (the user, 2026-12-29). Or it says why it cannot (At Table Dining is off, the table is off).
 */
export function TableQr({
  orderId,
  orderKey,
  tableId,
}: Readonly<{ orderId?: string; orderKey?: string; tableId: string }>) {
  const router = useRouter();
  const tableQuery = useQuery({
    queryFn: async () => (await publicOrganizationApi.getQrTable(tableId)).data,
    queryKey: ['qr-table', tableId],
    retry: false,
  });
  const table = tableQuery.data;
  // Back from the payment page: the order placed, whatever the table's restaurants are now.
  const shared = Boolean(orderId && orderKey) || (table?.restaurants.length ?? 0) > 1;

  useEffect(() => {
    if (!table || shared) return;
    const query = new URLSearchParams({
      table: table.tableName,
      tableId,
      token: table.token,
    });

    // Replaced, not pushed: back from the menu leaves the QR page rather than reopening it.
    router.replace(`/order/${table.restaurantId}?${query}`);
  }, [router, shared, table, tableId]);

  if (shared) {
    return (
      <SharedQr
        at="table"
        error={tableQuery.error}
        id={`table:${tableId}`}
        loading={tableQuery.isLoading}
        orderId={orderId}
        orderKey={orderKey}
        place={
          table && {
            address: table.locationName,
            location: table.locationName,
            name: table.tableName,
            restaurants: table.restaurants,
          }
        }
        placeOrder={async (input) =>
          (await publicOrganizationApi.createTableQrOrder(tableId, input)).data
        }
      />
    );
  }

  return (
    <QrScreen>
      {/* The menu it opens has the logo in its top bar; this, on its way there or refused, too. */}
      <header className="px-4 pt-[max(16px,env(safe-area-inset-top))]">
        <MaxHealthcareMark />
      </header>
      {tableQuery.isError ? (
        <Notice tone="bad" title="This QR code is not working">
          {getApiErrorMessage(tableQuery.error)}
        </Notice>
      ) : (
        <div className="grid flex-1 place-items-center">
          <Loader2 aria-label="Opening the menu" className="h-8 w-8 animate-spin text-ds-link" />
        </div>
      )}
    </QrScreen>
  );
}
