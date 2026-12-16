'use client';

import type { KioskMenu, KioskMenuItem, QrGuest } from '@aahar/api-client';
import { cn } from '@aahar/ui';
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Check,
  Clock,
  CreditCard,
  Delete,
  Flame,
  Leaf,
  LoaderCircle,
  Minus,
  Plus,
  QrCode,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  UserRound,
  UtensilsCrossed,
  X,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getApiErrorMessage, publicOrganizationApi } from '@/lib/api';
import { categoryTone, categoryTones, foodEmoji } from '@/lib/food-emoji';
import {
  categoriesOf,
  nextSort,
  visibleItems,
  type KioskFilter,
  type KioskSort,
} from '@/lib/kiosk-browse';
import { useToast } from '@/components/toast-provider';
import {
  MAX_PER_ITEM,
  cartTotals,
  maxFor,
  quantityOf,
  stockLimit,
  stockLimitText,
  type KioskCartLine,
} from '@/lib/kiosk';
import styles from './kiosk-screen.module.css';

const rupees = new Intl.NumberFormat('en-IN', {
  currency: 'INR',
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
  style: 'currency',
});
export const formatRupees = (value: number) => rupees.format(value);

const foodTypeLabel = { EGGETARIAN: 'Egg', NON_VEG: 'Non-veg', VEG: 'Veg' } as const;

const emojiFont = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';

/** The big blue action: Add to order, Continue. */
const primaryAction =
  'flex h-[76px] items-center justify-center gap-3 rounded-[22px] bg-ds-primary px-8 text-[22px] font-extrabold text-white shadow-[0_18px_36px_-18px_rgba(11,87,164,.9)] transition-transform duration-100 active:scale-[0.98] disabled:opacity-50';

/** India's veg / non-veg / egg mark: a square with a dot (a triangle for non-veg). */
function FoodMark({ type }: Readonly<{ type: KioskMenuItem['foodType'] }>) {
  const color =
    type === 'VEG'
      ? 'border-[#1d8a4b] text-[#1d8a4b]'
      : type === 'NON_VEG'
        ? 'border-[#b42339] text-[#b42339]'
        : 'border-[#c27c0e] text-[#c27c0e]';

  return (
    <span
      aria-label={foodTypeLabel[type]}
      className={cn(
        'grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border-2 bg-white',
        color,
      )}
      role="img"
    >
      {type === 'NON_VEG' ? (
        <span className="h-0 w-0 border-x-[5px] border-b-[8px] border-x-transparent border-b-current" />
      ) : (
        <span className="h-2.5 w-2.5 rounded-full bg-current" />
      )}
    </span>
  );
}

/** A dish's full-colour picture: the screen's own food emoji, with a soft shadow under it. */
export function FoodPic({
  className,
  item,
}: Readonly<{ className?: string; item: Pick<KioskMenuItem, 'category' | 'itemName'> }>) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'block select-none leading-none drop-shadow-[0_12px_14px_rgba(0,0,0,.28)]',
        className,
      )}
      style={{ fontFamily: emojiFont }}
    >
      {foodEmoji(item.itemName, item.category?.categoryName)}
    </span>
  );
}

/** Each category's colour, in the menu's order (set by the menu screen for its sheets). */
const ToneContext = createContext<(id: string | undefined) => string>(categoryTone);

/** The dish's picture on its category's colour, as a round plate. */
function ColourPlate({ className, item }: Readonly<{ className?: string; item: KioskMenuItem }>) {
  const toneOf = useContext(ToneContext);

  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center rounded-full bg-linear-to-br',
        toneOf(item.category?.id),
        className,
      )}
    >
      <FoodPic className="text-[0.55em]" item={item} />
    </span>
  );
}

/** A soft white glow behind a dish, so it sits on its colour like on a plate. */
function Glow() {
  return (
    <span
      aria-hidden="true"
      className="absolute inset-0 bg-[radial-gradient(55%_55%_at_50%_58%,rgba(255,255,255,.32),transparent_70%)]"
    />
  );
}

function Stepper({
  label,
  max = MAX_PER_ITEM,
  onChange,
  quantity,
  size = 'md',
  wide = false,
}: Readonly<{
  label: string;
  /** The most the number pad takes: the counter's stock when it has less than MAX_PER_ITEM. */
  max?: number;
  onChange: (next: number) => void;
  quantity: number;
  size?: 'lg' | 'md';
  /** Across its whole box, as on a dish's tile. */
  wide?: boolean;
}>) {
  const [typing, setTyping] = useState(false);
  const button = cn(
    size === 'lg' ? 'h-16 w-16' : 'h-12 w-12',
    'grid shrink-0 place-items-center rounded-full transition-transform duration-100 active:scale-90 disabled:opacity-40',
  );

  return (
    <div
      className={cn(
        'flex items-center gap-1 rounded-full bg-ds-subtle p-1',
        wide && 'w-full justify-between',
      )}
    >
      <button
        aria-label={`One less ${label}`}
        className={cn(button, 'bg-white text-ds-text shadow-sm')}
        disabled={quantity <= 0}
        onClick={() => onChange(quantity - 1)}
        type="button"
      >
        <Minus aria-hidden="true" className="h-5 w-5" strokeWidth={2.75} />
      </button>
      {/* Tap the count to type how many, as at the till. */}
      <button
        aria-label={`Type how many ${label}`}
        className={cn(
          'grid min-w-12 flex-1 place-items-center self-stretch rounded-full font-black tabular-nums underline decoration-ds-text-3/40 decoration-dotted decoration-2 underline-offset-[6px] active:bg-white',
          size === 'lg' ? 'text-[28px]' : 'text-[20px]',
        )}
        onClick={() => setTyping(true)}
        type="button"
      >
        <span aria-live="polite">{quantity}</span>
      </button>
      {typing ? (
        <QuantityPad
          label={label}
          max={max}
          onClose={() => setTyping(false)}
          onSet={onChange}
          quantity={quantity}
        />
      ) : null}
      <button
        aria-label={`One more ${label}`}
        className={cn(
          button,
          'bg-ds-primary text-white shadow-[0_8px_18px_-8px_rgba(11,87,164,.8)]',
        )}
        disabled={quantity >= MAX_PER_ITEM}
        onClick={() => onChange(quantity + 1)}
        type="button"
      >
        <Plus aria-hidden="true" className="h-5 w-5" strokeWidth={2.75} />
      </button>
    </div>
  );
}

const timeOfDay = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
const dayOfWeek = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
});

/** The time, for a corner of the screen: a new minute shows within 30 s. */
export function useClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return { day: dayOfWeek.format(now), time: timeOfDay.format(now) };
}

/**
 * The tap's echo: the dish's picture flies from its tile into the order bag. Drawn on its own
 * layer and gone in 420 ms; the order has already changed, so it holds nothing up.
 */
function flyToBag(from: Element | null | undefined, to: Element | null, emoji: string) {
  if (!from || !to || typeof from.animate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const start = from.getBoundingClientRect();
  const end = to.getBoundingClientRect();
  const size = 72;
  const dx = end.left + end.width / 2 - (start.left + start.width / 2);
  const dy = end.top + end.height / 2 - (start.top + start.height / 2);
  const ghost = document.createElement('span');
  ghost.textContent = emoji;
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    fontFamily: emojiFont,
    fontSize: `${size}px`,
    left: `${start.left + start.width / 2 - size / 2}px`,
    lineHeight: `${size}px`,
    pointerEvents: 'none',
    position: 'fixed',
    top: `${start.top + start.height / 2 - size / 2}px`,
    zIndex: '50',
  });
  document.body.append(ghost);
  ghost.animate(
    [
      { transform: 'translate(0, 0) scale(1)' },
      { offset: 0.35, transform: `translate(${dx * 0.25}px, ${dy * 0.25 - 70}px) scale(1.1)` },
      { opacity: 0.3, transform: `translate(${dx}px, ${dy}px) scale(0.2)` },
    ],
    { duration: 420, easing: 'cubic-bezier(.45,0,.55,1)' },
  ).onfinish = () => ghost.remove();
}

/**
 * A dish, over the menu: a card in the middle on a landscape screen, a sheet from the bottom on a
 * portrait one. Tap outside or ✕ to close.
 */
function DishSheet({
  children,
  footer,
  label,
  onClose,
}: Readonly<{ children: ReactNode; footer: ReactNode; label: string; onClose: () => void }>) {
  return (
    <div
      aria-label={label}
      aria-modal="true"
      className="fixed inset-0 z-30 flex items-end justify-center landscape:items-center landscape:p-8"
      role="dialog"
    >
      <button
        aria-label="Close"
        className={cn('absolute inset-0 bg-[#0b1a33]/60', styles.scrim)}
        onClick={onClose}
        type="button"
      />
      <div
        className={cn(
          'relative flex max-h-[92dvh] w-full max-w-[760px] flex-col overflow-hidden rounded-t-[36px] bg-ds-surface shadow-[0_30px_80px_-30px_rgba(0,0,0,.6)] landscape:rounded-[36px]',
          styles.sheet,
        )}
      >
        <button
          aria-label="Close"
          className="absolute right-5 top-5 z-10 grid h-14 w-14 place-items-center rounded-full bg-white text-ds-text shadow-[0_8px_20px_-8px_rgba(0,0,0,.4)] active:scale-95"
          onClick={onClose}
          type="button"
        >
          <X aria-hidden="true" className="h-7 w-7" />
        </button>
        <div className="min-h-0 overflow-y-auto">{children}</div>
        {footer}
      </div>
    </div>
  );
}

function ItemSheet({
  initial,
  item,
  onClose,
  onSave,
}: Readonly<{
  initial: number;
  item: KioskMenuItem;
  onClose: () => void;
  onSave: (quantity: number) => void;
}>) {
  const toneOf = useContext(ToneContext);
  const { showToast } = useToast();
  const [quantity, setQuantity] = useState(Math.max(1, initial));
  const removing = initial > 0 && quantity === 0;

  return (
    <DishSheet
      footer={
        <div className="shrink-0 px-6 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
          <button
            className={cn(primaryAction, 'w-full', removing && 'bg-[#c5283d] shadow-none')}
            onClick={() => {
              onSave(quantity);
              onClose();
            }}
            type="button"
          >
            {removing ? 'Remove from order' : initial > 0 ? 'Update order' : 'Add to order'}
            {removing ? null : (
              <>
                <span className="opacity-60">·</span>
                <span className="tabular-nums">{formatRupees(item.price * quantity)}</span>
              </>
            )}
            <ArrowRight aria-hidden="true" className="h-6 w-6" />
          </button>
        </div>
      }
      label={item.itemName}
      onClose={onClose}
    >
      <div
        className={cn(
          'relative grid h-[min(34dvh,320px)] place-items-center overflow-hidden bg-linear-to-br',
          toneOf(item.category?.id),
        )}
      >
        <Glow />
        <span className={styles.float}>
          <FoodPic className={cn('text-[min(24dvh,210px)]', styles.swap)} item={item} />
        </span>
        {item.isFeatured ? (
          <span className="absolute left-5 top-5 flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-[16px] font-extrabold text-[#c2410c] shadow-sm">
            <Flame aria-hidden="true" className="h-4 w-4" />
            Popular
          </span>
        ) : null}
      </div>
      <div className="flex flex-col items-center gap-3 px-8 pb-4 pt-6 text-center">
        <h2 className="max-w-[20ch] text-[36px] font-black leading-[1.05] tracking-[-0.02em] text-balance">
          {item.itemName}
        </h2>
        <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[17px] font-semibold text-ds-text-3">
          <FoodMark type={item.foodType} />
          {foodTypeLabel[item.foodType]}
          {item.category ? <> · {item.category.categoryName}</> : null}
          {item.preparationTimeMinutes ? (
            <> · ready in about {item.preparationTimeMinutes} min</>
          ) : null}
        </p>
        <p className="text-[40px] font-black leading-none tabular-nums text-ds-link">
          {formatRupees(item.price)}
        </p>
        <div className="mt-2">
          <Stepper
            label={item.itemName}
            max={maxFor(item)}
            onChange={(next) => {
              const limit = stockLimit(item, quantity, next);
              if (limit) showToast({ duration: 3000, title: limit, variant: 'error' });
              else setQuantity(Math.max(initial > 0 ? 0 : 1, Math.min(MAX_PER_ITEM, next)));
            }}
            quantity={quantity}
            size="lg"
          />
        </div>
      </div>
    </DishSheet>
  );
}

/** A dish on the menu: tap it for its sheet, or + to add one straight away. */
function DishCard({
  item,
  onAdd,
  onOpen,
  onQuantity,
  quantity,
}: Readonly<{
  item: KioskMenuItem;
  onAdd: (picture: Element | null) => void;
  onOpen: () => void;
  onQuantity: (quantity: number) => void;
  quantity: number;
}>) {
  const toneOf = useContext(ToneContext);
  const picture = useRef<HTMLSpanElement>(null);

  return (
    <li
      className={cn(
        'flex flex-col overflow-hidden rounded-[26px] bg-white shadow-[0_18px_40px_-30px_rgba(14,26,43,.6)] ring-1 transition-shadow duration-150',
        quantity > 0 ? 'ring-[3px] ring-ds-primary' : 'ring-black/5',
      )}
    >
      <button
        aria-label={`${item.itemName} · ${formatRupees(item.price)}`}
        className="flex flex-1 flex-col text-left transition-transform duration-100 active:scale-[0.98]"
        onClick={onOpen}
        type="button"
      >
        <span
          className={cn(
            'relative grid aspect-[5/4] w-full place-items-center overflow-hidden bg-linear-to-br',
            toneOf(item.category?.id),
          )}
          ref={picture}
        >
          <Glow />
          <FoodPic className="relative text-[clamp(64px,8vw,100px)]" item={item} />
          {item.isFeatured ? (
            <span className="absolute left-3 top-3 flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[13px] font-extrabold text-[#c2410c] shadow-sm">
              <Flame aria-hidden="true" className="h-3.5 w-3.5" />
              Popular
            </span>
          ) : null}
          <span className="absolute right-3 top-3">
            <FoodMark type={item.foodType} />
          </span>
          {quantity > 0 ? (
            <span
              className={cn(
                'absolute bottom-3 left-3 flex items-center gap-1 rounded-full bg-[#0e1a2b] px-3 py-1 text-[14px] font-bold text-white',
                styles.pop,
              )}
              key={quantity}
            >
              <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} />
              {quantity} in order
            </span>
          ) : null}
        </span>
        <span className="flex flex-1 flex-col gap-2 px-4 pb-3 pt-3.5">
          <span className="line-clamp-2 min-h-[2.3em] text-[19px] font-extrabold leading-[1.15]">
            {item.itemName}
          </span>
          <span className="mt-auto flex items-center justify-between gap-2">
            <span className="text-[24px] font-black tabular-nums">{formatRupees(item.price)}</span>
            {item.preparationTimeMinutes ? (
              <span className="flex items-center gap-1 text-[14px] font-semibold text-ds-text-3">
                <Clock aria-hidden="true" className="h-4 w-4" />
                {item.preparationTimeMinutes} min
              </span>
            ) : null}
          </span>
        </span>
      </button>
      <div className="px-3 pb-3">
        {quantity > 0 ? (
          <Stepper
            label={item.itemName}
            max={maxFor(item)}
            onChange={onQuantity}
            quantity={quantity}
            wide
          />
        ) : (
          <button
            aria-label={`Add ${item.itemName}`}
            className="flex h-14 w-full items-center justify-center gap-2 rounded-full bg-ds-primary-soft text-[18px] font-extrabold text-ds-link transition-[transform,background-color] duration-100 active:scale-[0.97] active:bg-ds-primary active:text-white"
            onClick={() => onAdd(picture.current)}
            type="button"
          >
            <Plus aria-hidden="true" className="h-6 w-6" strokeWidth={2.75} />
            Add
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * The guest at the kiosk, confirmed by an OTP to their mobile, for this order only: the kiosk
 * forgets them once it is paid or given up. An employee's registered mobile brings their discount.
 */
export type KioskGuest = QrGuest & { discountPercent: number };

export const mobilePattern = /^[6-9]\d{9}$/;

const RESEND_SECONDS = 60;

/**
 * Tapping a count: type how many on big keys instead of pressing + over and over, as at the till.
 * Drawn on the page itself, since a sheet's animation would otherwise pin it inside the sheet.
 */
function QuantityPad({
  label,
  max,
  onClose,
  onSet,
  quantity,
}: Readonly<{
  label: string;
  max: number;
  onClose: () => void;
  onSet: (quantity: number) => void;
  quantity: number;
}>) {
  const [draft, setDraft] = useState('');
  const wanted = Number(draft);
  const error =
    wanted <= max
      ? ''
      : max < MAX_PER_ITEM
        ? stockLimitText(label, max)
        : `At most ${MAX_PER_ITEM} at a time.`;
  const press = (key: string) =>
    setDraft((value) =>
      key === 'del'
        ? value.slice(0, -1)
        : key === 'clear'
          ? ''
          : String(Number((value + key).slice(0, 2))),
    );

  return createPortal(
    <div
      aria-label={`How many ${label}?`}
      aria-modal="true"
      className="fixed inset-0 z-40 grid place-items-center p-6"
      role="dialog"
    >
      <button
        aria-label="Close"
        className={cn('absolute inset-0 bg-[#0b1a33]/60', styles.scrim)}
        onClick={onClose}
        type="button"
      />
      <div
        className={cn(
          'relative grid w-full max-w-110 gap-4 rounded-4xl bg-ds-surface p-6 shadow-[0_30px_80px_-30px_rgba(0,0,0,.6)]',
          styles.sheet,
        )}
      >
        <h2 className="text-center text-[26px] font-black leading-tight text-balance">
          How many {label}?
        </h2>
        <p className="grid h-20 place-items-center rounded-2xl bg-ds-subtle text-[44px] font-black tabular-nums">
          {draft || <span className="text-ds-text-3">{quantity}</span>}
        </p>
        {error ? (
          <p className="text-center text-[17px] font-semibold text-ds-status-bad-fg" role="alert">
            {error}
          </p>
        ) : draft === '0' ? (
          <p className="text-center text-[17px] font-semibold text-ds-text-3">
            0 takes it off your order.
          </p>
        ) : null}
        <Keypad onPress={press} />
        <div className="grid grid-cols-2 gap-3">
          <button
            className="h-16 rounded-[20px] bg-ds-subtle text-[20px] font-extrabold text-ds-text active:scale-[0.98]"
            onClick={onClose}
            type="button"
          >
            Cancel
          </button>
          <button
            className={cn(primaryAction, 'h-16 px-4 text-[20px]')}
            disabled={!draft || Boolean(error)}
            onClick={() => {
              onSet(wanted);
              onClose();
            }}
            type="button"
          >
            Set quantity
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Big digits for the touch screen: the mobile number and the OTP. */
function Keypad({ onPress }: Readonly<{ onPress: (key: string) => void }>) {
  const key =
    'h-[72px] rounded-2xl bg-white text-[30px] font-black tabular-nums shadow-[0_2px_0_rgba(15,23,42,.08)] ring-1 ring-black/5 transition-transform duration-75 active:scale-95 active:bg-ds-primary-soft';

  return (
    <div aria-label="Number pad" className="grid grid-cols-3 gap-2.5" role="group">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
        <button className={key} key={digit} onClick={() => onPress(digit)} type="button">
          {digit}
        </button>
      ))}
      <button
        className={cn(key, 'text-[18px] font-bold text-ds-text-2')}
        onClick={() => onPress('clear')}
        type="button"
      >
        Clear
      </button>
      <button className={key} onClick={() => onPress('0')} type="button">
        0
      </button>
      <button
        aria-label="Delete"
        className={cn(key, 'grid place-items-center text-ds-text-2')}
        onClick={() => onPress('del')}
        type="button"
      >
        <Delete aria-hidden="true" className="h-8 w-8" />
      </button>
    </div>
  );
}

/**
 * The guest's name and mobile, then the OTP sent to that mobile: the sixth digit confirms it.
 * The confirmed name and number go on the bill.
 */
function KioskSignIn({
  onGuest,
  restaurantId,
  token,
}: Readonly<{
  onGuest: (guest: KioskGuest) => void;
  restaurantId: string;
  token: string;
}>) {
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [field, setField] = useState<'mobile' | 'otp'>('mobile');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const ready = name.trim().length > 0 && mobilePattern.test(mobile);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = window.setTimeout(() => setWait((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(getApiErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const send = () =>
    run(async () => {
      const { data } = await publicOrganizationApi.sendQrGuestOtp(restaurantId, token, {
        mobile,
        name: name.trim(),
      });
      setSentTo(data.sentTo);
      setOtp('');
      setField('otp');
      setWait(RESEND_SECONDS);
    });
  const confirm = (code: string) =>
    run(async () => {
      const { data } = await publicOrganizationApi.verifyQrGuestOtp(restaurantId, token, {
        mobile,
        otp: code,
      });
      const discount = (
        await publicOrganizationApi.getQrGuestDiscount(restaurantId, token, data.guestToken)
      ).data;
      onGuest({ ...data, discountPercent: discount.discountPercent });
    });
  const press = (key: string) => {
    const next = (value: string, length: number) =>
      key === 'del' ? value.slice(0, -1) : key === 'clear' ? '' : (value + key).slice(0, length);

    setError('');
    if (field === 'mobile') {
      if (!sentTo) setMobile((value) => next(value, 10));
      return;
    }
    const code = next(otp, 6);
    setOtp(code);
    // The sixth digit confirms it: one tap fewer.
    if (code.length === 6 && !busy) void confirm(code);
  };
  // A keyboard works too (handy at a desk): digits and Backspace go to the pad.
  const typed = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (/^\d$/.test(event.key)) press(event.key);
    else if (event.key === 'Backspace') press('del');
  };
  const input =
    'h-16 w-full min-w-0 rounded-2xl border-2 border-ds-border bg-white px-5 text-[24px] font-bold outline-hidden transition-colors duration-150 focus:border-ds-primary';
  const label = 'grid gap-2 text-[17px] font-bold text-ds-text-2';

  return (
    <div className="grid gap-5">
      <label className={label} htmlFor="kiosk-guest-name">
        Your name
        <input
          autoComplete="off"
          className={input}
          id="kiosk-guest-name"
          maxLength={100}
          onChange={(event) => setName(event.target.value)}
          readOnly={Boolean(sentTo)}
          value={name}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className={label} htmlFor="kiosk-guest-mobile">
          Mobile number
          <input
            className={cn(
              input,
              'tabular-nums tracking-wider',
              field === 'mobile' && !sentTo && 'border-ds-primary',
            )}
            id="kiosk-guest-mobile"
            inputMode="none"
            onFocus={() => setField('mobile')}
            onKeyDown={typed}
            placeholder="10 digits"
            readOnly
            value={mobile}
          />
        </label>
        {sentTo ? (
          <label className={label} htmlFor="kiosk-guest-otp">
            OTP sent to {sentTo}
            <input
              autoComplete="one-time-code"
              className={cn(
                input,
                'font-mono tracking-[.4em]',
                field === 'otp' && 'border-ds-primary',
              )}
              id="kiosk-guest-otp"
              inputMode="none"
              onFocus={() => setField('otp')}
              onKeyDown={typed}
              readOnly
              value={otp}
            />
          </label>
        ) : (
          <button
            className="mt-auto flex h-16 items-center justify-center gap-2 rounded-2xl bg-ds-primary text-[20px] font-extrabold text-white transition-[transform,opacity] duration-100 active:scale-[0.98] disabled:opacity-40"
            disabled={!ready || busy}
            onClick={() => void send()}
            type="button"
          >
            {busy ? 'Sending…' : 'Send OTP'}
          </button>
        )}
      </div>
      <Keypad onPress={press} />
      {sentTo ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            className="h-12 text-[18px] font-bold text-ds-link"
            onClick={() => {
              setSentTo('');
              setOtp('');
              setField('mobile');
            }}
            type="button"
          >
            Change number
          </button>
          <button
            className="h-12 text-[18px] font-bold text-ds-link disabled:text-ds-text-3"
            disabled={wait > 0 || busy}
            onClick={() => void send()}
            type="button"
          >
            {wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}
          </button>
        </div>
      ) : null}
      {error ? (
        <p
          className="rounded-2xl bg-ds-status-bad-bg px-5 py-3 text-[17px] font-semibold text-ds-status-bad-fg"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <p className="text-[16px] text-ds-text-3">No phone with you? Please order at the counter.</p>
    </div>
  );
}

/** Who is paying, confirmed: Change starts their details again. */
function GuestCard({ guest, onChange }: Readonly<{ guest: KioskGuest; onChange: () => void }>) {
  return (
    <div className="flex items-center gap-4 rounded-[24px] bg-ds-status-ok-bg px-5 py-4 text-ds-status-ok-fg">
      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white/70">
        <UserRound aria-hidden="true" className="h-7 w-7" />
      </span>
      <p className="min-w-0 flex-1 text-[20px] font-bold">
        {guest.name}
        <span className="block text-[16px] font-medium">
          Mobile ******{guest.mobile.slice(-4)} · confirmed
          {guest.discountPercent ? ` · ${guest.discountPercent}% staff discount applied` : ''}
        </span>
      </p>
      <button
        className="h-12 shrink-0 rounded-full px-4 text-[18px] font-bold underline"
        onClick={onChange}
        type="button"
      >
        Change
      </button>
    </div>
  );
}

function Alert({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p
      className={cn(
        'rounded-[20px] bg-ds-status-bad-bg px-5 py-4 text-[18px] font-semibold text-ds-status-bad-fg',
        styles.rise,
      )}
      role="alert"
    >
      {children}
    </p>
  );
}

export type CheckoutStep = 'details' | 'order' | 'pay';

const checkoutSteps: Array<{ id: CheckoutStep; label: string }> = [
  { id: 'order', label: 'Your order' },
  { id: 'details', label: 'Your details' },
  { id: 'pay', label: 'Pay' },
];

/** Dishes to go with the order: not in it yet, the popular ones and other kinds first. */
function goesWellWith(items: readonly KioskMenuItem[], cart: readonly KioskCartLine[]) {
  const kinds = new Set(cart.map((line) => line.item.category?.id));
  const score = (item: KioskMenuItem) =>
    (item.isFeatured ? 2 : 0) + (kinds.has(item.category?.id) ? 0 : 1);

  return items
    .filter((item) => quantityOf(cart, item.id) === 0)
    .sort((a, b) => score(b) - score(a))
    .slice(0, 8);
}

/**
 * Checkout over the whole screen, in three steps: the order (with dishes that go with it), the
 * guest's name and mobile confirmed by OTP (whose sixth digit moves straight on), and paying by
 * UPI or card. A guest already confirmed (paying again after a cancelled try) skips the second.
 */
function CheckoutSheet({
  cart,
  error,
  guest,
  menuItems,
  onClose,
  onGuest,
  onPay,
  onQuantity,
  onStep,
  payWith,
  placing,
  restaurantId,
  step,
  token,
}: Readonly<{
  cart: KioskCartLine[];
  error: string;
  guest: KioskGuest | null;
  menuItems: readonly KioskMenuItem[];
  onClose: () => void;
  onGuest: (guest: KioskGuest | null) => void;
  onPay: (method: 'CARD' | 'UPI') => void;
  onQuantity: (item: KioskMenuItem, quantity: number) => void;
  onStep: (step: CheckoutStep) => void;
  payWith: Array<'CARD' | 'UPI'>;
  placing: 'CARD' | 'UPI' | undefined;
  restaurantId: string;
  step: CheckoutStep;
  token: string;
}>) {
  const totals = cartTotals(cart, guest?.discountPercent ?? 0);
  const at = checkoutSteps.findIndex((entry) => entry.id === step);
  const extras = goesWellWith(menuItems, cart);
  const ways = payWith.length > 1 ? 'UPI or card' : payWith[0] === 'CARD' ? 'card' : 'UPI';
  const discount =
    totals.discountTotal > 0 ? (
      <p className="flex justify-between text-[18px] font-semibold text-ds-status-ok-fg">
        <span>Staff discount</span>
        <span className="tabular-nums">−{formatRupees(totals.discountTotal)}</span>
      </p>
    ) : null;
  const toPay = (
    <p className="flex items-baseline justify-between gap-4 text-[28px] font-black">
      <span>To pay</span>
      <span className="tabular-nums">{formatRupees(totals.grandTotal)}</span>
    </p>
  );

  return (
    <div
      aria-label="Your order"
      aria-modal="true"
      className={cn('fixed inset-0 z-20 flex flex-col bg-[#f2f5fa]', styles.rise)}
      role="dialog"
    >
      <header className="flex shrink-0 items-center gap-4 bg-white px-5 py-4 shadow-[0_1px_0_rgba(15,23,42,.06)] sm:px-8">
        <button
          className="flex h-14 shrink-0 items-center gap-2 rounded-full bg-ds-subtle pl-4 pr-6 text-[18px] font-bold text-ds-text transition-transform duration-100 active:scale-95"
          onClick={step === 'order' ? onClose : () => onStep('order')}
          type="button"
        >
          <ArrowLeft aria-hidden="true" className="h-6 w-6" />
          {step === 'order' ? 'Back to menu' : 'Back'}
        </button>
        <ol aria-label="Checkout steps" className="ml-auto flex items-center gap-2 sm:gap-3">
          {checkoutSteps.map((entry, index) => (
            <li
              aria-current={index === at ? 'step' : undefined}
              className={cn(
                'flex items-center gap-2 text-[16px] font-bold',
                index === at ? 'text-ds-text' : index < at ? 'text-ds-link' : 'text-ds-text-3',
              )}
              key={entry.id}
            >
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1 w-5 rounded-full transition-colors duration-150 sm:w-9',
                    index <= at ? 'bg-ds-primary' : 'bg-ds-border',
                  )}
                />
              ) : null}
              <span
                className={cn(
                  'grid h-10 w-10 place-items-center rounded-full text-[17px] transition-colors duration-150',
                  index < at
                    ? 'bg-ds-primary text-white'
                    : index === at
                      ? 'bg-[#0e1a2b] text-white'
                      : 'bg-ds-subtle',
                )}
              >
                {index < at ? (
                  <Check aria-hidden="true" className="h-5 w-5" strokeWidth={3} />
                ) : (
                  index + 1
                )}
              </span>
              <span className="max-md:sr-only">{entry.label}</span>
            </li>
          ))}
        </ol>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {step === 'order' ? (
          <div
            className={cn(
              'mx-auto grid w-full max-w-[1100px] gap-6 px-5 py-7 sm:px-8',
              styles.rise,
            )}
          >
            <div className="flex items-end justify-between gap-4">
              <h2 className="text-[36px] font-black leading-none tracking-[-0.02em]">Your order</h2>
              <p className="text-[18px] font-semibold text-ds-text-3">
                {totals.itemCount} {totals.itemCount === 1 ? 'item' : 'items'}
              </p>
            </div>
            {error ? <Alert>{error}</Alert> : null}
            <ul className="grid gap-3">
              {cart.map(({ item, quantity }) => (
                <li
                  className="flex items-center gap-4 rounded-[24px] bg-white p-4 shadow-[0_12px_30px_-26px_rgba(14,26,43,.6)] ring-1 ring-black/5"
                  key={item.id}
                >
                  <ColourPlate className="h-20 w-20 text-[80px]" item={item} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[20px] font-extrabold leading-tight">{item.itemName}</p>
                    <p className="mt-1 text-[16px] font-medium text-ds-text-3">
                      {formatRupees(item.price)} each
                    </p>
                  </div>
                  <Stepper
                    label={item.itemName}
                    max={maxFor(item)}
                    onChange={(next) => onQuantity(item, next)}
                    quantity={quantity}
                  />
                  <span className="w-28 shrink-0 text-right text-[22px] font-black tabular-nums">
                    {formatRupees(item.price * quantity)}
                  </span>
                </li>
              ))}
            </ul>
            {extras.length > 0 ? (
              <section aria-label="Goes well with" className="grid gap-3">
                <h3 className="flex items-center gap-2 text-[22px] font-black">
                  <Sparkles aria-hidden="true" className="h-6 w-6 text-[#f59e0b]" />
                  Goes well with
                </h3>
                <ul className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
                  {extras.map((item) => (
                    <li
                      className="flex w-[250px] shrink-0 items-center gap-3 rounded-[22px] bg-white p-3 ring-1 ring-black/5"
                      key={item.id}
                    >
                      <ColourPlate className="h-16 w-16 text-[64px]" item={item} />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[16px] font-bold leading-tight">
                          {item.itemName}
                        </p>
                        <p className="mt-0.5 text-[17px] font-black tabular-nums text-ds-link">
                          {formatRupees(item.price)}
                        </p>
                      </div>
                      <button
                        aria-label={`Add ${item.itemName}`}
                        className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-ds-primary text-white shadow-[0_8px_18px_-8px_rgba(11,87,164,.8)] transition-transform duration-100 active:scale-90"
                        onClick={() => onQuantity(item, 1)}
                        type="button"
                      >
                        <Plus aria-hidden="true" className="h-6 w-6" strokeWidth={2.75} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null}

        {step === 'details' ? (
          <div
            className={cn(
              'mx-auto grid min-h-full w-full max-w-[720px] content-center gap-6 px-5 py-8 sm:px-8',
              styles.rise,
            )}
          >
            <div>
              <h2 className="text-[36px] font-black leading-none tracking-[-0.02em]">
                Your details
              </h2>
              <p className="mt-2 text-[18px] text-ds-text-3">
                We send an OTP to confirm your mobile. Your name and number go on the bill.
              </p>
            </div>
            <KioskSignIn
              onGuest={(next) => {
                onGuest(next);
                onStep('pay');
              }}
              restaurantId={restaurantId}
              token={token}
            />
          </div>
        ) : null}

        {step === 'pay' ? (
          <div
            className={cn(
              'mx-auto grid min-h-full w-full max-w-[780px] content-center gap-5 px-5 py-8 sm:px-8',
              styles.rise,
            )}
          >
            <h2 className="text-[36px] font-black leading-none tracking-[-0.02em]">
              How would you like to pay?
            </h2>
            {guest ? (
              <GuestCard
                guest={guest}
                onChange={() => {
                  onGuest(null);
                  onStep('details');
                }}
              />
            ) : null}
            <div className="grid gap-2 rounded-[24px] bg-white px-6 py-5 ring-1 ring-black/5">
              {discount}
              {toPay}
              <p className="text-[16px] font-medium text-ds-text-3">
                {totals.itemCount} {totals.itemCount === 1 ? 'item' : 'items'} · includes GST
              </p>
            </div>
            {error ? <Alert>{error}</Alert> : null}
            <div className={cn('grid gap-4', payWith.length > 1 && 'sm:grid-cols-2')}>
              {payWith.includes('UPI') ? (
                <PayChoice
                  busy={placing === 'UPI'}
                  disabled={placing !== undefined}
                  hint="Scan a QR with your phone"
                  icon={QrCode}
                  label="Pay by UPI"
                  onPay={() => onPay('UPI')}
                />
              ) : null}
              {payWith.includes('CARD') ? (
                <PayChoice
                  busy={placing === 'CARD'}
                  dark
                  disabled={placing !== undefined}
                  hint="Tap, insert or swipe on the machine"
                  icon={CreditCard}
                  label="Pay by card"
                  onPay={() => onPay('CARD')}
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {step === 'order' ? (
        <footer className="shrink-0 border-t border-ds-divider bg-white px-5 pb-[max(16px,env(safe-area-inset-bottom))] pt-4 sm:px-8">
          <div className="mx-auto flex w-full max-w-[1100px] items-center gap-6">
            {/* The amount sits in the middle of the bar, level with Continue. */}
            <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-x-6">
              <span className="col-start-1 text-[28px] font-black">To pay</span>
              <span className="col-start-2 row-span-3 row-start-1 text-[32px] font-black tabular-nums">
                {formatRupees(totals.grandTotal)}
              </span>
              <p className="col-start-1 text-[15px] font-medium text-ds-text-3">
                Includes GST. Pay here by {ways}; your order goes to the kitchen once it is paid.
              </p>
              {totals.discountTotal > 0 ? (
                <p className="col-start-1 text-[15px] font-semibold text-ds-status-ok-fg">
                  Staff discount −{formatRupees(totals.discountTotal)} taken off
                </p>
              ) : null}
            </div>
            <button
              className={cn(primaryAction, 'shrink-0 px-10')}
              onClick={() => onStep(guest ? 'pay' : 'details')}
              type="button"
            >
              Continue
              <ArrowRight aria-hidden="true" className="h-6 w-6" />
            </button>
          </div>
        </footer>
      ) : null}
    </div>
  );
}

/** One way to pay, as a big card: what it is, and what the guest does next. */
function PayChoice({
  busy,
  dark = false,
  disabled,
  hint,
  icon: Icon,
  label,
  onPay,
}: Readonly<{
  busy: boolean;
  dark?: boolean;
  /** Any payment is starting, this one or the other. */
  disabled: boolean;
  hint: string;
  icon: LucideIcon;
  label: string;
  onPay: () => void;
}>) {
  return (
    <button
      aria-label={label}
      className={cn(
        'relative flex min-h-[180px] flex-col justify-between gap-5 rounded-[28px] p-6 text-left text-white shadow-[0_24px_48px_-28px_rgba(14,26,43,.8)] transition-transform duration-100 active:scale-[0.98] disabled:opacity-60',
        dark ? 'bg-[#0e1a2b]' : 'bg-ds-primary',
      )}
      disabled={disabled}
      onClick={onPay}
      type="button"
    >
      <span className="grid h-16 w-16 place-items-center rounded-2xl bg-white/15">
        <Icon aria-hidden="true" className="h-9 w-9" />
      </span>
      <ArrowRight aria-hidden="true" className="absolute right-6 top-6 h-8 w-8 opacity-70" />
      <span>
        <span className="block text-[28px] font-black leading-tight">{label}</span>
        <span className="mt-1 flex items-center gap-2 text-[17px] font-medium text-white/75">
          {busy ? <LoaderCircle aria-hidden="true" className="h-5 w-5 animate-spin" /> : null}
          {busy ? 'Starting…' : hint}
        </span>
      </span>
    </button>
  );
}

/**
 * The kiosk's menu, after the big chains' kiosks: a slim bar with the question and the time, the
 * category rail down the left, and big dish cards, each with its own Add (then a stepper right on
 * the card). One floating bar shows the order so far and goes on to checkout.
 */
export function KioskMenuScreen({
  cart,
  error,
  guest,
  menu,
  onGuest,
  onPay,
  onQuantity,
  onStartOver,
  placing,
  restaurantId,
  token,
}: Readonly<{
  cart: KioskCartLine[];
  error: string;
  guest: KioskGuest | null;
  menu: KioskMenu;
  onGuest: (guest: KioskGuest | null) => void;
  onPay: (method: 'CARD' | 'UPI') => void;
  onQuantity: (item: KioskMenuItem, quantity: number) => void;
  onStartOver: () => void;
  placing: 'CARD' | 'UPI' | undefined;
  restaurantId: string;
  token: string;
}>) {
  const clock = useClock();
  const [category, setCategory] = useState<string | null>(null);
  const [filter, setFilter] = useState<KioskFilter>('all');
  const [sort, setSort] = useState<KioskSort>('menu');
  const [open, setOpen] = useState<KioskMenuItem | null>(null);
  const [step, setStep] = useState<CheckoutStep | null>(null);
  const bag = useRef<HTMLSpanElement>(null);
  const categories = categoriesOf(menu.items);
  const tones = categoryTones(categories.map((entry) => entry.id));
  const toneOf = (id: string | undefined) => tones.get(id ?? '') ?? categoryTone(id);
  const items = visibleItems(menu.items, { category, filter, sort });
  const totals = cartTotals(cart, guest?.discountPercent ?? 0);
  const hasFeatured = menu.items.some((item) => item.isFeatured);
  const heading =
    category === null
      ? 'All dishes'
      : (categories.find((entry) => entry.id === category)?.name ?? 'Dishes');
  const SortIcon = sort === 'high' ? ArrowDownUp : ArrowUpDown;
  const chips: Array<{ icon?: ReactNode; label: string; value: KioskFilter }> = [
    { label: 'All', value: 'all' },
    ...(hasFeatured
      ? [
          {
            icon: <Sparkles aria-hidden="true" className="h-4 w-4" />,
            label: 'Featured',
            value: 'featured' as const,
          },
        ]
      : []),
    { icon: <Leaf aria-hidden="true" className="h-4 w-4" />, label: 'Veg', value: 'veg' },
  ];
  const empty = cart.length === 0;

  // A payment that did not go through comes back to checkout, to try again.
  useEffect(() => {
    if (error) setStep(guest ? 'pay' : 'order');
  }, [error, guest]);
  // An order emptied (its last dish taken off, or off the menu) closes checkout for good.
  useEffect(() => {
    if (empty) setStep(null);
  }, [empty]);

  return (
    <ToneContext.Provider value={toneOf}>
      <div className="flex h-full flex-col bg-[#f2f5fa]">
        <header className="relative z-10 flex shrink-0 items-center gap-4 bg-white px-5 py-3.5 shadow-[0_1px_0_rgba(15,23,42,.06),0_12px_30px_-26px_rgba(14,26,43,.4)] sm:px-7">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-ds-primary text-white shadow-[0_10px_24px_-12px_rgba(11,87,164,.9)]">
            <UtensilsCrossed aria-hidden="true" className="h-7 w-7" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold text-ds-text-3">
              {menu.restaurantName} · {menu.locationName}
            </p>
            <h1 className="truncate text-[clamp(22px,2.6vw,30px)] font-black leading-tight tracking-[-0.02em]">
              What would you like today?
            </h1>
          </div>
          <span className="ml-auto hidden shrink-0 text-right leading-tight sm:block">
            <span className="block text-[20px] font-black tabular-nums">{clock.time}</span>
            <span className="block text-[14px] font-semibold text-ds-text-3">{clock.day}</span>
          </span>
          <button
            className="flex h-14 shrink-0 items-center gap-2 rounded-full border-2 border-ds-border px-5 text-[17px] font-bold text-ds-text-2 transition-transform duration-100 active:scale-95 max-sm:ml-auto"
            onClick={onStartOver}
            type="button"
          >
            <RotateCcw aria-hidden="true" className="h-5 w-5" />
            Start over
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="Categories"
            className="flex w-[124px] shrink-0 flex-col gap-1.5 overflow-y-auto bg-white px-2.5 pb-[120px] pt-4 sm:w-[140px]"
          >
            {[
              { count: menu.items.length, id: null as string | null, name: 'All' },
              ...categories,
            ].map((entry) => {
              const active = category === entry.id;

              return (
                <button
                  aria-pressed={active}
                  className={cn(
                    'relative flex flex-col items-center gap-2 rounded-[20px] px-2 py-3 text-center text-[15px] font-bold leading-tight transition-colors duration-150',
                    active ? 'bg-ds-primary-soft text-ds-link' : 'text-ds-text-2',
                  )}
                  key={entry.id ?? 'all'}
                  onClick={() => setCategory(entry.id)}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute left-0 top-1/2 h-12 w-1.5 -translate-y-1/2 origin-left rounded-r-full bg-ds-primary transition-transform duration-150',
                      active ? 'scale-x-100' : 'scale-x-0',
                    )}
                  />
                  <span
                    className={cn(
                      'grid h-16 w-16 place-items-center rounded-full bg-linear-to-br shadow-[0_10px_20px_-12px_rgba(0,0,0,.55)] transition-transform duration-150',
                      toneOf(entry.id ?? undefined),
                      active && 'scale-110',
                    )}
                  >
                    <FoodPic
                      className="text-[34px] drop-shadow-[0_4px_5px_rgba(0,0,0,.25)]"
                      item={{ category: null, itemName: entry.id === null ? 'All' : entry.name }}
                    />
                  </span>
                  <span className="line-clamp-2">{entry.name}</span>
                </button>
              );
            })}
          </nav>

          <section aria-label="Dishes" className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-end gap-3 px-5 pb-3 pt-5 sm:px-7">
              <div className="mr-auto">
                <h2 className="text-[clamp(26px,3vw,38px)] font-black leading-none tracking-[-0.02em]">
                  {heading}
                </h2>
                <p className="mt-1.5 text-[16px] font-semibold text-ds-text-3">
                  {items.length} {items.length === 1 ? 'dish' : 'dishes'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {chips.map((chip) => (
                  <button
                    aria-pressed={filter === chip.value}
                    className={cn(
                      'flex h-12 items-center gap-1.5 rounded-full px-5 text-[16px] font-bold transition-colors duration-150',
                      filter === chip.value
                        ? 'bg-[#0e1a2b] text-white'
                        : 'bg-white text-ds-text-2 ring-1 ring-black/10',
                    )}
                    key={chip.value}
                    onClick={() => setFilter(chip.value)}
                    type="button"
                  >
                    {chip.icon}
                    {chip.label}
                  </button>
                ))}
                <button
                  aria-label={
                    sort === 'menu'
                      ? 'Sort by price, low to high'
                      : sort === 'low'
                        ? 'Sort by price, high to low'
                        : 'Back to menu order'
                  }
                  className={cn(
                    'flex h-12 items-center gap-1.5 rounded-full px-4 text-[15px] font-bold transition-colors duration-150',
                    sort === 'menu'
                      ? 'bg-white text-ds-text-2 ring-1 ring-black/10'
                      : 'bg-ds-primary-soft text-ds-link',
                  )}
                  onClick={() => setSort(nextSort(sort))}
                  type="button"
                >
                  <SortIcon aria-hidden="true" className="h-5 w-5" />
                  {sort === 'menu' ? 'Price' : sort === 'low' ? 'Price ↑' : 'Price ↓'}
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[140px] pt-1 sm:px-7">
              {items.length === 0 ? (
                <p className="py-16 text-center text-[19px] font-semibold text-ds-text-3">
                  Nothing here right now. Try another category.
                </p>
              ) : (
                <ul
                  className={cn(
                    'grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-4',
                    styles.rise,
                  )}
                  key={`${category}-${filter}-${sort}`}
                >
                  {items.map((item) => (
                    <DishCard
                      item={item}
                      key={item.id}
                      onAdd={(picture) => {
                        onQuantity(item, 1);
                        flyToBag(
                          picture,
                          bag.current,
                          foodEmoji(item.itemName, item.category?.categoryName),
                        );
                      }}
                      onOpen={() => setOpen(item)}
                      onQuantity={(next) => onQuantity(item, next)}
                      quantity={quantityOf(cart, item.id)}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>

        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-10 px-4 pb-[max(16px,env(safe-area-inset-bottom))] sm:px-6">
          <button
            className="pointer-events-auto mx-auto flex w-full max-w-[1080px] items-center gap-4 rounded-[28px] bg-[#0e1a2b] p-2.5 pl-3 text-left text-white shadow-[0_24px_60px_-20px_rgba(14,26,43,.75)] transition-transform duration-100 active:scale-[0.99]"
            disabled={empty}
            onClick={() => setStep('order')}
            type="button"
          >
            <span
              className="relative grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-white/10"
              ref={bag}
            >
              <ShoppingBag aria-hidden="true" className="h-7 w-7" />
              {empty ? null : (
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute -right-2 -top-2 grid h-7 min-w-7 place-items-center rounded-full bg-[#ffc43d] px-1.5 text-[15px] font-black text-[#0e1a2b]',
                    styles.pop,
                  )}
                  key={totals.itemCount}
                >
                  {totals.itemCount}
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold text-white/65">
                Your order
                {empty ? '' : ` · ${totals.itemCount} ${totals.itemCount === 1 ? 'item' : 'items'}`}
              </span>
              <span className="block truncate text-[24px] font-black tabular-nums">
                {empty ? 'Tap Add on a dish' : formatRupees(totals.grandTotal)}
              </span>
            </span>
            <span
              className={cn(
                'flex h-16 shrink-0 items-center gap-3 rounded-[22px] px-8 text-[21px] font-extrabold transition-colors duration-150',
                empty ? 'bg-white/10 text-white/40' : 'bg-ds-primary text-white',
              )}
            >
              Checkout
              <ArrowRight aria-hidden="true" className="h-6 w-6" />
            </span>
          </button>
        </div>

        {open ? (
          <ItemSheet
            initial={quantityOf(cart, open.id)}
            item={open}
            key={open.id}
            onClose={() => setOpen(null)}
            onSave={(quantity) => onQuantity(open, quantity)}
          />
        ) : null}
        {step && !empty ? (
          <CheckoutSheet
            cart={cart}
            error={error}
            guest={guest}
            menuItems={menu.items}
            onClose={() => setStep(null)}
            onGuest={onGuest}
            onPay={onPay}
            onQuantity={onQuantity}
            onStep={setStep}
            payWith={menu.payWith}
            placing={placing}
            restaurantId={restaurantId}
            step={step}
            token={token}
          />
        ) : null}
      </div>
    </ToneContext.Provider>
  );
}
