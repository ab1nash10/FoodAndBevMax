import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hold, sendHeld, undoHeld } from './held-delivery.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Sign-out awaits sendHeld() before it clears the sign-in: the delivery tapped a moment ago must
// reach the server while the steward is still signed in.
test('sending the held delivery finishes before whatever waits on it, once', async () => {
  let signedIn = true;
  const sent: boolean[] = [];
  hold(async () => {
    await tick();
    sent.push(signedIn);
  }, 5_000);

  await sendHeld(); // As sign-out does…
  signedIn = false; // …then clears the sign-in.

  assert.deepEqual(sent, [true]);
  await sendHeld();
  assert.deepEqual(sent, [true]);
});

test('a delivery already on its way is waited for too (Sign out tapped as the 5 s ran out)', async () => {
  let done = false;
  hold(async () => {
    await tick();
    await tick();
    done = true;
  }, 5_000);
  void sendHeld(); // The undo time ran out.

  await sendHeld(); // Sign out.

  assert.equal(done, true);
});

test('Undo drops the held delivery: nothing is sent', async () => {
  let sent = 0;
  hold(async () => {
    sent += 1;
  }, 5_000);

  undoHeld();
  await sendHeld();

  assert.equal(sent, 0);
});

test('a failed send never stops sign-out', async () => {
  hold(() => Promise.reject(new Error('offline')), 5_000);

  await sendHeld();
});
