import assert from 'node:assert/strict';
import { test } from 'node:test';
import { timedFetch } from './timed-fetch.ts';

test('a request with no answer fails after the limit, instead of waiting for ever', async () => {
  // Like a phone whose link to the F&B computer went quiet: the request is never answered.
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  const started = Date.now();

  await assert.rejects(timedFetch('http://localhost:4003/x', {}, 50));
  assert.ok(Date.now() - started < 1_000);
});

test('an answer in time comes back as it is', async () => {
  const answer = new Response('{}');
  globalThis.fetch = () => Promise.resolve(answer);

  assert.equal(await timedFetch('http://localhost:4003/x', {}, 50), answer);
});
