'use client';

import type { RestaurantOrder } from '@aahar/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { useConfirm } from '@/components/confirm-provider';
import { refundToast, useRestaurantOrders } from '@/components/organization/restaurant-orders-page';
import { useToast } from '@/components/toast-provider';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

const round =
  'grid h-11 w-11 place-items-center rounded-full text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-primary disabled:opacity-50';

/**
 * Guests' new QR orders beside the till (the user, 2026-12-23): accepted, they go to the kitchen;
 * rejected, they are cancelled and refunded. Nothing shows while there are none.
 */
export function QrOrdersRail({ restaurantId }: Readonly<{ restaurantId: string | undefined }>) {
  const { hasPermission } = useAuth();
  const may = hasPermission('ORDER_UPDATE');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const orders = (useRestaurantOrders(may ? restaurantId : undefined).data ?? []).filter(
    (order) => order.source === 'QR' && order.status === 'PLACED',
  );
  const failed = (error: unknown) =>
    showToast({
      description: getApiErrorMessage(error),
      title: 'Order not updated',
      variant: 'error',
    });
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOrders(restaurantId) });
  const accept = useMutation({
    mutationFn: (order: RestaurantOrder) =>
      organizationApi.setRestaurantOrderStatus(order.id, 'PREPARING'),
    onError: failed,
    onSettled: refresh,
  });
  const reject = useMutation({
    mutationFn: async (order: RestaurantOrder) =>
      (await organizationApi.rejectQrOrder(order.id)).data,
    onError: failed,
    onSettled: refresh,
    onSuccess: (done, order) => showToast(refundToast(order.orderNumber, 'rejected', done)),
  });
  const busy = accept.isPending || reject.isPending;

  if (orders.length === 0) return null;

  return (
    <aside aria-label="Active orders" className="shrink-0 space-y-2 lg:w-48">
      <h2 className="text-sm font-bold text-ds-link">Active orders ({orders.length})</h2>
      <ul className="flex gap-2 overflow-x-auto lg:flex-col">
        {orders.map((order) => (
          <li
            className="w-44 shrink-0 rounded-2xl border border-ds-border bg-ds-surface p-3 lg:w-auto"
            key={order.id}
          >
            <p className="font-bold tabular-nums">#{order.orderNumber}</p>
            {order.tableName || order.roomNumber ? (
              <p className="text-xs font-semibold text-ds-link">
                {order.tableName ? `Table ${order.tableName}` : `Room ${order.roomNumber}`}
              </p>
            ) : null}
            <ul className="mt-1 text-xs text-ds-muted">
              {order.items.map((item, index) => (
                <li key={`${item.name}-${index}`}>
                  {item.quantity} × {item.name}
                </li>
              ))}
            </ul>
            <div className="mt-3 flex justify-between">
              <button
                aria-label={`Reject order ${order.orderNumber}`}
                className={`${round} bg-red-600`}
                disabled={busy}
                onClick={() =>
                  void confirm({
                    confirmLabel: 'Reject and refund',
                    description: 'The guest’s payment is sent back to them. This cannot be undone.',
                    title: `Reject order ${order.orderNumber}?`,
                    tone: 'danger',
                  }).then((confirmed) => {
                    if (confirmed) reject.mutate(order);
                  })
                }
                type="button"
              >
                <X aria-hidden="true" className="h-5 w-5" />
              </button>
              <button
                aria-label={`Accept order ${order.orderNumber}`}
                className={`${round} bg-green-600`}
                disabled={busy}
                onClick={() => accept.mutate(order)}
                type="button"
              >
                <Check aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}
