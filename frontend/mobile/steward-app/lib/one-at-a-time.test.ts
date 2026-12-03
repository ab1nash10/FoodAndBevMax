import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneAtATime } from './one-at-a-time.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

// The order list is checked every 5 s and again after each tap. Two checks at once rang "ready"
// twice; a check asked for meanwhile (just after Delivered) must still run, after this one.
test('checks never overlap, and one asked for meanwhile runs once more afterwards', async () => {
  let running = 0;
  let most = 0;
  let runs = 0;
  const check = oneAtATime(async () => {
    running += 1;
    most = Math.max(most, running);
    runs += 1;
    await tick();
    running -= 1;
  });

  // The poll's check, then Delivered's, then the next poll's, all while the first is out.
  await Promise.all([check(), check(), check()]);

  assert.equal(most, 1, 'never two at once');
  assert.equal(runs, 2, 'the first, then one more for everything asked meanwhile');

  await check();
  assert.equal(runs, 3, 'a check asked for later runs as usual');
});

test('a failed check does not stop the next one', async () => {
  let runs = 0;
  const check = oneAtATime(async () => {
    runs += 1;
    if (runs === 1) throw new Error('offline');
  });

  await assert.rejects(check());
  await check();
  assert.equal(runs, 2);
});
