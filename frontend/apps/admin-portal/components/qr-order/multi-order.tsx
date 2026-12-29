'use client';

import type {
  KioskMenuItem,
  MultiQrOrderInput,
  MultiQrOrderView,
  QrGuest,
} from '@aahar/api-client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Loader2, MessageSquare, Store, UserRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/toast-provider';
import { providerLabels } from '@/components/point-of-sale/online-payment-dialog';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { newClientId } from '@/lib/client-id';
import {
  cartTotals,
  quantityOf,
  reconcile,
  setQuantity,
  stockLimit,
  type KioskCartLine,
} from '@/lib/kiosk';
import { paymentCheckEvery } from '@/lib/payment-checks';
import {
  guestSession,
  orderStatus,
  rememberOrder,
  returnUrlFor,
  saveGuestSession,
} from '@/lib/qr-order';
import { loadRazorpay, openRazorpayCheckout } from '@/lib/razorpay-checkout';
import { cn } from '@/lib/utils';
import {
  BedConfirm,
  focusRing,
  Fold,
  GuestSignIn,
  inputClass,
  MenuStep,
  money,
  Notice,
  Row,
  rupeesShort,
  Stepper,
  TopBar,
} from './qr-order';

// Several restaurants on one bed's or table's QR: dishes from any of them, one UPI payment, an
// order each.

/** One of the QR's restaurants, as the cart, checkout and progress need it. */
type Restaurant = { id: string; restaurantName: string; token: string };
export type Carts = Record<string, KioskCartLine[]>;

export function OrderBar({
  itemCount,
  onClick,
  total,
}: Readonly<{ itemCount: number; onClick: () => void; total: number }>) {
  return (
    <footer className="sticky bottom-0 z-10 border-t border-ds-border bg-ds-surface px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
      <button
        className={cn(
          'flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl bg-ds-primary px-[18px] text-[17px] font-bold text-white',
          focusRing,
        )}
        onClick={onClick}
        type="button"
      >
        <span className="tabular-nums">
          {itemCount} {itemCount === 1 ? 'item' : 'items'} · {rupeesShort.format(total)}
        </span>
        <span className="flex items-center gap-0.5">
          View order <ChevronRight aria-hidden="true" className="h-5 w-5" />
        </span>
      </button>
    </footer>
  );
}

/** One restaurant's menu, as its own QR shows it; its dishes go in its part of the order. */
export function RestaurantMenu({
  bed,
  cart,
  onBack,
  onCheckout,
  onOrders,
  restaurant,
  setCart,
  table,
}: Readonly<{
  /** The bed it is delivered to, or the table it is served at. */
  bed?: string;
  table?: string;
  cart: KioskCartLine[];
  onBack: () => void;
  onCheckout: () => void;
  onOrders?: () => void;
  restaurant: Restaurant;
  setCart: (update: (cart: KioskCartLine[]) => KioskCartLine[]) => void;
}>) {
  const { showToast } = useToast();
  const [dropped, setDropped] = useState<string[]>([]);
  const channel = bed ? 'ROOM' : 'COUNTER';
  const menuQuery = useQuery({
    queryFn: async () =>
      (await publicOrganizationApi.getQrMenu(restaurant.id, restaurant.token, channel)).data,
    queryKey: ['qr-menu', restaurant.id, restaurant.token, channel],
    refetchInterval: 60_000,
  });
  const menu = menuQuery.data;
  const items = useMemo(
    () => (menu?.items ?? []).map((item) => ({ ...item, isFeatured: false })),
    [menu],
  );

  // A fresh menu keeps the order honest: new prices, and what went off sale comes out.
  useEffect(() => {
    if (!menu) return;
    setCart((current) => {
      const next = reconcile(
        current,
        items.filter((item) => item.available),
      );
      if (next.dropped.length) setDropped(next.dropped);
      return next.cart;
    });
  }, [items, menu]);

  if (!menu) {
    return (
      <>
        <TopBar back={onBack} title={restaurant.restaurantName} />
        {menuQuery.isLoading ? (
          <div className="grid flex-1 place-items-center">
            <Loader2 aria-label="Loading the menu" className="h-8 w-8 animate-spin text-ds-link" />
          </div>
        ) : (
          <Notice tone="bad" title="This menu cannot be opened">
            {getApiErrorMessage(menuQuery.error)}
          </Notice>
        )}
      </>
    );
  }

  return (
    <MenuStep
      back={onBack}
      bed={bed}
      cart={cart}
      dropped={dropped}
      items={items}
      menu={menu}
      onChange={(item: KioskMenuItem, quantity: number) => {
        const limit = stockLimit(item, quantityOf(cart, item.id), quantity);
        if (limit) showToast({ duration: 3000, title: limit, variant: 'error' });
        else setCart((current) => setQuantity(current, item, quantity));
      }}
      onCheckout={onCheckout}
      onOrders={onOrders ?? onBack}
      table={table}
    />
  );
}

/** Every restaurant's dishes, and one Pay for them all. */
export function MultiCheckout({
  bed,
  carts,
  location = '',
  onBack,
  onChange,
  onPlaced,
  place: createOrder,
  restaurants,
  table,
}: Readonly<{
  /** The bed it goes to, checked once more before paying; or the table it is served at. */
  bed?: string;
  table?: string;
  carts: Carts;
  /** The bed's location, on its last check. */
  location?: string;
  onBack: () => void;
  onChange: (restaurantId: string, item: KioskMenuItem, quantity: number) => void;
  onPlaced: (order: { id: string; key: string }) => void;
  place: (input: MultiQrOrderInput) => Promise<MultiQrOrderView>;
  restaurants: Restaurant[];
}>) {
  const [guest, setGuest] = useState<QrGuest | null>(guestSession);
  const [error, setError] = useState('');
  const [instructions, setInstructions] = useState('');
  const confirm = useRef<HTMLDialogElement>(null);
  const clientOrderId = useRef(newClientId());
  const queryClient = useQueryClient();
  // Each restaurant's own staff discount for an employee's mobile.
  const discounts = useQueries({
    queries: restaurants.map((restaurant) => ({
      enabled: Boolean(guest),
      queryFn: async () =>
        (
          await publicOrganizationApi.getQrGuestDiscount(
            restaurant.id,
            restaurant.token,
            guest!.guestToken,
          )
        ).data.discountPercent,
      queryKey: ['qr-guest-discount', restaurant.id, guest?.guestToken],
      retry: false,
      staleTime: 5 * 60_000,
    })),
  });
  const parts = restaurants.map((restaurant, index) => ({
    cart: carts[restaurant.id] ?? [],
    discountPercent: discounts[index]?.data ?? 0,
    restaurant,
    totals: cartTotals(carts[restaurant.id] ?? [], discounts[index]?.data ?? 0),
  }));
  const total = parts.reduce((sum, part) => sum + part.totals.grandTotal, 0);
  const signIn = restaurants[0]!;

  const place = useMutation({
    mutationFn: () =>
      createOrder({
        clientOrderId: clientOrderId.current,
        guestToken: guest!.guestToken,
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        parts: parts.map((part) => ({
          lines: part.cart.map(({ item, quantity }) => ({ menuId: item.id, quantity })),
          restaurantId: part.restaurant.id,
        })),
        returnUrl: returnUrlFor(window.location.href),
      }),
    onError: (failure) => setError(getApiErrorMessage(failure)),
    onSuccess: (order) => {
      onPlaced({ id: order.id, key: order.key });
      pay(
        order,
        () => void queryClient.invalidateQueries({ queryKey: ['qr-multi-order', order.id] }),
      );
    },
  });

  useEffect(() => {
    loadRazorpay().catch(() => undefined);
  }, []);

  return (
    <>
      <TopBar back={onBack} title="Your order" />
      <form
        className="grid flex-1 content-start gap-3 p-4 pb-36"
        id="qr-multi-checkout"
        onSubmit={(event) => {
          event.preventDefault();
          if (!guest) {
            setError('Confirm your mobile number to pay.');
            return;
          }
          setError('');
          if (bed) confirm.current?.showModal();
          else place.mutate();
        }}
      >
        <section aria-label="Your details" className="rounded-[18px] bg-ds-surface p-4">
          {guest ? (
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ds-status-ok-bg text-ds-status-ok-fg">
                <UserRound aria-hidden="true" className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold">{guest.name}</p>
                <p className="text-sm text-ds-muted">
                  Mobile ******{guest.mobile.slice(-4)} · confirmed
                </p>
              </div>
              <button
                className={cn(
                  'min-h-11 shrink-0 px-2 text-base font-semibold text-ds-link',
                  focusRing,
                )}
                onClick={() => {
                  saveGuestSession(null);
                  setGuest(null);
                }}
                type="button"
              >
                Change
              </button>
            </div>
          ) : (
            <GuestSignIn
              onSignedIn={(signed) => {
                saveGuestSession(signed);
                setGuest(signed);
                setError('');
              }}
              restaurantId={signIn.id}
              token={signIn.token}
            />
          )}
        </section>

        {parts.map((part) => (
          <section
            aria-label={part.restaurant.restaurantName}
            className="rounded-[18px] bg-ds-surface px-4 pt-3"
            key={part.restaurant.id}
          >
            <h2 className="flex items-center gap-1.5 text-base font-extrabold">
              <Store aria-hidden="true" className="h-4 w-4 text-ds-link" />
              {part.restaurant.restaurantName}
            </h2>
            <p className="text-sm text-ds-muted">
              {bed ? `Delivered to ${bed}` : `Served at table ${table}`}
            </p>
            <ul>
              {part.cart.map(({ item, quantity }) => (
                <li
                  className="flex items-center gap-3 border-b border-ds-divider py-3"
                  key={item.id}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-base font-semibold leading-snug">{item.itemName}</p>
                    <p className="mt-1 text-base font-bold tabular-nums">
                      {rupeesShort.format(item.price)}
                    </p>
                  </div>
                  <Stepper
                    label={item.itemName}
                    onChange={(next) => onChange(part.restaurant.id, item, next)}
                    quantity={quantity}
                  />
                </li>
              ))}
            </ul>
            <div className="grid gap-1.5 py-3 text-sm tabular-nums">
              {part.totals.discountTotal > 0 ? (
                <Row
                  className="text-ds-status-ok-fg"
                  label={`Staff discount (${part.discountPercent}%)`}
                  value={`−${money(part.totals.discountTotal)}`}
                />
              ) : null}
              {part.totals.gstTotal > 0 ? (
                <Row label="GST" value={money(part.totals.gstTotal)} />
              ) : null}
              <Row
                className="text-base font-bold"
                label={part.restaurant.restaurantName}
                value={money(part.totals.grandTotal)}
              />
            </div>
          </section>
        ))}

        <section aria-label="More options" className="overflow-hidden rounded-[18px] bg-ds-surface">
          <Fold icon={MessageSquare} label="Add cooking instructions">
            <label className="sr-only" htmlFor="qr-multi-note">
              Cooking instructions
            </label>
            <textarea
              className={cn(inputClass, 'resize-none')}
              id="qr-multi-note"
              maxLength={200}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Less spicy, no onion… (up to 200 letters)"
              rows={3}
              value={instructions}
            />
          </Fold>
        </section>

        <section
          aria-label="Bill"
          className="grid gap-2.5 rounded-[18px] bg-ds-surface p-4 tabular-nums"
        >
          <Row className="text-[19px] font-extrabold" label="To pay" value={money(total)} />
          <p className="text-sm text-ds-muted">
            One UPI payment for all. Each restaurant gets its own order number.
          </p>
        </section>
        {error ? (
          <p className="text-base font-semibold text-ds-status-bad-fg" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <footer className="sticky bottom-0 z-10 border-t border-ds-border bg-ds-surface px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
        <button
          className={cn(
            'flex min-h-14 w-full flex-col items-center justify-center gap-0.5 rounded-2xl bg-ds-primary px-[18px] py-2 text-[17px] font-bold text-white disabled:opacity-60',
            focusRing,
          )}
          disabled={place.isPending}
          form="qr-multi-checkout"
          type="submit"
        >
          {place.isPending ? (
            <span className="flex items-center gap-2">
              <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />
              Opening the payment page…
            </span>
          ) : (
            <>
              <span className="tabular-nums">Pay {rupeesShort.format(total)} by UPI</span>
              <span className="text-[13px] font-medium opacity-85">
                {guest
                  ? 'Google Pay · PhonePe · Paytm · any UPI app'
                  : 'Confirm your mobile number above first'}
              </span>
            </>
          )}
        </button>
      </footer>
      {bed ? (
        <BedConfirm
          bed={bed}
          location={location}
          onPay={() => place.mutate()}
          sheet={confirm}
          toPay={rupeesShort.format(total)}
        />
      ) : null}
    </>
  );
}

/** Razorpay's checkout over the page, or the payment page. */
function pay(order: MultiQrOrderView, onPaid: () => void) {
  if (order.checkout) {
    void openRazorpayCheckout(order.checkout, { onPaid }).catch(() => undefined);
  } else if (order.paymentUrl) {
    window.location.assign(order.paymentUrl);
  }
}

/** The one payment, then each restaurant's order: its number, where it is, and its own page. */
export function MultiProgress({
  at,
  onStartOver,
  order,
  restaurants,
}: Readonly<{
  /** Where each order is brought. */
  at: 'bed' | 'table';
  onStartOver: () => void;
  order: { id: string; key: string };
  restaurants: Restaurant[];
}>) {
  const started = useRef(Date.now());
  const queryClient = useQueryClient();
  const orderQuery = useQuery({
    queryFn: async () => (await publicOrganizationApi.getMultiQrOrder(order.id, order.key)).data,
    queryKey: ['qr-multi-order', order.id],
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data?.settled) return false;
      return data?.status === 'AWAITING_PAYMENT'
        ? paymentCheckEvery(Date.now() - started.current)
        : 15_000;
    },
  });
  const cancel = useMutation({
    mutationFn: async () =>
      (await publicOrganizationApi.cancelMultiQrOrder(order.id, order.key)).data,
    onSuccess: (data) => queryClient.setQueryData(['qr-multi-order', order.id], data),
  });
  const data = orderQuery.data;

  // Each restaurant's order is on My orders too, once paid.
  useEffect(() => {
    if (data && data.status !== 'AWAITING_PAYMENT') {
      for (const part of data.parts) rememberOrder({ id: part.id, key: part.key });
    }
  }, [data]);

  if (!data) {
    return (
      <>
        <TopBar title="Your order" />
        {orderQuery.isError ? (
          <Notice tone="bad" title="Order not found">
            {getApiErrorMessage(orderQuery.error)}
          </Notice>
        ) : (
          <div className="grid flex-1 place-items-center">
            <Loader2
              aria-label="Loading your order"
              className="h-8 w-8 animate-spin text-ds-link"
            />
          </div>
        )}
      </>
    );
  }

  const tokenOf = (restaurantId?: string) =>
    restaurants.find((restaurant) => restaurant.id === restaurantId)?.token;

  return (
    <>
      <TopBar title="Your order" />
      <main className="grid flex-1 content-start gap-3 p-4">
        {data.status === 'AWAITING_PAYMENT' ? (
          <section className="grid gap-3 rounded-[18px] bg-ds-surface p-4">
            <h2 className="text-lg font-extrabold">Waiting for your payment</h2>
            <p className="text-base tabular-nums">{money(data.grandTotal)} by UPI</p>
            <button
              className={cn(
                'min-h-14 rounded-2xl bg-ds-primary text-[17px] font-bold text-white',
                focusRing,
              )}
              onClick={() =>
                pay(
                  data,
                  () =>
                    void queryClient.invalidateQueries({ queryKey: ['qr-multi-order', order.id] }),
                )
              }
              type="button"
            >
              Pay {rupeesShort.format(data.grandTotal)}
            </button>
            <button
              className={cn(
                'min-h-[52px] rounded-2xl border-[1.5px] border-ds-border text-base font-semibold',
                focusRing,
              )}
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
              type="button"
            >
              Cancel order
            </button>
          </section>
        ) : data.status === 'CLOSED' ? (
          <Notice tone="warn" title="Not paid">
            Nothing was ordered. You can start again.
          </Notice>
        ) : (
          <p className="rounded-[18px] bg-ds-status-ok-bg p-4 text-base font-semibold text-ds-status-ok-fg">
            Paid {rupeesShort.format(data.grandTotal)} · {providerLabels[data.provider]}. Each order
            is brought to your {at}.
          </p>
        )}
        {data.status === 'AWAITING_PAYMENT' || data.status === 'CLOSED'
          ? null
          : data.parts.map((part) => {
              const token = tokenOf(part.restaurantId);

              return (
                <section
                  aria-label={part.restaurantName}
                  className="grid gap-1.5 rounded-[18px] bg-ds-surface p-4"
                  key={part.id}
                >
                  <h2 className="text-base font-extrabold">{part.restaurantName}</h2>
                  {part.orderNumber ? (
                    <p className="text-sm text-ds-muted">
                      Order number{' '}
                      <span className="text-2xl font-extrabold text-ds-text">
                        {part.orderNumber}
                      </span>
                    </p>
                  ) : null}
                  <p className="text-base font-semibold">{orderStatus(part)}</p>
                  {part.message ? <p className="text-sm text-ds-muted">{part.message}</p> : null}
                  {token ? (
                    <a
                      className={cn('min-h-11 text-base font-semibold text-ds-link', focusRing)}
                      href={withBasePath(
                        `/order/${part.restaurantId}?${new URLSearchParams({ key: part.key, order: part.id, token })}`,
                      )}
                    >
                      Track, cancel or get the bill
                    </a>
                  ) : null}
                </section>
              );
            })}
        {data.status !== 'AWAITING_PAYMENT' ? (
          <button
            className={cn(
              'min-h-[52px] rounded-2xl border-[1.5px] border-ds-border text-base font-semibold',
              focusRing,
            )}
            onClick={onStartOver}
            type="button"
          >
            Start a new order
          </button>
        ) : null}
      </main>
    </>
  );
}
