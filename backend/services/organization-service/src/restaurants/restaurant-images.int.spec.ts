// A restaurant's uploaded picture (2026-12-29): stored by the API and served to anyone, guests on
// the QR menu included; only those who may edit restaurants upload one.
//
// Runs only with DATABASE_URL_TEST.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  firstOf,
  run,
  startHarness,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('picture'),
]);

describe.skipIf(!databaseUrl)('restaurant pictures (integration)', { timeout: 30_000 }, () => {
  let h: Harness;
  const upload = async (bytes: Uint8Array | null, token: string | null = h.token) => {
    const body = new FormData();
    if (bytes)
      body.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'a.png');
    const response = await fetch(`${h.baseUrl}/restaurants/images`, {
      body,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      method: 'POST',
    });
    return { body: (await response.json()) as Body, status: response.status };
  };

  beforeAll(async () => {
    h = await startHarness();
  }, 60_000);
  afterAll(() => h?.app.close());

  it('keeps an upload, saves its address on a restaurant and serves it with no sign-in', async () => {
    const saved = await upload(png);
    expect(saved.status).toBe(201);
    const { url } = saved.body.data as { url: string };
    expect(url).toMatch(/^\/api\/v1\/restaurants\/images\/[0-9a-f-]{36}\.png$/);

    const kitchen = firstOf((await h.ok('GET', '/kitchens?limit=1&isActive=true')).items as Body[]);
    const restaurant = await h.ok('POST', '/restaurants', {
      hospitalId: kitchen.hospitalId,
      restaurantName: `Int Picture ${run}`,
      thumbnailUrl: url,
    });
    expect(restaurant.thumbnailUrl).toBe(url);

    const shown = await fetch(`${h.baseUrl}${url.replace('/api/v1', '')}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get('content-type')).toBe('image/png');
    expect(shown.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await shown.arrayBuffer()).equals(png)).toBe(true);
  });

  it('refuses no sign-in, no file, a file that is no picture, and one over 5 MB', async () => {
    expect((await upload(png, null)).status).toBe(401);
    expect((await upload(null)).status).toBe(400);
    expect((await upload(Buffer.from('<svg onload=alert(1)>'))).status).toBe(400);
    expect((await upload(Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
    for (const name of ['nope', '0b8f6a2e-6f0c-4b52-9a51-0f6a3c1d2e4b.png']) {
      expect((await fetch(`${h.baseUrl}/restaurants/images/${name}`)).status).toBe(404);
    }
  });
});
