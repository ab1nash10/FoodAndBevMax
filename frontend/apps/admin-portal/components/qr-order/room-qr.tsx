'use client';

import type { KioskCartLine } from '@/lib/kiosk';
import type { MultiQrOrderInput, MultiQrOrderView, QrRoom } from '@aahar/api-client';
import { roomLabel } from '@/lib/room-label';
import { useQuery } from '@tanstack/react-query';
import {
  BedDouble,
  ChevronRight,
  ConciergeBell,
  Loader2,
  ReceiptText,
  UtensilsCrossed,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { MaxHealthcareMark } from '@/components/design-system';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { cartTotals, setQuantity } from '@/lib/kiosk';
import {
  clockLabel,
  myOrders,
  orderStatus,
  progressSteps,
  readyLabel,
  returnUrlFor,
  saveOrder,
  savedOrder,
  timeOf,
} from '@/lib/qr-order';
import { cn } from '@/lib/utils';
import { MultiCheckout, MultiProgress, OrderBar, RestaurantMenu, type Carts } from './multi-order';
import { MyOrders, Notice, QrScreen } from './qr-order';

type Restaurant = QrRoom['restaurants'][number];

const card = 'flex items-center gap-3.5 rounded-[18px] p-4';

/** What the shared screens call the place its food goes to. */
const words = {
  bed: {
    going: 'Delivering to your bed',
    help: 'Please ask the ward staff for help.',
    icon: BedDouble,
    none: 'No restaurant here delivers to rooms right now. Please ask the ward staff.',
    restaurants: 'Restaurants that deliver to your bed',
    tile: 'bg-orange-700',
    title: 'text-orange-800',
  },
  table: {
    going: 'Served at your table',
    help: 'Please ask the staff for help.',
    icon: UtensilsCrossed,
    none: 'No restaurant here takes orders at the table right now. Please ask the staff.',
    restaurants: 'Restaurants that serve your table',
    tile: 'bg-teal-700',
    title: 'text-teal-800',
  },
};

/** A bed's QR: its room and the restaurants that deliver to rooms there (In Room Dining). */
export function RoomQr({
  roomId,
  ...order
}: Readonly<{ orderId?: string; orderKey?: string; roomId: string }>) {
  const roomQuery = useQuery({
    queryFn: async () => (await publicOrganizationApi.getQrRoom(roomId)).data,
    queryKey: ['qr-room', roomId],
    retry: false,
  });
  const room = roomQuery.data;

  return (
    <SharedQr
      {...order}
      at="bed"
      error={roomQuery.error}
      id={`room:${roomId}`}
      loading={roomQuery.isLoading}
      place={
        room && {
          address: room.locationAddress ?? room.locationName,
          location: room.locationName,
          name: roomLabel(room),
          restaurants: room.restaurants,
        }
      }
      placeOrder={async (input) =>
        (await publicOrganizationApi.createRoomQrOrder(roomId, input)).data
      }
    />
  );
}

/**
 * One QR for several restaurants, a bed's or a table's: where the food goes, this phone's order
 * in progress, and the restaurants, open or not. Dishes from any of the open ones go in one
 * order, paid once and brought there (the user, 2026-12-23; tables 2026-12-29).
 */
export function SharedQr({
  at,
  error,
  id,
  loading,
  orderId,
  orderKey,
  place,
  placeOrder,
}: Readonly<{
  at: 'bed' | 'table';
  error: unknown;
  /** The QR's own id: this phone's order is kept under it. */
  id: string;
  loading: boolean;
  orderId?: string;
  orderKey?: string;
  place?: { address: string; location: string; name: string; restaurants: Restaurant[] };
  placeOrder: (input: MultiQrOrderInput) => Promise<MultiQrOrderView>;
}>) {
  const scanned = { restaurantId: `multi:${id}` };
  const text = words[at];
  const [active, setActive] = useState<{ id: string; key: string } | null>(
    orderId && orderKey ? { id: orderId, key: orderKey } : null,
  );
  const [carts, setCarts] = useState<Carts>({});
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [orders, setOrders] = useState<null | 'all' | { id: string; key: string }>(null);
  const [latest, setLatest] = useState<{ id: string; key: string } | null>(null);
  // This phone's newest order, read after the page is up (the server has no phone storage).
  useEffect(() => setLatest(myOrders()[0] ?? null), []);
  const latestQuery = useQuery({
    enabled: Boolean(latest),
    queryFn: async () => (await publicOrganizationApi.getQrOrder(latest!.id, latest!.key)).data,
    queryKey: ['qr-order', latest?.id],
    refetchInterval: 15_000,
    retry: false,
  });
  // Back from the payment page, or the QR opened again: the order this phone placed here.
  useEffect(() => {
    if (active) saveOrder(scanned, active);
    else setActive(savedOrder(scanned));
  }, []);
  const setCart = (restaurantId: string, update: (cart: KioskCartLine[]) => KioskCartLine[]) =>
    setCarts((current) => ({ ...current, [restaurantId]: update(current[restaurantId] ?? []) }));
  const destination = place && (at === 'bed' ? { bed: place.name } : { table: place.name });
  const filled = (place?.restaurants ?? []).filter(({ id }) => (carts[id] ?? []).length > 0);
  const itemCount = filled
    .flatMap(({ id }) => carts[id]!)
    .reduce((sum, line) => sum + line.quantity, 0);
  const total = filled.reduce((sum, { id }) => sum + cartTotals(carts[id]!, 0).grandTotal, 0);
  const restaurant = place?.restaurants.find(({ id }) => id === browsing);
  const going = latestQuery.data && !latestQuery.data.settled ? latestQuery.data : null;

  if (orders) {
    return (
      <QrScreen>
        <MyOrders initial={orders === 'all' ? null : orders} onBack={() => setOrders(null)} />
      </QrScreen>
    );
  }

  if (active) {
    return (
      <QrScreen>
        <MultiProgress
          at={at}
          onStartOver={() => {
            saveOrder(scanned, null);
            setActive(null);
            setCarts({});
            setCheckout(false);
            setBrowsing(null);
            window.history.replaceState(null, '', returnUrlFor(window.location.href));
          }}
          order={active}
          restaurants={place?.restaurants ?? []}
        />
      </QrScreen>
    );
  }
  if (place && checkout && filled.length > 0) {
    return (
      <QrScreen>
        <MultiCheckout
          {...destination}
          carts={carts}
          location={place.location}
          onBack={() => setCheckout(false)}
          onChange={(restaurantId, item, quantity) =>
            setCart(restaurantId, (cart) => setQuantity(cart, item, quantity))
          }
          onPlaced={(order) => {
            saveOrder(scanned, order);
            setActive(order);
          }}
          place={placeOrder}
          restaurants={filled}
        />
      </QrScreen>
    );
  }
  if (place && restaurant) {
    return (
      <QrScreen>
        <RestaurantMenu
          {...destination}
          cart={carts[restaurant.id] ?? []}
          onBack={() => setBrowsing(null)}
          onCheckout={() => setCheckout(true)}
          onOrders={() => setOrders('all')}
          restaurant={restaurant}
          setCart={(update) => setCart(restaurant.id, update)}
        />
      </QrScreen>
    );
  }

  return (
    <QrScreen>
      <header className="flex flex-col gap-3.5 bg-ds-brand-panel px-5 pb-[72px] pt-[max(20px,env(safe-area-inset-top))] text-white">
        <div className="flex items-center justify-between gap-3">
          <MaxHealthcareMark />
          <button
            className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full bg-white/12 px-3.5 text-[15px] font-semibold focus-visible:outline-2 focus-visible:outline-white"
            onClick={() => setOrders('all')}
            type="button"
          >
            <ReceiptText aria-hidden="true" className="h-[18px] w-[18px]" /> My orders
          </button>
        </div>
        <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">
          What would you like to eat?
        </h1>
      </header>
      <div className="-mt-[52px] flex flex-1 flex-col gap-3 px-4 pb-8">
        {loading ? (
          <div className={cn(card, 'justify-center bg-ds-surface py-10')}>
            <Loader2 aria-label="Loading" className="h-8 w-8 animate-spin text-ds-link" />
          </div>
        ) : !place ? (
          <div className="-mx-4">
            <Notice tone="bad" title="This QR code is not working">
              {getApiErrorMessage(error)} {text.help}
            </Notice>
          </div>
        ) : (
          <>
            <section
              aria-label="Where your food goes"
              className={cn(card, 'bg-ds-surface shadow-[0_8px_24px_-12px_rgba(12,46,84,.35)]')}
            >
              <span
                className={cn(
                  'grid h-12 w-12 shrink-0 place-items-center rounded-[14px] text-white',
                  text.tile,
                )}
              >
                <text.icon aria-hidden="true" className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className={cn('text-[13px] font-semibold', text.title)}>{text.going}</p>
                <p className="text-[19px] font-extrabold leading-tight">{place.name}</p>
                <p className="text-sm text-ds-muted">{place.address}</p>
              </div>
            </section>

            {going ? (
              <button
                className="grid gap-2.5 rounded-[18px] border-[1.5px] border-ds-primary-border bg-ds-surface p-4 text-left focus-visible:outline-2 focus-visible:outline-ds-primary"
                onClick={() => setOrders(latest)}
                type="button"
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="text-[13px] font-bold uppercase tracking-wide text-ds-link">
                    Your order {going.orderNumber ?? ''}
                  </span>
                  <span className="text-[15px] font-semibold text-ds-link">Track ›</span>
                </span>
                <span className="text-[17px] font-bold">
                  {orderStatus(going)}
                  {going.readyBy && !going.readyAt ? ` · expected by ${timeOf(going.readyBy)}` : ''}
                </span>
                <span aria-hidden="true" className="grid grid-cols-4 gap-1.5">
                  {progressSteps(going).map((step) => (
                    <span
                      className={cn(
                        'h-1.5 rounded-full',
                        step.state === 'todo' ? 'bg-ds-border' : 'bg-ds-primary',
                      )}
                      key={step.label}
                    />
                  ))}
                </span>
              </button>
            ) : null}

            <h2 className="mx-1 mt-3 text-[15px] font-bold text-ds-text-2">{text.restaurants}</h2>
            {place.restaurants.length === 0 ? (
              <p
                className="rounded-[18px] bg-ds-status-pending-bg p-4 text-base text-ds-status-pending-fg"
                role="status"
              >
                {text.none}
              </p>
            ) : (
              <ul aria-label="Restaurants" className="grid gap-3">
                {place.restaurants.map((restaurant) => (
                  <li key={restaurant.id}>
                    <RestaurantCard
                      count={(carts[restaurant.id] ?? []).reduce(
                        (sum, line) => sum + line.quantity,
                        0,
                      )}
                      onPick={() => setBrowsing(restaurant.id)}
                      restaurant={restaurant}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {itemCount ? (
        <OrderBar itemCount={itemCount} onClick={() => setCheckout(true)} total={total} />
      ) : null}
    </QrScreen>
  );
}

function RestaurantCard({
  count,
  onPick,
  restaurant,
}: Readonly<{ count: number; onPick: () => void; restaurant: Restaurant }>) {
  const icon = (
    <span
      className={cn(
        'grid h-14 w-14 shrink-0 place-items-center rounded-2xl',
        restaurant.open ? 'bg-ds-primary-soft text-ds-link' : 'bg-ds-subtle text-ds-muted',
      )}
    >
      <ConciergeBell aria-hidden="true" className="h-7 w-7" />
    </span>
  );

  // Closed: shown, so a guest knows it exists and when it opens, but nothing to tap.
  if (!restaurant.open) {
    return (
      <div className={cn(card, 'border border-dashed border-ds-border bg-ds-subtle')}>
        {icon}
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="text-[17px] font-bold text-ds-text-2">{restaurant.restaurantName}</span>
          <span className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-ds-surface px-2.5 py-0.5 text-[13px] font-bold text-ds-text-2">
              Closed
            </span>
            {restaurant.opensAt ? (
              <span className="text-sm text-ds-muted">
                Opens at {clockLabel(restaurant.opensAt)}
              </span>
            ) : null}
          </span>
        </span>
      </div>
    );
  }

  return (
    <button
      className={cn(
        card,
        'w-full bg-ds-surface text-left text-ds-text shadow-xs focus-visible:outline-2 focus-visible:outline-ds-primary',
      )}
      onClick={onPick}
      type="button"
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-[17px] font-bold">{restaurant.restaurantName}</span>
        <span className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-ds-status-ok-bg px-2.5 py-0.5 text-[13px] font-bold text-ds-status-ok-fg">
            Open now
          </span>
          {restaurant.readyMinutes ? (
            <span className="text-sm text-ds-muted">{readyLabel(restaurant.readyMinutes)}</span>
          ) : null}
        </span>
      </span>
      {count ? (
        <span className="rounded-full bg-ds-primary-soft px-2.5 py-1 text-sm font-bold text-ds-link">
          {count} in order
        </span>
      ) : null}
      <ChevronRight aria-hidden="true" className="h-5 w-5 text-ds-muted" />
    </button>
  );
}
