'use client';

import { LayoutGrid, MoreHorizontal, Package, Receipt, type LucideIcon } from 'lucide-react';
import Link, { useLinkStatus } from 'next/link';
import { getActiveNavHref } from '@/lib/navigation';
import { usePrefetchOnIntent } from '@/lib/prefetch';
import { cn } from '@/lib/utils';

/** Until the clicked link's page arrives, it already shows as the chosen one. */
function Pending({ className }: Readonly<{ className: string }>) {
  const { pending } = useLinkStatus();

  return (
    <span
      aria-hidden="true"
      className={cn(
        className,
        'transition-opacity duration-150',
        pending ? 'opacity-100' : 'opacity-0',
      )}
    />
  );
}

interface TabPage {
  group: string;
  href: string;
}

// Stock is one tab for the three stock modules (Store, Kitchen, Restaurant): a phone's bar keeps
// to a few thumb-sized tabs.
const tabs: Array<{ groups: string[]; icon: LucideIcon; label: string }> = [
  { groups: ['Dashboard'], icon: LayoutGrid, label: 'Today' },
  { groups: ['POS'], icon: Receipt, label: 'POS' },
  { groups: ['Store', 'Kitchen', 'Restaurant'], icon: Package, label: 'Stock' },
];

/**
 * Phone navigation within thumb reach, below the nav breakpoint: the day-to-day sections (each
 * opening its first page this user may see; hidden when they may see none) and More for the
 * full menu.
 */
export function MobileTabBar({
  onMore,
  pages,
  pathname,
}: Readonly<{ onMore: () => void; pages: TabPage[]; pathname: string }>) {
  const activeHref = getActiveNavHref(pathname);
  const prefetchProps = usePrefetchOnIntent();
  const activeGroup = pages.find((page) => page.href === activeHref)?.group;
  const items = tabs.flatMap((tab) => {
    const first = pages.find((page) => tab.groups.includes(page.group));

    return first ? [{ ...tab, href: first.href }] : [];
  });
  const itemClass =
    'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ds-primary';

  return (
    <nav
      aria-label="Sections"
      className="fixed inset-x-0 bottom-0 z-30 flex h-[68px] select-none border-t border-ds-border bg-ds-surface pb-[env(safe-area-inset-bottom)] nav:hidden"
    >
      {items.map(({ groups, href, icon: Icon, label }) => {
        const isActive = activeGroup !== undefined && groups.includes(activeGroup);

        return (
          <Link
            aria-current={isActive ? 'page' : undefined}
            className={cn(itemClass, isActive ? 'text-ds-link' : 'text-ds-muted')}
            href={href}
            key={label}
            {...prefetchProps(href)}
          >
            <span
              className={cn(
                'grid h-[30px] w-[52px] place-items-center rounded-full transition-colors duration-150',
                isActive && 'bg-ds-primary-soft',
              )}
            >
              <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={isActive ? 2.2 : 1.8} />
            </span>
            {label}
            {isActive ? null : (
              <Pending className="absolute inset-x-6 top-0 h-0.5 rounded-full bg-ds-primary" />
            )}
          </Link>
        );
      })}
      <button className={cn(itemClass, 'text-ds-muted')} onClick={onMore} type="button">
        <span className="grid h-[30px] w-[52px] place-items-center">
          <MoreHorizontal aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} />
        </span>
        More
      </button>
    </nav>
  );
}
