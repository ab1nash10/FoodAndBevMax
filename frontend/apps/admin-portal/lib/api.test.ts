import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type * as ApiClient from '@aahar/api-client';

// The server spends a refresh token once (auth-service): a second refresh with the same token is
// refused. Several tabs waking together must therefore take turns, the later ones using the pair
// the first one stored, rather than each sending the spent token and signing out.
const refresh = vi.hoisted(() => vi.fn());

vi.mock('@aahar/api-client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  createAuthApi: () => ({ refresh }),
}));

beforeEach(() => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (name: string) => store.get(name) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (name: string) => void store.delete(name),
    setItem: (name: string, value: string) => void store.set(name, value),
  };
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
    localStorage: storage,
    location: { pathname: '/fandb/dashboard' },
    sessionStorage: storage,
  });
  refresh.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One tab: its own copy of the module (its own in-tab promise), the browser's shared storage. */
async function openTab() {
  vi.resetModules();
  return await import('./api');
}

test('two tabs renewing at once: the server is asked once, and both carry on signed in', async () => {
  const first = await openTab();
  const second = await openTab();
  (await import('./auth-storage')).saveStoredAuth({ accessToken: 'a1', refreshToken: 'r1' });

  let spent = false;
  refresh.mockImplementation(async ({ refreshToken }: { refreshToken: string }) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (refreshToken !== 'r1' || spent) throw new Error('Invalid refresh token');
    spent = true;
    return { data: { accessToken: 'a2', refreshToken: 'r2' } };
  });

  const tokens = await Promise.all([first.refreshStoredSession(), second.refreshStoredSession()]);

  assert.deepEqual(tokens, ['a2', 'a2']);
  assert.equal(refresh.mock.calls.length, 1);
});

test('every POS screen sends the till key, the tiles’ own address included; no other screen does', async () => {
  const { TILL_KEY_STORAGE_KEY } = await import('./auth-storage');
  window.localStorage.setItem(TILL_KEY_STORAGE_KEY, 'till_k');
  let sent: string | null = null;
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    sent = new Headers(init.headers).get('X-Till-Key');
    return Promise.resolve(new Response('{"data":null}', { status: 200 }));
  });
  // The API client takes fetch as it is made, so the stub comes first.
  const { organizationApi } = await openTab();
  const sentFrom = async (pathname: string) => {
    window.location.pathname = pathname;
    await organizationApi.getPosBill('bill-1');
    return sent;
  };

  assert.equal(await sentFrom('/fandb/pos/history'), 'till_k');
  // Bill history was open at this address, and its Print was refused (2026-12-29).
  assert.equal(await sentFrom('/fandb/pos'), 'till_k');
  assert.equal(await sentFrom('/fandb/masters/pos'), null);
  assert.equal(await sentFrom('/fandb/dashboard'), null);
});
