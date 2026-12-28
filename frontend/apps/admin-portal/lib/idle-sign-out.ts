/**
 * Signing out after an hour without activity (the user, 2026-12-23; 8 hours from 2026-11-23).
 * Operators (POS, Delivery, Kitchen) are never signed out for being idle: their session lasts
 * until they log out or end their shift (keepsSessionWhileIdle). Nor is anyone else while a POS
 * shift of theirs is open (the user, 2026-12-24).
 * Activity is the person at the screen (mouse, keyboard, touch, wheel), never the portal's own
 * background requests. The time of the last input sits in localStorage, so every tab of the
 * browser shares it (and a browser opened again after the limit reads it before anything shows).
 */
export const IDLE_LIMIT_MS = 60 * 60 * 1000;

/** The operator roles, whose sign-in lasts until they log out or end their shift. */
export const OPERATOR_ROLES = ['POS Operator', 'Delivery Operator', 'Kitchen Operator'];

export function keepsSessionWhileIdle(roles: readonly string[]): boolean {
  return roles.some((role) => OPERATOR_ROLES.includes(role));
}
export const LAST_ACTIVITY_KEY = 'aahar.last-activity';
/** How often an open tab looks at the clock. */
const CHECK_EVERY_MS = 60_000;
/** Mouse moves come many a second: write the time at most this often. */
const WRITE_EVERY_MS = 30_000;
const INPUTS = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const;

type ActivityStore = Pick<Storage, 'getItem' | 'setItem'>;

interface Listeners {
  addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;
}

/** The parts of `window` used here (a test passes a fake). */
interface WatchedWindow extends Listeners {
  clearInterval(id: number): void;
  document: Listeners;
  localStorage: ActivityStore;
  setInterval(callback: () => void, ms: number): number;
}

/** The browser's last input was the idle limit or more ago. Nothing recorded yet is not idle. */
export function idleTooLong(storage: ActivityStore, now: number): boolean {
  const last = storage.getItem(LAST_ACTIVITY_KEY);

  return last !== null && now - Number(last) >= IDLE_LIMIT_MS;
}

/**
 * Calls `onIdle` once the idle limit passes with no input in any tab, checking every minute and whenever
 * the tab comes back (a computer that slept). `mayStay` is asked first, at each check while idle:
 * true, or no answer, keeps them signed in until the next one. Returns the unsubscribe; it
 * unsubscribes itself before calling `onIdle`.
 */
export function watchIdle(
  onIdle: () => void,
  {
    mayStay,
    now = Date.now,
    win = window,
  }: { mayStay?: () => Promise<boolean>; now?: () => number; win?: WatchedWindow } = {},
): () => void {
  const storage = win.localStorage;
  let asking = false;
  let stopped = false;
  let lastWrite = Number.NEGATIVE_INFINITY;
  const record = () => {
    lastWrite = now();
    storage.setItem(LAST_ACTIVITY_KEY, String(lastWrite));
  };
  const onInput = () => {
    if (now() - lastWrite >= WRITE_EVERY_MS) record();
  };
  const signOutIfIdle = () => {
    if (!stopped && idleTooLong(storage, now())) {
      stop();
      onIdle();
    }
  };
  const check = () => {
    if (!mayStay) {
      signOutIfIdle();
    } else if (!asking && idleTooLong(storage, now())) {
      asking = true;
      void mayStay()
        .catch(() => true)
        .then((stays) => {
          asking = false;
          if (!stays) signOutIfIdle();
        });
    }
  };
  const timer = win.setInterval(check, CHECK_EVERY_MS);
  const stop = () => {
    stopped = true;
    win.clearInterval(timer);
    for (const type of INPUTS) win.removeEventListener(type, onInput, { capture: true });
    win.removeEventListener('focus', check);
    win.document.removeEventListener('visibilitychange', check);
  };

  for (const type of INPUTS) win.addEventListener(type, onInput, { capture: true, passive: true });
  win.addEventListener('focus', check);
  win.document.addEventListener('visibilitychange', check);
  if (storage.getItem(LAST_ACTIVITY_KEY) === null) record();
  check();

  return stop;
}
