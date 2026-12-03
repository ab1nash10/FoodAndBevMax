import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClientError, createApiClient } from './http';

/** A fetcher that answers with the given statuses in turn (0 = the connection drops). */
function backend(...statuses: number[]) {
  const calls: string[] = [];
  const fetcher = (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init?.method ?? 'GET');
    const status = statuses[Math.min(calls.length, statuses.length) - 1] ?? 200;

    if (status === 0) {
      return Promise.reject(new TypeError('Failed to fetch'));
    }

    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { ok: true } : { message: 'Down' }), {
        headers: { 'Content-Type': 'application/json' },
        status,
      }),
    );
  };

  return { calls, client: createApiClient({ baseUrl: 'http://api', fetcher }) };
}

void test('a read rides out a restart: 503 or a dropped connection is retried', async () => {
  const { calls, client } = backend(503, 0, 200);

  assert.deepEqual(await client.request('/items'), { ok: true });
  assert.equal(calls.length, 3);
});

void test('a read that keeps failing gives up after three tries with the error', async () => {
  const { calls, client } = backend(502, 502, 502, 200);

  await assert.rejects(
    client.request('/items'),
    (error: unknown) => error instanceof ApiClientError && error.status === 502,
  );
  assert.equal(calls.length, 3);
});

void test('a write is never retried: a second POST could place an order twice', async () => {
  const { calls, client } = backend(503, 200);

  await assert.rejects(client.request('/orders', { body: {}, method: 'POST' }), ApiClientError);
  assert.deepEqual(calls, ['POST']);
});

void test('a payment provider’s refusal (502 with our message) reaches the cashier; a crash does not', async () => {
  const answer = (status: number, message: string) =>
    createApiClient({
      baseUrl: 'http://api',
      fetcher: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message, requestId: 'req-1' }), {
            headers: { 'Content-Type': 'application/json' },
            status,
          }),
        ),
    });
  const messageOf = (client: ReturnType<typeof answer>) =>
    client.request('/pos/online-payments', { body: {}, method: 'POST' }).then(
      () => '',
      (error: unknown) => (error instanceof ApiClientError ? error.message : String(error)),
    );

  assert.match(
    await messageOf(answer(502, 'Pine Labs refused it: ERROR')),
    /^Pine Labs refused it: ERROR/,
  );
  assert.match(
    await messageOf(answer(500, 'Cannot read properties of undefined')),
    /^Something went wrong/,
  );
});

void test('a refusal says why: the server’s own words for 403 and 429, plain text otherwise', async () => {
  const answer = (status: number, message: string) =>
    createApiClient({
      baseUrl: 'http://api',
      fetcher: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message }), {
            headers: { 'Content-Type': 'application/json' },
            status,
          }),
        ),
    })
      .request('/auth/send-otp', { body: {}, method: 'POST' })
      .then(
        () => '',
        (error: unknown) => (error instanceof ApiClientError ? error.message : String(error)),
      );

  assert.equal(
    await answer(403, 'Only a Super Admin can change Super Admin access'),
    'Only a Super Admin can change Super Admin access',
  );
  assert.equal(
    await answer(429, 'Please wait 30 seconds before requesting another OTP'),
    'Please wait 30 seconds before requesting another OTP',
  );
  // The framework's bare refusals mean nothing to a user.
  assert.equal(
    await answer(403, 'Forbidden resource'),
    'You do not have permission to perform this action.',
  );
  assert.equal(
    await answer(429, 'ThrottlerException: Too Many Requests'),
    'Too many attempts. Please try again after some time.',
  );
  assert.match(
    await createApiClient({
      baseUrl: 'http://api',
      fetcher: () => Promise.reject(new TypeError('Failed to fetch')),
    })
      .request('/x', { body: {}, method: 'POST' })
      .then(
        () => '',
        (error: unknown) => (error instanceof ApiClientError ? error.message : String(error)),
      ),
    /^Unable to connect to F&B services/,
  );
});

void test('other errors are not retried', async () => {
  const { calls, client } = backend(500, 200);

  await assert.rejects(client.request('/items'), ApiClientError);
  assert.equal(calls.length, 1);
});
