'use client';

import { ApiClientError, type KioskMenuItem, type QrOrderView } from '@aahar/api-client';
import { cn } from '@aahar/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  BellRing,
  Check,
  CreditCard,
  Hand,
  Link2Off,
  LoaderCircle,
  ShoppingBag,
  TriangleAlert,
  UtensilsCrossed,
  WifiOff,
} from 'lucide-react';
import Image from 'next/image';
import QRCode from 'qrcode';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useToast } from '@/components/toast-provider';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { newClientId as newClientOrderId } from '@/lib/client-id';
import { PAYMENT_WINDOW_MS, paymentCheckEvery } from '@/lib/payment-checks';
import { quantityOf, reconcile, setQuantity, stockLimit, type KioskCartLine } from '@/lib/kiosk';
import { useBoardTheme, useWakeLock } from '@/lib/order-board/live';
import { fetchQrOrigin } from '@/lib/qr-order';
import { queryKeys } from '@/lib/query-keys';
import { FoodPic, formatRupees, KioskMenuScreen, useClock, type KioskGuest } from './kiosk-menu';
import styles from './kiosk-screen.module.css';

type Screen = 'done' | 'menu' | 'paying' | 'welcome';
type PayMethod = 'CARD' | 'UPI';

/** Untouched this long while ordering, the kiosk asks whether anyone is still there… */
const IDLE_MS = 60_000;
/** …and starts over after this much more, so the next guest never sees someone else's order. */
const WARNING_MS = 15_000;
/** The order number (and its take-away QR) stays up this long, then the kiosk is ready again. */
const DONE_MS = 45_000;
/** A payment left this long is given up: the QR (or card machine) is cancelled. */
const PAY_MS = PAYMENT_WINDOW_MS;
/** A give-up that did not reach the server is asked again this often. */
const CANCEL_RETRY_MS = 5_000;

function isInvalidLink(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 404 || error.status === 400);
}

/** The order on the guest's own phone: its status, its bill, and (Razorpay) its payment. */
async function phoneOrderLink(restaurantId: string, token: string, id: string, key: string) {
  const query = new URLSearchParams({ key, order: id, token });
  return `${await fetchQrOrigin()}${withBasePath(`/order/${restaurantId}?${query}`)}`;
}

/** Seconds left before the kiosk starts over, once it has been left alone; null while in use. */
function useIdleCountdown(active: boolean, onTimeout: () => void): number | null {
  const [left, setLeft] = useState<number | null>(null);
  const timeout = useRef(onTimeout);

  useEffect(() => {
    timeout.current = onTimeout;
  }, [onTimeout]);

  useEffect(() => {
    if (!active) return undefined;
    let last = Date.now();
    const touch = () => {
      last = Date.now();
      setLeft(null);
    };
    const timer = window.setInterval(() => {
      const idle = Date.now() - last;
      if (idle >= IDLE_MS + WARNING_MS) {
        setLeft(null);
        timeout.current();
      } else if (idle >= IDLE_MS) {
        setLeft(Math.ceil((IDLE_MS + WARNING_MS - idle) / 1000));
      }
    }, 250);
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      setLeft(null);
    };
  }, [active]);

  return left;
}

const deepBlue =
  'bg-[radial-gradient(120%_90%_at_85%_10%,#2477cf_0%,#0b57a4_38%,#0b2a55_100%)] text-white';
const whiteButton =
  'h-[80px] rounded-full bg-white px-10 text-[22px] font-black text-[#0b57a4] shadow-[0_24px_50px_-20px_rgba(0,0,0,.6)] transition-transform duration-100 active:scale-[0.97]';

/** Soft light on the deep blue: one cool glow top right, one warm bottom left. */
function Glows() {
  return (
    <>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -right-[20%] -top-[30%] h-[80vmax] w-[80vmax] rounded-full bg-[radial-gradient(closest-side,rgba(80,160,255,.38),transparent)]"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-[35%] -left-[25%] h-[70vmax] w-[70vmax] rounded-full bg-[radial-gradient(closest-side,rgba(255,196,61,.16),transparent)]"
      />
    </>
  );
}

/** Time running out, as a ring that empties, with what is left in the middle. */
function CountdownRing({
  children,
  fraction,
  size = 64,
}: Readonly<{ children?: ReactNode; fraction: number; size?: number }>) {
  const radius = 44;
  const around = 2 * Math.PI * radius;

  return (
    <span
      className="relative grid shrink-0 place-items-center"
      style={{ height: size, width: size }}
    >
      <svg aria-hidden="true" className="absolute inset-0 -rotate-90" viewBox="0 0 100 100">
        <circle
          className="stroke-current opacity-15"
          cx="50"
          cy="50"
          fill="none"
          r={radius}
          strokeWidth="9"
        />
        <circle
          className="stroke-current transition-[stroke-dashoffset] duration-500 ease-linear"
          cx="50"
          cy="50"
          fill="none"
          r={radius}
          strokeDasharray={around}
          strokeDashoffset={around * (1 - Math.min(1, Math.max(0, fraction)))}
          strokeLinecap="round"
          strokeWidth="9"
        />
      </svg>
      {children}
    </span>
  );
}

function Message({ children, icon }: Readonly<{ children: ReactNode; icon: ReactNode }>) {
  return (
    <div className={cn('relative grid h-full place-items-center overflow-hidden p-10', deepBlue)}>
      <Glows />
      <div
        className={cn(
          'relative flex max-w-[640px] flex-col items-center gap-6 text-center',
          styles.rise,
        )}
      >
        <span className="grid h-28 w-28 place-items-center rounded-full bg-white/12 ring-1 ring-white/20">
          {icon}
        </span>
        <div className="text-[30px] font-bold leading-snug">{children}</div>
      </div>
    </div>
  );
}

/**
 * The attract screen: the restaurant, its dishes turning on a plate, three steps, and one big
 * Tap to order. A tap anywhere starts.
 */
function Welcome({
  items,
  locationName,
  onStart,
  payWith,
  restaurantName,
}: Readonly<{
  items: readonly KioskMenuItem[];
  locationName?: string;
  onStart: () => void;
  payWith: readonly PayMethod[];
  restaurantName?: string;
}>) {
  const clock = useClock();
  const marked = items.filter((item) => item.isFeatured);
  const shown = (marked.length > 0 ? marked : items).slice(0, 6);
  const [turn, setTurn] = useState(0);
  const hero = shown.length > 0 ? shown[turn % shown.length] : undefined;
  const steps = [
    { icon: UtensilsCrossed, label: 'Pick your food' },
    {
      icon: CreditCard,
      label: `Pay by ${payWith.length > 1 ? 'UPI or card' : payWith[0] === 'CARD' ? 'card' : 'UPI'}`,
    },
    { icon: BellRing, label: 'Collect when your number shows' },
  ];

  // A new dish on the plate every few seconds, while nobody is ordering.
  useEffect(() => {
    if (shown.length < 2) return undefined;
    const timer = window.setInterval(() => setTurn((at) => at + 1), 3500);
    return () => window.clearInterval(timer);
  }, [shown.length]);

  return (
    <button
      className={cn('relative flex h-full w-full flex-col overflow-hidden text-left', deepBlue)}
      onClick={onStart}
      type="button"
    >
      <Glows />
      <span className="relative z-10 flex items-center justify-between gap-4 p-7 sm:px-12 sm:pt-10">
        <span className="flex min-w-0 items-center gap-3 rounded-full bg-white/10 py-2 pl-2 pr-6 text-[19px] font-bold ring-1 ring-white/15">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white text-[#0b57a4]">
            <UtensilsCrossed aria-hidden="true" className="h-6 w-6" />
          </span>
          <span className="truncate">
            {restaurantName ?? 'F&B'}
            {locationName ? ` · ${locationName}` : ''}
          </span>
        </span>
        <span className="shrink-0 text-right text-[22px] font-black tabular-nums">
          {clock.time}
          <span className="block text-[15px] font-semibold text-white/65">{clock.day}</span>
        </span>
      </span>

      <span className="relative z-10 flex min-h-0 flex-1 items-center gap-10 px-7 pb-12 sm:px-12 portrait:flex-col-reverse portrait:justify-center portrait:text-center">
        <span className="flex max-w-[680px] flex-col gap-7 portrait:items-center">
          <span className="text-[min(10vw,11vh,128px)] font-black leading-[0.92] tracking-[-0.045em]">
            Hungry?
            <span className="block text-[#ffc43d]">Order here.</span>
          </span>
          <span className="max-w-[30ch] text-[clamp(19px,2.2vw,26px)] font-medium text-white/80">
            Order and pay right here. No queue: your food goes to the kitchen the moment it is paid.
          </span>
          <span className="flex flex-wrap gap-3 portrait:justify-center">
            {steps.map(({ icon: Icon, label }, index) => (
              <span
                className="flex items-center gap-2.5 rounded-full bg-white/10 py-2 pl-2 pr-5 text-[17px] font-semibold ring-1 ring-white/15"
                key={label}
              >
                <span className="grid h-9 w-9 place-items-center rounded-full bg-white/15">
                  <Icon aria-hidden="true" className="h-5 w-5" />
                </span>
                <span className="sr-only">{index + 1}.</span>
                {label}
              </span>
            ))}
          </span>
          <span className="relative mt-3 w-fit">
            <span
              aria-hidden="true"
              className={cn('absolute inset-0 rounded-full bg-white/35', styles.ping)}
            />
            <span className="relative flex h-[100px] items-center gap-5 rounded-full bg-white pl-3 pr-11 text-[32px] font-black text-[#0b57a4] shadow-[0_28px_60px_-20px_rgba(0,0,0,.65)]">
              <span className="grid h-[76px] w-[76px] place-items-center rounded-full bg-[#0b57a4] text-white">
                <Hand aria-hidden="true" className="h-10 w-10" />
              </span>
              Tap to order
            </span>
          </span>
        </span>

        <span
          aria-hidden="true"
          className="relative grid aspect-square w-[min(46vw,40vh,580px)] shrink-0 place-items-center landscape:ml-auto landscape:w-[min(40vw,62vh,660px)]"
        >
          <span className="absolute inset-0 rounded-full bg-white/[.05] ring-1 ring-white/10" />
          <span className="absolute inset-[9%] rounded-full bg-white/[.06] ring-1 ring-white/10" />
          <span className="absolute inset-[20%] rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,.32),rgba(255,255,255,.04))]" />
          {hero ? (
            <>
              <span className={styles.float}>
                <FoodPic
                  className={cn(
                    'text-[min(24vw,22vh,280px)] drop-shadow-[0_34px_40px_rgba(0,0,0,.5)]',
                    styles.swap,
                  )}
                  item={hero}
                  key={`${hero.id}-${turn}`}
                />
              </span>
              <span
                className={cn(
                  'absolute bottom-[4%] left-1/2 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full bg-white py-2 pl-5 pr-2 text-[19px] font-extrabold text-[#0e1a2b] shadow-[0_18px_40px_-16px_rgba(0,0,0,.6)]',
                  styles.rise,
                )}
                key={`name-${hero.id}-${turn}`}
              >
                {hero.itemName}
                <span className="rounded-full bg-[#ffc43d] px-3 py-1 tabular-nums">
                  {formatRupees(hero.price)}
                </span>
              </span>
            </>
          ) : null}
        </span>
      </span>
    </button>
  );
}

/**
 * Paying at the kiosk: a QR for the amount (UPI), or the card machine's prompt. Razorpay takes UPI
 * in its checkout on the guest's own phone, so its QR opens their order page there (name and
 * number filled in); other gateways' QR is their payment page. The kiosk asks the server every few
 * seconds; once paid, the server bills the order and this hands over its order number. Cancel
 * gives the payment up and keeps the guest for another try; left unpaid for the whole payment
 * window, the guest has gone, so the kiosk starts over.
 */
function Paying({
  method,
  onBilled,
  onClosed,
  onNotBilled,
  onTimedOut,
  order,
  restaurantId,
  token,
}: Readonly<{
  method: PayMethod;
  onBilled: (order: QrOrderView) => void;
  onClosed: (message: string) => void;
  onNotBilled: (order: QrOrderView) => void;
  onTimedOut: () => void;
  order: QrOrderView;
  restaurantId: string;
  token: string;
}>) {
  const [qr, setQr] = useState<string | null>(null);
  const [left, setLeft] = useState(PAY_MS / 1000);
  const [cancelling, setCancelling] = useState(false);
  // One give-up at a time, whoever asks: the guest's Cancel or the end of the window.
  const asking = useRef(false);
  // When the payment started waiting, for the check schedule and the countdown.
  const [startedAt] = useState(Date.now);
  const onPhone = Boolean(order.checkout);
  const statusQuery = useQuery({
    queryFn: async () => (await publicOrganizationApi.getQrOrder(order.id, order.key)).data,
    queryKey: ['kiosk-payment', order.id],
    refetchInterval: () => paymentCheckEvery(Date.now() - startedAt),
  });
  const view = statusQuery.data ?? order;

  useEffect(() => {
    if (method !== 'UPI') return undefined;
    let live = true;
    const link = onPhone
      ? phoneOrderLink(restaurantId, token, order.id, order.key)
      : Promise.resolve(order.paymentUrl);
    void link
      .then((url) => (url ? QRCode.toDataURL(url, { margin: 1, width: 520 }) : null))
      .then((image) => {
        if (live && image) setQr(image);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [method, onPhone, order.id, order.key, order.paymentUrl, restaurantId, token]);

  useEffect(() => {
    if (view.status === 'BILLED') onBilled(view);
    else if (view.status === 'PAID_NOT_BILLED') onNotBilled(view);
    else if (view.status === 'CLOSED') {
      if (Date.now() - startedAt >= PAY_MS) onTimedOut();
      else onClosed('The payment was not completed, so nothing was charged. Please try again.');
    }
  }, [onBilled, onClosed, onNotBilled, onTimedOut, startedAt, view]);

  const cancel = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    setCancelling(true);
    try {
      const { data } = await publicOrganizationApi.cancelGuestOrder(order.id, order.key);
      if (data.status === 'BILLED') onBilled(data);
      else if (data.status === 'PAID_NOT_BILLED') onNotBilled(data);
      else if (Date.now() - startedAt >= PAY_MS) onTimedOut();
      else onClosed('Payment cancelled. Nothing was charged.');
    } catch {
      asking.current = false;
      setCancelling(false);
    }
  }, [onBilled, onClosed, onNotBilled, onTimedOut, order.id, order.key, startedAt]);

  // The countdown; at its end the payment is given up, and asked again until the server hears it.
  useEffect(() => {
    let nextTry = 0;
    const timer = window.setInterval(() => {
      const remaining = Math.ceil((PAY_MS - (Date.now() - startedAt)) / 1000);
      setLeft(Math.max(0, remaining));
      if (remaining <= 0 && Date.now() >= nextTry) {
        nextTry = Date.now() + CANCEL_RETRY_MS;
        void cancel();
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [cancel, startedAt]);

  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const steps =
    method === 'CARD'
      ? [
          'Use the card machine next to the kiosk',
          'Tap, insert or swipe your card',
          'Follow the steps on the machine',
        ]
      : onPhone
        ? [
            'Scan the code with your phone’s camera',
            'Your name and number are already filled in',
            'Pick your UPI app and pay',
          ]
        : [
            'Open any UPI app: Google Pay, PhonePe, Paytm',
            'Scan the code and pay',
            'Your order goes to the kitchen once it is paid',
          ];

  return (
    <div
      className={cn(
        'relative flex h-full items-center justify-center-safe overflow-y-auto p-6 sm:p-10',
        deepBlue,
      )}
    >
      <Glows />
      <div
        className={cn(
          'relative grid w-full max-w-[1040px] overflow-hidden rounded-[36px] bg-white text-[#0e1a2b] shadow-[0_40px_100px_-40px_rgba(0,0,0,.7)] landscape:grid-cols-2',
          styles.rise,
        )}
      >
        <div className="flex flex-col items-center justify-center gap-6 bg-[#eef4fc] p-8 sm:p-10">
          <p className="rounded-full bg-white px-5 py-2 text-[18px] font-bold text-[#0b57a4] shadow-sm">
            {method === 'UPI' ? 'Scan to pay by UPI' : 'Pay on the card machine'}
          </p>
          {method === 'UPI' ? (
            <div className="grid place-items-center rounded-[28px] bg-white p-5 shadow-[0_24px_50px_-30px_rgba(14,26,43,.6)] ring-1 ring-black/5">
              {qr ? (
                <Image
                  alt={`QR code to pay ${formatRupees(order.grandTotal)} by UPI`}
                  className={cn('h-[min(36vh,400px)] w-[min(36vh,400px)]', styles.rise)}
                  height={520}
                  src={qr}
                  unoptimized
                  width={520}
                />
              ) : (
                <span className="grid h-[min(36vh,400px)] w-[min(36vh,400px)] place-items-center">
                  <LoaderCircle
                    aria-label="Preparing the QR"
                    className="h-20 w-20 animate-spin text-[#0b57a4]"
                  />
                </span>
              )}
            </div>
          ) : (
            <span className="relative grid h-[min(32vh,300px)] w-[min(32vh,300px)] place-items-center">
              <span
                aria-hidden="true"
                className={cn('absolute inset-0 rounded-full bg-[#0b57a4]/15', styles.ping)}
              />
              <span className="relative grid h-full w-full place-items-center rounded-full bg-[#0b57a4] text-white shadow-[0_30px_60px_-30px_rgba(11,87,164,.9)]">
                <CreditCard aria-hidden="true" className="h-[42%] w-[42%]" strokeWidth={1.5} />
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-col gap-7 p-8 sm:p-10">
          <div>
            <p className="text-[17px] font-semibold text-[#5b6880]">Amount to pay</p>
            <p className="mt-1 text-[clamp(56px,7vw,84px)] font-black leading-none tracking-[-0.03em] tabular-nums">
              {formatRupees(order.grandTotal)}
            </p>
          </div>
          <ol className="grid gap-4">
            {steps.map((step, index) => (
              <li
                className="flex items-center gap-4 text-[20px] font-semibold leading-snug"
                key={step}
              >
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#eef4fc] text-[19px] font-black text-[#0b57a4]">
                  {index + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <div className="flex items-center gap-4 rounded-[22px] bg-[#f2f5fa] p-4 text-[#0b57a4]">
            <CountdownRing fraction={left / (PAY_MS / 1000)} size={56}>
              <LoaderCircle aria-hidden="true" className="h-5 w-5 animate-spin" />
            </CountdownRing>
            <p className="text-[19px] font-semibold text-[#4a576c]">
              Waiting for payment · {clock}
            </p>
          </div>
          <button
            className="mt-auto h-[68px] rounded-full border-2 border-[#d8dee8] px-10 text-[20px] font-bold text-[#4a576c] transition-transform duration-100 active:scale-[0.98] disabled:opacity-60"
            disabled={cancelling}
            onClick={() => void cancel()}
            type="button"
          >
            {cancelling ? 'Cancelling…' : 'Cancel payment'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Done({
  lines,
  method,
  onNext,
  order,
  restaurantId,
  token,
}: Readonly<{
  lines: KioskCartLine[];
  method: PayMethod;
  onNext: () => void;
  order: QrOrderView;
  restaurantId: string;
  token: string;
}>) {
  const [left, setLeft] = useState(DONE_MS / 1000);
  const [takeAway, setTakeAway] = useState<string | null>(null);

  // The order on the guest's own phone: its status, and proof at the counter that it is theirs.
  useEffect(() => {
    let live = true;
    void phoneOrderLink(restaurantId, token, order.id, order.key)
      .then((link) => QRCode.toDataURL(link, { margin: 1, width: 360 }))
      .then((image) => {
        if (live) setTakeAway(image);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [order.id, order.key, restaurantId, token]);

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      const remaining = Math.ceil((DONE_MS - (Date.now() - started)) / 1000);
      if (remaining <= 0) onNext();
      else setLeft(remaining);
    }, 250);
    return () => window.clearInterval(timer);
  }, [onNext]);

  return (
    <div
      className={cn(
        'relative flex h-full flex-col items-center justify-center-safe gap-6 overflow-y-auto p-6 text-center *:shrink-0 sm:p-10',
        deepBlue,
      )}
    >
      <Glows />
      <span
        className={cn(
          'relative grid h-24 w-24 place-items-center rounded-full bg-[#22c55e] shadow-[0_0_0_14px_rgba(34,197,94,.2)]',
          styles.pop,
        )}
      >
        <Check aria-hidden="true" className="h-14 w-14" strokeWidth={3.25} />
      </span>
      <div className="relative">
        <p className="text-[clamp(30px,3.6vw,44px)] font-black tracking-[-0.02em]">
          Thank you! Your order is in.
        </p>
        <p className="mt-1 text-[21px] font-semibold text-white/80">
          Paid · {formatRupees(order.grandTotal)} by {method === 'UPI' ? 'UPI' : 'card'}
        </p>
      </div>
      <div
        className={cn(
          'relative w-full max-w-[680px] overflow-hidden rounded-[32px] bg-white text-[#0e1a2b] shadow-[0_40px_90px_-40px_rgba(0,0,0,.75)]',
          styles.rise,
        )}
      >
        <div className="bg-[#eef4fc] px-6 pb-6 pt-7">
          <p className="text-[18px] font-bold text-[#5b6880]">Your order number</p>
          <p
            aria-live="polite"
            className="text-[clamp(110px,min(24vw,18vh),220px)] font-black leading-none tracking-[-0.05em] tabular-nums text-[#0b57a4]"
          >
            {order.orderNumber}
          </p>
          <p className="mt-1 font-mono text-[15px] text-[#5b6880]">Invoice {order.billNumber}</p>
        </div>
        <div className="px-6 py-6 text-left sm:px-8">
          <p className="flex items-center gap-3 text-[24px] font-black leading-tight">
            <BellRing aria-hidden="true" className="h-7 w-7 text-[#0b57a4]" />
            Your order is with the kitchen
          </p>
          <p className="mt-2 text-[19px] text-[#4a576c]">
            Collect it from the counter when your number shows on the board.
          </p>
          {takeAway ? (
            <div
              className={cn(
                'mt-5 flex items-center gap-5 rounded-[22px] bg-[#eef4fc] p-4',
                styles.rise,
              )}
            >
              <Image
                alt="QR code to take your order with you"
                className="h-[160px] w-[160px] shrink-0 rounded-xl bg-white p-1.5"
                height={360}
                src={takeAway}
                unoptimized
                width={360}
              />
              <p className="text-[18px] leading-snug text-[#0e1a2b]">
                <b className="block text-[20px]">Scan to take your order with you</b>
                Follow it on your phone, and show it at the counter: it is your bill.
              </p>
            </div>
          ) : null}
          <ul className="mt-5 flex flex-col gap-1.5 border-t border-[#eef1f5] pt-4 text-[19px]">
            {/* As billed (a staff discount included); the cart only until the bill is in. */}
            {(order.lines.length
              ? order.lines
              : lines.map(({ item, quantity }) => ({
                  amount: item.price * quantity,
                  itemName: item.itemName,
                  quantity,
                }))
            ).map((line, index) => (
              <li className="flex justify-between gap-4" key={`${line.itemName}-${index}`}>
                <span className="min-w-0">
                  {line.quantity} × {line.itemName}
                </span>
                <span className="shrink-0 tabular-nums text-[#5b6880]">
                  {formatRupees(line.amount)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <button
        className={cn(whiteButton, 'relative overflow-hidden')}
        onClick={onNext}
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn('absolute inset-x-0 bottom-0 h-1.5 bg-[#0b57a4]/25', styles.drain)}
          style={{ animationDuration: `${DONE_MS}ms` }}
        />
        Done · next order in {left}s
      </button>
    </div>
  );
}

/** Paid, but the bill could not be made (an item sold out, the shift ended): ask for a refund. */
function NotBilled({ onNext, order }: Readonly<{ onNext: () => void; order: QrOrderView }>) {
  useEffect(() => {
    const timer = window.setTimeout(onNext, 90_000);
    return () => window.clearTimeout(timer);
  }, [onNext]);

  return (
    <div
      className={cn(
        'relative flex h-full items-center justify-center overflow-hidden p-8',
        deepBlue,
      )}
    >
      <Glows />
      <div
        className={cn(
          'relative flex max-w-[680px] flex-col items-center gap-6 rounded-[36px] bg-white p-10 text-center text-[#0e1a2b] shadow-2xl',
          styles.rise,
        )}
      >
        <span className="grid h-24 w-24 place-items-center rounded-full bg-[#fff4d6] text-[#b45309]">
          <TriangleAlert aria-hidden="true" className="h-12 w-12" />
        </span>
        <p className="text-[34px] font-black leading-tight">Payment received, order not placed</p>
        <p className="text-[21px] leading-snug text-[#4a576c]">
          {order.message} Amount: {formatRupees(order.grandTotal)}. Reference:{' '}
          {order.id.slice(0, 8).toUpperCase()}.
        </p>
        <p className="text-[19px] font-semibold">Please show this at the counter for a refund.</p>
        <button
          className={cn(whiteButton, 'bg-[#0b57a4] text-white')}
          onClick={onNext}
          type="button"
        >
          Done
        </button>
      </div>
    </div>
  );
}

/**
 * The self-service kiosk at /kiosk/<restaurant>?token=<board secret>: welcome, the menu with its
 * dish sheet and three-step checkout, payment right here by UPI or card, then the order number.
 * It starts over by itself when left alone, so the next guest never sees someone else's order.
 */
export function KioskScreen({
  restaurantId,
  token,
}: Readonly<{ restaurantId: string; token?: string }>) {
  useBoardTheme('light');
  useWakeLock();

  const [screen, setScreen] = useState<Screen>('welcome');
  const [pickedCart, setPickedCart] = useState<KioskCartLine[]>([]);
  const { showToast } = useToast();
  // Signed in for this order only: never kept, and gone when the kiosk starts over.
  const [guest, setGuest] = useState<KioskGuest | null>(null);
  const [payment, setPayment] = useState<{ method: PayMethod; order: QrOrderView } | null>(null);
  const [paidLines, setPaidLines] = useState<KioskCartLine[]>([]);
  const [notBilled, setNotBilled] = useState<QrOrderView | null>(null);
  const [error, setError] = useState('');
  const [clientOrderId, setClientOrderId] = useState(newClientOrderId);

  const menuQuery = useQuery({
    enabled: Boolean(token),
    queryFn: async () => (await publicOrganizationApi.getKioskMenu(restaurantId, token!)).data,
    queryKey: queryKeys.kioskMenu(restaurantId),
    // Items come and go with meal times; a minute is soon enough and light on the server.
    refetchInterval: (current) => (isInvalidLink(current.state.error) ? false : 60_000),
    refetchIntervalInBackground: true,
    retry: (count, failure) => !isInvalidLink(failure) && count < 2,
  });
  const menu = menuQuery.data;
  // The cart always follows the latest menu: its prices, and only what is still on sale.
  const { cart, dropped } = useMemo(
    () => (menu ? reconcile(pickedCart, menu.items) : { cart: pickedCart, dropped: [] }),
    [menu, pickedCart],
  );

  const reset = useCallback(() => {
    setPickedCart([]);
    // The next guest never sees the last one's name or number, nor orders as them.
    setGuest(null);
    setPayment(null);
    setPaidLines([]);
    setNotBilled(null);
    setError('');
    setClientOrderId(newClientOrderId());
    setScreen('welcome');
  }, []);

  const changeQuantity = (item: KioskMenuItem, quantity: number) => {
    const limit = stockLimit(item, quantityOf(cart, item.id), quantity);
    if (limit) {
      showToast({ duration: 3000, title: limit, variant: 'error' });
      return;
    }
    setError('');
    setPickedCart(setQuantity(cart, item, quantity));
  };

  const place = useMutation({
    mutationFn: async (method: PayMethod) => ({
      method,
      order: (
        await publicOrganizationApi.createKioskPaidOrder(restaurantId, token!, {
          clientOrderId,
          guestToken: guest!.guestToken,
          lines: cart.map(({ item, quantity }) => ({ menuId: item.id, quantity })),
          method,
        })
      ).data,
    }),
    onError: (failure) => {
      setError(
        failure instanceof ApiClientError
          ? getApiErrorMessage(failure)
          : 'We could not start the payment. Please try again, or order at the counter.',
      );
      void menuQuery.refetch();
    },
    onSuccess: (started) => {
      setError('');
      setPaidLines(cart);
      setPayment(started);
      setScreen('paying');
    },
  });

  // Not while a payment is being started: the guest is waiting on the server, not gone, and
  // starting over under it would leave the payment it starts on someone else's screen.
  const idleLeft = useIdleCountdown(screen === 'menu' && !place.isPending, reset);

  const onBilled = useCallback((order: QrOrderView) => {
    setPayment((current) => (current ? { ...current, order } : current));
    setScreen('done');
  }, []);
  const onNotBilled = useCallback((order: QrOrderView) => setNotBilled(order), []);
  const onClosed = useCallback((message: string) => {
    // A new id: the next try is a new order with a new payment.
    setClientOrderId(newClientOrderId());
    setPayment(null);
    setError(message);
    setScreen('menu');
  }, []);

  let body: ReactNode;

  if (!token || isInvalidLink(menuQuery.error)) {
    body = (
      <Message icon={<Link2Off aria-hidden="true" className="h-12 w-12" />}>
        This kiosk is not set up. Please order at the counter.
      </Message>
    );
  } else if (!menu) {
    body = menuQuery.isError ? (
      <Message icon={<WifiOff aria-hidden="true" className="h-12 w-12" />}>
        The menu could not be loaded. Retrying… Please order at the counter meanwhile.
      </Message>
    ) : (
      <Message icon={<LoaderCircle aria-hidden="true" className="h-12 w-12 animate-spin" />}>
        Getting the menu ready…
      </Message>
    );
  } else if (notBilled) {
    body = <NotBilled onNext={reset} order={notBilled} />;
  } else if (screen === 'done' && payment) {
    body = (
      <Done
        lines={paidLines}
        method={payment.method}
        onNext={reset}
        order={payment.order}
        restaurantId={restaurantId}
        token={token}
      />
    );
  } else if (screen === 'paying' && payment) {
    body = (
      <Paying
        method={payment.method}
        onBilled={onBilled}
        onClosed={onClosed}
        onNotBilled={onNotBilled}
        onTimedOut={reset}
        order={payment.order}
        restaurantId={restaurantId}
        token={token}
      />
    );
  } else if (!menu.open) {
    body = (
      <Message icon={<Hand aria-hidden="true" className="h-12 w-12" />}>
        This kiosk is not taking orders right now. Please order at the counter.
      </Message>
    );
  } else if (screen === 'welcome') {
    body = (
      <Welcome
        items={menu.items}
        locationName={menu.locationName}
        onStart={() => setScreen('menu')}
        payWith={menu.payWith}
        restaurantName={menu.restaurantName}
      />
    );
  } else {
    body = (
      <KioskMenuScreen
        cart={cart}
        error={error}
        menu={menu}
        guest={guest}
        onGuest={(next) => {
          setError('');
          setGuest(next);
        }}
        onPay={(method) => {
          if (!guest) {
            setError('Confirm your mobile number with the OTP to pay.');
            return;
          }
          place.mutate(method);
        }}
        onQuantity={changeQuantity}
        onStartOver={reset}
        placing={place.isPending ? place.variables : undefined}
        restaurantId={restaurantId}
        token={token}
      />
    );
  }

  return (
    <div
      className="fixed inset-0 select-none overflow-hidden bg-ds-page text-ds-text [-webkit-tap-highlight-color:transparent] [touch-action:manipulation]"
      onContextMenu={(event) => event.preventDefault()}
    >
      {body}
      {dropped.length > 0 && screen === 'menu' ? (
        <div className="pointer-events-none fixed inset-x-0 top-6 z-30 flex justify-center px-6">
          <button
            className={cn(
              'pointer-events-auto flex max-w-[760px] items-center gap-4 rounded-[24px] bg-white px-6 py-4 text-left text-[19px] font-semibold shadow-[0_24px_60px_-20px_rgba(14,26,43,.6)] ring-1 ring-black/5',
              styles.drop,
            )}
            onClick={() => setPickedCart(cart)}
            type="button"
          >
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#fff4d6] text-[#b45309]">
              <ShoppingBag aria-hidden="true" className="h-6 w-6" />
            </span>
            <span>
              {dropped.join(', ')} {dropped.length === 1 ? 'is' : 'are'} no longer available and
              came off your order. Tap to close.
            </span>
          </button>
        </div>
      ) : null}
      {menu && menuQuery.isError ? (
        <p className="fixed bottom-[120px] left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full bg-ds-text px-5 py-2 text-[16px] font-medium text-ds-surface">
          <WifiOff aria-hidden="true" className="h-4 w-4" />
          Reconnecting…
        </p>
      ) : null}
      {idleLeft !== null ? (
        <div
          aria-label="Still ordering?"
          aria-modal="true"
          className={cn(
            'fixed inset-0 z-40 grid place-items-center bg-[#0b1a33]/65 p-6',
            styles.scrim,
          )}
          role="alertdialog"
        >
          <div
            className={cn(
              'flex max-w-[540px] flex-col items-center gap-5 rounded-[36px] bg-ds-surface p-10 text-center shadow-2xl',
              styles.sheet,
            )}
          >
            <span className="text-ds-link">
              <CountdownRing fraction={idleLeft / (WARNING_MS / 1000)} size={120}>
                <span
                  aria-hidden="true"
                  className="text-[40px] font-black tabular-nums text-ds-text"
                >
                  {idleLeft}
                </span>
              </CountdownRing>
            </span>
            <p className="text-[34px] font-black">Still ordering?</p>
            <p className="text-[21px] text-ds-text-3">
              The kiosk starts over in {idleLeft} seconds.
            </p>
            <button
              className="h-[76px] rounded-full bg-ds-primary px-10 text-[22px] font-black text-white shadow-[0_18px_36px_-18px_rgba(11,87,164,.9)] transition-transform duration-100 active:scale-[0.97]"
              type="button"
            >
              Yes, I&apos;m still here
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
