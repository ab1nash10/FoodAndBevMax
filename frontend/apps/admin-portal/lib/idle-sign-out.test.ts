import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import {
  idleTooLong,
  LAST_ACTIVITY_KEY,
  watchIdle,
  IDLE_LIMIT_MS,
  keepsSessionWhileIdle,
} from './idle-sign-out';

// Counted in eighths of the limit (it was the idle limit; 1 hour since 2026-12-23).
const HOUR = IDLE_LIMIT_MS / 8;

/** A window with listeners, a shared localStorage and a hand-driven interval. */
function fakeWindow(storage = new Map<string, string>()) {
  const listeners = new Map<string, Set<() => void>>();
  const on = (type: string, listener: () => void) =>
    listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
  const off = (type: string, listener: () => void) => listeners.get(type)?.delete(listener);
  let tick: (() => void) | null = null;
  const win = {
    addEventListener: on,
    clearInterval: () => (tick = null),
    document: { addEventListener: on, removeEventListener: off },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    },
    now: 0,
    removeEventListener: off,
    setInterval: (callback: () => void) => ((tick = callback), 1),
  };

  return {
    fire: (type: string) => listeners.get(type)?.forEach((listener) => listener()),
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    storage,
    tick: () => tick?.(),
    win,
  };
}

function watch(fake: ReturnType<typeof fakeWindow>) {
  let signedOut = 0;
  const stop = watchIdle(() => (signedOut += 1), {
    now: () => fake.win.now,
    win: fake.win,
  });
  return { signedOut: () => signedOut, stop };
}

test('signs out once the idle limit pass with no mouse, keyboard or touch, and not before', () => {
  const fake = fakeWindow();
  const { signedOut } = watch(fake);

  fake.win.now = 8 * HOUR - 60_000;
  fake.tick();
  assert.equal(signedOut(), 0, '7 h 59 min idle: still signed in');

  fake.win.now = 8 * HOUR;
  fake.tick();
  assert.equal(signedOut(), 1, 'the idle limit idle: signed out');
  assert.equal(fake.listenerCount(), 0, 'and it stops watching');
});

test('any input restarts the the idle limit; the background session check does not count', () => {
  const fake = fakeWindow();
  const { signedOut } = watch(fake);

  fake.win.now = 7 * HOUR;
  fake.fire('keydown');
  fake.win.now = 14 * HOUR;
  fake.tick();
  assert.equal(signedOut(), 0, 'typed at 7 h, so 7 h idle at 14 h');

  fake.win.now = 15 * HOUR;
  fake.tick();
  assert.equal(signedOut(), 1);
});

test('input in another tab of the browser counts for this one too', () => {
  const fake = fakeWindow();
  const { signedOut } = watch(fake);

  // The other tab writes the same localStorage entry.
  fake.win.now = 6 * HOUR;
  fake.storage.set(LAST_ACTIVITY_KEY, String(6 * HOUR));
  fake.win.now = 9 * HOUR;
  fake.tick();
  assert.equal(signedOut(), 0);
});

test('a computer that slept past the idle limit signs out as soon as the tab is back', () => {
  const fake = fakeWindow();
  const { signedOut } = watch(fake);

  fake.win.now = 10 * HOUR;
  fake.fire('visibilitychange');
  assert.equal(signedOut(), 1);
});

test('an idle user who may stay (an open shift) is kept, asked again each check', async () => {
  const fake = fakeWindow();
  let signedOut = 0;
  let answer: () => Promise<boolean> = () => Promise.resolve(true);
  watchIdle(() => (signedOut += 1), {
    mayStay: () => answer(),
    now: () => fake.win.now,
    win: fake.win,
  });
  const tick = async () => {
    fake.tick();
    await new Promise((resolve) => setTimeout(resolve));
  };

  fake.win.now = 20 * HOUR;
  await tick();
  assert.equal(signedOut, 0, 'their shift is open');

  answer = () => Promise.reject(new Error('Failed to fetch'));
  await tick();
  assert.equal(signedOut, 0, 'not known: asked again a minute later');

  answer = () => Promise.resolve(false);
  await tick();
  assert.equal(signedOut, 1, 'the shift has ended');
});

test('a browser opened again after the idle limit is idle too long; a new session is not', () => {
  const storage = fakeWindow().win.localStorage;
  assert.equal(idleTooLong(storage, 9 * HOUR), false, 'nothing recorded yet: not idle');

  storage.setItem(LAST_ACTIVITY_KEY, String(HOUR));
  assert.equal(idleTooLong(storage, 8 * HOUR), false);
  assert.equal(idleTooLong(storage, 9 * HOUR), true);
});

test('the limit is 1 hour (the user, 2026-12-23)', () => {
  assert.equal(IDLE_LIMIT_MS, 3_600_000);
});

test('operators (POS, Delivery, Kitchen) keep their session; every other role times out', () => {
  assert.equal(keepsSessionWhileIdle(['POS Operator']), true);
  assert.equal(keepsSessionWhileIdle(['Delivery Operator']), true);
  assert.equal(keepsSessionWhileIdle(['Kitchen Operator']), true);
  assert.equal(keepsSessionWhileIdle(['Super Admin']), false);
  assert.equal(keepsSessionWhileIdle(['Kitchen Supervisor', 'Store Supervisor']), false);
  assert.equal(keepsSessionWhileIdle([]), false);
});
