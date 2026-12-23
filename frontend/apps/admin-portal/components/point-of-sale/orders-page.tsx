'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { RestaurantOrder } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader, EmptyState } from '@/components/design-system';
import { OrderBoard, useRestaurantOrders } from '@/components/organization/restaurant-orders-page';
import { Panel, Skeleton } from '@/components/ui';
import { FilterSearch, FilterTabs } from '@/components/ui-controls';
import { getApiErrorMessage } from '@/lib/api';
import { useUrlParam } from '@/lib/use-url-state';
import { RoomDeliveriesRail } from './room-deliveries';
import { CounterPicker, NoCounter, usePosCounter } from './shared';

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
  const count = (which: Exclude<OrderView, 'all'>) =>
    orders.filter((order) => viewOf(order) === which).length;

  // Room deliveries sit beside the orders only where the restaurant delivers to rooms.
  const rooms = Boolean(counter?.restaurant.inRoomDiningEnabled) && handles('room');

  if (!counter) {
    return (
      <section className="space-y-4">
        <AppPageHeader title="Orders" />
        <NoCounter isLoading={countersQuery.isLoading} />
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={
          <div className="flex flex-wrap items-center gap-2">
            {hasPermission('POS_ORDER_HISTORY') ? (
              <Button asChild variant="outline">
                <Link href="/pos/history">History</Link>
              </Button>
            ) : null}
            {hasPermission('POS_ORDER_CREATE') ? (
              <Button asChild variant="outline">
                <Link href="/pos/billing">POS</Link>
              </Button>
            ) : null}
            <CounterPicker counter={counter} counters={counters} onChange={setCounterId} />
          </div>
        }
        count={orders.length}
        description={`Open orders at ${counter.restaurant.restaurantName}, newest last. Pending and ready numbers also show on the TV board.`}
        title="Orders"
      />
      <div className="flex flex-wrap items-center gap-3">
        <FilterTabs
          label="Order source"
          onChange={setView}
          options={[
            { count: orders.length, label: 'All', value: 'all' as const },
            ...(
              [
                { count: count('room'), label: 'Room', value: 'room' },
                { count: count('counter'), label: 'POS', value: 'counter' },
                { count: count('online'), label: 'Online', value: 'online' },
                { count: count('table'), label: 'Table', value: 'table' },
              ] as const
            ).filter((option) => handles(option.value)),
          ]}
          value={view}
        />
        <div className="ml-auto w-full sm:w-72">
          <FilterSearch
            label="Search orders"
            onChange={setSearch}
            placeholder="Order no., bill no., room or table"
            value={search}
          />
        </div>
      </div>
      {/* The orders first; a restaurant that delivers to rooms has its deliveries in a narrow
          column beside them (under them on smaller screens). */}
      <div
        className={rooms ? 'grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_19rem]' : undefined}
      >
        <div className="min-w-0">
          {ordersQuery.isLoading ? (
            <Panel className="p-4">
              <Skeleton className="h-40 w-full" />
            </Panel>
          ) : ordersQuery.isError ? (
            <Panel className="p-4 text-sm text-ds-muted">
              {getApiErrorMessage(ordersQuery.error)}
            </Panel>
          ) : shown.length === 0 ? (
            <Panel>
              <EmptyState
                description="Bills completed at the counter appear here at once, as do orders from kiosks, QR ordering and other apps."
                title="No open orders"
              />
            </Panel>
          ) : (
            <OrderBoard orders={shown} restaurantId={counter.restaurantId} />
          )}
        </div>
        {rooms ? <RoomDeliveriesRail restaurantId={counter.restaurantId} /> : null}
      </div>
    </section>
  );
}
