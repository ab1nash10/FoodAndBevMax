'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader } from '@/components/design-system';
import { useWaitingTransfers } from '@/components/point-of-sale/shared';
import { navigationGroups } from '@/lib/navigation';
import { cn } from '@/lib/utils';

/** Each screen's colour and what it is for, shown on its card. */
const cards: Record<string, { about: string; glow: string; tint: string }> = {
  '/pos/orders': {
    tint: 'bg-rose-50 text-rose-600 ring-rose-200/70',
    glow: 'from-rose-100/80',
    about: 'Accept guest orders and track them',
  },
  '/pos/history': {
    tint: 'bg-amber-50 text-amber-600 ring-amber-200/70',
    glow: 'from-amber-100/80',
    about: 'Find, view and reprint past bills',
  },
  '/pos/complimentary': {
    tint: 'bg-sky-50 text-sky-600 ring-sky-200/70',
    glow: 'from-sky-100/80',
    about: 'IHC and complimentary meals',
  },
  '/pos/menu': {
    tint: 'bg-emerald-50 text-emerald-600 ring-emerald-200/70',
    glow: 'from-emerald-100/80',
    about: 'What this counter sells today',
  },
  '/pos/stock': {
    tint: 'bg-indigo-50 text-indigo-600 ring-indigo-200/70',
    glow: 'from-indigo-100/80',
    about: 'Stock left at this counter',
  },
  '/pos/receive': {
    tint: 'bg-fuchsia-50 text-fuchsia-600 ring-fuchsia-200/70',
    glow: 'from-fuchsia-100/80',
    about: 'Accept or reject stock sent here',
  },
  '/pos/return': {
    tint: 'bg-orange-50 text-orange-600 ring-orange-200/70',
    glow: 'from-orange-100/80',
    about: 'Send MRP items back to the store',
  },
};
const otherCard = {
  about: '',
  glow: 'from-slate-100/80',
  tint: 'bg-slate-50 text-slate-600 ring-slate-200/70',
};

/** The bento: tiles that take two columns, most wanted first, as many as close the last row. */
const wideFirst = ['/pos/orders', '/pos/receive', '/pos/history', '/pos/menu', '/pos/stock'];

/**
 * Which of the screens take two columns, so that with billing's four cells the grid of four
 * columns ends on a full row.
 */
export function wideTiles(hrefs: string[]): Set<string> {
  const extra = (4 - (hrefs.length % 4)) % 4;

  return new Set(wideFirst.filter((href) => hrefs.includes(href)).slice(0, extra));
}

const focus =
  'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary focus-visible:ring-offset-2 focus-visible:ring-offset-ds-page';

/** On the Receive inventory tile's corner: how many transfers wait to be accepted or rejected. */
function WaitingCount() {
  const { total } = useWaitingTransfers();

  return total > 0 ? (
    <span className="absolute -right-2.5 -top-2.5 grid h-6 min-w-6 place-items-center rounded-full bg-ds-stage-late px-1.5 text-[13px] font-bold tabular-nums text-white ring-[3px] ring-ds-surface">
      {total}
      <span className="sr-only"> waiting</span>
    </span>
  ) : null;
}

/** The POS module's home, a bento: billing the big tile, the other screens around it. */
export function PosHomePageClient() {
  const { hasPermission } = useAuth();
  const screens = navigationGroups
    .find((group) => group.label === 'POS')!
    .items.filter(
      (item) =>
        item.href !== '/pos' &&
        !item.hidden &&
        (!item.permissions || hasPermission(item.permissions)),
    );
  const billing = screens.find((item) => item.href === '/pos/billing');
  const others = screens.filter((item) => item !== billing);

  const wide = wideTiles(others.map((item) => item.href));

  return (
    <section>
      <AppPageHeader title="POS" />
      <ul
        className={cn(
          'grid grid-flow-row-dense auto-rows-[minmax(9rem,1fr)] grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4',
          billing &&
            others.length > 0 &&
            'lg:h-[calc(100dvh-var(--app-header-h)-4rem)] lg:max-h-[48rem] lg:min-h-[30rem]',
        )}
      >
        {billing ? (
          <li className="col-span-2 row-span-2">
            <Link
              className={cn(
                'group relative isolate flex h-full flex-col justify-between gap-8 overflow-hidden rounded-card bg-linear-to-br from-[#2b82d9] via-ds-primary to-[#083a70] p-6 text-white shadow-card transition-[box-shadow,scale] duration-150 hover:shadow-card-hover motion-safe:active:scale-[0.99] lg:p-9',
                focus,
              )}
              href={billing.href}
            >
              {/* A soft dot grid and a glow behind, so the tile isn't a flat block. */}
              <span
                aria-hidden="true"
                className="absolute inset-0 -z-10 bg-[radial-gradient(rgb(255_255_255/0.14)_1px,transparent_1px)] bg-size-[18px_18px] mask-[linear-gradient(to_top_left,black,transparent_75%)]"
              />
              <span
                aria-hidden="true"
                className="absolute -right-24 -top-24 -z-10 size-96 rounded-full bg-sky-300/25 blur-3xl"
              />
              <span className="grid size-16 place-items-center rounded-tile bg-white/15 ring-1 ring-white/25 backdrop-blur-sm lg:size-20">
                <billing.icon aria-hidden="true" className="size-8 lg:size-10" strokeWidth={1.6} />
              </span>
              <span className="flex flex-col gap-5">
                <span className="flex flex-col gap-1.5">
                  <span className="text-4xl font-bold tracking-tight lg:text-6xl">
                    {billing.label}
                  </span>
                  <span className="text-base text-white/80 lg:text-lg">
                    Take orders, collect payment and print the bill
                  </span>
                </span>
                <span className="flex w-fit items-center gap-2 whitespace-nowrap rounded-full bg-white px-6 py-3 text-base font-semibold text-ds-primary shadow-lg transition-[translate] duration-150 motion-safe:group-hover:translate-x-1">
                  Start billing
                  <ArrowRight aria-hidden="true" className="size-5" />
                </span>
              </span>
            </Link>
          </li>
        ) : null}
        {others.map(({ href, icon: Icon, label }) => {
          const card = cards[href] ?? otherCard;
          const isWide = wide.has(href);

          return (
            <li className={cn(isWide && 'col-span-2')} key={href}>
              <Link
                className={cn(
                  'group relative isolate flex h-full flex-col justify-between gap-4 overflow-hidden rounded-card border border-ds-border bg-ds-surface p-5 shadow-card transition-[border-color,box-shadow,translate] duration-150 hover:border-ds-primary-border hover:shadow-card-hover motion-safe:hover:-translate-y-0.5 lg:p-6',
                  focus,
                )}
                href={href}
              >
                {/* The screen's colour, a soft light from the top right corner. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-0 -z-20 bg-radial-[at_100%_0%] to-transparent to-60%',
                    card.glow,
                  )}
                />
                {isWide ? (
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute -bottom-8 right-4 -z-10 size-40 opacity-[0.07] transition-[rotate,scale] duration-150 motion-safe:group-hover:-rotate-6 motion-safe:group-hover:scale-105',
                      card.tint,
                    )}
                    strokeWidth={1.2}
                  />
                ) : null}
                <span className="flex items-start justify-between gap-3">
                  <span
                    className={cn(
                      'relative grid size-13 shrink-0 place-items-center rounded-tile ring-1 transition-[scale] duration-150 motion-safe:group-hover:scale-105',
                      card.tint,
                    )}
                  >
                    <Icon aria-hidden="true" className="size-6.5" strokeWidth={1.8} />
                    {href === '/pos/receive' ? <WaitingCount /> : null}
                  </span>
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ds-page text-ds-muted transition-[translate,color,background-color] duration-150 group-hover:bg-ds-primary group-hover:text-white motion-safe:group-hover:translate-x-0.5">
                    <ArrowRight aria-hidden="true" className="size-4.5" />
                  </span>
                </span>
                <span className="flex flex-col gap-1">
                  <span
                    className={cn(
                      'font-semibold tracking-tight text-ds-text',
                      isWide ? 'text-xl lg:text-2xl' : 'text-lg',
                    )}
                  >
                    {label}
                  </span>
                  {card.about ? <span className="text-sm text-ds-muted">{card.about}</span> : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
