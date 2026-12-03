// "Delivered" is held a few seconds for Undo, then sent. Kept here, outside the screens, so
// signing out can send it first, while the sign-in is still good.
let held: { send: () => Promise<void>; timer: ReturnType<typeof setTimeout> } | null = null;
// The last one sent, until it is done: sign-out waits for it too.
let sending: Promise<void> = Promise.resolve();

/** Holds this delivery for `ms`, then sends it; one already held goes now. */
export function hold(send: () => Promise<void>, ms: number) {
  void sendHeld();
  held = { send, timer: setTimeout(() => void sendHeld(), ms) };
}

/** Sends the held delivery at once; settles when it (or one already on its way) is done. */
export function sendHeld(): Promise<void> {
  const waiting = held;
  if (waiting) {
    held = null;
    clearTimeout(waiting.timer);
    sending = waiting.send().catch(() => undefined);
  }
  return sending;
}

/** Undo: the held delivery is never sent. */
export function undoHeld() {
  if (held) clearTimeout(held.timer);
  held = null;
}
