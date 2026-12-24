'use client';

import { ApiClientError, type KitchenTicket } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Printer } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/design-system';
import { printKot } from '@/components/point-of-sale/shared';
import { publicOrganizationApi } from '@/lib/api';
import { cn } from '@/lib/utils';

// A new order reaches the kitchen's printer within this.
const REFRESH_MS = 3000;
// One KOT at a time: a printer sent two at once can drop one.
const PRINT_GAP_MS = 1500;
// The printed orders it remembers: far more than an hour's.
const REMEMBERED = 500;

const timeFormatter = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

const storageKey = (restaurantId: string) => `fandb.kitchen-printer.${restaurantId}`;

/** The orders this computer printed, by id: opened again, it prints none of them twice. */
function readPrinted(restaurantId: string): string[] {
  try {
    const saved: unknown = JSON.parse(
      window.localStorage.getItem(storageKey(restaurantId)) ?? '[]',
    );

    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** A ticket for checking the printer, as a real one prints. */
function testTicket(restaurantName: string): KitchenTicket {
  return {
    bedNumber: null,
    billNumber: null,
    cashierCode: null,
    counter: { counterName: restaurantName },
    id: 'test',
    instructions: 'Test print: new orders will print here.',
    kotNumber: null,
    lines: [{ itemName: 'Test print', note: null, quantity: 1 }],
    orderNumber: 'TEST',
    placedAt: new Date().toISOString(),
    roomNumber: null,
    tableName: null,
  };
}

/**
 * The kitchen printer (the user, 2026-12-04): open beside the kitchen's printer, it prints each
 * new order's KOT by itself, once. Orders already there when it opened wait for a tap, so opening
 * it again never prints a pile of old tickets.
 */
export function KitchenPrinter({
  restaurantId,
  token,
}: Readonly<{ restaurantId: string; token: string | undefined }>) {
  const [printed, setPrinted] = useState(() => readPrinted(restaurantId));
  const [earlier, setEarlier] = useState<ReadonlySet<string> | null>(null);
  const lastPrintAt = useRef(0);
  const query = useQuery({
    enabled: Boolean(token),
    queryFn: async () =>
      (await publicOrganizationApi.getKitchenTickets(restaurantId, token ?? '')).data,
    queryKey: ['kitchen-printer', restaurantId],
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: true,
    retry: false,
  });
  const tickets = query.data?.tickets;

  if (tickets && !earlier) {
    setEarlier(new Set(tickets.map((ticket) => ticket.id)));
  }

  useEffect(() => {
    window.localStorage.setItem(storageKey(restaurantId), JSON.stringify(printed));
  }, [printed, restaurantId]);

  const restaurantName = query.data?.restaurantName;
  const printNow = useCallback(
    (ticket: KitchenTicket) => {
      printKot({ ...ticket, restaurant: { restaurantName: restaurantName ?? '' } });
      lastPrintAt.current = Date.now();
      setPrinted((current) =>
        [...current.filter((id) => id !== ticket.id), ticket.id].slice(-REMEMBERED),
      );
    },
    [restaurantName],
  );

  const next = earlier
    ? tickets?.find((ticket) => !earlier.has(ticket.id) && !printed.includes(ticket.id))
    : undefined;

  useEffect(() => {
    if (!next) return;

    const timer = window.setTimeout(
      () => printNow(next),
      Math.max(0, lastPrintAt.current + PRINT_GAP_MS - Date.now()),
    );

    return () => window.clearTimeout(timer);
  }, [next, printNow]);

  const invalidLink =
    !token ||
    (query.error instanceof ApiClientError &&
      (query.error.status === 404 || query.error.status === 400));

  if (invalidLink) {
    return (
      <main className="grid min-h-dvh place-items-center p-6">
        <EmptyState
          description="Copy the kitchen printer link again in F&B: Restaurants → Activity."
          icon={CircleAlert}
          title="This kitchen printer link no longer works"
        />
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-dvh max-w-3xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-ds-muted">Kitchen printer</p>
          <h1 className="text-2xl font-bold text-ds-text">{restaurantName ?? 'Connecting…'}</h1>
          <p
            className={cn(
              'mt-1 text-sm font-semibold',
              query.isError ? 'text-ds-status-pending-fg' : 'text-ds-status-ok-fg',
            )}
            role="status"
          >
            {query.isError
              ? 'Reconnecting… new orders print once it is back.'
              : 'New orders print here by themselves. Keep this window open.'}
          </p>
        </div>
        <Button
          disabled={!restaurantName}
          onClick={() =>
            restaurantName &&
            printKot({ ...testTicket(restaurantName), restaurant: { restaurantName } })
          }
          type="button"
          variant="outline"
        >
          <Printer aria-hidden="true" className="h-4 w-4" />
          Print a test KOT
        </Button>
      </header>

      <section aria-labelledby="kitchen-printer-orders" className="space-y-2">
        <h2 className="text-sm font-semibold text-ds-text-2" id="kitchen-printer-orders">
          Last hour
        </h2>
        {tickets?.length ? (
          <ul className="divide-y divide-ds-divider rounded-card border border-ds-border bg-ds-surface">
            {[...tickets].reverse().map((ticket) => {
              const done = printed.includes(ticket.id);
              const items = ticket.lines.reduce((sum, line) => sum + line.quantity, 0);
              const where = ticket.tableName
                ? `Table ${ticket.tableName}`
                : ticket.roomNumber
                  ? `Room ${ticket.roomNumber}`
                  : 'Counter';

              return (
                <li
                  aria-label={`Order ${ticket.orderNumber}`}
                  className="flex items-center gap-4 px-4 py-3"
                  key={ticket.id}
                >
                  <span className="min-w-16 font-mono text-xl font-bold text-ds-text">
                    {ticket.orderNumber}
                  </span>
                  <span className="text-sm text-ds-text-2">
                    {timeFormatter.format(new Date(ticket.placedAt))} · {where} · {items}{' '}
                    {items === 1 ? 'item' : 'items'}
                  </span>
                  <span
                    className={cn(
                      'ml-auto text-sm font-semibold',
                      done ? 'text-ds-status-ok-fg' : 'text-ds-status-pending-fg',
                    )}
                  >
                    {done ? 'Printed' : 'Not printed'}
                  </span>
                  <Button
                    onClick={() => printNow(ticket)}
                    size="sm"
                    type="button"
                    variant={done ? 'ghost' : 'default'}
                  >
                    {done ? 'Print again' : 'Print'}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            description="Each new order prints here as soon as it is placed."
            icon={Printer}
            title="No orders in the last hour"
          />
        )}
      </section>
    </main>
  );
}
