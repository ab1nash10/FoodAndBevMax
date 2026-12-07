'use client';

import type { RestaurantOrder, RoomDeliveries } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Panel, Skeleton } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { formatTime } from '@/lib/order-board/format';
import { queryKeys } from '@/lib/query-keys';

// As the order board: a new order or a steward's change shows within this.
const REFRESH_MS = 5000;

type Delivered = RoomDeliveries['delivered'][number];

function minutesAgo(iso: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));

  return minutes < 1 ? 'just now' : `${minutes} min ago`;
}

const bedOf = (order: RestaurantOrder) =>
  `Room ${order.roomNumber ?? '-'}${order.bedNumber ? ` · Bed ${order.bedNumber}` : ''}`;

function stage(order: RestaurantOrder): string {
  if (order.status === 'READY') return `Ready ${minutesAgo(order.readyAt ?? order.placedAt)}`;

  return order.status === 'PREPARING' ? 'In kitchen' : 'New';
}

function Part({
  children,
  count,
  title,
}: Readonly<{ children: ReactNode; count: number; title: string }>) {
  const id = useId();

  return (
    <section aria-labelledby={id} className="space-y-2 px-3 py-3">
      <h3
        className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-ds-muted"
        id={id}
      >
        {title}
        <span className="rounded-full bg-ds-subtle px-2 py-0.5 tabular-nums">{count}</span>
      </h3>
      {children}
    </section>
  );
}

function OpenOrder({ order }: Readonly<{ order: RestaurantOrder }>) {
  const ready = order.status === 'READY';

  return (
    <li className="rounded-md border border-ds-border bg-ds-surface px-2.5 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-bold tabular-nums text-ds-text">{order.orderNumber}</span>
        <span
          className={
            ready
              ? 'rounded bg-ds-status-ok-bg px-1.5 py-0.5 text-xs font-semibold text-ds-status-ok-fg'
              : 'text-xs text-ds-muted'
          }
        >
          {stage(order)}
        </span>
      </div>
      <p className="text-sm text-ds-link">{bedOf(order)}</p>
      {/* A steward gave it back from the bed: why, until someone gives it again. */}
      {order.undeliveredReason && !order.stewardId ? (
        <p className="mt-1 rounded bg-ds-status-bad-bg px-2 py-0.5 text-xs font-semibold text-ds-status-bad-fg">
          Couldn’t deliver: {order.undeliveredReason}
        </p>
      ) : null}
    </li>
  );
}

/** Every step of an order, from ordering to the bed: when, what, who, and how long after the last. */
function OrderHistory({
  onClose,
  order,
}: Readonly<{ onClose: () => void; order: Delivered | null }>) {
  const historyQuery = useQuery({
    enabled: Boolean(order),
    queryFn: async () => (await organizationApi.getOrderHistory(order!.id)).data,
    queryKey: queryKeys.restaurantOrders('history', order?.id),
  });

  return (
    <Modal
      description={order ? bedOf(order) : undefined}
      onClose={onClose}
      open={Boolean(order)}
      side
      title={`Order ${order?.orderNumber ?? ''}`}
    >
      {historyQuery.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : historyQuery.isError ? (
        <p className="text-sm text-ds-muted">{getApiErrorMessage(historyQuery.error)}</p>
      ) : (
        <ol className="space-y-4 border-l-2 border-ds-border pl-5">
          {historyQuery.data?.map((step, index, steps) => {
            const minutes = index
              ? Math.floor((Date.parse(step.at) - Date.parse(steps[index - 1]!.at)) / 60_000)
              : 0;
            const who = [step.by, minutes > 0 ? `${minutes} min later` : null]
              .filter(Boolean)
              .join(' · ');

            return (
              <li className="relative" key={`${step.at}-${step.text}`}>
                <span
                  aria-hidden="true"
                  className="absolute -left-6.75 top-1 h-3 w-3 rounded-full border-2 border-ds-surface bg-ds-primary"
                />
                <span className="block text-xs tabular-nums text-ds-muted">
                  {formatTime(step.at)}
                </span>
                <span className="block text-sm font-semibold text-ds-text">{step.text}</span>
                {who ? <span className="block text-xs text-ds-muted">{who}</span> : null}
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}

/**
 * A restaurant's room deliveries, beside its orders on the POS Orders screen: room orders waiting
 * for a steward (with why one came back), each steward's, and what was delivered at the bed today,
 * each with its history. Stewards are picked on the order cards.
 */
export function RoomDeliveriesRail({ restaurantId }: Readonly<{ restaurantId: string }>) {
  const id = useId();
  const [historyOf, setHistoryOf] = useState<Delivered | null>(null);
  const deliveriesQuery = useQuery({
    queryFn: async () => (await organizationApi.listRoomDeliveries(restaurantId)).data,
    // Under the restaurant's orders key: a steward picked on a card refreshes this too.
    queryKey: queryKeys.restaurantOrders(restaurantId, 'room-deliveries'),
    refetchInterval: REFRESH_MS,
  });
  const data = deliveriesQuery.data;
  const orders = data?.orders ?? [];
  const waiting = orders.filter((order) => !order.stewardId);
  const taken = orders.filter((order) => order.stewardId);
  const stewards = [...new Set(taken.map((order) => order.stewardId!))]
    .map((stewardId) => ({
      id: stewardId,
      name: taken.find((order) => order.stewardId === stewardId)?.stewardName ?? 'Steward',
      orders: taken.filter((order) => order.stewardId === stewardId),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));

  return (
    <Panel aria-labelledby={id} className="p-0" role="region">
      <h2
        className="border-b border-ds-border px-3 py-2.5 text-sm font-semibold text-ds-text"
        id={id}
      >
        Room deliveries
      </h2>
      {deliveriesQuery.isLoading ? (
        <div className="p-3">
          <Skeleton className="h-32 w-full" />
        </div>
      ) : deliveriesQuery.isError ? (
        <p className="p-3 text-sm text-ds-muted">{getApiErrorMessage(deliveriesQuery.error)}</p>
      ) : data ? (
        <div className="divide-y divide-ds-border">
          <Part count={waiting.length} title="Waiting for a steward">
            {waiting.length ? (
              <ul className="space-y-2">
                {waiting.map((order) => (
                  <OpenOrder key={order.id} order={order} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ds-muted">None waiting.</p>
            )}
          </Part>
          <Part count={taken.length} title="With a steward">
            {stewards.length ? (
              stewards.map((steward) => (
                <div
                  aria-label={steward.name}
                  className="space-y-1.5"
                  key={steward.id}
                  role="group"
                >
                  <p className="text-[13px] font-semibold text-ds-text-2">{steward.name}</p>
                  <ul className="space-y-2">
                    {steward.orders.map((order) => (
                      <OpenOrder key={order.id} order={order} />
                    ))}
                  </ul>
                </div>
              ))
            ) : (
              <p className="text-sm text-ds-muted">No steward has one.</p>
            )}
          </Part>
          <Part count={data.deliveredToday} title="Delivered today">
            {data.delivered.length ? (
              // ponytail: the latest 300, scrolled in place; page them if a day ever needs more.
              <ul className="max-h-96 space-y-2 overflow-y-auto">
                {data.delivered.map((order) => (
                  <li
                    className="flex items-start justify-between gap-2 rounded-md border border-ds-border bg-ds-surface px-2.5 py-2"
                    key={order.id}
                  >
                    <div className="min-w-0">
                      <p>
                        <span className="font-bold tabular-nums text-ds-text">
                          {order.orderNumber}
                        </span>{' '}
                        <span className="text-sm text-ds-link">{bedOf(order)}</span>
                      </p>
                      <p className="text-xs text-ds-muted">
                        {[
                          order.stewardName,
                          formatTime(order.deliveredAt),
                          `${Math.round((Date.parse(order.deliveredAt) - Date.parse(order.placedAt)) / 60_000)} min after ordering`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <Button
                      aria-label={`History of order ${order.orderNumber}`}
                      onClick={() => setHistoryOf(order)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      History
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ds-muted">Nothing delivered yet today.</p>
            )}
          </Part>
        </div>
      ) : null}
      <OrderHistory onClose={() => setHistoryOf(null)} order={historyOf} />
    </Panel>
  );
}
