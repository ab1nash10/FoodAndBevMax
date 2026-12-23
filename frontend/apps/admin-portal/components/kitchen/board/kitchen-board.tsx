'use client';

import type { KitchenBoardFeed } from '@aahar/api-client';
import { useQuery } from '@tanstack/react-query';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** Past its preparation time by this much, a delayed order is overdue (the user, 2026-12-23). */
const OVERDUE_AFTER_MS = 20 * 60_000;
const REFRESH_MS = 5_000;

type Order = KitchenBoardFeed['orders'][number];

/** Each dish's total on every order not yet handed over, and how much of it is already ready. */
function toBeDelivered(orders: Order[]) {
  const totals = new Map<string, { quantity: number; ready: number }>();

  for (const order of orders) {
    for (const item of order.items) {
      const total = totals.get(item.name) ?? { quantity: 0, ready: 0 };
      total.quantity += item.quantity;
      if (order.status === 'READY') total.ready += item.quantity;
      totals.set(item.name, total);
    }
  }

  return [...totals].sort(([, a], [, b]) => b.quantity - a.quantity);
}

function Column({
  children,
  empty,
  title,
  tone,
}: Readonly<{ children: React.ReactNode[]; empty: string; title: string; tone: string }>) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col gap-3 p-3 ${tone}`}>
      <h2 className="text-center text-lg font-bold uppercase">{title}</h2>
      {children.length ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] content-start gap-3">
          {children}
        </ul>
      ) : (
        <p className="my-auto text-center font-semibold italic text-ds-text-2">{empty}</p>
      )}
    </section>
  );
}

const card = 'rounded-md bg-ds-surface p-4 shadow-sm';

/** A kitchen's wall screen: what to cook, what is running late and what is still to go out. */
export function KitchenBoard({ kitchenId }: Readonly<{ kitchenId: string }>) {
  const { data, error } = useQuery({
    queryFn: async () => (await organizationApi.getKitchenBoard(kitchenId)).data,
    queryKey: queryKeys.restaurantOrders('kitchen-board', kitchenId),
    refetchInterval: REFRESH_MS,
    // A board left on a wall is not the focused window.
    refetchIntervalInBackground: true,
  });

  if (!data) {
    return (
      <p className="p-8 text-center" role="status">
        {error ? getApiErrorMessage(error) : 'Loading the kitchen board…'}
      </p>
    );
  }

  const now = Date.parse(data.serverTime);
  const late = (order: Order) => now - Date.parse(order.readyBy);
  const columns = [
    {
      empty: 'No active orders',
      orders: data.orders.filter((order) => order.status !== 'READY' && late(order) <= 0),
      title: 'Active orders',
      tone: 'bg-ds-status-info-bg',
    },
    {
      empty: 'No delayed orders',
      orders: data.orders.filter(
        (order) => order.status !== 'READY' && late(order) > 0 && late(order) <= OVERDUE_AFTER_MS,
      ),
      title: 'Delayed',
      tone: 'bg-ds-status-pending-bg',
    },
    {
      empty: 'No overdue orders',
      // Ready but never handed over runs overdue too.
      orders: data.orders.filter((order) => late(order) > OVERDUE_AFTER_MS),
      title: 'Overdue',
      tone: 'bg-red-100 dark:bg-red-950',
    },
  ];

  return (
    <main className="flex min-h-svh flex-col bg-ds-surface">
      <header className="flex items-center justify-between gap-3 px-4 py-2">
        <h1 className="text-xl font-bold">{data.kitchenName}</h1>
        {error ? (
          <p className="font-semibold text-red-600" role="alert">
            Not updating. Reconnecting…
          </p>
        ) : null}
      </header>
      <div className="grid flex-1 gap-1 md:grid-cols-4">
        {columns.map(({ empty, orders, title, tone }) => (
          <Column empty={empty} key={title} title={title} tone={tone}>
            {orders.map((order) => (
              <li className={card} key={order.id}>
                <p className="text-lg font-bold">Order #{order.orderNumber}</p>
                <ul className="font-semibold">
                  {order.items.map((item, index) => (
                    <li key={index}>
                      {item.quantity} × {item.name}
                      {item.note ? (
                        <span className="block pl-4 text-sm font-bold italic text-ds-status-pending-fg">
                          {item.note}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {/* Typed when ordering (the user, 2026-12-23): the kitchen must not miss it. */}
                {order.instructions ? (
                  <p className="mt-1 rounded border-2 border-ds-status-pending-fg px-2 py-1 text-sm font-bold">
                    {order.instructions}
                  </p>
                ) : null}
                <p className="text-sm text-ds-text-2">{order.restaurantName}</p>
                <p className="text-sm">
                  {Math.max(0, Math.floor((now - Date.parse(order.placedAt)) / 60_000))} minutes
                </p>
              </li>
            ))}
          </Column>
        ))}
        <Column empty="Nothing to deliver" title="To be delivered" tone="bg-ds-surface">
          {toBeDelivered(data.orders).map(([name, { quantity, ready }]) => (
            <li className={`${card} border border-ds-border`} key={name}>
              <p>
                <strong>{quantity} ×</strong> {name}
              </p>
              {ready ? (
                <p className="text-sm font-semibold text-ds-teal-text">{ready} ready</p>
              ) : null}
            </li>
          ))}
        </Column>
      </div>
    </main>
  );
}
