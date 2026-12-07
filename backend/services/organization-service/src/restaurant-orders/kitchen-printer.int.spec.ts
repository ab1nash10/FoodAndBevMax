// The kitchen printer over HTTP (the user, 2026-12-04): a restaurant's secret link, and the feed
// a browser beside the kitchen's network printer reads to print each new order's KOT.
//
// Runs only with DATABASE_URL_TEST. Every record is named with `run`.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  databaseUrl,
  firstOf,
  run,
  startHarness,
  type Body,
  type Harness,
} from '../testing/int-harness.js';

describe.skipIf(!databaseUrl)('kitchen printer (integration)', { timeout: 30_000 }, () => {
  let h: Harness;
  let restaurantId = '';
  let orderKey = '';

  /** POST /orders with the restaurant's order key, as a kiosk or QR app sends one. */
  async function push(body: Body) {
    const response = await fetch(`${h.baseUrl}/orders`, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-order-key': orderKey },
      method: 'POST',
    });
    expect(response.status).toBeLessThan(300);
  }

  const tickets = (query: string, id = restaurantId) =>
    h.api('GET', `/kitchen-printer/${id}${query}`, undefined, '');

  beforeAll(async () => {
    h = await startHarness();
    const kitchen = firstOf(
      (await h.ok('GET', '/kitchens?limit=1&isActive=true&sortBy=createdAt&sortOrder=asc'))
        .items as Body[],
    );
    restaurantId = (
      await h.ok('POST', '/restaurants', {
        hospitalId: kitchen.hospitalId,
        open24x7: true,
        restaurantName: `Int Kitchen Printer ${run}`,
      })
    ).id as string;
    orderKey = (await h.ok('POST', `/restaurants/${restaurantId}/order-key`)).apiKey as string;
  }, 60_000);

  afterAll(async () => {
    await h?.app.close();
  });

  it('a restaurant admin makes the link once; a new one turns the old off', async () => {
    // Asked twice at once on first use (the Activity screen's TV and printer links, a refresh in
    // between), both get the one secret saved, never two different ones.
    const link = (path: string, key: string) =>
      h.ok('POST', `/restaurants/${restaurantId}/${path}`, {}).then((data) => data[key]);
    const [firstA, firstB, boardA, boardB] = await Promise.all([
      link('kitchen-printer-link', 'token'),
      link('kitchen-printer-link', 'token'),
      link('board-link', 'boardToken'),
      link('board-link', 'boardToken'),
    ]);
    expect(firstB).toBe(firstA);
    expect(boardB).toBe(boardA);
    const first = (await h.ok('POST', `/restaurants/${restaurantId}/kitchen-printer-link`, {}))
      .token as string;
    expect(first).toBe(firstA);
    expect(first).toMatch(/^[\w-]{32}$/);
    expect(
      (await h.ok('POST', `/restaurants/${restaurantId}/kitchen-printer-link`, {})).token,
    ).toBe(first);
    expect((await tickets(`?token=${first}`)).status).toBe(200);

    const second = (
      await h.ok('POST', `/restaurants/${restaurantId}/kitchen-printer-link`, { regenerate: true })
    ).token as string;
    expect(second).not.toBe(first);
    expect((await tickets(`?token=${first}`)).status).toBe(404);
    // The TV board's secret is a different one: it never opens the kitchen printer.
    const board = (await h.ok('POST', `/restaurants/${restaurantId}/board-link`, {}))
      .boardToken as string;
    expect((await tickets(`?token=${board}`)).status).toBe(404);
    expect((await tickets('')).status).toBe(404);
    expect((await tickets(`?token=${second}`, randomUUID())).status).toBe(404);
    expect(
      (await h.api('POST', `/restaurants/${restaurantId}/kitchen-printer-link`, {}, '')).status,
    ).toBe(401);
  });

  it("prints what the kitchen cooks: each new order's items and notes, not a cancelled one", async () => {
    const token = (await h.ok('POST', `/restaurants/${restaurantId}/kitchen-printer-link`, {}))
      .token as string;
    await push({
      items: [
        { name: 'Masala dosa', note: 'Extra chutney', quantity: 2 },
        { name: 'Filter coffee', quantity: 1 },
      ],
      orderId: `KP-${run}-1`,
      orderNumber: 'K-7',
      source: 'KIOSK',
    });
    await push({
      items: [{ name: 'Idli', quantity: 1 }],
      orderId: `KP-${run}-2`,
      orderNumber: 'K-8',
    });
    await push({ orderId: `KP-${run}-2`, orderNumber: 'K-8', status: 'CANCELLED' });

    const feed = await tickets(`?token=${token}`);

    // Names are stored title-cased.
    expect(String(feed.data.restaurantName).toLowerCase()).toBe(`int kitchen printer ${run}`);
    const listed = feed.data.tickets as Body[];
    expect(listed.map((ticket) => ticket.orderNumber)).toEqual(['K-7']);
    expect(listed[0]).toMatchObject({
      lines: [
        { itemName: 'Masala dosa', note: 'Extra chutney', quantity: 2 },
        { itemName: 'Filter coffee', note: null, quantity: 1 },
      ],
      orderNumber: 'K-7',
    });
    expect(Object.keys(listed[0]!)).not.toContain('customerName');
  });
});
