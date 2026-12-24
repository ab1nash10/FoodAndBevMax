'use client';

import Link from 'next/link';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader } from '@/components/design-system';
import { useWaitingTransfers } from '@/components/point-of-sale/shared';
import { navigationGroups } from '@/lib/navigation';

/** Each screen's tile colour, as on the old app's home. */
const tints: Record<string, string> = {
  '/pos/billing': 'bg-orange-100 text-orange-600',
  '/pos/orders': 'bg-rose-100 text-rose-600',
  '/pos/history': 'bg-red-100 text-red-500',
  '/pos/complimentary': 'bg-sky-100 text-sky-600',
  '/pos/day': 'bg-emerald-100 text-emerald-600',
  '/pos/reconciliation': 'bg-violet-100 text-violet-600',
  '/pos/approvals': 'bg-teal-100 text-teal-600',
  '/pos/menu': 'bg-blue-100 text-blue-600',
  '/pos/stock': 'bg-indigo-100 text-indigo-600',
  '/pos/receive': 'bg-fuchsia-100 text-fuchsia-600',
};

/** On the Receive inventory tile's corner: how many transfers wait to be accepted or rejected. */
function WaitingCount() {
  const { total } = useWaitingTransfers();

  return total > 0 ? (
    <span className="absolute -right-2.5 -top-2.5 grid h-6 min-w-6 place-items-center rounded-full bg-ds-status-bad-fg px-1.5 text-[13px] font-bold tabular-nums text-white ring-[3px] ring-ds-surface">
      {total}
      <span className="sr-only"> waiting</span>
    </span>
  ) : null;
}

/** The POS module's home: a tile for each of its screens. */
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

  return (
    <section>
      <AppPageHeader title="POS" />
      <ul className="mx-auto grid max-w-5xl grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {screens.map(({ href, icon: Icon, label }) => (
          <li key={href}>
            <Link
              className="group flex h-full flex-col items-center gap-3 rounded-card border border-ds-border bg-ds-surface px-3 py-5 text-center shadow-card transition-[border-color,transform] duration-150 hover:-translate-y-0.5 hover:border-ds-primary-border active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary"
              href={href}
            >
              <span
                className={`relative grid size-14 place-items-center rounded-tile ${tints[href] ?? 'bg-slate-100 text-slate-600'}`}
              >
                <Icon aria-hidden="true" className="h-7 w-7" strokeWidth={1.7} />
                {href === '/pos/receive' ? <WaitingCount /> : null}
              </span>
              <span className="text-[14.5px] font-semibold text-ds-text">{label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
