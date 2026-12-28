'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { RestaurantOrder } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader } from '@/components/design-system';
import { OrderBoard, useRestaurantOrders } from '@/components/organization/restaurant-orders-page';
import { Panel, Skeleton } from '@/components/ui';
import { FilterSearch, Toggle } from '@/components/ui-controls';
import { getApiErrorMessage } from '@/lib/api';
import { useUrlParam } from '@/lib/use-url-state';
import { RoomDeliveriesRail } from './room-deliveries';
import { CounterPicker, NoCounter, tillBarButton, usePosCounter } from './shared';

type OrderView = 'all' | 'counter' | 'online' | 'room' | 'table';

const views: OrderView[] = ['all', 'room', 'counter', 'online', 'table'];

function viewOf(order: RestaurantOrder): Exclude<OrderView, 'all'> {
  if (order.channel === 'ROOM') return 'room';
  if (order.channel === 'TABLE') return 'table';
  return order.source === 'COUNTER' ? 'counter' : 'online';
}

/** Each kind of order is ticked per operator on their Operators record (2026-12-07). */
const kindPermission: Record<Exclude<OrderView, 'all'>, string> = {
  counter: 'POS_COUNTER_ORDER',
  online: 'POS_ONLINE_ORDER',
  room: 'POS_ROOM_ORDER',
  table: 'POS_TABLE_ORDER',
};

/**
 * The live orders of the counter's restaurant, as the kitchen works them: billed at a counter,
 * for a room, at a dine-in table, or sent in by kiosks, QR and other apps.
 */
export function PosOrdersPageClient() {
  const { counter, counters, query: countersQuery, setCounterId } = usePosCounter();
  const [view, setView] = useUrlParam<OrderView>('view', 'all', views);
  const [search, setSearch] = useState('');
  // The board's own tab: the restaurant's room deliveries show under Delivery.
  const [stage] = useUrlParam('stage', 'active', ['active', 'kitchen', 'delivery']);
  const { hasPermission } = useAuth();
  const ordersQuery = useRestaurantOrders(counter?.restaurantId);
  const handles = (kind: Exclude<OrderView, 'all'>) => hasPermission(kindPermission[kind]);
  const orders = (ordersQuery.data ?? []).filter((order) => handles(viewOf(order)));
  const term = search.trim().toLowerCase();
  const shown = orders.filter(
    (order) =>
      (view === 'all' || viewOf(order) === view) &&
      (!term ||
        order.orderNumber.toLowerCase().includes(term) ||
        (order.billNumber ?? '').toLowerCase().includes(term) ||
        (order.roomNumber ?? '').toLowerCase().includes(term) ||
        (order.tableName ?? '').toLowerCase().includes(term)),
  );
  // Room deliveries only where the restaurant delivers to rooms.
  const rooms = Boolean(counter?.restaurant.inRoomDiningEnabled) && handles('room');

  if (!counter) {
    return (
      <section className="space-y-4">
        <AppPageHeader title="Orders" />
        <NoCounter isLoading={countersQuery.isLoading} />
      </section>
    );
  }

  const kinds = (
    [
      ['all', 'All orders'],
      ['room', 'Room orders'],
      ['counter', 'POS orders'],
      ['online', 'Online orders'],
      ['table', 'Table orders'],
    ] as const
  ).filter(([kind]) => kind === 'all' || handles(kind));
  const filters = (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <div className="w-full sm:max-w-md sm:min-w-72 sm:flex-1">
        <FilterSearch
          label="Search orders"
          onChange={setSearch}
          placeholder="Order no., bill no., room or table"
          value={search}
        />
      </div>
      <div
        aria-label="Order source"
        className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2"
        role="group"
      >
        {kinds.map(([kind, label]) => (
          <label
            className="flex items-center gap-2 text-[13px] font-medium text-ds-text-2"
            key={kind}
          >
            {label}
            {/* One at a time; turning the chosen one off shows everything again. */}
            <Toggle
              ariaLabel={label}
              checked={view === kind}
              onChange={(on) => setView(on ? kind : 'all')}
            />
          </label>
        ))}
      </div>
    </div>
  );
  const state = ordersQuery.isLoading ? (
    <Panel className="p-4">
      <Skeleton className="h-40 w-full" />
    </Panel>
  ) : ordersQuery.isError ? (
    <Panel className="p-4 text-sm text-ds-muted">{getApiErrorMessage(ordersQuery.error)}</Panel>
  ) : undefined;

  return (
    <section className="space-y-4">
      {/* The till's bar shows these, beside the back arrow and the title. */}
      <AppPageHeader
        action={
          <div className="flex flex-wrap items-center gap-2">
            {hasPermission('POS_ORDER_HISTORY') ? (
              <Button asChild className={tillBarButton} size="sm" variant="outline">
                <Link href="/pos/history">History</Link>
              </Button>
            ) : null}
            {hasPermission('POS_ORDER_CREATE') ? (
              <Button asChild className={tillBarButton} size="sm" variant="outline">
                <Link href="/pos/billing">POS</Link>
              </Button>
            ) : null}
            <CounterPicker counter={counter} counters={counters} onChange={setCounterId} />
          </div>
        }
        title="Orders"
      />
      <OrderBoard frame={{ filters, state }} orders={shown} restaurantId={counter.restaurantId} />
      {rooms && stage === 'delivery' ? (
        <RoomDeliveriesRail restaurantId={counter.restaurantId} />
      ) : null}
    </section>
  );
}
